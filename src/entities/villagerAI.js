import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from '../core/gameState.js';
import {
  resolveBuildTick,
  resolveEatAction,
  computeFearBeliefFromPanic,
  computeLandmarkBonuses,
  computeWorshipDanceBonus,
  classifyVillagerEmotion,
} from '../core/balance.js';

/**
 * Villager Utility AI System (Milestone 2 — v0.2-villagers).
 * - Spawns 6 autonomous villagers with 3 core stats: hunger, energy, faith.
 * - Evaluates Utility scores to choose: Eat -> Farm -> GatherWood/GatherStone/Build -> Pray -> Sleep.
 * - Supports God Hand pickup, throw/drop 2.5D physics, and Disciple role assignment
 *   when dropped near farms, trees, stones, or unfinished buildings.
 * - Zero allocations inside update() and render().
 */

export const VILLAGER_STATE = Object.freeze({
  IDLE: 'Idle',
  EAT: 'Eat',
  FARM: 'Farm',
  GATHER_WOOD: 'GatherWood',
  GATHER_STONE: 'GatherStone',
  BUILD: 'Build',
  PRAY: 'Pray',
  SLEEP: 'Sleep',
  SHELTER: 'Shelter',
  SOCIAL: 'Social',
  FLEE: 'Flee',
  GRABBED: 'Grabbed',
});

const GRAVITY = 1350;
const WALK_SPEED = 46;
const FLEE_SPEED = 84;
const ARRIVE_DIST = 26;
const DISCIPLE_RADIUS = 88;
const DISCIPLE_DURATION = 120;
const GOLDEN_ANGLE = 2.3999632;

export class VillagerAISystem {
  /**
   * @param {import('../systems/world.js').WorldSystem} worldSystem
   */
  constructor(worldSystem) {
    this.world = worldSystem;
    this._nextId = 1;

    // Pre-allocated event payloads & work buffers (zero GC in update loop)
    this._prayPayload = { villager: null, amount: 4 };
    this._needPayload = { villager: null, amount: 5 };
    this._fearPayload = { amount: 0 };
    this._disciplePayload = { villager: null, role: null };
    this._buildCompletePayload = { building: null };
    this._roleCounts = { farm: 0, wood: 0, stone: 0, build: 0, pray: 0, social: 0 };
    this._steerPt = { x: 0, y: 0 };
    this._popGrowthTimer = 18;
    this._worshipCircleCount = 0;
    this._worshipHubX = 0;
    this._worshipHubY = 0;
    this._worshipDanceChimeCd = 0;
    this._worshipDancePayload = { count: 0, x: 0, y: 0 };
  }

