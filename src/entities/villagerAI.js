import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from '../core/gameState.js';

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
  FLEE: 'Flee',
  GRABBED: 'Grabbed',
});

const GRAVITY = 1350;
const WALK_SPEED = 46;
const FLEE_SPEED = 84;
const ARRIVE_DIST = 26;
const DISCIPLE_RADIUS = 88;
const DISCIPLE_DURATION = 120;

export class VillagerAISystem {
  /**
   * @param {import('../systems/world.js').WorldSystem} worldSystem
   */
  constructor(worldSystem) {
    this.world = worldSystem;
    this._nextId = 1;

    // Pre-allocated event payloads (zero GC in update loop)
    this._prayPayload = { villager: null, amount: 4 };
    this._needPayload = { villager: null, amount: 5 };
    this._disciplePayload = { villager: null, role: null };
    this._buildCompletePayload = { building: null };
    this._popGrowthTimer = 18;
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
            this.world.spawnSpark(v.x, v.y - 34, '#ffe885');
          }
        }
      }),

      // Flee in panic when the White Wolf roars nearby
      eventBus.on('CREATURE_SCARED_VILLAGER', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        const radius = payload.radius || 135;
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
            v.faith = Math.max(0, v.faith - 8);
            v.needIcon = 'scared';
          }
        }
      }),

      // React naturally to Miracles cast by the player
      eventBus.on('MIRACLE_CAST', (payload) => {
        if (!payload) return;
        const villagers = gameState.village.villagers;
        const reach = (payload.radius || 120) + 65;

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
            v.needIcon = 'scared';
          } else if (payload.type === 'rain' || payload.type === 'food') {
            v.faith = Math.min(100, v.faith + 14);
            v.celebrateTimer = 2.0;
            this.world.spawnSpark(v.x, v.y - 34, payload.type === 'food' ? '#ffd54f' : '#80f5ff');
            if (payload.type === 'food' && v.hunger >= 35) {
              v.hunger = Math.max(0, v.hunger - 35);
            }
            if (v.state !== VILLAGER_STATE.FLEE) {
              this._enterState(v, VILLAGER_STATE.PRAY);
              v.thinkTimer = 3.5;
            }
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
      list.push({
        id: `vil_${this._nextId++}`,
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
        // Core 3 stats (0..100)
        hunger: s.hunger,
        energy: s.energy,
        faith: s.faith,
        // Utility AI state
        state: VILLAGER_STATE.IDLE,
        discipleRole: null, // 'farm' | 'wood' | 'stone' | 'build' | null
        discipleTimer: 0,
        needIcon: null, // 'food' | 'farm' | 'wood' | 'stone' | 'sleep' | 'pray' | null
        thinkTimer: 0.1 + i * 0.15,
        actionTimer: 0,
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
      const angle = list.length * 1.1;
      this.spawnVillager(gender, cx + Math.cos(angle) * 62, cy + Math.sin(angle) * 40);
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

  update(dt) {
    const villagers = gameState.village.villagers;

    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];

      // Recover squash-and-stretch
      v.scaleX += (1 - v.scaleX) * Math.min(1, dt * 12);
      v.scaleY += (1 - v.scaleY) * Math.min(1, dt * 12);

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

      // If in water, swim back toward island center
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

        // Social & emotional reaction to the White Wolf's Good/Evil alignment
        const wolf = gameState.creature;
        if (wolf) {
          const wdx = v.x - wolf.x;
          const wdy = v.y - wolf.y;
          const wDist = Math.hypot(wdx, wdy);
          if (wDist <= 145) {
            const align = gameState.belief.alignment;
            if (align >= 25) {
              v.faith = Math.min(100, v.faith + dt * 1.4);
            } else if (align <= -25) {
              drain *= 1.15;
              if (wDist < 54 && wDist > 1) {
                const nx = wdx / wDist;
                const ny = wdy / wDist;
                const sx = v.x + nx * 24 * dt;
                const sy = v.y + ny * 24 * dt;
                if (this.world.isPointOnIsland(sx, sy)) {
                  v.x = sx;
                  v.y = sy;
                }
              }
            }
          }
        }

        v.energy = Math.max(0, v.energy - dt * drain);
      }

      if (v.celebrateTimer > 0) {
        v.celebrateTimer = Math.max(0, v.celebrateTimer - dt);
      }

      // Cautiously sidestep if an Evil God Hand hovers right above the villager
      const hand = gameState.godHand;
      if (
        hand.visible &&
        gameState.belief.alignment <= -30 &&
        v.state !== VILLAGER_STATE.FLEE
      ) {
        const hdx = v.x - hand.x;
        const hdy = v.y - hand.y;
        const hDist = Math.hypot(hdx, hdy);
        if (hDist > 1 && hDist < 58) {
          const nx = hdx / hDist;
          const ny = hdy / hDist;
          const sx = v.x + nx * 30 * dt;
          const sy = v.y + ny * 30 * dt;
          if (this.world.isPointOnIsland(sx, sy)) {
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

      // Periodic Utility AI re-evaluation
      v.thinkTimer -= dt;
      if (v.thinkTimer <= 0 || v.state === VILLAGER_STATE.IDLE || v.state === VILLAGER_STATE.GRABBED) {
        this._evaluateUtility(v);
        v.thinkTimer = 1.1 + (i % 3) * 0.25;
      }

      // Execute current AI action
      this._executeState(v, dt);

      // Update floating pixel need icon
      this._updateNeedIcon(v);
    }

    this._resolveVillagerSeparation();
    this._updatePopulationGrowth(dt);
  }

  spawnVillager(gender, x, y) {
    const idx = this._nextId++;
    const v = {
      id: `vil_${idx}`,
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
      state: VILLAGER_STATE.IDLE,
      discipleRole: null,
      discipleTimer: 0,
      needIcon: null,
      thinkTimer: 0.4,
      actionTimer: 0,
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
    this._popGrowthTimer -= dt;
    if (this._popGrowthTimer > 0) return;
    this._popGrowthTimer = 18;

    const village = gameState.village;
    const cap = Math.min(village.maxPop || 20, village.housingCap || 8);
    if (village.villagers.length >= cap) return;
    if (village.food < 32) return;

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
      this._disciplePayload.villager = v;
      this._disciplePayload.role = 'farm';
      eventBus.emit('villager:discipleAssigned', this._disciplePayload);
      return;
    }

    // 2. Check nearby wood or stone resource
    const resources = gameState.world.resources;
    let nearestRes = null;
    let nearestDist = DISCIPLE_RADIUS;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.grabbed || r.inWater) continue;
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
      this._disciplePayload.villager = v;
      this._disciplePayload.role = role;
      eventBus.emit('villager:discipleAssigned', this._disciplePayload);
      return;
    }

    // 3. Check nearby Shrine -> Pray
    const shrine = this.world.findBuildingByType('shrine');
    if (shrine && Math.hypot(v.x - shrine.x, v.y - shrine.y) <= DISCIPLE_RADIUS + 14) {
      v.state = VILLAGER_STATE.PRAY;
      v.targetId = shrine.id;
      v.targetX = shrine.x + (v.x < shrine.x ? -28 : 28);
      v.targetY = shrine.y + 24;
      v.actionTimer = 0;
      v.thinkTimer = 2.5;
      this.world.spawnSpark(v.x, v.y - 34, '#80f5ff');
    }
  }

  /**
   * Utility AI scoring: picks the highest-priority action without allocating arrays/objects.
   */
  _evaluateUtility(v) {
    // Keep sleeping until rested enough
    if (v.state === VILLAGER_STATE.SLEEP && v.energy < 82 && v.hunger < 88) {
      return;
    }

    // 1. Eat score (urgent when hunger rises)
    let eatScore = 0;
    if (v.hunger >= 52) {
      eatScore = 45 + (v.hunger - 52) * 1.25;
    }

    // 2. Sleep score (urgent when energy drops)
    let sleepScore = 0;
    if (v.energy <= 32) {
      sleepScore = 42 + (32 - v.energy) * 1.75;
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

    // Disciple role boost when guided by God Hand
    if (v.discipleTimer > 0) {
      if (v.discipleRole === 'farm' && hasFarms) farmScore += 42;
      else if (v.discipleRole === 'wood') woodScore += 42;
      else if (v.discipleRole === 'stone') stoneScore += 42;
      else if (v.discipleRole === 'build' && unfinished) buildScore += 44;
    }

    // Subtle per-villager role diversity so the village splits labor naturally
    const idNum = parseInt(v.id.slice(4), 10) || 1;
    if (idNum % 3 === 0) farmScore += 8;
    else if (idNum % 3 === 1) woodScore += 6;
    else stoneScore += 4;

    // 4. Pray score (restrained so villagers don't abandon farm/work to sit at the Shrine)
    let prayScore = 0;
    if (v.hunger < 58 && v.energy > 32) {
      prayScore = 24 + v.faith * 0.22;
      if (gameState.village.food >= 70 && gameState.village.wood >= 30 && !unfinished) {
        prayScore += 18;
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

  _enterState(v, nextState) {
    v.state = nextState;
    v.actionTimer = 0;

    if (nextState === VILLAGER_STATE.EAT) {
      const granary = this.world.findBuildingByType('granary');
      if (granary) {
        v.targetId = granary.id;
        v.targetX = granary.x + (v.x < granary.x ? -24 : 24);
        v.targetY = granary.y + 22;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.SLEEP) {
      const house = this.world.findBuiltHouse();
      if (house) {
        v.targetId = house.id;
        v.targetX = house.x + (v.x < house.x ? -20 : 20);
        v.targetY = house.y + 20;
      } else {
        v.targetId = 'rest';
        v.targetX = v.x;
        v.targetY = v.y;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.FARM) {
      const farm = this.world.findBestFarm ? this.world.findBestFarm(v) : null;
      if (farm) {
        v.targetId = farm.id;
        v.targetX = farm.x + ((parseInt(v.id.slice(4), 10) || 1) % 2 === 0 ? -14 : 14);
        v.targetY = farm.y + ((parseInt(v.id.slice(4), 10) || 1) % 3 === 0 ? -6 : 8);
      } else {
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.BUILD) {
      const site = this.world.findUnfinishedBuilding();
      if (site) {
        v.targetId = site.id;
        v.targetX = site.x + (v.x < site.x ? -24 : 24);
        v.targetY = site.y + 18;
      } else {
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
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    if (nextState === VILLAGER_STATE.GATHER_STONE) {
      const mine = this.world.findBuildingByType('mine_tunnel');
      if (mine && mine.built) {
        v.targetId = mine.id;
        v.targetX = mine.x + (v.x < mine.x ? -26 : 26);
        v.targetY = mine.y + 16;
        return;
      }
      const rock = this._findBalancedResource(v, 'stone');
      if (rock) {
        v.targetId = rock.id;
        v.targetX = rock.x + (v.x < rock.x ? -22 : 22);
        v.targetY = rock.y + 8;
      } else {
        v.state = VILLAGER_STATE.PRAY;
      }
      return;
    }

    // Default: Pray/gather at Wonder, Market (social faith), or Shrine
    const wonder = this.world.findBuildingByType('wonder');
    const market = this.world.findBuildingByType('market');
    const shrine = this.world.findBuildingByType('shrine');
    const idNum = parseInt(v.id.slice(4), 10) || 1;
    let altarTarget = shrine;
    if (wonder && wonder.built && idNum % 3 === 0) {
      altarTarget = wonder;
    } else if (market && market.built && idNum % 3 === 1 && v.faith > 35) {
      altarTarget = market;
    }
    if (altarTarget) {
      const angle = idNum * 1.15;
      v.targetId = altarTarget.id;
      v.targetX = altarTarget.x + Math.cos(angle) * 44;
      v.targetY = altarTarget.y + 18 + Math.sin(angle) * 20;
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

  _executeState(v, dt) {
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
      // Walk toward target (15% slower in Winter when far from house/campfire)
      const isCold =
        gameState.season &&
        gameState.season.name === 'winter' &&
        !this._isNearWarmth(v.x, v.y);
      const speed = isCold ? WALK_SPEED * 0.85 : WALK_SPEED;
      const nx = dx / dist;
      const ny = dy / dist;
      const nextX = v.x + nx * speed * dt;
      const nextY = v.y + ny * speed * dt;

      if (this.world.isPointOnIsland(nextX, nextY)) {
        v.x = nextX;
        v.y = nextY;
        // Gently wear grass into Desire Paths on frequent walkways
        if (this.world.stampPath && Math.random() < dt * 2.2) {
          this.world.stampPath(v.x, v.y);
        }
      } else {
        // Gentle nudge inward if target is near shore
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
      v.walkPhase += dt * (isCold ? 7.8 : 9.5);
      return;
    }

    // Arrived at target — perform action!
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
        const cost = Math.max(1, Math.round(8 * consumeMult));
        if (gameState.village.food >= cost) {
          gameState.village.food = Math.max(0, gameState.village.food - cost);
          v.hunger = Math.max(0, v.hunger - 48);
          v.faith = Math.min(100, v.faith + 5);
          this.world.spawnSpark(v.x, v.y - 32, '#ffd54f');
          this._needPayload.villager = v;
          this._needPayload.amount = 4;
          eventBus.emit('villager:needMet', this._needPayload);
        } else {
          // Empty granary: never kill villagers — they get tired and pray urgently
          gameState.village.food = 0;
          v.energy = Math.max(15, v.energy - 12);
          v.state = VILLAGER_STATE.PRAY;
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
        if (gameState.village.wood >= 2) {
          gameState.village.wood -= 2;
        }
        const gain = isBuilder ? 11 : 8;
        site.progress = Math.min(site.maxProgress, site.progress + gain);
        this.world.spawnDust(site.x, site.y - 8, 4, '#ebd79e');

        if (site.progress >= site.maxProgress && !site.built) {
          site.built = true;
          v.faith = Math.min(100, v.faith + 15);
          this.world.spawnSpark(site.x, site.y - 36, '#ffe885');
          this.world.spawnDust(site.x, site.y, 10, '#fff3c4');
          this._buildCompletePayload.building = site;
          eventBus.emit('village:buildingCompleted', this._buildCompletePayload);
          v.state = VILLAGER_STATE.IDLE;
        }
      }
      return;
    }

    if (v.state === VILLAGER_STATE.PRAY) {
      if (v.actionTimer >= 4.2) {
        v.actionTimer = 0;
        const wonderBonus = v.targetId && v.targetId.startsWith('bld_wonder') ? 1 : 0;
        const beliefGain = 1 + wonderBonus + Math.round((v.faith / 100) * 2);
        this.world.spawnSpark(v.x, v.y - 34, wonderBonus ? '#ffe885' : '#80f5ff');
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
      const nx = dx / dist;
      const ny = dy / dist;
      const nextX = v.x + nx * FLEE_SPEED * dt;
      const nextY = v.y + ny * FLEE_SPEED * dt;
      if (this.world.isPointOnIsland(nextX, nextY)) {
        v.x = nextX;
        v.y = nextY;
      }
      if (Math.abs(nx) > 0.1) v.facing = nx >= 0 ? 1 : -1;
      v.walkPhase += dt * 15;
    }
  }

  _updateNeedIcon(v) {
    const s = gameState.season;
    if (v.state === VILLAGER_STATE.FLEE) {
      v.needIcon = 'scared';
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
    for (let i = 0; i < villagers.length; i++) {
      const a = villagers[i];
      if (a.grabbed || a.z > 8) continue;
      for (let j = i + 1; j < villagers.length; j++) {
        const b = villagers[j];
        if (b.grabbed || b.z > 8) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.01 && dist < 18) {
          const push = (18 - dist) * 0.35;
          const nx = dx / dist;
          const ny = dy / dist;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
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
        ? Math.sin(gameState.time * 4 + v.bobPhase) * 1.5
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

    // Hover highlight ring
    if (isHovered) {
      ctx.strokeStyle = 'rgba(255, 244, 179, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(v.x, v.y + 1, 14, 6.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (v.discipleTimer > 0) {
      // Subtle golden Disciple aura ring at feet
      ctx.strokeStyle = 'rgba(128, 245, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(v.x, v.y + 1, 12, 5.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Villager sprite
    const drawX = v.x;
    const drawY = v.y - v.z + waterBob - walkBob + prayBob - celebrateBob;
    const img = gameState.assets.images[v.spriteKey];
    const isWorking =
      !v.grabbed &&
      v.z === 0 &&
      (v.state === VILLAGER_STATE.FARM ||
        v.state === VILLAGER_STATE.GATHER_WOOD ||
        v.state === VILLAGER_STATE.GATHER_STONE ||
        v.state === VILLAGER_STATE.BUILD);
    const workTilt = isWorking ? Math.sin(v.walkPhase) * 0.11 : 0;

    ctx.save();
    ctx.translate(drawX, drawY);
    if (v.angle !== 0 || workTilt !== 0) {
      ctx.rotate(v.angle + workTilt);
    }
    ctx.scale(v.scaleX * v.facing, v.scaleY);

    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -v.renderW * 0.5, -v.renderH + 2, v.renderW, v.renderH);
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
