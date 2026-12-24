import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from '../core/gameState.js';

/**
 * Creature AI System — White Wolf (Milestone 3 — v0.3-creature).
 * - Roams freely on the island and selects autonomous actions via a
 *   reinforcement-learned behavior weight table (`weights`).
 * - Remembers `lastAction` for 10 seconds so Pet (reward) and Slap (punish)
 *   directly reinforce or suppress that behavior.
 * - Strictly NO Level, EXP, ATK/DEF, or skill buttons (per GDD.md NON-GOALS).
 * - Zero allocations inside update() and renderCreature().
 */

export const CREATURE_ACTION = Object.freeze({
  HELP_GATHER: 'help_gather',
  ENTERTAIN: 'entertain',
  STEAL_FOOD: 'steal_food',
  SCARE_VILLAGER: 'scare_villager',
});

const ACTION_KEYS = [
  CREATURE_ACTION.HELP_GATHER,
  CREATURE_ACTION.ENTERTAIN,
  CREATURE_ACTION.STEAL_FOOD,
  CREATURE_ACTION.SCARE_VILLAGER,
];

const FRAME_W = 384;
const FRAME_H = 256;
const WALK_SPEED = 66;
const MIN_WEIGHT = 5;
const MAX_WEIGHT = 100;
const MEMORY_WINDOW = 10.0;
const BASE_REWARD = 18;
const BASE_PUNISH = -22;
const WEIGHTS_STORAGE_KEY = 'bw2_pixel_creature_weights_v1';

const DEFAULT_WEIGHTS = Object.freeze({
  help_gather: 30,
  entertain: 25,
  steal_food: 22,
  scare_villager: 23,
});

export class CreatureAISystem {
  /**
   * @param {import('../systems/world.js').WorldSystem} worldSystem
   */
  constructor(worldSystem) {
    this.world = worldSystem;

    // Pre-allocated buffers & event payloads (zero GC in update loop)
    this._contextWeights = [0, 0, 0, 0];
    this._alignPayload = { delta: 0, reason: '' };
    this._scarePayload = { x: 0, y: 0, radius: 135 };
    this._needPayload = { villager: null, amount: 4 };
    this._learnedPayload = { action: null, delta: 0, newWeight: 0, decay: 0 };
    this._confusedPayload = { reason: 'memory_expired', x: 0, y: 0 };

    this._onPetted = this._onPetted.bind(this);
    this._onSlapped = this._onSlapped.bind(this);
    this._onMiracleCast = this._onMiracleCast.bind(this);
  }