  destroy() {
    if (!this._unsubs) return;
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  init() {
    this.destroy();
    this._unsubs = [];
    this._spawnInitialVillagers();

    // Boost nearby villagers' faith when player delivers resources to village
    this._unsubs.push(
      eventBus.on('village:resourceDelivered', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          const dist = Math.hypot(v.x - payload.x, v.y - payload.y);
          if (dist <= 220) {
            v.faith = Math.min(100, v.faith + 16);
            v.emotion = Math.min(100, (v.emotion || 0) + 14);
            this.world.spawnSpark(v.x, v.y - 34, '#ffe885');
          }
        }
      }),

      // Shrine Offerings inspire devotion & joy across nearby villagers
      eventBus.on('village:offering', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.grabbed) continue;
          if (Math.hypot(v.x - payload.x, v.y - payload.y) <= 260) {
            v.faith = Math.min(100, v.faith + 14);
            v.emotion = Math.min(100, (v.emotion || 0) + 22);
            v.celebrateTimer = Math.max(v.celebrateTimer || 0, 1.8);
            this.world.spawnSpark(v.x, v.y - 34, '#e1bee7');
          }
        }
      }),

      // God Hand throwing a villager instills fear in the victim and nearby witnesses
      eventBus.on('godhand:throw', (payload) => {
        if (!payload || payload.targetType !== 'villager' || !payload.target) return;
        const thrown = payload.target;
        thrown.emotion = Math.max(-100, (thrown.emotion || 0) - 26);
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.id === thrown.id || v.grabbed) continue;
          if (Math.hypot(v.x - thrown.x, v.y - thrown.y) <= 185) {
            v.emotion = Math.max(-100, (v.emotion || 0) - 12);
          }
        }
      }),

      // Flee in panic when the White Wolf roars nearby
      eventBus.on('CREATURE_SCARED_VILLAGER', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        const radius = payload.radius || 135;
        let panicked = 0;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.grabbed) continue;
          const dx = v.x - payload.x;
          const dy = v.y - payload.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= radius) {
            const nx = dist > 1 ? dx / dist : 1;
            const ny = dist > 1 ? dy / dist : 0;
            v.state = VILLAGER_STATE.FLEE;
            v.fleeTimer = 2.6;
            v.targetX = v.x + nx * 130;
            v.targetY = v.y + ny * 110;
            v.faith = Math.max(0, v.faith - 6);
            v.emotion = Math.max(-100, (v.emotion || 0) - 28);
            v.needIcon = 'scared';
            panicked++;
          }
        }
        const fearGain = computeFearBeliefFromPanic(panicked, gameState.belief.alignment, 10);
        if (fearGain > 0) {
          this._fearPayload.amount = fearGain;
          eventBus.emit('MIRACLE_FEAR_BELIEF', this._fearPayload);
        }
      }),

      // React naturally to Miracles cast by the player
      eventBus.on('MIRACLE_CAST', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        const reach = (payload.radius || 120) + 65;
        let panicked = 0;

        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.grabbed) continue;
          const dx = v.x - payload.x;
          const dy = v.y - payload.y;
          const dist = Math.hypot(dx, dy);
          if (dist > reach) continue;

          if (payload.type === 'fire') {
            const nx = dist > 1 ? dx / dist : 1;
            const ny = dist > 1 ? dy / dist : 0;
            v.state = VILLAGER_STATE.FLEE;
            v.fleeTimer = 3.2;
            v.targetX = v.x + nx * 150;
            v.targetY = v.y + ny * 120;
            v.emotion = Math.max(-100, (v.emotion || 0) - 34);
            v.needIcon = 'scared';
            panicked++;
          } else if (
            payload.type === 'rain' ||
            payload.type === 'food' ||
            payload.type === 'heal' ||
            payload.type === 'forest'
          ) {
            v.faith = Math.min(100, v.faith + (payload.type === 'heal' ? 18 : 14));
            v.emotion = Math.min(100, (v.emotion || 0) + 20);
            v.celebrateTimer = 2.0;
            const sparkColor =
              payload.type === 'food'
                ? '#ffd54f'
                : payload.type === 'heal'
                  ? '#69f0ae'
                  : payload.type === 'forest'
                    ? '#76ff03'
                    : '#80f5ff';
            this.world.spawnSpark(v.x, v.y - 34, sparkColor);
            if (payload.type === 'food' && v.hunger >= 35) {
              v.hunger = Math.max(0, v.hunger - 35);
            } else if (payload.type === 'heal') {
              v.energy = Math.min(100, v.energy + 28);
            }
            if (v.state !== VILLAGER_STATE.FLEE && v.state !== VILLAGER_STATE.SHELTER) {
              this._enterState(v, VILLAGER_STATE.PRAY);
              v.thinkTimer = 3.5;
            }
          }
        }

        if (payload.type === 'fire' && panicked > 0) {
          const fearGain = computeFearBeliefFromPanic(panicked, gameState.belief.alignment, 12);
          if (fearGain > 0) {
            this._fearPayload.amount = fearGain;
            eventBus.emit('MIRACLE_FEAR_BELIEF', this._fearPayload);
          }
        }
      }),

      // React to season transitions
      eventBus.on('SEASON_CHANGED', () => {
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          villagers[i].thinkTimer = 0.2 + (i % 3) * 0.15;
        }
      }),

      // Winter Campfire created -> nearby villagers gather to warm up and gain faith
      eventBus.on('CAMPFIRE_CREATED', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.grabbed || v.state === VILLAGER_STATE.FLEE) continue;
          const angle = (i / Math.max(1, villagers.length)) * Math.PI * 2;
          v.targetId = 'campfire';
          v.targetX = payload.x + Math.cos(angle) * 34;
          v.targetY = payload.y + Math.sin(angle) * 20;
          v.state = VILLAGER_STATE.SLEEP; // Rest & warm up cleanly
          v.thinkTimer = 5.5;
          v.faith = Math.min(100, v.faith + 14);
          v.emotion = Math.min(100, (v.emotion || 0) + 16);
          v.energy = Math.min(100, v.energy + 18);
          this.world.spawnSpark(v.x, v.y - 34, '#ffe082');
        }
      }),

      // Autumn Harvest Festival -> villagers gather around Shrine & celebrate
      eventBus.on('WORLD_FESTIVAL', () => {
        const shrine = this.world.findBuildingByType('shrine');
        const cx = shrine ? shrine.x : gameState.world.island.cx;
        const cy = shrine ? shrine.y : gameState.world.island.cy;
        const villagers = gameState.village.villagers;
        for (let i = 0; i < villagers.length; i++) {
          const v = villagers[i];
          if (v.grabbed || v.state === VILLAGER_STATE.FLEE) continue;
          const angle = (i / Math.max(1, villagers.length)) * Math.PI * 2;
          v.state = VILLAGER_STATE.PRAY;
          v.targetId = shrine ? shrine.id : 'festival';
          v.targetX = cx + Math.cos(angle) * 58;
          v.targetY = cy + 20 + Math.sin(angle) * 32;
          v.faith = Math.min(100, v.faith + 15);
          v.emotion = Math.min(100, (v.emotion || 0) + 24);
          v.celebrateTimer = 6.0;
          v.thinkTimer = 8.0;
        }
      })
    );
  }

  _isNearWarmth(x, y) {
    const zones = gameState.miracle.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.active && z.type === 'campfire' && Math.hypot(x - z.x, y - z.y) <= z.radius) {
        return true;
      }
    }
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.built && b.type === 'house' && Math.hypot(x - b.x, y - b.y) <= 95) {
        return true;
      }
    }
    return false;
  }

  _spawnInitialVillagers() {
    const { cx, cy } = gameState.world.island;
    const seeds = [
      { gender: 'male', x: cx - 42, y: cy + 38, hunger: 64, energy: 78, faith: 50 },
      { gender: 'female', x: cx + 24, y: cy + 30, hunger: 22, energy: 85, faith: 62 },
      { gender: 'male', x: cx - 18, y: cy - 52, hunger: 30, energy: 72, faith: 55 },
      { gender: 'female', x: cx + 72, y: cy + 56, hunger: 38, energy: 80, faith: 48 },
      { gender: 'male', x: cx - 78, y: cy - 18, hunger: 25, energy: 26, faith: 52 },
      { gender: 'female', x: cx + 48, y: cy - 34, hunger: 18, energy: 90, faith: 68 },
    ];

    const list = gameState.village.villagers;
    list.length = 0;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      const idx = this._nextId++;
      list.push({
        id: `vil_${idx}`,
        idNum: idx,
        entityType: 'villager',
        gender: s.gender,
        spriteKey: s.gender === 'female' ? 'villager_female' : 'villager_male',
        x: s.x,
        y: s.y,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        angle: 0,
        scaleX: 1,
        scaleY: 1,
        renderW: 26,
        renderH: 32,
        hitRadius: 18,
        mass: 0.65,
        grabbed: false,
        inWater: false,
        // Core 3 stats (0..100) + Emotional Memory (-100 Terrified .. +100 Devout)
        hunger: s.hunger,
        energy: s.energy,
        faith: s.faith,
        emotion: 14,
        inWorshipCircle: false,
        dancePhase: i * 0.65,
        // Utility AI state
        state: VILLAGER_STATE.IDLE,
        discipleRole: null, // 'farm' | 'wood' | 'stone' | 'build' | 'breeder' | 'worship' | null
        discipleTimer: 0,
        needIcon: null,
        thinkTimer: 0.1 + i * 0.15,
        actionTimer: 0,
        socialCooldown: 10 + i * 4,
        socialPartnerId: null,
        wolfGreetCooldown: 4 + i * 2,
        targetId: null,
        targetX: s.x,
        targetY: s.y,
        facing: 1,
        walkPhase: i * 1.1,
        bobPhase: i * 0.9,
      });
    }

    // Restore extra villagers saved from Auto-Save (clamped to housingCap)
    const targetPop = Math.min(gameState.village.housingCap || 8, this.world._savedVillagerCount || 0);
    while (list.length < targetPop) {
      const gender = list.length % 2 === 0 ? 'male' : 'female';
      const angle = list.length * GOLDEN_ANGLE;
      this.spawnVillager(gender, cx + Math.cos(angle) * 68, cy + Math.sin(angle) * 44);
    }
  }

  /**
   * Finds the topmost grabbable villager at world coordinates (x, y).
   */
  findVillagerAt(x, y) {
    const villagers = gameState.village.villagers;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      const centerX = v.x;
      const centerY = v.y - v.z - v.renderH * 0.45;
      const dist = Math.hypot(x - centerX, y - centerY);
      const pickRadius = v.hitRadius * 1.35;

      if (dist <= pickRadius) {
        const score = dist - v.y * 0.01;
        if (score < bestScore) {
          bestScore = score;
          best = v;
        }
      }
    }

    return best;
  }

  _recountActiveRoles(villagers) {
    const rc = this._roleCounts;
    rc.farm = 0;
    rc.wood = 0;
    rc.stone = 0;
    rc.build = 0;
    rc.pray = 0;
    rc.social = 0;
    for (let i = 0; i < villagers.length; i++) {
      const st = villagers[i].state;
      if (st === VILLAGER_STATE.FARM) rc.farm++;
      else if (st === VILLAGER_STATE.GATHER_WOOD) rc.wood++;
      else if (st === VILLAGER_STATE.GATHER_STONE) rc.stone++;
      else if (st === VILLAGER_STATE.BUILD) rc.build++;
      else if (st === VILLAGER_STATE.PRAY) rc.pray++;
      else if (st === VILLAGER_STATE.SOCIAL) rc.social++;
    }
  }

  update(dt) {
    const villagers = gameState.village.villagers;
    this._recountActiveRoles(villagers);

    const isStorm = Boolean(gameState.world.event && gameState.world.event.type === 'storm');
    const nightF = this.world.getNightFactor ? this.world.getNightFactor() : 0;

    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];

      // Recover squash-and-stretch
      v.scaleX += (1 - v.scaleX) * Math.min(1, dt * 12);
      v.scaleY += (1 - v.scaleY) * Math.min(1, dt * 12);

      if (v.socialCooldown > 0) {
        v.socialCooldown = Math.max(0, v.socialCooldown - dt);
      }
      if (v.wolfGreetCooldown > 0) {
        v.wolfGreetCooldown = Math.max(0, v.wolfGreetCooldown - dt);
      }

      if (v.grabbed) {
        v.state = VILLAGER_STATE.GRABBED;
        v.inWater = false;
        v.needIcon = null;
        continue;
      }

      // 2.5D airborne / throw physics
      if (v.z > 0 || v.vz > 0) {
        this._updateAirbornePhysics(v, dt);
        continue;
      }

      // Ground slide decay after landing
      if (Math.abs(v.vx) > 4 || Math.abs(v.vy) > 4) {
        v.x += v.vx * dt;
        v.y += v.vy * dt;
        const damp = Math.exp(-9 * dt);
        v.vx *= damp;
        v.vy *= damp;
        v.angle += (0 - v.angle) * Math.min(1, dt * 14);
        this._clampToWorld(v);
      } else {
        v.vx = 0;
        v.vy = 0;
        v.angle += (0 - v.angle) * Math.min(1, dt * 14);
      }

      // If in ocean water, swim back toward island center
      if (!this.world.isPointOnIsland(v.x, v.y)) {
        v.inWater = true;
        const { cx, cy } = gameState.world.island;
        const dx = cx - v.x;
        const dy = cy - v.y;
        const dist = Math.hypot(dx, dy) || 1;
        v.x += (dx / dist) * 52 * dt;
        v.y += (dy / dist) * 52 * dt;
        v.walkPhase += dt * 7;
        continue;
      }
      v.inWater = false;

      // Update core stats
      v.hunger = Math.min(100, v.hunger + dt * 1.05);
      if (v.state === VILLAGER_STATE.SLEEP) {
        v.energy = Math.min(100, v.energy + dt * 14);
      } else if (v.state === VILLAGER_STATE.SOCIAL) {
        v.energy = Math.min(100, v.energy + dt * 4.5);
        v.faith = Math.min(100, v.faith + dt * 1.2);
      } else if (v.state === VILLAGER_STATE.SHELTER) {
        v.energy = Math.min(100, v.energy + dt * 2.5);
      } else {
        const baseDrain =
          v.state === VILLAGER_STATE.GATHER_WOOD ||
          v.state === VILLAGER_STATE.GATHER_STONE ||
          v.state === VILLAGER_STATE.BUILD ||
          v.state === VILLAGER_STATE.FARM
            ? 2.0
            : 1.0;
        const isDrought =
          gameState.season &&
          gameState.season.name === 'summer' &&
          gameState.season.moisture < 0.4;
        let drain = isDrought ? baseDrain * 1.2 : baseDrain;

        // Long-term Village Attitude & Archetype Presence toward the White Wolf (scales with Wolf size!)
        const wolf = gameState.creature;
        if (wolf) {
          const wdx = v.x - wolf.x;
          const wdy = v.y - wolf.y;
          const wDist = Math.hypot(wdx, wdy);
          const trust = gameState.village.wolfTrust || 0;
          const align = gameState.belief.alignment || 0;
          const arch = wolf.archetype || 'neutral';
          const auraR = Math.round(145 * Math.max(1, (wolf.growth || 1) * 0.85));

          if (wDist <= auraR && (arch === 'guardian' || trust >= 30 || align >= 25)) {
            const isGuardian = arch === 'guardian';
            if (isGuardian) drain *= 0.82;
            v.faith = Math.min(100, v.faith + dt * (isGuardian ? 2.2 : trust >= 30 ? 1.8 : 1.4));
            if (
              (trust >= 30 || isGuardian) &&
              wDist <= auraR - 15 &&
              v.wolfGreetCooldown <= 0 &&
              v.state !== VILLAGER_STATE.FLEE
            ) {
              v.wolfGreetCooldown = 18 + ((v.idNum || 1) % 4) * 3;
              v.celebrateTimer = 1.1;
              v.facing = wolf.x >= v.x ? 1 : -1;
              v.faith = Math.min(100, v.faith + 4);
              this.world.spawnSpark(v.x, v.y - 34, isGuardian ? '#80f5ff' : '#ffe885');
              this._needPayload.villager = v;
              this._needPayload.amount = isGuardian ? 3 : 2;
              eventBus.emit('villager:needMet', this._needPayload);
            }
          } else if (wDist <= auraR + 15 && (arch === 'tyrant' || trust <= -30 || align <= -25)) {
            const isTyrant = arch === 'tyrant';
            drain *= 1.15;
            // Classic God Game Evil payoff: dread around a Tyrant Wolf accelerates villager labor/prayers (+22%)
            if (isTyrant && v.actionTimer > 0) {
              v.actionTimer = Math.max(0, v.actionTimer - dt * 0.22);
            }
            if (wDist < Math.round(68 * Math.max(1, (wolf.growth || 1) * 0.8)) && wDist > 1) {
              const nx = wdx / wDist;
              const ny = wdy / wDist;
              const pushSpd = trust <= -30 || isTyrant ? 32 : 24;
              const sx = v.x + nx * pushSpd * dt;
              const sy = v.y + ny * pushSpd * dt;
              if (this.world.isPointOnIsland(sx, sy) && !this.world.isPointInWesternWater(sx, sy)) {
                v.x = sx;
                v.y = sy;
              }
            }
            // Deep dread causes villagers to offer urgent Fear Prayers (generates Evil Mana!)
            if (
              (trust <= -30 || isTyrant) &&
              v.wolfGreetCooldown <= 0 &&
              v.state !== VILLAGER_STATE.FLEE &&
              v.state !== VILLAGER_STATE.SHELTER
            ) {
              v.wolfGreetCooldown = 22 + ((v.idNum || 1) % 4) * 3;
              this._enterState(v, VILLAGER_STATE.PRAY);
              v.thinkTimer = 3.2;
              this._prayPayload.villager = v;
              this._prayPayload.amount = isTyrant ? 4 : 3;
              eventBus.emit('villager:pray', this._prayPayload);
            }
          } else if (wDist <= auraR && arch === 'trickster') {
            drain *= 0.9;
            v.faith = Math.min(100, v.faith + dt * 1.2);
          }
        }

        v.energy = Math.max(0, v.energy - dt * drain);
      }

      // Emotional memory gently drifts back toward calm over time & affects labor/fear
      if (typeof v.emotion !== 'number') v.emotion = 10;
      if (v.emotion > 0) v.emotion = Math.max(0, v.emotion - dt * 0.42);
      else if (v.emotion < 0) v.emotion = Math.min(0, v.emotion + dt * 0.42);
      const emoInfo = classifyVillagerEmotion(v.emotion);
      if (
        emoInfo.workMult > 1.0 &&
        v.actionTimer > 0 &&
        (v.state === VILLAGER_STATE.FARM ||
          v.state === VILLAGER_STATE.GATHER_WOOD ||
          v.state === VILLAGER_STATE.GATHER_STONE ||
          v.state === VILLAGER_STATE.BUILD ||
          v.state === VILLAGER_STATE.PRAY)
      ) {
        v.actionTimer += dt * (emoInfo.workMult - 1.0);
      }

      if (v.celebrateTimer > 0) {
        v.celebrateTimer = Math.max(0, v.celebrateTimer - dt);
      }

      // Cautiously sidestep if an Evil God Hand or Terrified/Anxious villager feels God Hand close above
      const hand = gameState.godHand;
      if (
        hand.visible &&
        (gameState.belief.alignment <= -30 || emoInfo.isFearful) &&
        v.state !== VILLAGER_STATE.FLEE
      ) {
        const hdx = v.x - hand.x;
        const hdy = v.y - hand.y;
        const hDist = Math.hypot(hdx, hdy);
        if (hDist > 1 && hDist < 62) {
          const nx = hdx / hDist;
          const ny = hdy / hDist;
          const sidestepSpd = emoInfo.key === 'terrified' ? 38 : 30;
          const sx = v.x + nx * sidestepSpd * dt;
          const sy = v.y + ny * sidestepSpd * dt;
          if (this.world.isPointOnIsland(sx, sy) && !this.world.isPointInWesternWater(sx, sy)) {
            v.x = sx;
            v.y = sy;
          }
        }
      }

      if (v.discipleTimer > 0) {
        v.discipleTimer -= dt;
        if (v.discipleTimer <= 0) {
          v.discipleTimer = 0;
          v.discipleRole = null;
        }
      }

      // Flee state overrides normal utility until panic subsides
      if (v.state === VILLAGER_STATE.FLEE) {
        v.fleeTimer = (v.fleeTimer || 0) - dt;
        this._executeFlee(v, dt);
        v.needIcon = 'scared';
        if (v.fleeTimer <= 0) {
          v.fleeTimer = 0;
          v.state = VILLAGER_STATE.IDLE;
        }
        continue;
      }

      // Leave shelter promptly when a storm clears
      if (v.state === VILLAGER_STATE.SHELTER && !isStorm) {
        v.state = VILLAGER_STATE.IDLE;
        v.thinkTimer = 0.2;
      }

      // Morning wake-up when dawn breaks and villager is rested
      if (v.state === VILLAGER_STATE.SLEEP && nightF < 0.22 && v.energy >= 64 && v.targetId !== 'campfire') {
        v.state = VILLAGER_STATE.IDLE;
        v.thinkTimer = 0.25;
      }

      // Periodic Utility AI re-evaluation
      v.thinkTimer -= dt;
      if (v.thinkTimer <= 0 || v.state === VILLAGER_STATE.IDLE || v.state === VILLAGER_STATE.GRABBED) {
        this._evaluateUtility(v, isStorm, nightF);
        v.thinkTimer = 1.1 + (i % 3) * 0.25;
      }

      // Execute current AI action
      this._executeState(v, dt, isStorm);

      // Update floating pixel need icon
      this._updateNeedIcon(v, isStorm);
    }

    this._updateWorshipCircle(villagers, dt);
    this._resolveVillagerSeparation();
    this._updatePopulationGrowth(dt);
  }

  /**
   * Detects synchronized Worship Circle Dances around built Shrine / Altar / Wonder (Zero-GC).
   */
  _updateWorshipCircle(villagers, dt) {
    if (this._worshipDanceChimeCd > 0) {
      this._worshipDanceChimeCd = Math.max(0, this._worshipDanceChimeCd - dt);
    }

    const shrine = this.world.findBuildingByType('shrine');
    const altar = this.world.findBuildingByType('altar');
    const wonder = this.world.findBuildingByType('wonder');
    const hub = shrine && shrine.built ? shrine : altar && altar.built ? altar : wonder && wonder.built ? wonder : null;

    if (!hub) {
      this._worshipCircleCount = 0;
      for (let i = 0; i < villagers.length; i++) villagers[i].inWorshipCircle = false;
      return;
    }

    // Count praying villagers around the primary sacred hub (or Altar/Wonder if nearer)
    let shrineCount = 0;
    let altarCount = 0;
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      v.inWorshipCircle = false;
      if (v.grabbed || v.z > 0 || v.state !== VILLAGER_STATE.PRAY) continue;
      if (shrine && shrine.built && Math.hypot(v.x - shrine.x, v.y - shrine.y) <= 125) {
        shrineCount++;
      } else if (altar && altar.built && Math.hypot(v.x - altar.x, v.y - altar.y) <= 125) {
        altarCount++;
      }
    }

    const activeHub = altarCount >= 2 && altarCount > shrineCount ? altar : shrine;
    const dancers = activeHub === altar ? altarCount : shrineCount;
    const prevCount = this._worshipCircleCount;
    this._worshipCircleCount = dancers;

    if (activeHub && dancers >= 2) {
      this._worshipHubX = activeHub.x;
      this._worshipHubY = activeHub.y;
      for (let i = 0; i < villagers.length; i++) {
        const v = villagers[i];
        if (v.grabbed || v.z > 0 || v.state !== VILLAGER_STATE.PRAY) continue;
        if (Math.hypot(v.x - activeHub.x, v.y - activeHub.y) <= 125) {
          v.inWorshipCircle = true;
          v.dancePhase = (v.dancePhase || 0) + dt * 6.5;
        }
      }
      if (prevCount < 2 && this._worshipDanceChimeCd <= 0) {
        this._worshipDanceChimeCd = 14;
        this._worshipDancePayload.count = dancers;
        this._worshipDancePayload.x = activeHub.x;
        this._worshipDancePayload.y = activeHub.y;
        eventBus.emit('VILLAGE_WORSHIP_DANCE', this._worshipDancePayload);
      }
    }
  }

  spawnVillager(gender, x, y) {
    const idx = this._nextId++;
    const v = {
      id: `vil_${idx}`,
      idNum: idx,
      entityType: 'villager',
      gender,
      spriteKey: gender === 'female' ? 'villager_female' : 'villager_male',
      x,
      y,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: 0,
      scaleX: 0.7,
      scaleY: 1.3,
      renderW: 26,
      renderH: 32,
      hitRadius: 18,
      mass: 0.65,
      grabbed: false,
      inWater: false,
      hunger: 20,
      energy: 86,
      faith: 60,
      emotion: 16,
      inWorshipCircle: false,
      dancePhase: idx * 0.65,
      state: VILLAGER_STATE.IDLE,
      discipleRole: null,
      discipleTimer: 0,
      needIcon: null,
      thinkTimer: 0.4,
      actionTimer: 0,
      socialCooldown: 12 + (idx % 5) * 4,
      socialPartnerId: null,
      wolfGreetCooldown: 6,
      targetId: null,
      targetX: x,
      targetY: y,
      facing: 1,
      walkPhase: idx * 0.9,
      bobPhase: idx * 0.7,
    };
    gameState.village.villagers.push(v);
    return v;
  }

  _updatePopulationGrowth(dt) {
    const village = gameState.village;
    let hasBreeder = false;
    for (let i = 0; i < village.villagers.length; i++) {
      const ov = village.villagers[i];
      if (ov.discipleRole === 'breeder' && ov.discipleTimer > 0) {
        hasBreeder = true;
        break;
      }
    }

    this._popGrowthTimer -= dt * (hasBreeder ? 1.85 : 1.0);
    if (this._popGrowthTimer > 0) return;
    this._popGrowthTimer = 18;

    const cap = Math.min(village.maxPop || 20, village.housingCap || 8);
    if (village.villagers.length >= cap) return;
    if (village.food < (hasBreeder ? 24 : 32)) return;

    const house = this.world.findBuiltHouse();
    if (!house) return;

    village.food = Math.max(0, village.food - 14);
    const gender = village.villagers.length % 2 === 0 ? 'male' : 'female';
    const v = this.spawnVillager(gender, house.x + (Math.random() - 0.5) * 24, house.y + 26);

    if (this.world.spawnHeart) {
      this.world.spawnHeart(house.x, house.y - 38);
    }
    this.world.spawnSpark(v.x, v.y - 30, '#ffe885');
    this._needPayload.villager = v;
    this._needPayload.amount = 5;
    eventBus.emit('villager:needMet', this._needPayload);
  }

  _updateAirbornePhysics(v, dt) {
    v.vz -= GRAVITY * dt;
    v.z += v.vz * dt;
    v.x += v.vx * dt;
    v.y += v.vy * dt;

    const airDrag = Math.exp(-0.6 * dt);
    v.vx *= airDrag;
    v.vy *= airDrag;

    if (v.z <= 0) {
      v.z = 0;
      const impact = Math.abs(v.vz);
      if (!this.world.isPointOnIsland(v.x, v.y)) {
        v.inWater = true;
        v.vz = 0;
        v.vx *= 0.2;
        v.vy *= 0.2;
        this.world.spawnSplash(v.x, v.y);
      } else {
        v.inWater = false;
        if (impact > 180) {
          v.vz = impact * 0.25;
          v.vx *= 0.6;
          v.vy *= 0.6;
          v.scaleX = 1.2;
          v.scaleY = 0.8;
          this.world.spawnDust(v.x, v.y, 4, '#e2d8aa');
        } else {
          v.vz = 0;
          v.scaleX = 1.12;
          v.scaleY = 0.88;
          this.world.spawnDust(v.x, v.y, 4, '#d9cfa3');
          v.state = VILLAGER_STATE.IDLE;
          this._assignDiscipleNear(v);
        }
      }
    }

    this._clampToWorld(v);
  }

  /**
   * When God Hand drops a villager near a tree, stone, unfinished building, or shrine,
   * they immediately become a Disciple for that task.
   */
  _assignDiscipleNear(v) {
    // 1. Check nearby unfinished building
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.built && Math.hypot(v.x - b.x, v.y - b.y) <= DISCIPLE_RADIUS + 18) {
        v.discipleRole = 'build';
        v.discipleTimer = DISCIPLE_DURATION;
        v.state = VILLAGER_STATE.BUILD;
        v.targetId = b.id;
        v.targetX = b.x;
        v.targetY = b.y + 18;
        v.actionTimer = 0;
        v.thinkTimer = 2.0;
        v.faith = Math.min(100, v.faith + 8);
        this.world.spawnSpark(v.x, v.y - 34, '#ffe885');
        if (this.world.spawnFloatingText) {
          this.world.spawnFloatingText('Thợ xây!', v.x, v.y - 44, '#ffe885');
        }
        this._disciplePayload.villager = v;
        this._disciplePayload.role = 'build';
        eventBus.emit('villager:discipleAssigned', this._disciplePayload);
        return;
      }
    }

    // 1b. Check nearby farm plot -> Farmer Disciple
    const farm = this.world.findFarmAt ? this.world.findFarmAt(v.x, v.y, DISCIPLE_RADIUS) : null;
    if (farm) {
      v.discipleRole = 'farm';
      v.discipleTimer = DISCIPLE_DURATION;
      v.state = VILLAGER_STATE.FARM;
      v.targetId = farm.id;
      v.targetX = farm.x + (Math.random() - 0.5) * 24;
      v.targetY = farm.y + (Math.random() - 0.5) * 14;
      v.actionTimer = 0;
      v.thinkTimer = 2.0;
      v.faith = Math.min(100, v.faith + 6);
      this.world.spawnSpark(v.x, v.y - 34, '#f4c542');
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText('Nông dân!', v.x, v.y - 44, '#ffd54f');
      }
      this._disciplePayload.villager = v;
      this._disciplePayload.role = 'farm';
      eventBus.emit('villager:discipleAssigned', this._disciplePayload);
      return;
    }

    // 2. Check nearby built Shrine or Altar -> Worshipper Disciple (initiates Worship Circle Dance!)
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.built && (b.type === 'shrine' || b.type === 'altar') && Math.hypot(v.x - b.x, v.y - b.y) <= DISCIPLE_RADIUS + 16) {
        const ringAng = (v.idNum || 1) * GOLDEN_ANGLE;
        v.discipleRole = 'worship';
        v.discipleTimer = DISCIPLE_DURATION;
        v.state = VILLAGER_STATE.PRAY;
        v.targetId = b.id;
        v.targetX = b.x + Math.cos(ringAng) * 48;
        v.targetY = b.y + 20 + Math.sin(ringAng) * 24;
        v.actionTimer = 0;
        v.thinkTimer = 3.0;
        v.faith = Math.min(100, v.faith + 10);
        v.emotion = Math.min(100, (v.emotion || 0) + 14);
        this.world.spawnSpark(v.x, v.y - 34, '#80f5ff');
        if (this.world.spawnFloatingText) {
          this.world.spawnFloatingText('Cúng tế!', v.x, v.y - 44, '#80f5ff');
        }
        // Gently invite 1 nearby idle/calm villager to join the Worship Circle
        const villagers = gameState.village.villagers;
        for (let j = 0; j < villagers.length; j++) {
          const ov = villagers[j];
          if (ov.id === v.id || ov.grabbed || ov.state === VILLAGER_STATE.FLEE || ov.discipleTimer > 0) continue;
          if (Math.hypot(ov.x - b.x, ov.y - b.y) <= 190 && ov.hunger < 62 && ov.energy > 34) {
            const ang2 = (ov.idNum || 2) * GOLDEN_ANGLE;
            this._enterState(ov, VILLAGER_STATE.PRAY);
            ov.targetId = b.id;
            ov.targetX = b.x + Math.cos(ang2) * 50;
            ov.targetY = b.y + 20 + Math.sin(ang2) * 24;
            ov.thinkTimer = 5.0;
            break;
          }
        }
        this._disciplePayload.villager = v;
        this._disciplePayload.role = 'worship';
        eventBus.emit('villager:discipleAssigned', this._disciplePayload);
        return;
      }
    }

    // 3. Check nearby built House -> Breeder Disciple (accelerates family growth!)
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.built && b.type === 'house' && Math.hypot(v.x - b.x, v.y - b.y) <= DISCIPLE_RADIUS + 10) {
        v.discipleRole = 'breeder';
        v.discipleTimer = DISCIPLE_DURATION;
        v.state = VILLAGER_STATE.SOCIAL;
        v.socialCooldown = 0;
        v.targetId = b.id;
        v.targetX = b.x + (v.x < b.x ? -22 : 22);
        v.targetY = b.y + 20;
        v.actionTimer = 0;
        v.thinkTimer = 2.5;
        v.faith = Math.min(100, v.faith + 8);
        v.emotion = Math.min(100, (v.emotion || 0) + 16);
        if (this.world.spawnHeart) {
          this.world.spawnHeart(v.x, v.y - 36);
        }
        if (this.world.spawnFloatingText) {
          this.world.spawnFloatingText('Sinh sản!', v.x, v.y - 44, '#ff80ab');
        }
        this._disciplePayload.villager = v;
        this._disciplePayload.role = 'breeder';
        eventBus.emit('villager:discipleAssigned', this._disciplePayload);
        return;
      }
    }

    // 4. Check nearby wood or stone resource
    const resources = gameState.world.resources;
    let nearestRes = null;
    let nearestDist = DISCIPLE_RADIUS;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.grabbed || r.inWater || r.stage === 'stump') continue;
      if (r.kind !== 'wood' && r.kind !== 'stone') continue;
      const d = Math.hypot(v.x - r.x, v.y - r.y);
      if (d < nearestDist) {
        nearestDist = d;
        nearestRes = r;
      }
    }

    if (nearestRes) {
      const role = nearestRes.kind === 'stone' ? 'stone' : 'wood';
      v.discipleRole = role;
      v.discipleTimer = DISCIPLE_DURATION;
      v.state = role === 'stone' ? VILLAGER_STATE.GATHER_STONE : VILLAGER_STATE.GATHER_WOOD;
      v.targetId = nearestRes.id;
      v.targetX = nearestRes.x;
      v.targetY = nearestRes.y + 12;
      v.actionTimer = 0;
      v.thinkTimer = 2.0;
      v.faith = Math.min(100, v.faith + 6);
      this.world.spawnSpark(v.x, v.y - 34, '#aefaff');
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText(
          role === 'stone' ? 'Thợ mỏ!' : 'Tiều phu!',
          v.x,
          v.y - 44,
          '#aefaff'
        );
      }
      this._disciplePayload.villager = v;
      this._disciplePayload.role = role;
      eventBus.emit('villager:discipleAssigned', this._disciplePayload);
      return;
    }
  }

  /**
   * Utility AI scoring: picks the highest-priority action without allocating arrays/objects.
   * Balances labor dynamically across the village, respects Day/Night & Storm weather,
   * and weaves in brief Social chats when villagers are fed and rested.
   */
  _evaluateUtility(v, isStorm = false, nightF = 0) {
    // Keep sleeping until rested enough (unless dawn wake-up in update() cleared SLEEP)
    if (v.state === VILLAGER_STATE.SLEEP && v.energy < 82 && v.hunger < 88 && !isStorm) {
      return;
    }
    // Let an ongoing short social chat finish naturally unless storm or urgent hunger/fatigue hits
    if (v.state === VILLAGER_STATE.SOCIAL && !isStorm && v.hunger < 74 && v.energy > 22) {
      return;
    }

    const idNum = v.idNum || 1;
    const pop = Math.max(1, gameState.village.villagers.length);
    const rc = this._roleCounts;
    const isNightWatch = idNum % 4 === 0; // ~25% keep light duties at night so village stays alive

    // 0. Storm Shelter score (high priority during offshore Storms)
    let shelterScore = 0;
    if (isStorm) {
      shelterScore = 92;
    }

    // 1. Eat score (urgent when hunger rises)
    let eatScore = 0;
    if (v.hunger >= 52) {
      eatScore = 45 + (v.hunger - 52) * 1.25;
    }

    // 2. Sleep score (urgent when energy drops, boosted smoothly at night for non-night-watch)
    let sleepScore = 0;
    if (v.energy <= 32) {
      sleepScore = 42 + (32 - v.energy) * 1.75;
    }
    if (nightF >= 0.45 && !isNightWatch && v.discipleTimer <= 0 && v.energy < 80) {
      sleepScore = Math.max(sleepScore, 34 + nightF * 34 + (80 - v.energy) * 0.35);
    }

    // 3. Farm / Build / GatherWood / GatherStone scores
    const unfinished = this.world.findUnfinishedBuilding();
    const farms = gameState.world.farms;
    const hasFarms = farms && farms.length > 0;
    let hasRipeFarm = false;
    if (hasFarms) {
      for (let i = 0; i < farms.length; i++) {
        if (farms[i].growth >= 1) {
          hasRipeFarm = true;
          break;
        }
      }
    }

    const seasonName = gameState.season ? gameState.season.name : 'spring';
    let farmScore = 0;
    let buildScore = 0;
    let woodScore = 0;
    let stoneScore = 0;

    if (hasFarms && seasonName !== 'winter') {
      const food = gameState.village.food;
      if (food < 30) farmScore = 76;
      else if (food < 60) farmScore = 62;
      else if (hasRipeFarm && food < 110) farmScore = 58;
      else if (food < 95) farmScore = 44;
      else farmScore = 24;
    } else if (hasFarms && seasonName === 'winter' && hasRipeFarm) {
      // Allow harvesting any already-ripe crop in Winter
      farmScore = 64;
    }

    if (unfinished) {
      if (gameState.village.wood >= 8) {
        buildScore = 64;
        woodScore = 42;
      } else {
        woodScore = 68;
        buildScore = 32;
      }
      stoneScore = gameState.village.stone < 12 ? 48 : 26;
    } else {
      woodScore = gameState.village.wood < 35 ? 54 : 32;
      stoneScore = gameState.village.stone < 20 ? 44 : 24;
    }

    // Dynamic Job Crowding Penalty (prevents the whole village piling into one chore)
    const ownFarm = v.state === VILLAGER_STATE.FARM ? 1 : 0;
    const ownWood = v.state === VILLAGER_STATE.GATHER_WOOD ? 1 : 0;
    const ownStone = v.state === VILLAGER_STATE.GATHER_STONE ? 1 : 0;
    const ownBuild = v.state === VILLAGER_STATE.BUILD ? 1 : 0;
    const ownPray = v.state === VILLAGER_STATE.PRAY ? 1 : 0;
    const ownSocial = v.state === VILLAGER_STATE.SOCIAL ? 1 : 0;

    const farmCap = Math.max(2, Math.min(hasFarms ? farms.length * 2 : 2, Math.ceil(pop * 0.35)));
    const woodCap = Math.max(2, Math.ceil(pop * 0.28));
    const stoneCap = Math.max(1, Math.ceil(pop * 0.22));
    const buildCap = Math.max(2, Math.ceil(pop * 0.3));
    const prayCap = Math.max(2, Math.ceil(pop * 0.28));

    if (rc.farm - ownFarm >= farmCap) farmScore -= (rc.farm - ownFarm - farmCap + 1) * 14;
    if (rc.wood - ownWood >= woodCap) woodScore -= (rc.wood - ownWood - woodCap + 1) * 13;
    if (rc.stone - ownStone >= stoneCap) stoneScore -= (rc.stone - ownStone - stoneCap + 1) * 13;
    if (rc.build - ownBuild >= buildCap) buildScore -= (rc.build - ownBuild - buildCap + 1) * 12;

    // Slow heavy outdoor labor slightly at night (non-Disciples prefer rest/hearth/social)
    if (nightF >= 0.45 && !isNightWatch && v.discipleTimer <= 0) {
      const nightPenalty = nightF * 18;
      farmScore -= nightPenalty;
      woodScore -= nightPenalty;
      stoneScore -= nightPenalty;
      buildScore -= nightPenalty * 0.7;
    }

    // Disciple role boost when guided by God Hand
    if (v.discipleTimer > 0) {
      if (v.discipleRole === 'farm' && hasFarms) farmScore += 42;
      else if (v.discipleRole === 'wood') woodScore += 42;
      else if (v.discipleRole === 'stone') stoneScore += 42;
      else if (v.discipleRole === 'build' && unfinished) buildScore += 44;
    }

    // Emotional Memory inclinations (Devout villagers love praying; Terrified villagers labor obediently)
    const emoVal = v.emotion || 0;
    if (emoVal <= -45) {
      buildScore += 12;
      woodScore += 10;
    }

    // Subtle per-villager role diversity so the village splits labor naturally
    if (idNum % 3 === 0) farmScore += 8;
    else if (idNum % 3 === 1) woodScore += 6;
    else stoneScore += 4;

    // 4. Pray score (restrained + crowding-aware so villagers don't clump at the Shrine)
    let prayScore = 0;
    if (v.hunger < 58 && v.energy > 32) {
      prayScore = 24 + v.faith * 0.22;
      if (emoVal >= 45) prayScore += 10;
      if (v.discipleTimer > 0 && v.discipleRole === 'worship') {
        prayScore += 52;
      }
      if (gameState.village.food >= 70 && gameState.village.wood >= 30 && !unfinished) {
        prayScore += 18;
      }
      if (rc.pray - ownPray >= prayCap && !(v.discipleTimer > 0 && v.discipleRole === 'worship')) {
        prayScore -= (rc.pray - ownPray - prayCap + 1) * 11;
      }
    }

    // 5. Social score (brief village chats near Market / Plaza / Campfire, or Breeder Disciple pairing)
    let socialScore = 0;
    if (!isStorm && v.hunger < 54 && v.energy > 36) {
      if (v.discipleTimer > 0 && v.discipleRole === 'breeder') {
        socialScore = 70;
      } else if (v.socialCooldown <= 0 && v.discipleTimer <= 0 && v.hunger < 50 && v.energy > 42 && rc.social - ownSocial < 4) {
        socialScore = 36 + (nightF >= 0.35 ? nightF * 20 : 0);
        const market = this.world.findBuildingByType('market');
        if (market && market.built) socialScore += 8;
        if (gameState.village.food >= 60 && !unfinished) socialScore += 10;
      }
    }

    // Seasonal Utility tuning (no mass death when granary is empty)
    if (seasonName === 'spring' && hasFarms) {
      farmScore += 10;
    } else if (seasonName === 'autumn') {
      if (hasFarms) farmScore += 14;
      woodScore += 12;
      prayScore += 8;
    }
    if (gameState.village.food <= 0 && v.hunger >= 60) {
      if (hasFarms && seasonName !== 'winter') {
        // Go farm immediately when food hits 0 (only pray if winter stops growth)
        farmScore += 32;
        prayScore += 12;
      } else {
        prayScore += 35;
      }
      eatScore = 0;
    }

    // Pick winner
    let bestState = VILLAGER_STATE.PRAY;
    let bestScore = prayScore;

    if (eatScore > bestScore) {
      bestScore = eatScore;
      bestState = VILLAGER_STATE.EAT;
    }
    if (sleepScore > bestScore) {
      bestScore = sleepScore;
      bestState = VILLAGER_STATE.SLEEP;
    }
    if (shelterScore > bestScore) {
      bestScore = shelterScore;
      bestState = VILLAGER_STATE.SHELTER;
    }
    if (socialScore > bestScore) {
      bestScore = socialScore;
      bestState = VILLAGER_STATE.SOCIAL;
    }
    if (farmScore > bestScore && hasFarms) {
      bestScore = farmScore;
      bestState = VILLAGER_STATE.FARM;
    }
    if (buildScore > bestScore && unfinished) {
      bestScore = buildScore;
      bestState = VILLAGER_STATE.BUILD;
    }
    if (woodScore > bestScore) {
      bestScore = woodScore;
      bestState = VILLAGER_STATE.GATHER_WOOD;
    }
    if (stoneScore > bestScore) {
      bestScore = stoneScore;
      bestState = VILLAGER_STATE.GATHER_STONE;
    }

    if (v.state !== bestState || !v.targetId) {
      this._enterState(v, bestState);
    }
  }

  _findBalancedResource(v, kind) {
    const resources = gameState.world.resources;
    const villagers = gameState.village.villagers;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.grabbed || r.inWater || r.burning || r.stage === 'stump') continue;
      if (r.kind !== kind) continue;

      let assigned = 0;
      for (let j = 0; j < villagers.length; j++) {
        const ov = villagers[j];
        if (ov.id !== v.id && ov.targetId === r.id) {
          assigned++;
        }
      }

      const d = Math.hypot(r.x - v.x, r.y - v.y);
      // Penalize crowded resources so villagers spread naturally across the island
      const score = d + assigned * 170;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  _findSocialPartner(v) {
    const villagers = gameState.village.villagers;
    let best = null;
    let bestDist = 260;
    for (let i = 0; i < villagers.length; i++) {
      const ov = villagers[i];
      if (ov.id === v.id || ov.grabbed || ov.inWater) continue;
      if (
        ov.state !== VILLAGER_STATE.SOCIAL &&
        ov.state !== VILLAGER_STATE.PRAY &&
        ov.state !== VILLAGER_STATE.IDLE
      ) {
        continue;
      }
      const d = Math.hypot(ov.x - v.x, ov.y - v.y);
      if (d < bestDist) {
        bestDist = d;
        best = ov;
      }
    }
    return best;
  }

  _adjustRoleCount(state, delta) {
    const rc = this._roleCounts;
    if (state === VILLAGER_STATE.FARM) rc.farm = Math.max(0, rc.farm + delta);
    else if (state === VILLAGER_STATE.GATHER_WOOD) rc.wood = Math.max(0, rc.wood + delta);
    else if (state === VILLAGER_STATE.GATHER_STONE) rc.stone = Math.max(0, rc.stone + delta);
    else if (state === VILLAGER_STATE.BUILD) rc.build = Math.max(0, rc.build + delta);
    else if (state === VILLAGER_STATE.PRAY) rc.pray = Math.max(0, rc.pray + delta);
    else if (state === VILLAGER_STATE.SOCIAL) rc.social = Math.max(0, rc.social + delta);
  }

  _enterState(v, nextState) {
    if (v.state !== nextState) {
      this._adjustRoleCount(v.state, -1);
      this._adjustRoleCount(nextState, 1);
    }
    v.state = nextState;
    v.actionTimer = 0;
    v.socialPartnerId = null;

    const idNum = v.idNum || 1;
    const slotAngle = idNum * GOLDEN_ANGLE;

    if (nextState === VILLAGER_STATE.EAT) {
      const granary = this.world.findBuildingByType('granary');
      if (granary) {
        v.targetId = granary.id;
        v.targetX = granary.x + Math.cos(slotAngle) * 34;
        v.targetY = granary.y + 18 + Math.sin(slotAngle) * 14;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.SLEEP || nextState === VILLAGER_STATE.SHELTER) {
      // Prefer active campfire on cold nights when sleeping, else distributed houses
      if (nextState === VILLAGER_STATE.SLEEP) {
        const zones = gameState.miracle.zones;
        for (let i = 0; i < zones.length; i++) {
          const z = zones[i];
          if (z.active && z.type === 'campfire') {
            v.targetId = 'campfire';
            v.targetX = z.x + Math.cos(slotAngle) * 38;
            v.targetY = z.y + Math.sin(slotAngle) * 22;
            return;
          }
        }
      }
      const shelter = this.world.findShelterBuilding
        ? this.world.findShelterBuilding(v.x, v.y, idNum)
        : this.world.findBuiltHouse();
      if (shelter) {
        v.targetId = shelter.id;
        v.targetX = shelter.x + Math.cos(slotAngle) * 36;
        v.targetY = shelter.y + 16 + Math.sin(slotAngle) * 14;
      } else {
        v.targetId = 'rest';
        v.targetX = v.x;
        v.targetY = v.y;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.SOCIAL) {
      const partner = this._findSocialPartner(v);
      if (partner) {
        v.socialPartnerId = partner.id;
        v.targetId = partner.id;
        v.targetX = partner.x + (v.x < partner.x ? -24 : 24);
        v.targetY = partner.y + (idNum % 2 === 0 ? -4 : 6);
        return;
      }
      // Gather at Market or central Shrine stone plaza for social chat
      const market = this.world.findBuildingByType('market');
      const hub = market && market.built ? market : this.world.findBuildingByType('shrine');
      if (hub) {
        v.targetId = hub.id;
        v.targetX = hub.x + Math.cos(slotAngle) * 48;
        v.targetY = hub.y + 18 + Math.sin(slotAngle) * 24;
      } else {
        v.targetId = 'plaza';
        v.targetX = gameState.world.island.cx + Math.cos(slotAngle) * 42;
        v.targetY = gameState.world.island.cy + Math.sin(slotAngle) * 26;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.FARM) {
      const farm = this.world.findBestFarm ? this.world.findBestFarm(v) : null;
      if (farm) {
        v.targetId = farm.id;
        // Spread farmers neatly across the wide terraced farm bed
        const spreadX = Math.max(18, farm.w * 0.34);
        const spreadY = Math.max(10, farm.h * 0.28);
        v.targetX = farm.x + Math.cos(slotAngle) * spreadX;
        v.targetY = farm.y + Math.sin(slotAngle) * spreadY;
      } else {
        this._adjustRoleCount(VILLAGER_STATE.FARM, -1);
        this._adjustRoleCount(VILLAGER_STATE.PRAY, 1);
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.BUILD) {
      const site = this.world.findUnfinishedBuilding();
      if (site) {
        v.targetId = site.id;
        v.targetX = site.x + Math.cos(slotAngle) * 34;
        v.targetY = site.y + 14 + Math.sin(slotAngle) * 14;
      } else {
        this._adjustRoleCount(VILLAGER_STATE.BUILD, -1);
        this._adjustRoleCount(VILLAGER_STATE.PRAY, 1);
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.GATHER_WOOD) {
      const tree = this._findBalancedResource(v, 'wood');
      if (tree) {
        v.targetId = tree.id;
        v.targetX = tree.x + (v.x < tree.x ? -22 : 22);
        v.targetY = tree.y + 8;
      } else {
        this._adjustRoleCount(VILLAGER_STATE.GATHER_WOOD, -1);
        this._adjustRoleCount(VILLAGER_STATE.PRAY, 1);
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.GATHER_STONE) {
      const mine = this.world.findBuildingByType('mine_tunnel');
      if (mine && mine.built) {
        v.targetId = mine.id;
        v.targetX = mine.x + Math.cos(slotAngle) * 32;
        v.targetY = mine.y + 14 + Math.sin(slotAngle) * 12;
        return;
      }
      const rock = this._findBalancedResource(v, 'stone');
      if (rock) {
        v.targetId = rock.id;
        v.targetX = rock.x + (v.x < rock.x ? -22 : 22);
        v.targetY = rock.y + 8;
      } else {
        this._adjustRoleCount(VILLAGER_STATE.GATHER_STONE, -1);
        this._adjustRoleCount(VILLAGER_STATE.PRAY, 1);
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    // Default: Pray/gather at Wonder, Market (social faith), or Shrine
    const wonder = this.world.findBuildingByType('wonder');
    const market = this.world.findBuildingByType('market');
    const shrine = this.world.findBuildingByType('shrine');
    let altarTarget = shrine;
    if (wonder && wonder.built && idNum % 3 === 0) {
      altarTarget = wonder;
    } else if (market && market.built && idNum % 3 === 1 && v.faith > 35) {
      altarTarget = market;
    }
    if (altarTarget) {
      v.targetId = altarTarget.id;
      v.targetX = altarTarget.x + Math.cos(slotAngle) * 50;
      v.targetY = altarTarget.y + 18 + Math.sin(slotAngle) * 24;
    }
  }

  _isResourceTargetValid(id) {
    if (!id) return false;
    // Allow built mine_tunnel building targets
    if (id.startsWith('bld_')) return true;
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.id === id) {
        return !r.grabbed && !r.inWater && !r.burning;
      }
    }
    return false;
  }

  /**
   * Moves villager smoothly toward (tx, ty), automatically routing across the wooden bridge
   * if the straight path crosses the western lake/stream on island_map.webp (zero GC).
   */
  _moveTowardTarget(v, tx, ty, speed, dt) {
    const pt = this.world.resolveWalkTarget
      ? this.world.resolveWalkTarget(v.x, v.y, tx, ty, this._steerPt)
      : ((this._steerPt.x = tx), (this._steerPt.y = ty), this._steerPt);

    const dx = pt.x - v.x;
    const dy = pt.y - v.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0.5) return;

    const nx = dx / dist;
    const ny = dy / dist;
    const nextX = v.x + nx * speed * dt;
    const nextY = v.y + ny * speed * dt;

    const inWestWater = this.world.isPointInWesternWater && this.world.isPointInWesternWater(nextX, nextY);
    if (this.world.isPointOnIsland(nextX, nextY) && !inWestWater) {
      v.x = nextX;
      v.y = nextY;
      // Gently wear grass into Desire Paths when using procedural fallback map
      if (this.world.stampPath && Math.random() < dt * 2.2) {
        this.world.stampPath(v.x, v.y);
      }
    } else if (inWestWater) {
      // Slide along the dry bank toward the wooden bridge at (415, 520) without stepping in water
      const step = speed * dt;
      const bdx = 415 - v.x;
      const bdy = 520 - v.y;
      const blen = Math.hypot(bdx, bdy) || 1;
      const bx = v.x + (bdx / blen) * step;
      const by = v.y + (bdy / blen) * step;
      if (this.world.isPointOnIsland(bx, by) && !this.world.isPointInWesternWater(bx, by)) {
        v.x = bx;
        v.y = by;
      } else {
        // Try both perpendicular tangents and pick the dry one closer to the bridge
        const t1x = v.x - ny * step;
        const t1y = v.y + nx * step;
        const t2x = v.x + ny * step;
        const t2y = v.y - nx * step;
        const ok1 = this.world.isPointOnIsland(t1x, t1y) && !this.world.isPointInWesternWater(t1x, t1y);
        const ok2 = this.world.isPointOnIsland(t2x, t2y) && !this.world.isPointInWesternWater(t2x, t2y);
        if (ok1 && (!ok2 || Math.hypot(t1x - 415, t1y - 520) <= Math.hypot(t2x - 415, t2y - 520))) {
          v.x = t1x;
          v.y = t1y;
        } else if (ok2) {
          v.x = t2x;
          v.y = t2y;
        }
      }
    } else {
      // Gentle nudge inward if target is near ocean shore
      const { cx, cy } = gameState.world.island;
      const ix = cx - v.x;
      const iy = cy - v.y;
      const ilen = Math.hypot(ix, iy) || 1;
      v.x += (ix / ilen) * speed * dt;
      v.y += (iy / ilen) * speed * dt;
    }

    if (Math.abs(nx) > 0.1) {
      v.facing = nx >= 0 ? 1 : -1;
    }
  }

  _executeState(v, dt, isStorm = false) {
    // Re-target immediately if a tree/stone was grabbed, burned, or moved into water
    if (
      (v.state === VILLAGER_STATE.GATHER_WOOD || v.state === VILLAGER_STATE.GATHER_STONE) &&
      !this._isResourceTargetValid(v.targetId)
    ) {
      this._enterState(v, v.state);
      return;
    }

    const dx = v.targetX - v.x;
    const dy = v.targetY - v.y;
    const dist = Math.hypot(dx, dy);

    if (dist > ARRIVE_DIST) {
      // Walk toward target (jog during Storm; 15% slower in Winter far from warmth)
      const isCold =
        gameState.season &&
        gameState.season.name === 'winter' &&
        !this._isNearWarmth(v.x, v.y);
      const speed =
        v.state === VILLAGER_STATE.SHELTER
          ? WALK_SPEED * 1.28
          : isCold
            ? WALK_SPEED * 0.85
            : WALK_SPEED;
      this._moveTowardTarget(v, v.targetX, v.targetY, speed, dt);
      v.walkPhase += dt * (v.state === VILLAGER_STATE.SHELTER ? 12.2 : isCold ? 7.8 : 9.5);
      return;
    }

    // Arrived at target — perform action!
    // Storm Shelter calm-down (Good Wolf comfort boosts faith)
    if (v.state === VILLAGER_STATE.SHELTER) {
      const wolf = gameState.creature;
      if (wolf && gameState.belief.alignment >= 15 && Math.hypot(v.x - wolf.x, v.y - wolf.y) <= 130) {
        v.faith = Math.min(100, v.faith + dt * 3.0);
        if (v.actionTimer >= 3.2) {
          v.actionTimer = 0;
          v.celebrateTimer = 0.9;
          this.world.spawnSpark(v.x, v.y - 34, '#ffe885');
          this._needPayload.villager = v;
          this._needPayload.amount = 3;
          eventBus.emit('villager:needMet', this._needPayload);
        }
      }
      v.actionTimer += dt;
      if (!isStorm) {
        v.state = VILLAGER_STATE.IDLE;
      }
      return;
    }

    // Social chatting near Market / Plaza / Partner
    if (v.state === VILLAGER_STATE.SOCIAL) {
      if (v.socialPartnerId) {
        const villagers = gameState.village.villagers;
        for (let k = 0; k < villagers.length; k++) {
          if (villagers[k].id === v.socialPartnerId) {
            v.facing = villagers[k].x >= v.x ? 1 : -1;
            break;
          }
        }
      }
      v.walkPhase += dt * 4.2;
      v.actionTimer += dt;
      if (v.actionTimer >= 4.0) {
        v.actionTimer = 0;
        v.socialCooldown = 26 + ((v.idNum || 1) % 5) * 3;
        v.socialPartnerId = null;
        v.faith = Math.min(100, v.faith + 6);
        this.world.spawnSpark(v.x, v.y - 34, '#ffd1dc');
        this._needPayload.villager = v;
        this._needPayload.amount = 2;
        eventBus.emit('villager:needMet', this._needPayload);
        v.state = VILLAGER_STATE.IDLE;
      }
      return;
    }

    // Evil Wolf nearby makes villagers work 25% faster out of fear; School boosts 18%
    const wolf = gameState.creature;
    const intimidated =
      wolf &&
      gameState.belief.alignment <= -25 &&
      Math.hypot(v.x - wolf.x, v.y - wolf.y) <= 150;
    const school = this.world.findBuildingByType('school');
    const schoolBoost = school && school.built ? 1.18 : 1.0;
    v.actionTimer += dt * schoolBoost * (intimidated ? 1.25 : 1.0);

    if (v.state === VILLAGER_STATE.EAT) {
      if (v.actionTimer >= 1.6) {
        v.actionTimer = 0;
        const consumeMult = gameState.season ? gameState.season.foodConsumeMult : 1.0;
        const eatRes = resolveEatAction({
          villageFood: gameState.village.food,
          hunger: v.hunger,
          energy: v.energy,
          foodConsumeMult: consumeMult,
        });
        gameState.village.food = eatRes.nextFood;
        v.hunger = eatRes.nextHunger;
        v.energy = eatRes.nextEnergy;

        if (eatRes.ate) {
          v.faith = Math.min(100, v.faith + eatRes.faithGain);
          this.world.spawnSpark(v.x, v.y - 32, '#ffd54f');
          this._needPayload.villager = v;
          this._needPayload.amount = eatRes.partial ? 2 : 4;
          eventBus.emit('villager:needMet', this._needPayload);
        } else {
          // Empty granary: never kill villagers — they pray urgently for Food
          this._enterState(v, VILLAGER_STATE.PRAY);
          v.thinkTimer = 2.6;
          return;
        }
        v.state = VILLAGER_STATE.IDLE;
      }
      return;
    }

    if (v.state === VILLAGER_STATE.SLEEP) {
      // Warming by a Winter campfire also generates gratitude prayers!
      if (v.targetId === 'campfire' && v.actionTimer >= 3.6) {
        v.actionTimer = 0;
        this.world.spawnSpark(v.x, v.y - 34, '#ffe082');
        this._prayPayload.villager = v;
        this._prayPayload.amount = 2;
        eventBus.emit('villager:pray', this._prayPayload);
      }
      if (v.energy >= 88) {
        this._needPayload.villager = v;
        this._needPayload.amount = 3;
        eventBus.emit('villager:needMet', this._needPayload);
        v.state = VILLAGER_STATE.IDLE;
      }
      return;
    }

    if (v.state === VILLAGER_STATE.FARM) {
      const farm = this.world.findFarmById ? this.world.findFarmById(v.targetId) : null;
      if (!farm) {
        v.state = VILLAGER_STATE.IDLE;
        return;
      }
      v.walkPhase += dt * 10;
      const isFarmer = v.discipleTimer > 0 && v.discipleRole === 'farm';
      if (farm.growth < 1) {
        const s = gameState.season;
        const seasonGrowth = s ? s.growthMult : 1.0;
        const dryFactor = s && s.name === 'summer' && s.moisture < 0.4 ? 0.5 : 1.0;
        const farmerMult = isFarmer ? 1.35 : 1.0;
        if (seasonGrowth > 0) {
          farm.growth = Math.min(1, farm.growth + dt * 0.055 * seasonGrowth * dryFactor * farmerMult);
        }
        if (v.actionTimer >= 2.2) {
          v.actionTimer = 0;
          this.world.spawnDust(farm.x + (Math.random() - 0.5) * 28, farm.y + 4, 3, '#8d6e4c');
          v.scaleX = 1.1;
          v.scaleY = 0.9;
        }
      } else if (v.actionTimer >= (isFarmer ? 1.45 : 1.9)) {
        v.actionTimer = 0;
        const harvestMult = (gameState.season ? gameState.season.harvestMult : 1.0) * (isFarmer ? 1.35 : 1.0);
        const yieldFood = Math.max(4, Math.round(14 * harvestMult));
        gameState.village.food += yieldFood;
        farm.growth = 0.14;
        v.faith = Math.min(100, v.faith + 3);
        this.world.spawnDust(farm.x, farm.y - 4, 6, '#f4c542');
        this.world.spawnSpark(farm.x, farm.y - 18, '#ffe885');
        v.scaleX = 1.14;
        v.scaleY = 0.88;
        this._needPayload.villager = v;
        this._needPayload.amount = 3;
        eventBus.emit('villager:needMet', this._needPayload);
      }
      return;
    }

    if (v.state === VILLAGER_STATE.GATHER_WOOD || v.state === VILLAGER_STATE.GATHER_STONE) {
      // Chopping / mining motion scaled by seasonal harvestMult + 35% Disciple bonus
      v.walkPhase += dt * 11;
      const isDisciple =
        v.discipleTimer > 0 &&
        ((v.state === VILLAGER_STATE.GATHER_WOOD && v.discipleRole === 'wood') ||
          (v.state === VILLAGER_STATE.GATHER_STONE && v.discipleRole === 'stone'));
      if (v.actionTimer >= (isDisciple ? 2.1 : 2.6)) {
        v.actionTimer = 0;
        const harvestMult = (gameState.season ? gameState.season.harvestMult : 1.0) * (isDisciple ? 1.35 : 1.0);
        if (v.state === VILLAGER_STATE.GATHER_WOOD) {
          gameState.village.wood += Math.max(1, Math.round(6 * harvestMult));
          this.world.spawnDust(v.targetX, v.targetY - 6, 4, '#c8a96e');
          if (this.world.chopTree) {
            const resources = gameState.world.resources;
            for (let k = 0; k < resources.length; k++) {
              if (resources[k].id === v.targetId) {
                this.world.chopTree(resources[k]);
                break;
              }
            }
          }
        } else {
          gameState.village.stone += Math.max(1, Math.round(5 * harvestMult));
          this.world.spawnDust(v.targetX, v.targetY - 6, 4, '#90a4ae');
        }
        v.scaleX = 1.12;
        v.scaleY = 0.9;
      }
      return;
    }

    if (v.state === VILLAGER_STATE.BUILD) {
      const site = this.world.findUnfinishedBuilding();
      if (!site) {
        v.state = VILLAGER_STATE.IDLE;
        return;
      }
      v.walkPhase += dt * 10;
      const isBuilder = v.discipleTimer > 0 && v.discipleRole === 'build';
      if (v.actionTimer >= (isBuilder ? 1.45 : 1.8)) {
        v.actionTimer = 0;
        const bonuses = computeLandmarkBonuses(gameState.world.buildings);
        const step = resolveBuildTick({
          villageWood: gameState.village.wood,
          progress: site.progress,
          maxProgress: site.maxProgress,
          isBuilder,
          schoolBonus: bonuses.buildBonus,
        });
        if (step.needsWood) {
          // Out of wood: go gather wood cleanly instead of building for free
          this._enterState(v, VILLAGER_STATE.GATHER_WOOD);
          return;
        }
        if (step.worked) {
          gameState.village.wood = step.nextWood;
          site.progress = step.nextProgress;
          this.world.spawnDust(site.x, site.y - 8, 4, '#ebd79e');

          if (step.completed && !site.built) {
            site.built = true;
            v.faith = Math.min(100, v.faith + 15);
            this.world.spawnSpark(site.x, site.y - 36, '#ffe885');
            this.world.spawnDust(site.x, site.y, 10, '#fff3c4');
            if (this.world.spawnFloatingText) {
              this.world.spawnFloatingText('Hoàn thành!', site.x, site.y - site.renderH - 6, '#ffe885');
            }
            this._buildCompletePayload.building = site;
            eventBus.emit('village:buildingCompleted', this._buildCompletePayload);
            v.state = VILLAGER_STATE.IDLE;
          }
        }
      }
      return;
    }

    if (v.state === VILLAGER_STATE.PRAY) {
      if (v.actionTimer >= 4.2) {
        v.actionTimer = 0;
        const wonderBonus = v.targetId && v.targetId.startsWith('bld_wonder') ? 1 : 0;
        const worshipDiscipleMult = v.discipleTimer > 0 && v.discipleRole === 'worship' ? 1.35 : 1.0;
        const danceInfo = v.inWorshipCircle
          ? computeWorshipDanceBonus(this._worshipCircleCount)
          : { active: false, multiplier: 1.0 };
        const baseGain = 1 + wonderBonus + Math.round((v.faith / 100) * 2);
        const beliefGain = Math.max(1, Math.round(baseGain * worshipDiscipleMult * danceInfo.multiplier));
        const sparkCol =
          (v.emotion || 0) <= -45
            ? '#ff8a80'
            : danceInfo.active
              ? '#ffe885'
              : wonderBonus
                ? '#ffe885'
                : '#80f5ff';
        this.world.spawnSpark(v.x, v.y - 34, sparkCol);
        this._prayPayload.villager = v;
        this._prayPayload.amount = beliefGain;
        eventBus.emit('villager:pray', this._prayPayload);
      }
    }
  }

  _executeFlee(v, dt) {
    const dx = v.targetX - v.x;
    const dy = v.targetY - v.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 8) {
      this._moveTowardTarget(v, v.targetX, v.targetY, FLEE_SPEED, dt);
      v.walkPhase += dt * 15;
    }
  }

  _updateNeedIcon(v, isStorm = false) {
    const s = gameState.season;
    if (v.state === VILLAGER_STATE.FLEE) {
      v.needIcon = 'scared';
    } else if (v.state === VILLAGER_STATE.SHELTER && isStorm) {
      v.needIcon = 'shelter';
    } else if (v.discipleTimer > 0 && v.discipleRole === 'breeder') {
      v.needIcon = 'breeder';
    } else if (v.state === VILLAGER_STATE.PRAY && v.inWorshipCircle) {
      v.needIcon = 'worship_dance';
    } else if (v.state === VILLAGER_STATE.SOCIAL) {
      v.needIcon = 'social';
    } else if (v.hunger >= 60) {
      v.needIcon = 'food';
    } else if (s && s.name === 'summer' && s.moisture < 0.4 && v.energy < 65) {
      v.needIcon = 'water';
    } else if (s && s.name === 'winter' && !this._isNearWarmth(v.x, v.y)) {
      v.needIcon = 'cold';
    } else if (v.energy <= 28 || v.state === VILLAGER_STATE.SLEEP) {
      v.needIcon = 'sleep';
    } else if (v.state === VILLAGER_STATE.FARM) {
      v.needIcon = 'farm';
    } else if (
      v.state === VILLAGER_STATE.GATHER_WOOD ||
      v.state === VILLAGER_STATE.BUILD ||
      (this.world.findUnfinishedBuilding() && gameState.village.wood < 10)
    ) {
      v.needIcon = 'wood';
    } else if (v.state === VILLAGER_STATE.GATHER_STONE) {
      v.needIcon = 'stone';
    } else if (v.state === VILLAGER_STATE.PRAY) {
      v.needIcon = 'pray';
    } else {
      v.needIcon = null;
    }
  }

  _resolveVillagerSeparation() {
    const villagers = gameState.village.villagers;
    const minSep = 24;
    for (let i = 0; i < villagers.length; i++) {
      const a = villagers[i];
      if (a.grabbed || a.z > 8) continue;
      for (let j = i + 1; j < villagers.length; j++) {
        const b = villagers[j];
        if (b.grabbed || b.z > 8) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < minSep) {
          let nx;
          let ny;
          if (dist <= 0.01) {
            const ang = (i + j * 1.7) * GOLDEN_ANGLE;
            nx = Math.cos(ang);
            ny = Math.sin(ang);
            dist = 0;
          } else {
            nx = dx / dist;
            ny = dy / dist;
          }
          const push = Math.min(4.5, (minSep - dist) * 0.42);
          const ax = a.x - nx * push;
          const ay = a.y - ny * push;
          const bx = b.x + nx * push;
          const by = b.y + ny * push;
          if (this.world.isPointOnIsland(ax, ay) && !this.world.isPointInWesternWater(ax, ay)) {
            a.x = ax;
            a.y = ay;
          }
          if (this.world.isPointOnIsland(bx, by) && !this.world.isPointInWesternWater(bx, by)) {
            b.x = bx;
            b.y = by;
          }
        }
      }
    }
  }

  _clampToWorld(v) {
    const pad = 24;
    if (v.x < pad) v.x = pad;
    else if (v.x > WORLD_WIDTH - pad) v.x = WORLD_WIDTH - pad;
    if (v.y < pad + 16) v.y = pad + 16;
    else if (v.y > WORLD_HEIGHT - pad) v.y = WORLD_HEIGHT - pad;
  }

  /**
   * Renders a single villager (called by WorldSystem during unified Y-depth sorting).
   */
  renderVillager(ctx, v) {
    const isHovered =
      gameState.godHand.hoveredType === 'villager' &&
      gameState.godHand.hoveredId === v.id &&
      !v.grabbed;

    const heightScale = Math.max(0.45, 1 - v.z / 260);
    const shadowAlpha = Math.max(0.14, 0.34 * heightScale);
    const waterBob = v.inWater ? Math.sin(gameState.time * 5 + v.bobPhase) * 2.5 : 0;
    const walkBob =
      !v.grabbed && v.z === 0 && v.state !== VILLAGER_STATE.SLEEP && v.state !== VILLAGER_STATE.PRAY
        ? Math.abs(Math.sin(v.walkPhase)) * 2.5
        : 0;
    const prayBob =
      v.state === VILLAGER_STATE.PRAY && v.z === 0
        ? v.inWorshipCircle
          ? -Math.abs(Math.sin(gameState.time * 6.5 + (v.idNum || 0) * 0.4)) * 4.5
          : Math.sin(gameState.time * 4 + v.bobPhase) * 1.5
        : 0;
    const celebrateBob =
      v.celebrateTimer > 0 && v.z === 0
        ? Math.abs(Math.sin(gameState.time * 13 + v.bobPhase)) * 5.5
        : 0;

    // Ground shadow shifted subtly by sun angle
    const sunDx = this.world.getSunShadowOffsetX ? this.world.getSunShadowOffsetX() * heightScale * 0.55 : 0;
    ctx.save();
    ctx.fillStyle = `rgba(12, 28, 18, ${shadowAlpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(v.x + sunDx, v.y + 1, 10 * heightScale, 4.5 * heightScale, 0, 0, Math.PI * 2);
    ctx.fill();

    // Worship Circle Dance glowing resonance thread from dancer to Shrine/Altar spire
    if (v.inWorshipCircle && !v.grabbed && v.z === 0 && this._worshipCircleCount >= 2) {
      const pulse = 0.28 + Math.sin(gameState.time * 6.5 + (v.idNum || 0)) * 0.18;
      const isEvil = (gameState.belief.alignment || 0) <= -25;
      ctx.strokeStyle = isEvil
        ? `rgba(255, 110, 128, ${pulse.toFixed(2)})`
        : `rgba(255, 232, 130, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(v.x, v.y - 18);
      ctx.quadraticCurveTo(
        (v.x + this._worshipHubX) * 0.5,
        Math.min(v.y, this._worshipHubY) - 42,
        this._worshipHubX,
        this._worshipHubY - 36
      );
      ctx.stroke();
    }

    // Hover highlight ring or Role-tinted Disciple aura ring at feet
    if (isHovered) {
      ctx.strokeStyle = 'rgba(255, 244, 179, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(v.x, v.y + 1, 14, 6.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (v.discipleTimer > 0) {
      ctx.strokeStyle =
        v.discipleRole === 'breeder'
          ? 'rgba(255, 128, 171, 0.72)'
          : v.discipleRole === 'worship'
            ? 'rgba(128, 245, 255, 0.78)'
            : v.discipleRole === 'build' || v.discipleRole === 'farm'
              ? 'rgba(255, 224, 130, 0.68)'
              : 'rgba(128, 245, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(v.x, v.y + 1, 12, 5.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (v.inWorshipCircle) {
      ctx.strokeStyle = 'rgba(255, 232, 130, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(v.x, v.y + 1, 12, 5.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Villager sprite (4x4 animated sheet with single-frame fallback)
    const drawX = Math.round(v.x);
    const drawY = Math.round(v.y - v.z + waterBob - walkBob + prayBob - celebrateBob);
    const sheetKey = v.gender === 'female' ? 'villager_female_sheet' : 'villager_male_sheet';
    const sheetImg = gameState.assets.images[sheetKey];
    const hasSheet = Boolean(sheetImg && sheetImg.complete && sheetImg.naturalWidth > 0);
    const img = hasSheet ? sheetImg : gameState.assets.images[v.spriteKey];
    const distToTarget =
      Number.isFinite(v.targetX) && Number.isFinite(v.targetY)
        ? Math.hypot(v.targetX - v.x, v.targetY - v.y)
        : 0;
    const isMoving =
      !v.grabbed &&
      v.z === 0 &&
      v.state !== VILLAGER_STATE.IDLE &&
      v.state !== VILLAGER_STATE.SLEEP &&
      v.state !== VILLAGER_STATE.GRABBED &&
      (v.state === VILLAGER_STATE.FLEE || distToTarget > ARRIVE_DIST);
    const isWorking =
      !v.grabbed &&
      v.z === 0 &&
      !isMoving &&
      (v.state === VILLAGER_STATE.FARM ||
        v.state === VILLAGER_STATE.GATHER_WOOD ||
        v.state === VILLAGER_STATE.GATHER_STONE ||
        v.state === VILLAGER_STATE.BUILD);
    const isPraying =
      !v.grabbed &&
      v.z === 0 &&
      !isMoving &&
      (v.state === VILLAGER_STATE.PRAY || v.inWorshipCircle || v.celebrateTimer > 0);
    const danceSway = v.inWorshipCircle && !v.grabbed && v.z === 0 ? Math.sin(gameState.time * 6.5) * 0.14 : 0;
    const workTilt = isWorking ? Math.sin(v.walkPhase) * 0.11 : danceSway;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(drawX, drawY);
    if (v.angle !== 0 || workTilt !== 0) {
      ctx.rotate(v.angle + workTilt);
    }
    ctx.scale(v.scaleX * v.facing, v.scaleY);

    const dstX = Math.round(-v.renderW * 0.5);
    const dstY = Math.round(-v.renderH + 2);
    const dstW = Math.round(v.renderW);
    const dstH = Math.round(v.renderH);

    if (hasSheet) {
      // Sheet contract: 4 cols x 4 rows (128x160/cell): 0=idle, 1=walk, 2=work, 3=pray
      const row = isPraying ? 3 : isWorking ? 2 : isMoving ? 1 : 0;
      const speed =
        row === 1
          ? v.state === VILLAGER_STATE.FLEE
            ? 10.5
            : 7.2
          : row === 2
            ? 6.4
            : row === 3
              ? 4.6
              : 2.2;
      const phaseOffset = v.bobPhase || 0;
      const col = Math.floor(gameState.time * speed + phaseOffset) % 4;
      const cellW = sheetImg.naturalWidth / 4;
      const cellH = sheetImg.naturalHeight / 4;
      ctx.drawImage(
        sheetImg,
        Math.round(col * cellW),
        Math.round(row * cellH),
        Math.round(cellW),
        Math.round(cellH),
        dstX,
        dstY,
        dstW,
        dstH
      );
    } else if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, dstX, dstY, dstW, dstH);
    } else {
      // Crisp pixel fallback
      ctx.fillStyle = '#ffd9a8';
      ctx.fillRect(-5, -26, 10, 8);
      ctx.fillStyle = v.gender === 'female' ? '#d9534f' : '#3a8fb7';
      ctx.fillRect(-6, -18, 12, 12);
      ctx.fillStyle = '#5d4037';
      ctx.fillRect(-5, -6, 4, 6);
      ctx.fillRect(1, -6, 4, 6);
    }
    ctx.restore();

    // Tiny pixel need icon above villager head
    if (v.needIcon && !v.grabbed && v.z === 0) {
      this._renderNeedIcon(ctx, drawX, drawY - v.renderH - 8, v.needIcon);
    }
  }

  _renderNeedIcon(ctx, x, y, icon) {
    const ix = Math.round(x);
    const iy = Math.round(y + Math.sin(gameState.time * 4.5) * 1.5);

    ctx.save();
    // Tiny dark bubble backing
    ctx.fillStyle = 'rgba(13, 27, 42, 0.78)';
    ctx.fillRect(ix - 8, iy - 7, 16, 14);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ix - 8, iy - 7, 16, 14);

    if (icon === 'food') {
      // Pixel bread/apple
      ctx.fillStyle = '#f5a623';
      ctx.fillRect(ix - 4, iy - 3, 8, 6);
      ctx.fillStyle = '#ffd97d';
      ctx.fillRect(ix - 3, iy - 4, 6, 3);
    } else if (icon === 'farm') {
      // Pixel golden wheat stalk
      ctx.fillStyle = '#8d6e4c';
      ctx.fillRect(ix - 1, iy + 1, 2, 4);
      ctx.fillStyle = '#f4c542';
      ctx.fillRect(ix - 1, iy - 5, 2, 6);
      ctx.fillRect(ix - 4, iy - 3, 3, 2);
      ctx.fillRect(ix + 1, iy - 2, 3, 2);
      ctx.fillStyle = '#fff3a1';
      ctx.fillRect(ix - 1, iy - 5, 2, 2);
    } else if (icon === 'wood') {
      // Pixel wood log
      ctx.fillStyle = '#8d5524';
      ctx.fillRect(ix - 5, iy - 2, 10, 5);
      ctx.fillStyle = '#d4a373';
      ctx.fillRect(ix + 3, iy - 2, 2, 5);
    } else if (icon === 'stone') {
      // Pixel stone chunk
      ctx.fillStyle = '#78909c';
      ctx.fillRect(ix - 4, iy - 3, 8, 6);
      ctx.fillStyle = '#4dd0e1';
      ctx.fillRect(ix - 1, iy - 4, 3, 4);
    } else if (icon === 'sleep') {
      // Pixel Zzz
      ctx.fillStyle = '#b3e5fc';
      ctx.fillRect(ix - 4, iy - 4, 6, 2);
      ctx.fillRect(ix - 1, iy - 2, 2, 2);
      ctx.fillRect(ix - 4, iy, 6, 2);
    } else if (icon === 'pray') {
      // Pixel glowing crystal spark
      ctx.fillStyle = '#80f5ff';
      ctx.fillRect(ix - 2, iy - 5, 4, 10);
      ctx.fillRect(ix - 4, iy - 2, 8, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(ix - 1, iy - 2, 2, 4);
    } else if (icon === 'worship_dance') {
      // Radiant golden/cyan Worship Circle Dance star
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(ix - 1, iy - 5, 2, 10);
      ctx.fillRect(ix - 5, iy - 1, 10, 2);
      ctx.fillStyle = '#80f5ff';
      ctx.fillRect(ix - 3, iy - 3, 2, 2);
      ctx.fillRect(ix + 1, iy + 1, 2, 2);
      ctx.fillRect(ix + 1, iy - 3, 2, 2);
      ctx.fillRect(ix - 3, iy + 1, 2, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(ix - 1, iy - 1, 2, 2);
    } else if (icon === 'breeder') {
      // Pink Breeder Disciple heart with golden glint
      ctx.fillStyle = '#ff80ab';
      ctx.fillRect(ix - 4, iy - 4, 3, 3);
      ctx.fillRect(ix + 1, iy - 4, 3, 3);
      ctx.fillRect(ix - 5, iy - 2, 10, 3);
      ctx.fillRect(ix - 3, iy + 1, 6, 2);
      ctx.fillRect(ix - 1, iy + 3, 2, 2);
      ctx.fillStyle = '#fff59d';
      ctx.fillRect(ix - 3, iy - 3, 2, 1);
    } else if (icon === 'social') {
      // Warm pink/gold pixel chat heart
      ctx.fillStyle = '#ff80ab';
      ctx.fillRect(ix - 4, iy - 3, 3, 3);
      ctx.fillRect(ix + 1, iy - 3, 3, 3);
      ctx.fillRect(ix - 4, iy - 1, 8, 2);
      ctx.fillRect(ix - 2, iy + 1, 4, 2);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(ix - 1, iy + 3, 2, 1);
    } else if (icon === 'shelter') {
      // Pixel storm cloud + blue raindrop
      ctx.fillStyle = '#90a4ae';
      ctx.fillRect(ix - 5, iy - 3, 10, 4);
      ctx.fillRect(ix - 3, iy - 5, 6, 2);
      ctx.fillStyle = '#4fc3f7';
      ctx.fillRect(ix - 3, iy + 2, 2, 2);
      ctx.fillRect(ix + 1, iy + 2, 2, 2);
    } else if (icon === 'scared') {
      // Pixel red panic exclamation mark
      ctx.fillStyle = '#ff5252';
      ctx.fillRect(ix - 1, iy - 5, 2, 6);
      ctx.fillRect(ix - 1, iy + 2, 2, 2);
    } else if (icon === 'water') {
      // Pixel water droplet for Summer drought
      ctx.fillStyle = '#4dd0e1';
      ctx.fillRect(ix - 1, iy - 5, 2, 2);
      ctx.fillRect(ix - 3, iy - 3, 6, 4);
      ctx.fillRect(ix - 2, iy + 1, 4, 2);
      ctx.fillStyle = '#e0ffff';
      ctx.fillRect(ix - 1, iy - 2, 2, 2);
    } else if (icon === 'cold') {
      // Pixel snowflake for Winter cold
      ctx.fillStyle = '#e1f5fe';
      ctx.fillRect(ix - 1, iy - 5, 2, 10);
      ctx.fillRect(ix - 5, iy - 1, 10, 2);
      ctx.fillRect(ix - 3, iy - 3, 2, 2);
      ctx.fillRect(ix + 1, iy + 1, 2, 2);
      ctx.fillRect(ix + 1, iy - 3, 2, 2);
      ctx.fillRect(ix - 3, iy + 1, 2, 2);
    }
    ctx.restore();
  }
}