  _loadWeights() {
    const weights = {
      help_gather: DEFAULT_WEIGHTS.help_gather,
      entertain: DEFAULT_WEIGHTS.entertain,
      steal_food: DEFAULT_WEIGHTS.steal_food,
      scare_villager: DEFAULT_WEIGHTS.scare_villager,
    };

    try {
      if (typeof localStorage === 'undefined') return weights;
      const raw = localStorage.getItem(WEIGHTS_STORAGE_KEY);
      if (!raw) return weights;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return weights;

      for (let i = 0; i < ACTION_KEYS.length; i++) {
        const key = ACTION_KEYS[i];
        const val = parsed[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          weights[key] = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, Math.round(val)));
        }
      }
    } catch {
      // Fall back to default weights if localStorage is unavailable or corrupted.
    }

    return weights;
  }

  _saveWeights(weights) {
    try {
      if (typeof localStorage === 'undefined' || !weights) return;
      localStorage.setItem(WEIGHTS_STORAGE_KEY, JSON.stringify(weights));
    } catch {
      // Ignore quota / privacy mode errors cleanly.
    }
  }

  init() {
    const { cx, cy } = gameState.world.island;
    const initialWeights = this._loadWeights();

    gameState.creature = {
      id: 'wolf_white',
      entityType: 'creature',
      spriteKey: 'snow_wolf',
      x: cx + 76,
      y: cy - 58,
      z: 0,
      vx: 0,
      vy: 0,
      scaleX: 1,
      scaleY: 1,
      renderW: 104,
      renderH: 70,
      hitRadius: 36,
      grabbed: false,
      // Facing direction: 'down' | 'up' | 'right' | 'left'
      facingDir: 'down',
      animRow: 0,
      animColOffset: 0,
      animTimer: 0,
      animFrame: 0,
      // Learned behavior weight table (persisted via localStorage)
      weights: initialWeights,
      // Active & remembered action
      currentAction: null,
      phase: 'wander', // 'wander' | 'approach' | 'carry' | 'perform' | 'stunned' | 'curious' | 'afraid'
      lastAction: null,
      lastActionTimer: 0,
      carryingKind: null, // 'wood' | 'food' | null
      targetX: cx + 76,
      targetY: cy - 58,
      targetId: null,
      stateTimer: 1.4,
      actionDone: false,
      happyTimer: 0,
      stunTimer: 0,
      feedbackType: null, // 'pet' | 'slap' | 'curious' | 'afraid' | 'confused' | null
      feedbackTimer: 0,
      learnSign: null, // '+' | '-' | null
      learnSignTimer: 0,
    };

    this.destroy();
    this._unsubs = [
      eventBus.on('CREATURE_PETTED', this._onPetted),
      eventBus.on('CREATURE_SLAPPED', this._onSlapped),
      eventBus.on('MIRACLE_CAST', this._onMiracleCast),
    ];
  }

  destroy() {
    if (!this._unsubs) return;
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  _onMiracleCast(payload) {
    const c = gameState.creature;
    if (!c || !payload || c.phase === 'stunned') return;

    const dx = c.x - payload.x;
    const dy = c.y - payload.y;
    const dist = Math.hypot(dx, dy);

    if (payload.type === 'fire' && dist <= 260) {
      const nx = dist > 1 ? dx / dist : 1;
      const ny = dist > 1 ? dy / dist : 0;
      c.phase = 'afraid';
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.targetX = c.x + nx * 150;
      c.targetY = c.y + ny * 110;
      c.stateTimer = 2.4;
      c.feedbackType = 'afraid';
      c.feedbackTimer = 2.2;
      c.scaleX = 0.88;
      c.scaleY = 1.14;
    } else if ((payload.type === 'rain' || payload.type === 'food') && dist <= 320) {
      c.phase = 'curious';
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.targetX = payload.x + (c.x < payload.x ? -42 : 42);
      c.targetY = payload.y + 12;
      c.stateTimer = 2.6;
      c.feedbackType = 'curious';
      c.feedbackTimer = 2.4;
      this.world.spawnSpark(c.x, c.y - c.renderH, '#80f5ff');
    }
  }

  isPointOnCreature(x, y) {
    const c = gameState.creature;
    if (!c) return false;
    const centerX = c.x;
    const centerY = c.y - c.renderH * 0.45;
    return Math.hypot(x - centerX, y - centerY) <= c.hitRadius * 1.25;
  }

  _isGoodAction(action) {
    return action === CREATURE_ACTION.HELP_GATHER || action === CREATURE_ACTION.ENTERTAIN;
  }

  _isEvilAction(action) {
    return action === CREATURE_ACTION.STEAL_FOOD || action === CREATURE_ACTION.SCARE_VILLAGER;
  }

  _emitAlignment(delta, reason) {
    this._alignPayload.delta = delta;
    this._alignPayload.reason = reason;
    eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);
  }

  _emitConfused(c) {
    c.feedbackType = 'confused';
    c.feedbackTimer = 1.6;
    c.learnSign = null;
    c.learnSignTimer = 0;
    this._confusedPayload.reason = 'memory_expired';
    this._confusedPayload.x = c.x;
    this._confusedPayload.y = c.y;
    eventBus.emit('CREATURE_CONFUSED', this._confusedPayload);
  }

  _applyLearning(c, action, baseDelta) {
    const decay = Math.max(0, Math.min(1, c.lastActionTimer / MEMORY_WINDOW));
    let delta = Math.round(baseDelta * decay);
    if (delta === 0) {
      delta = baseDelta > 0 ? 1 : -1;
    }

    const nextWeight = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, c.weights[action] + delta));
    c.weights[action] = nextWeight;
    this._saveWeights(c.weights);

    c.learnSign = delta > 0 ? '+' : '-';
    c.learnSignTimer = 1.6;

    this._learnedPayload.action = action;
    this._learnedPayload.delta = delta;
    this._learnedPayload.newWeight = nextWeight;
    this._learnedPayload.decay = decay;
    eventBus.emit('CREATURE_LEARNED', this._learnedPayload);
  }

  _onPetted() {
    const c = gameState.creature;
    if (!c) return;

    const hasMemory = Boolean(c.lastAction && c.lastActionTimer > 0 && c.weights[c.lastAction] !== undefined);
    const rememberedAction = hasMemory ? c.lastAction : null;

    if (hasMemory) {
      this._applyLearning(c, rememberedAction, BASE_REWARD);
      if (c.phase !== 'stunned') {
        c.feedbackType = 'pet';
        c.feedbackTimer = 1.6;
      }
    } else if (c.phase !== 'stunned') {
      this._emitConfused(c);
    }

    if (c.phase !== 'stunned') {
      c.happyTimer = 1.5;
      c.scaleX = 1.14;
      c.scaleY = 0.88;
    }

    // Spawn pixel hearts & golden sparkles
    this.world.spawnHeart(c.x - 10, c.y - c.renderH + 4);
    this.world.spawnHeart(c.x + 12, c.y - c.renderH - 2);
    this.world.spawnSpark(c.x, c.y - c.renderH - 8, '#ffe885');

    if (this._isGoodAction(rememberedAction)) {
      this._emitAlignment(8, 'pet_good_behavior');
    } else if (this._isEvilAction(rememberedAction)) {
      this._emitAlignment(-8, 'pet_evil_behavior');
    } else {
      this._emitAlignment(3, 'pet_neutral');
    }
  }

  _onSlapped(payload) {
    const c = gameState.creature;
    if (!c) return;

    const hasMemory = Boolean(c.lastAction && c.lastActionTimer > 0 && c.weights[c.lastAction] !== undefined);
    const rememberedAction = hasMemory ? c.lastAction : null;

    if (hasMemory) {
      this._applyLearning(c, rememberedAction, BASE_PUNISH);
    } else {
      this._emitConfused(c);
    }

    // Interrupt current behavior into brief confused/stunned state
    c.phase = 'stunned';
    c.currentAction = null;
    c.actionDone = false;
    c.stunTimer = 1.9;
    c.carryingKind = null;
    c.feedbackType = hasMemory ? 'slap' : 'confused';
    c.feedbackTimer = 1.8;
    c.scaleX = 0.84;
    c.scaleY = 1.16;

    // Slight knockback along swipe direction if provided
    if (payload && payload.vx) {
      const dir = payload.vx >= 0 ? 1 : -1;
      const nx = c.x + dir * 18;
      if (this.world.isPointOnIsland(nx, c.y)) {
        c.x = nx;
      }
    }

    this.world.spawnStar(c.x - 12, c.y - c.renderH + 2);
    this.world.spawnStar(c.x + 12, c.y - c.renderH + 4);
    this.world.spawnDust(c.x, c.y, 5, '#e8dfb8');

    if (this._isEvilAction(rememberedAction)) {
      this._emitAlignment(3, 'slap_evil_discipline');
    } else {
      this._emitAlignment(-10, 'slap_cruel');
    }
  }

  /**
   * Contextual Weighted Roulette selection with zero heap allocations.
   */
  _pickWeightedAction() {
    const c = gameState.creature;
    const w = c.weights;
    const cw = this._contextWeights;
    const village = gameState.village;
    const alignment = gameState.belief.alignment;
    const hasVillagers = village.villagers.length > 0;
    const hasUnfinished = Boolean(this.world.findUnfinishedBuilding());

    let total = 0;
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      const key = ACTION_KEYS[i];
      let mult = 1.0;

      if (key === CREATURE_ACTION.HELP_GATHER) {
        if (village.wood < 15 || village.food < 25 || hasUnfinished) mult = 1.45;
      } else if (key === CREATURE_ACTION.ENTERTAIN) {
        if (!hasVillagers) mult = 0.15;
        else if (alignment >= 20) mult = 1.3;
      } else if (key === CREATURE_ACTION.STEAL_FOOD) {
        const seasonName = gameState.season ? gameState.season.name : 'spring';
        if (seasonName === 'winter' && village.food < 20) mult = 1.28;
        else if (seasonName === 'autumn' && village.food >= 60) mult = 1.35;
        else if (village.food <= 5) mult = 0.2;
        else if (village.food >= 70) mult = 1.3;
      } else if (key === CREATURE_ACTION.SCARE_VILLAGER) {
        if (!hasVillagers) mult = 0.15;
        else if (alignment <= -20) mult = 1.45;
      }

      const val = Math.max(1, w[key] * mult);
      cw[i] = val;
      total += val;
    }

    let roll = Math.random() * total;
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      roll -= cw[i];
      if (roll <= 0) return ACTION_KEYS[i];
    }
    return CREATURE_ACTION.HELP_GATHER;
  }

  _beginNextDecision(c) {
    const action = this._pickWeightedAction();
    c.currentAction = action;
    c.lastAction = action;
    c.lastActionTimer = MEMORY_WINDOW;
    c.actionDone = false;
    c.carryingKind = null;

    if (action === CREATURE_ACTION.HELP_GATHER) {
      const res =
        this.world.findNearestResource(c.x, c.y, 'wood') ||
        this.world.findNearestResource(c.x, c.y, 'food');
      if (res) {
        c.phase = 'approach';
        c.targetId = res.id;
        c.targetX = res.x;
        c.targetY = res.y + 10;
        c.stateTimer = 8.0;
        return;
      }
    }

    if (action === CREATURE_ACTION.STEAL_FOOD) {
      const granary = this.world.findBuildingByType('granary');
      if (granary) {
        c.phase = 'approach';
        c.targetId = granary.id;
        c.targetX = granary.x + 28;
        c.targetY = granary.y + 24;
        c.stateTimer = 8.0;
        return;
      }
    }

    if (action === CREATURE_ACTION.ENTERTAIN || action === CREATURE_ACTION.SCARE_VILLAGER) {
      const villager = this._findRandomVillager();
      if (villager) {
        c.phase = 'approach';
        c.targetId = villager.id;
        c.targetX = villager.x + (c.x < villager.x ? -32 : 32);
        c.targetY = villager.y + 6;
        c.stateTimer = 7.0;
        return;
      }
    }

    // Fallback: free island wander
    this._enterWander(c);
  }

  _enterWander(c) {
    const { cx, cy, rx, ry } = gameState.world.island;
    const angle = Math.random() * Math.PI * 2;
    const dist = 0.25 + Math.random() * 0.45;
    c.phase = 'wander';
    c.currentAction = null;
    c.targetX = cx + Math.cos(angle) * rx * dist;
    c.targetY = cy + Math.sin(angle) * ry * dist;
    c.stateTimer = 2.6 + Math.random() * 1.8;
  }

  _findRandomVillager() {
    const list = gameState.village.villagers;
    if (list.length === 0) return null;
    const idx = Math.floor(Math.random() * list.length);
    return list[idx];
  }

  _findVillagerById(id) {
    const list = gameState.village.villagers;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  _moveToward(c, tx, ty, dt, speed) {
    const dx = tx - c.x;
    const dy = ty - c.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 20) return true;

    const nx = dx / dist;
    const ny = dy / dist;
    const nextX = c.x + nx * speed * dt;
    const nextY = c.y + ny * speed * dt;

    if (this.world.isPointOnIsland(nextX, nextY)) {
      c.x = nextX;
      c.y = nextY;
    } else {
      // Nudge back toward island center if approaching shoreline
      const { cx, cy } = gameState.world.island;
      const ix = cx - c.x;
      const iy = cy - c.y;
      const ilen = Math.hypot(ix, iy) || 1;
      c.x += (ix / ilen) * speed * dt;
      c.y += (iy / ilen) * speed * dt;
    }

    // Determine 4-way facing for sprite sheet walk row
    if (Math.abs(nx) > Math.abs(ny)) {
      c.facingDir = nx >= 0 ? 'right' : 'left';
    } else {
      c.facingDir = ny >= 0 ? 'down' : 'up';
    }

    // Clamp to world bounds
    if (c.x < 36) c.x = 36;
    else if (c.x > WORLD_WIDTH - 36) c.x = WORLD_WIDTH - 36;
    if (c.y < 40) c.y = 40;
    else if (c.y > WORLD_HEIGHT - 36) c.y = WORLD_HEIGHT - 36;

    return false;
  }

  update(dt) {
    const c = gameState.creature;
    if (!c) return;

    // Recover squash/stretch
    c.scaleX += (1 - c.scaleX) * Math.min(1, dt * 10);
    c.scaleY += (1 - c.scaleY) * Math.min(1, dt * 10);

    if (c.happyTimer > 0) c.happyTimer = Math.max(0, c.happyTimer - dt);
    if (c.feedbackTimer > 0) {
      c.feedbackTimer = Math.max(0, c.feedbackTimer - dt);
      if (c.feedbackTimer === 0) c.feedbackType = null;
    }
    if (c.learnSignTimer > 0) {
      c.learnSignTimer = Math.max(0, c.learnSignTimer - dt);
      if (c.learnSignTimer === 0) c.learnSign = null;
    }

    // Decay lastAction memory (keeps memory alive for 10s after action)
    if (c.lastActionTimer > 0 && c.phase !== 'perform') {
      c.lastActionTimer -= dt;
      if (c.lastActionTimer <= 0) {
        c.lastActionTimer = 0;
        c.lastAction = null;
      }
    }

    // Stunned state (after Slap)
    if (c.phase === 'stunned') {
      c.stunTimer -= dt;
      this._setAnim(c, 4, 0, dt, 6.5); // Confused '?' frames (Row 4, cols 0..3)
      if (c.stunTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    c.stateTimer -= dt;

    if (c.phase === 'afraid') {
      this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.45);
      this._setWalkAnim(c, dt, 12.0);
      if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'curious') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.9);
      if (arrived) {
        this._setAnim(c, 4, 0, dt, 4.5); // Curious '?' look
      } else {
        this._setWalkAnim(c, dt, 8.5);
      }
      if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'wander') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.78);
      this._setWalkAnim(c, dt, arrived ? 2.5 : 7.5);
      if (arrived || c.stateTimer <= 0) {
        this._beginNextDecision(c);
      }
      return;
    }

    if (c.phase === 'approach') {
      // Track moving villager if targeting one
      if (
        c.currentAction === CREATURE_ACTION.ENTERTAIN ||
        c.currentAction === CREATURE_ACTION.SCARE_VILLAGER
      ) {
        const v = this._findVillagerById(c.targetId);
        if (v) {
          c.targetX = v.x + (c.x < v.x ? -30 : 30);
          c.targetY = v.y + 6;
        }
      }

      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED);
      this._setWalkAnim(c, dt, 9.0);

      if (arrived) {
        if (c.currentAction === CREATURE_ACTION.HELP_GATHER) {
          // Picked up resource -> carry to Granary
          const granary = this.world.findBuildingByType('granary');
          c.carryingKind = 'wood';
          c.phase = 'carry';
          c.targetX = granary ? granary.x + 24 : gameState.world.island.cx;
          c.targetY = granary ? granary.y + 22 : gameState.world.island.cy;
          c.stateTimer = 8.0;
          this.world.spawnDust(c.x, c.y, 4, '#d4a373');
        } else {
          // Begin performing entertain / steal_food / scare_villager
          c.phase = 'perform';
          c.stateTimer = 2.6;
          c.actionDone = false;
          c.lastAction = c.currentAction;
          c.lastActionTimer = MEMORY_WINDOW;
        }
      } else if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'carry') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.92);
      this._setWalkAnim(c, dt, 8.5);
      if (arrived || c.stateTimer <= 0) {
        // Deposit into Granary to help villagers!
        c.carryingKind = null;
        gameState.village.wood += 12;
        gameState.village.food += 10;
        c.lastAction = CREATURE_ACTION.HELP_GATHER;
        c.lastActionTimer = MEMORY_WINDOW;

        this.world.spawnSpark(c.x, c.y - 44, '#ffe885');
        this.world.spawnDust(c.x, c.y, 5, '#e8dfb8');
        this._boostNearbyVillagerFaith(c.x, c.y, 160, 10);
        this._emitAlignment(5, 'wolf_help_gather');
        this._needPayload.villager = null;
        this._needPayload.amount = 5;
        eventBus.emit('villager:needMet', this._needPayload);

        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'perform') {
      if (c.currentAction === CREATURE_ACTION.ENTERTAIN) {
        this._setAnim(c, 2, 0, dt, 8.0); // Playful spin/swirl (Row 2, cols 0..3)
        if (!c.actionDone && c.stateTimer < 1.6) {
          c.actionDone = true;
          this.world.spawnHeart(c.x, c.y - c.renderH);
          this.world.spawnSpark(c.x - 14, c.y - c.renderH + 8, '#ffe885');
          this._boostNearbyVillagerFaith(c.x, c.y, 150, 12);
          this._emitAlignment(4, 'wolf_entertain');
          this._needPayload.villager = null;
          this._needPayload.amount = 4;
          eventBus.emit('villager:needMet', this._needPayload);
        }
      } else if (c.currentAction === CREATURE_ACTION.STEAL_FOOD) {
        this._setAnim(c, 5, 0, dt, 6.5); // Eating meat leg (Row 5, cols 0..3)
        if (!c.actionDone && c.stateTimer < 1.8) {
          c.actionDone = true;
          gameState.village.food = Math.max(0, gameState.village.food - 10);
          this.world.spawnDust(c.x, c.y - 10, 5, '#f5a623');
          this._emitAlignment(-6, 'wolf_steal_food');
        }
      } else if (c.currentAction === CREATURE_ACTION.SCARE_VILLAGER) {
        this._setAnim(c, 4, 4, dt, 7.5); // Thunderous roar (Row 4, cols 4..7)
        if (!c.actionDone && c.stateTimer < 1.9) {
          c.actionDone = true;
          this.world.spawnDust(c.x, c.y, 7, '#ff8a80');
          this._scarePayload.x = c.x;
          this._scarePayload.y = c.y;
          this._scarePayload.radius = 135;
          eventBus.emit('CREATURE_SCARED_VILLAGER', this._scarePayload);
          this._emitAlignment(-7, 'wolf_scare_villager');
        }
      }

      if (c.stateTimer <= 0) {
        c.lastAction = c.currentAction;
        c.lastActionTimer = MEMORY_WINDOW;
        this._enterWander(c);
      }
    }
  }

  _boostNearbyVillagerFaith(x, y, radius, amount) {
    const villagers = gameState.village.villagers;
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      if (Math.hypot(v.x - x, v.y - y) <= radius) {
        v.faith = Math.min(100, v.faith + amount);
      }
    }
  }

  _setWalkAnim(c, dt, fps) {
    if (c.facingDir === 'down') {
      this._setAnim(c, 0, 0, dt, fps);
    } else if (c.facingDir === 'up') {
      this._setAnim(c, 0, 4, dt, fps);
    } else if (c.facingDir === 'right') {
      this._setAnim(c, 1, 0, dt, fps);
    } else {
      this._setAnim(c, 1, 4, dt, fps);
    }
  }

  _setAnim(c, row, colOffset, dt, fps) {
    c.animRow = row;
    c.animColOffset = colOffset;
    c.animTimer += dt * fps;
    c.animFrame = Math.floor(c.animTimer) % 4;
  }

  /**
   * Renders the White Wolf inside WorldSystem's unified Y-depth sorted pass.
   */
  renderCreature(ctx, c) {
    const alignment = gameState.belief.alignment;
    const isHovered = gameState.godHand.hoveredType === 'creature';
    const happyBounce = c.happyTimer > 0 ? Math.abs(Math.sin(gameState.time * 14)) * 5 : 0;

    // 1. Ground shadow & Alignment aura ring
    ctx.save();
    ctx.fillStyle = 'rgba(12, 28, 18, 0.36)';
    ctx.beginPath();
    ctx.ellipse(c.x, c.y + 2, 30, 13, 0, 0, Math.PI * 2);
    ctx.fill();

    // Dynamic Alignment Aura beneath the Wolf
    if (alignment >= 15) {
      const strength = Math.min(1, (alignment - 15) / 85);
      ctx.fillStyle = `rgba(255, 245, 170, ${(0.18 + strength * 0.24).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 36 + strength * 6, 16 + strength * 3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 248, 200, ${(0.45 + strength * 0.4).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (alignment <= -15) {
      const strength = Math.min(1, (-alignment - 15) / 85);
      ctx.fillStyle = `rgba(210, 35, 65, ${(0.2 + strength * 0.28).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 36 + strength * 6, 16 + strength * 3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 75, 95, ${(0.45 + strength * 0.45).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (isHovered) {
      ctx.strokeStyle = 'rgba(200, 245, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 34, 15, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 2. White Wolf sprite frame (384x256 cell from snow_wolf_master_4frames.webp)
    const img = gameState.assets.images[c.spriteKey];
    const drawX = Math.round(c.x);
    const drawY = Math.round(c.y - happyBounce);

    ctx.save();
    ctx.translate(drawX, drawY);
    ctx.scale(c.scaleX, c.scaleY);

    if (img && img.complete && img.naturalWidth > 0) {
      const sx = (c.animColOffset + c.animFrame) * FRAME_W;
      const sy = c.animRow * FRAME_H;
      ctx.drawImage(
        img,
        sx,
        sy,
        FRAME_W,
        FRAME_H,
        -c.renderW * 0.5,
        -c.renderH + 8,
        c.renderW,
        c.renderH
      );

      // Subtle alignment tint overlay (lightweight alpha glow)
      if (alignment >= 35) {
        ctx.fillStyle = 'rgba(255, 250, 195, 0.14)';
        ctx.beginPath();
        ctx.arc(0, -c.renderH * 0.48, 28, 0, Math.PI * 2);
        ctx.fill();
      } else if (alignment <= -35) {
        ctx.fillStyle = 'rgba(220, 30, 60, 0.18)';
        ctx.beginPath();
        ctx.arc(0, -c.renderH * 0.48, 28, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Pixel-art White Wolf fallback
      ctx.fillStyle = '#e8f4f8';
      ctx.fillRect(-18, -46, 36, 36);
      ctx.fillStyle = '#b0d8e8';
      ctx.fillRect(-14, -14, 28, 12);
    }

    // Carried wood/food bundle visual during help_gather
    if (c.carryingKind) {
      ctx.fillStyle = '#8d5524';
      ctx.fillRect(-10, -c.renderH - 2, 20, 8);
      ctx.fillStyle = '#d4a373';
      ctx.fillRect(6, -c.renderH - 2, 4, 8);
    }

    ctx.restore();

    // 3. Tiny action/feedback indicator above Wolf's head
    this._renderCreatureBadge(ctx, c, drawX, drawY - c.renderH - 6);
  }

  _renderCreatureBadge(ctx, c, x, y) {
    let icon = null;
    if (c.feedbackType === 'confused') {
      icon = 'confused';
    } else if (c.phase === 'stunned' || c.feedbackType === 'slap') {
      icon = 'stun';
    } else if (c.phase === 'afraid' || c.feedbackType === 'afraid') {
      icon = 'scare_villager';
    } else if (c.phase === 'curious' || c.feedbackType === 'curious') {
      icon = 'curious';
    } else if (c.feedbackType === 'pet') {
      icon = 'heart';
    } else if (c.phase === 'perform' || c.phase === 'carry') {
      icon = c.currentAction;
    }

    const ix = Math.round(x);
    const iy = Math.round(y + Math.sin(gameState.time * 5) * 2);

    if (icon) {
      ctx.save();
      ctx.fillStyle = 'rgba(13, 27, 42, 0.78)';
      ctx.fillRect(ix - 9, iy - 8, 18, 15);
      ctx.strokeStyle =
        icon === 'steal_food' || icon === 'scare_villager' || icon === 'stun'
          ? 'rgba(255, 110, 110, 0.7)'
          : 'rgba(255, 240, 175, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(ix - 9, iy - 8, 18, 15);

      if (icon === 'heart' || icon === 'entertain') {
        ctx.fillStyle = '#ff6b81';
        ctx.fillRect(ix - 4, iy - 4, 3, 3);
        ctx.fillRect(ix + 1, iy - 4, 3, 3);
        ctx.fillRect(ix - 5, iy - 2, 10, 3);
        ctx.fillRect(ix - 3, iy + 1, 6, 2);
        ctx.fillRect(ix - 1, iy + 3, 2, 2);
      } else if (icon === 'confused') {
        ctx.fillStyle = '#fff59d';
        ctx.fillRect(ix - 3, iy - 5, 6, 2);
        ctx.fillRect(ix + 1, iy - 3, 2, 2);
        ctx.fillRect(ix - 1, iy - 1, 2, 2);
        ctx.fillRect(ix - 1, iy + 2, 2, 2);
      } else if (icon === 'curious') {
        ctx.fillStyle = '#80f5ff';
        ctx.fillRect(ix - 3, iy - 5, 6, 2);
        ctx.fillRect(ix + 1, iy - 3, 2, 2);
        ctx.fillRect(ix - 1, iy - 1, 2, 2);
        ctx.fillRect(ix - 1, iy + 2, 2, 2);
      } else if (icon === 'stun') {
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(ix - 4, iy - 4, 3, 3);
        ctx.fillRect(ix + 1, iy - 1, 3, 3);
        ctx.fillRect(ix - 2, iy + 2, 2, 2);
      } else if (icon === 'help_gather') {
        ctx.fillStyle = '#8d5524';
        ctx.fillRect(ix - 5, iy - 2, 10, 5);
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(ix + 3, iy - 2, 2, 5);
      } else if (icon === 'steal_food') {
        ctx.fillStyle = '#e67e22';
        ctx.fillRect(ix - 5, iy - 3, 7, 6);
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(ix + 2, iy - 1, 4, 2);
      } else if (icon === 'scare_villager') {
        ctx.fillStyle = '#ff5252';
        ctx.fillRect(ix - 1, iy - 5, 2, 6);
        ctx.fillRect(ix - 1, iy + 2, 2, 2);
      }

      ctx.restore();
    }

    // Crisp pixel '+' or '-' badge when the Wolf just learned from Reward/Punish
    if (c.learnSign && c.learnSignTimer > 0) {
      const lx = ix + (icon ? 16 : 0);
      const ly = Math.round(iy - (1.6 - c.learnSignTimer) * 6);
      ctx.save();
      ctx.fillStyle = 'rgba(13, 27, 42, 0.82)';
      ctx.fillRect(lx - 6, ly - 6, 12, 12);
      if (c.learnSign === '+') {
        ctx.fillStyle = '#76ff03';
        ctx.fillRect(lx - 4, ly - 1, 8, 2);
        ctx.fillRect(lx - 1, ly - 4, 2, 8);
      } else {
        ctx.fillStyle = '#ff5252';
        ctx.fillRect(lx - 4, ly - 1, 8, 2);
      }
      ctx.restore();
    }
  }
}
