import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT, BALANCE_CONFIG } from '../core/gameState.js';

/**
 * Creature AI System — White Wolf (Milestone 8 — v0.8 Visual & AI).
 * - Organic biological growth (`growth`: 0.72 -> 1.45) driven by feeding, care, and seasons
 *   (strictly NO RPG Level/EXP/ATK/DEF per GDD.md NON-GOALS).
 * - Subtle emotional mood (`mood`: 0..1) shaped by petting/feeding vs slapping/neglect.
 * - Autonomous weighted-roulette behavior table:
 *   `help_gather`, `help_build` (Row 6), `entertain`, `steal_food`, `scare_villager`,
 *   plus stamina-driven `sleep` (Row 5 cols 4..7), God Hand direct feeding,
 *   Disciple imitation, and Good-Wolf burning-tree extinguishing.
 * - Time-decay reinforcement learning (`MEMORY_WINDOW = 10s`, `BASE_REWARD = +18`, `BASE_PUNISH = -22`)
 *   + observational learning when watching the player's actions.
 * - Zero allocations inside update() and renderCreature().
 */

export const CREATURE_ACTION = Object.freeze({
  HELP_GATHER: 'help_gather',
  HELP_BUILD: 'help_build',
  ENTERTAIN: 'entertain',
  STEAL_FOOD: 'steal_food',
  SCARE_VILLAGER: 'scare_villager',
});

const ACTION_KEYS = [
  CREATURE_ACTION.HELP_GATHER,
  CREATURE_ACTION.HELP_BUILD,
  CREATURE_ACTION.ENTERTAIN,
  CREATURE_ACTION.STEAL_FOOD,
  CREATURE_ACTION.SCARE_VILLAGER,
];

const SHEET_COLS = 8;
const SHEET_ROWS = 7;
// Ported frame sequences from Bw2pixel-RPG/js/snow_wolf_animator.js (zero GC)
const CUB_WALK_R_CALM = [1, 2, 3];
const CUB_WALK_R_RUN = [0, 1, 2, 3];
const CUB_WALK_L_CALM = [5, 6, 7];
const CUB_WALK_L_RUN = [4, 5, 6, 7];
const CUB_DOWN_L = [0, 1];
const CUB_DOWN_R = [2, 3];
const CUB_UP_L = [4, 5];
const CUB_UP_R = [6, 7];
const CUB_WONDER_COLS = [0, 1, 3]; // Skips abrupt sitting frame col 2
const WALK_SPEED = 66;
const MIN_WEIGHT = 5;
const MAX_WEIGHT = 100;
const MEMORY_WINDOW = 10.0;
const BASE_REWARD = 18;
const BASE_PUNISH = -22;
const MIN_GROWTH = 0.72;
const MAX_GROWTH = 1.45;
const INITIAL_GROWTH = 0.76;
const EVOLVE_GROWTH_THRESHOLD = 1.08; // < 1.08: 4-legged cub | >= 1.08: 2-legged guardian wolf
const INITIAL_MOOD = 0.62;
const WEIGHTS_STORAGE_KEY = 'bw2_pixel_creature_weights_v1';
const META_STORAGE_KEY = 'bw2_pixel_creature_meta_v1';

const DEFAULT_WEIGHTS = Object.freeze({
  help_gather: 22,
  help_build: 18,
  entertain: 26,
  steal_food: 16,
  scare_villager: 16,
});

export class CreatureAISystem {
  /**
   * @param {import('../systems/world.js').WorldSystem} worldSystem
   */
  constructor(worldSystem) {
    this.world = worldSystem;
    this._miracleSystem = null;

    // Pre-allocated buffers & event payloads (zero GC in update loop)
    this._contextWeights = [0, 0, 0, 0, 0];
    this._alignPayload = { delta: 0, reason: '' };
    this._scarePayload = { x: 0, y: 0, radius: 135 };
    this._needPayload = { villager: null, amount: 4 };
    this._learnedPayload = { action: null, delta: 0, newWeight: 0, decay: 0 };
    this._confusedPayload = { reason: 'memory_expired', x: 0, y: 0 };
    this._buildCompletePayload = { building: null };
    this._extinguishPayload = { x: 0, y: 0, saved: 0 };

    this._onPetted = this._onPetted.bind(this);
    this._onSlapped = this._onSlapped.bind(this);
    this._onMiracleCast = this._onMiracleCast.bind(this);
    this._onResourceLanded = this._onResourceLanded.bind(this);
    this._onResourceDelivered = this._onResourceDelivered.bind(this);
    this._onGodHandThrow = this._onGodHandThrow.bind(this);
    this._onSeasonChanged = this._onSeasonChanged.bind(this);
    this._onDiscipleAssigned = this._onDiscipleAssigned.bind(this);
    this._onCallWolf = this._onCallWolf.bind(this);
  }

  setMiracleSystem(miracleSystem) {
    this._miracleSystem = miracleSystem;
  }

  _loadWeights() {
    const weights = {
      help_gather: DEFAULT_WEIGHTS.help_gather,
      help_build: DEFAULT_WEIGHTS.help_build,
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

  _loadMeta() {
    let growth = INITIAL_GROWTH;
    let mood = INITIAL_MOOD;
    try {
      if (typeof localStorage === 'undefined') return { growth, mood };
      const raw = localStorage.getItem(META_STORAGE_KEY);
      if (!raw) return { growth, mood };
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.growth === 'number' && Number.isFinite(parsed.growth)) {
        growth = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, parsed.growth));
      }
      if (parsed && typeof parsed.mood === 'number' && Number.isFinite(parsed.mood)) {
        mood = Math.max(0, Math.min(1, parsed.mood));
      }
    } catch {
      // Ignore
    }
    return { growth, mood };
  }

  _saveMeta(growth, mood) {
    try {
      if (typeof localStorage === 'undefined') return;
      const safeGrowth = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, growth));
      const safeMood = Math.max(0, Math.min(1, mood));
      localStorage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({
          growth: Math.round(safeGrowth * 1000) / 1000,
          mood: Math.round(safeMood * 1000) / 1000,
        })
      );
    } catch {
      // Ignore
    }
  }

  _addGrowth(c, amount) {
    if (!c || amount <= 0) return;
    const prev = c.growth;
    const next = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, c.growth + amount));
    if (next > c.growth + 0.0005) {
      c.growth = next;
      c.renderW = Math.round(108 * c.growth);
      c.renderH = Math.round(72 * c.growth);
      c.hitRadius = Math.round(36 * c.growth);

      // Biological form shift (strictly growth-driven, NO RPG Level/EXP!)
      if (prev < EVOLVE_GROWTH_THRESHOLD && next >= EVOLVE_GROWTH_THRESHOLD && c.wolfForm !== 'twoLegged') {
        c.wolfForm = 'twoLegged';
        c.spriteKey = 'snow_wolf';
        c.scaleX = 1.24;
        c.scaleY = 0.82;
        c.happyTimer = 2.4;
        this.world.spawnSpark(c.x, c.y - c.renderH * 0.5, '#ffe885');
        this.world.spawnSpark(c.x - 20, c.y - c.renderH * 0.7, '#80f5ff');
        this.world.spawnSpark(c.x + 20, c.y - c.renderH * 0.7, '#80f5ff');
        this.world.spawnDust(c.x, c.y, 12, '#fff8c4');
        this.world.spawnHeart(c.x, c.y - c.renderH);
        eventBus.emit('CREATURE_EVOLVED', { x: c.x, y: c.y, form: 'twoLegged', growth: next });
      }

      this._saveMeta(c.growth, c.mood);
    }
  }

  _shiftMood(c, delta, persist = false) {
    if (!c || !delta) return;
    c.mood = Math.max(0, Math.min(1, c.mood + delta));
    if (persist) {
      this._saveMeta(c.growth, c.mood);
    }
  }

  init() {
    const { cx, cy } = gameState.world.island;
    const initialWeights = this._loadWeights();
    const meta = this._loadMeta();
    const initialGrowth = meta.growth;
    const initialForm = initialGrowth >= EVOLVE_GROWTH_THRESHOLD ? 'twoLegged' : 'fourLegged';

    gameState.creature = {
      id: 'wolf_white',
      entityType: 'creature',
      wolfForm: initialForm,
      spriteKey: initialForm === 'twoLegged' ? 'snow_wolf' : 'snow_wolf_cub',
      x: cx + 76,
      y: cy - 58,
      z: 0,
      vx: 0,
      vy: 0,
      scaleX: 1,
      scaleY: 1,
      growth: initialGrowth,
      mood: meta.mood,
      renderW: Math.round(108 * initialGrowth),
      renderH: Math.round(72 * initialGrowth),
      hitRadius: Math.round(36 * initialGrowth),
      grabbed: false,
      stamina: 85,
      // Facing direction: 'down' | 'up' | 'right' | 'left' + horizontal tail-lock sign (-1 | 1)
      facingDir: 'down',
      facingSign: 1,
      animRow: 0,
      animColOffset: 0,
      animTimer: 0,
      animFrame: 0,
      // Learned behavior weight table (persisted via localStorage)
      weights: initialWeights,
      // Learned mini-miracle affinity (0..100, builds by observing player miracles)
      miracleAffinity: { rain: 0, fire: 0, food: 0, heal: 0 },
      miniMiracleCooldown: BALANCE_CONFIG.WOLF_MINI_MIRACLE_CD * 0.6,
      miniMiracleType: null,
      // Active & remembered action
      currentAction: null,
      phase: 'wander', // 'wander' | 'approach' | 'carry' | 'perform' | 'stunned' | 'curious' | 'afraid' | 'sleep' | 'eat_fed' | 'extinguish' | 'mini_miracle'
      lastAction: null,
      lastActionTimer: 0,
      carryingKind: null, // 'wood' | 'food' | null
      targetX: cx + 76,
      targetY: cy - 58,
      targetId: null,
      stateTimer: 1.4,
      fireScanTimer: 1.2,
      actionDone: false,
      happyTimer: 0,
      stunTimer: 0,
      feedbackType: null, // 'pet' | 'slap' | 'curious' | 'afraid' | 'confused' | 'extinguish' | null
      feedbackTimer: 0,
      learnSign: null, // '+' | '-' | null
      learnSignTimer: 0,
    };

    this.destroy();
    this._unsubs = [
      eventBus.on('CREATURE_PETTED', this._onPetted),
      eventBus.on('CREATURE_SLAPPED', this._onSlapped),
      eventBus.on('MIRACLE_CAST', this._onMiracleCast),
      eventBus.on('world:resourceLanded', this._onResourceLanded),
      eventBus.on('village:resourceDelivered', this._onResourceDelivered),
      eventBus.on('godhand:throw', this._onGodHandThrow),
      eventBus.on('SEASON_CHANGED', this._onSeasonChanged),
      eventBus.on('villager:discipleAssigned', this._onDiscipleAssigned),
      eventBus.on('GODHAND_CALL_WOLF', this._onCallWolf),
    ];
  }

  destroy() {
    if (!this._unsubs) return;
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  _observeWeightNudge(c, action, delta) {
    if (!c || c.weights[action] === undefined) return;
    c.weights[action] = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, c.weights[action] + delta));
    this._saveWeights(c.weights);
    c.learnSign = delta > 0 ? '+' : '-';
    c.learnSignTimer = 1.2;
  }

  _onSeasonChanged() {
    const c = gameState.creature;
    if (!c) return;
    // Steady biological growth across seasons
    this._addGrowth(c, 0.045);
  }

  /**
   * Direct God Hand feeding: dropping a food bundle near the Wolf lets him eat,
   * grow larger, recover stamina, and reduces his urge to steal from the Granary.
   */
  _onResourceLanded(payload) {
    const c = gameState.creature;
    if (!c || !payload || !payload.resource) return;
    const r = payload.resource;
    if (r.kind !== 'food' || r.grabbed || r.inWater) return;
    if (c.phase === 'stunned' || c.phase === 'afraid') return;

    if (Math.hypot(r.x - c.x, r.y - c.y) <= Math.max(95, c.hitRadius * 2.4)) {
      if (this.world._relocateResourceToOutskirts) {
        this.world._relocateResourceToOutskirts(r);
      }
      c.phase = 'eat_fed';
      c.currentAction = null;
      c.carryingKind = null;
      c.stateTimer = 2.4;
      c.stamina = Math.min(100, c.stamina + 28);
      c.happyTimer = 1.6;
      c.scaleX = 1.16;
      c.scaleY = 0.88;

      // Growing bigger from being well-fed + less likely to steal from village
      this._addGrowth(c, 0.08);
      this._shiftMood(c, 0.2, true);
      this._observeWeightNudge(c, CREATURE_ACTION.STEAL_FOOD, -6);

      this.world.spawnHeart(c.x, c.y - c.renderH);
      this.world.spawnSpark(c.x + 12, c.y - c.renderH + 8, '#ffe885');
      this._emitAlignment(4, 'feed_creature');
    }
  }

  /**
   * Observational Learning: watching the player deliver resources teaches helpfulness.
   */
  _onResourceDelivered(payload) {
    const c = gameState.creature;
    if (!c || !payload || c.phase === 'stunned' || c.phase === 'sleep') return;
    if (Math.hypot(c.x - payload.x, c.y - payload.y) <= 280) {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 3);
      if (this.world.findUnfinishedBuilding()) {
        this._observeWeightNudge(c, CREATURE_ACTION.HELP_BUILD, 4);
      }
    }
  }

  /**
   * Observational Learning: watching the player throw a villager teaches intimidation.
   */
  _onGodHandThrow(payload) {
    const c = gameState.creature;
    if (!c || !payload || payload.targetType !== 'villager' || !payload.target) return;
    if (Math.hypot(c.x - payload.target.x, c.y - payload.target.y) <= 320) {
      this._observeWeightNudge(c, CREATURE_ACTION.SCARE_VILLAGER, 5);
    }
  }

  /**
   * Imitation Learning: when the player assigns a Disciple nearby, the Wolf curiously
   * trots over to observe and nudges the matching helpful weight.
   */
  _onDiscipleAssigned(payload) {
    const c = gameState.creature;
    if (!c || !payload || !payload.villager) return;
    if (
      c.phase === 'stunned' ||
      c.phase === 'afraid' ||
      c.phase === 'sleep' ||
      c.phase === 'eat_fed' ||
      c.phase === 'extinguish'
    ) {
      return;
    }

    const v = payload.villager;
    if (Math.hypot(c.x - v.x, c.y - v.y) > 340) return;

    if (payload.role === 'build') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_BUILD, 2);
    } else if (payload.role === 'wood' || payload.role === 'stone') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 2);
    } else if (payload.role === 'farm') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 1);
    } else {
      return;
    }

    c.phase = 'curious';
    c.currentAction = null;
    c.actionDone = false;
    c.carryingKind = null;
    c.targetX = v.x + (c.x < v.x ? -34 : 34);
    c.targetY = v.y + 10;
    c.stateTimer = 2.4;
    c.feedbackType = 'curious';
    c.feedbackTimer = 2.0;
    this.world.spawnSpark(c.x, c.y - c.renderH, '#80f5ff');
  }

  _onCallWolf(payload) {
    const c = gameState.creature;
    if (!c || !payload) return;
    if (c.phase === 'stunned' || c.phase === 'afraid') return;
    if (c.phase === 'sleep') {
      // Gentle ear twitch without forcibly waking a resting Wolf
      c.scaleX = 1.08;
      c.scaleY = 0.94;
      return;
    }
    c.phase = 'curious';
    c.currentAction = null;
    c.actionDone = false;
    c.carryingKind = null;
    c.targetX = payload.x;
    c.targetY = payload.y;
    c.stateTimer = 4.5;
    c.feedbackType = 'curious';
    c.feedbackTimer = 2.0;
    this.world.spawnSpark(c.x, c.y - c.renderH, '#ffe885');
  }

  _onMiracleCast(payload) {
    const c = gameState.creature;
    if (!c || !payload || c.phase === 'stunned') return;

    const dx = c.x - payload.x;
    const dy = c.y - payload.y;
    const dist = Math.hypot(dx, dy);

    // Build hidden mini-miracle affinity when watching the player cast nearby
    if (dist <= 320 && c.miracleAffinity && c.miracleAffinity[payload.type] !== undefined) {
      c.miracleAffinity[payload.type] = Math.min(100, c.miracleAffinity[payload.type] + 12);
    }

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
      this._observeWeightNudge(c, CREATURE_ACTION.SCARE_VILLAGER, 4);
    } else if (payload.type === 'heal' && dist <= 320) {
      c.happyTimer = 1.6;
      c.feedbackType = 'pet';
      c.feedbackTimer = 1.8;
      this.world.spawnSpark(c.x, c.y - c.renderH, '#69f0ae');
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 3);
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
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 3);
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
    return (
      action === CREATURE_ACTION.HELP_GATHER ||
      action === CREATURE_ACTION.HELP_BUILD ||
      action === CREATURE_ACTION.ENTERTAIN
    );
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
    } else if (c.phase !== 'stunned' && c.phase !== 'sleep') {
      this._emitConfused(c);
    }

    if (c.phase !== 'stunned') {
      c.happyTimer = 1.5;
      c.scaleX = 1.14;
      c.scaleY = 0.88;
      this._addGrowth(c, 0.014);
      this._shiftMood(c, 0.16, true);
    }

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

    const wasSleeping = c.phase === 'sleep';
    const hasMemory = Boolean(c.lastAction && c.lastActionTimer > 0 && c.weights[c.lastAction] !== undefined);
    const rememberedAction = hasMemory ? c.lastAction : null;

    if (hasMemory) {
      this._applyLearning(c, rememberedAction, BASE_PUNISH);
    } else {
      this._emitConfused(c);
    }

    c.phase = 'stunned';
    c.currentAction = null;
    c.actionDone = false;
    c.stunTimer = 1.9;
    c.carryingKind = null;
    c.feedbackType = hasMemory ? 'slap' : 'confused';
    c.feedbackTimer = 1.8;
    c.scaleX = 0.84;
    c.scaleY = 1.16;
    this._shiftMood(c, wasSleeping ? -0.3 : -0.24, true);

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

    if (!wasSleeping && this._isEvilAction(rememberedAction)) {
      this._emitAlignment(3, 'slap_evil_discipline');
    } else {
      this._emitAlignment(-10, wasSleeping ? 'slap_sleeping' : 'slap_cruel');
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
        if (village.wood < 12 || village.food < 14) mult = 1.22;
        else if (village.food >= 45 && village.wood >= 24 && !hasUnfinished) mult = 0.62;
      } else if (key === CREATURE_ACTION.HELP_BUILD) {
        if (!hasUnfinished) mult = 0.0;
        else if (alignment >= 10) mult = 1.25;
      } else if (key === CREATURE_ACTION.ENTERTAIN) {
        if (!hasVillagers) mult = 0.15;
        else if (village.food >= 45) mult = alignment >= 20 ? 1.45 : 1.25;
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

      const val = mult <= 0 ? 0 : Math.max(1, w[key] * mult);
      cw[i] = val;
      total += val;
    }

    if (total <= 0) return CREATURE_ACTION.HELP_GATHER;

    let roll = Math.random() * total;
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      roll -= cw[i];
      if (roll <= 0) return ACTION_KEYS[i];
    }
    return CREATURE_ACTION.HELP_GATHER;
  }

  /**
   * Prefers resources outside the Influence Ring so the Wolf acts as an extended hand.
   */
  _findGatherTarget(c) {
    const resources = gameState.world.resources;
    let outerBest = null;
    let outerDist = Infinity;
    let anyBest = null;
    let anyDist = Infinity;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.grabbed || r.inWater || r.burning || r.stage === 'stump') continue;
      if (r.kind !== 'wood' && r.kind !== 'food') continue;
      const d = Math.hypot(r.x - c.x, r.y - c.y);
      if (d < anyDist) {
        anyDist = d;
        anyBest = r;
      }
      if (this.world.isPointInInfluence && !this.world.isPointInInfluence(r.x, r.y)) {
        if (d < outerDist) {
          outerDist = d;
          outerBest = r;
        }
      }
    }

    return outerBest || anyBest;
  }

  _findBurningTree(c) {
    const resources = gameState.world.resources;
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (!r.burning || r.grabbed || r.inWater) continue;
      const d = Math.hypot(r.x - c.x, r.y - c.y);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    return best;
  }

  _findResourceById(id) {
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      if (resources[i].id === id) return resources[i];
    }
    return null;
  }

  _tryStartExtinguish(c) {
    if (gameState.belief.alignment < 15) return false;
    const burning = this._findBurningTree(c);
    if (!burning) return false;
    c.phase = 'extinguish';
    c.currentAction = null;
    c.actionDone = false;
    c.carryingKind = null;
    c.targetId = burning.id;
    c.targetX = burning.x;
    c.targetY = burning.y + 14;
    c.stateTimer = 9.0;
    c.feedbackType = 'extinguish';
    c.feedbackTimer = 2.0;
    return true;
  }

  _tryStartMiniMiracle(c) {
    if (!this._miracleSystem || c.stamina < 45 || c.miniMiracleCooldown > 0) return false;
    const aff = c.miracleAffinity;
    if (!aff) return false;

    let bestType = null;
    let bestVal = 44;
    if (aff.rain > bestVal) { bestVal = aff.rain; bestType = 'rain'; }
    if (aff.heal > bestVal) { bestVal = aff.heal; bestType = 'heal'; }
    if (aff.food > bestVal) { bestVal = aff.food; bestType = 'food'; }
    if (aff.fire > bestVal && gameState.belief.alignment <= -15) { bestVal = aff.fire; bestType = 'fire'; }
    if (!bestType || Math.random() > 0.25) return false;

    c.phase = 'mini_miracle';
    c.miniMiracleType = bestType;
    c.actionDone = false;
    c.currentAction = null;
    c.stateTimer = 1.65;
    c.feedbackType = bestType === 'fire' ? 'scare_villager' : 'curious';
    c.feedbackTimer = 1.8;
    return true;
  }

  _beginNextDecision(c) {
    // Good Wolf rushes to extinguish burning summer trees autonomously
    if (this._tryStartExtinguish(c)) {
      return;
    }

    // Trained Wolf occasionally casts a learned Mini-Miracle
    if (this._tryStartMiniMiracle(c)) {
      return;
    }

    // Nap when tired (uses Row 5 cols 4..7 sleeping sprite!) — sad Wolves rest a bit sooner
    const sleepThreshold = c.mood < 0.28 ? 38 : 24;
    if (c.stamina <= sleepThreshold) {
      const shrine = this.world.findBuildingByType('shrine');
      c.phase = 'sleep';
      c.currentAction = null;
      c.carryingKind = null;
      c.targetX = shrine ? shrine.x + 56 : c.x;
      c.targetY = shrine ? shrine.y + 34 : c.y;
      c.stateTimer = c.mood < 0.28 ? 7.5 : 6.5;
      return;
    }

    // Sad Wolf tends to wander quietly away more often
    if (c.mood < 0.28 && Math.random() < 0.45) {
      this._enterWander(c);
      return;
    }

    const action = this._pickWeightedAction();
    c.currentAction = action;
    c.lastAction = action;
    c.lastActionTimer = MEMORY_WINDOW;
    c.actionDone = false;
    c.carryingKind = null;

    if (action === CREATURE_ACTION.HELP_GATHER) {
      const res = this._findGatherTarget(c);
      if (res) {
        c.phase = 'approach';
        c.targetId = res.id;
        c.targetX = res.x;
        c.targetY = res.y + 10;
        c.stateTimer = 10.0;
        return;
      }
    }

    if (action === CREATURE_ACTION.HELP_BUILD) {
      const site = this.world.findUnfinishedBuilding();
      if (site) {
        c.phase = 'approach';
        c.targetId = site.id;
        c.targetX = site.x + (c.x < site.x ? -38 : 38);
        c.targetY = site.y + 16;
        c.stateTimer = 9.0;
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

    this._enterWander(c);
  }

  _enterWander(c) {
    const { cx, cy, rx, ry } = gameState.world.island;
    const angle = Math.random() * Math.PI * 2;
    const dist = 0.25 + Math.random() * 0.5;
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
    if (dist <= 22) return true;

    // Larger wolves stride slightly heavier yet steady; mood gently nudges pace
    const moodSpeed = c.mood < 0.28 ? 0.84 : c.mood > 0.78 ? 1.08 : 1.0;
    const sizeSpeed = speed * (1.08 - (c.growth - MIN_GROWTH) * 0.16) * moodSpeed;
    const nx = dx / dist;
    const ny = dy / dist;
    const nextX = c.x + nx * sizeSpeed * dt;
    const nextY = c.y + ny * sizeSpeed * dt;

    if (this.world.isPointOnIsland(nextX, nextY)) {
      c.x = nextX;
      c.y = nextY;
    } else {
      const { cx, cy } = gameState.world.island;
      const ix = cx - c.x;
      const iy = cy - c.y;
      const ilen = Math.hypot(ix, iy) || 1;
      c.x += (ix / ilen) * sizeSpeed * dt;
      c.y += (iy / ilen) * sizeSpeed * dt;
    }

    // Direction hysteresis (ported from Bw2pixel-RPG/js/snow_wolf_animator.js)
    // Prevents flickering between horizontal/vertical rows near 45-degree diagonals.
    const adx = Math.abs(nx);
    const ady = Math.abs(ny);
    if (adx > 0.2 && (ady <= adx * 1.45 || adx > 0.55)) {
      c.facingSign = nx >= 0 ? 1 : -1;
    }
    const prev = c.facingDir;
    if (prev === 'left' || prev === 'right') {
      if (ady > adx * 1.38) {
        c.facingDir = ny >= 0 ? 'down' : 'up';
      } else if (adx > 0.22) {
        c.facingDir = nx >= 0 ? 'right' : 'left';
      }
    } else if (adx > ady * 1.38) {
      c.facingDir = nx >= 0 ? 'right' : 'left';
    } else if (ady > 0.22) {
      c.facingDir = ny >= 0 ? 'down' : 'up';
    }

    if (c.x < 36) c.x = 36;
    else if (c.x > WORLD_WIDTH - 36) c.x = WORLD_WIDTH - 36;
    if (c.y < 40) c.y = 40;
    else if (c.y > WORLD_HEIGHT - 36) c.y = WORLD_HEIGHT - 36;

    return false;
  }

  update(dt) {
    const c = gameState.creature;
    if (!c) return;

    c.scaleX += (1 - c.scaleX) * Math.min(1, dt * 10);
    c.scaleY += (1 - c.scaleY) * Math.min(1, dt * 10);

    // Gentle mood drift back toward baseline (neglect fades extremes slowly)
    if (c.mood > 0.55) {
      c.mood = Math.max(0.55, c.mood - dt * 0.004);
    } else if (c.mood < 0.55) {
      c.mood = Math.min(0.55, c.mood + dt * 0.0025);
    }

    if (c.happyTimer > 0) c.happyTimer = Math.max(0, c.happyTimer - dt);
    if (c.miniMiracleCooldown > 0) c.miniMiracleCooldown = Math.max(0, c.miniMiracleCooldown - dt);
    if (c.feedbackTimer > 0) {
      c.feedbackTimer = Math.max(0, c.feedbackTimer - dt);
      if (c.feedbackTimer === 0) c.feedbackType = null;
    }
    if (c.learnSignTimer > 0) {
      c.learnSignTimer = Math.max(0, c.learnSignTimer - dt);
      if (c.learnSignTimer === 0) c.learnSign = null;
    }

    // Stamina drain / recovery
    if (c.phase === 'sleep') {
      c.stamina = Math.min(100, c.stamina + dt * 12);
    } else {
      c.stamina = Math.max(0, c.stamina - dt * 1.15);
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
      this._setWonderAnim(c, dt, 4.8);
      if (c.stunTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    c.stateTimer -= dt;

    // Sleep state (Row 5, cols 4..7)
    if (c.phase === 'sleep') {
      this._setAnim(c, 5, 4, dt, 3.2);
      if (c.stamina >= 90 || c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    // Eating food dropped by God Hand (Row 5, cols 0..3)
    if (c.phase === 'eat_fed') {
      this._setAnim(c, 5, 0, dt, 6.5);
      if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    // Learned autonomous Mini-Miracle cast (Row 2 swirl for Good, Row 4 roar for Fire)
    if (c.phase === 'mini_miracle') {
      const mType = c.miniMiracleType || 'rain';
      if (mType === 'fire') {
        this._setAnim(c, 4, 4, dt, 7.5);
      } else {
        this._setAnim(c, 2, 0, dt, 8.0);
      }
      if (!c.actionDone && c.stateTimer < 0.85) {
        c.actionDone = true;
        c.miniMiracleCooldown = BALANCE_CONFIG.WOLF_MINI_MIRACLE_CD;
        if (this._miracleSystem && this._miracleSystem.castMiniMiracle) {
          let tx = c.x;
          let ty = c.y;
          if (mType === 'rain' && gameState.world.farms && gameState.world.farms.length > 0) {
            tx = gameState.world.farms[0].x;
            ty = gameState.world.farms[0].y;
          }
          this._miracleSystem.castMiniMiracle(mType, tx, ty);
        }
        c.stamina = Math.max(0, c.stamina - 14);
        this.world.spawnSpark(c.x, c.y - c.renderH, '#ffe885');
      }
      if (c.stateTimer <= 0) {
        c.miniMiracleType = null;
        this._enterWander(c);
      }
      return;
    }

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
        this._setWonderAnim(c, dt, 3.4);
      } else {
        this._setWalkAnim(c, dt, 8.5, false);
      }
      if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'extinguish') {
      const burning = this._findResourceById(c.targetId);
      if (!burning || !burning.burning || burning.grabbed || burning.inWater) {
        this._enterWander(c);
        return;
      }

      c.targetX = burning.x;
      c.targetY = burning.y + 14;
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.18);
      this._setWalkAnim(c, dt, 10.5, false);

      if (arrived) {
        const saved = this.world.extinguishTreesInRadius
          ? this.world.extinguishTreesInRadius(burning.x, burning.y, 90)
          : 0;
        if (saved > 0) {
          this.world.spawnSpark(burning.x, burning.y - 28, '#80f5ff');
          this.world.spawnDust(burning.x, burning.y - 10, 6, '#e0f7fa');
          this._boostNearbyVillagerFaith(burning.x, burning.y, 180, 12);
          this._emitAlignment(5, 'wolf_extinguish_fire');
          this._shiftMood(c, 0.08);
          c.happyTimer = 1.2;
          this._addGrowth(c, 0.015);
          this._needPayload.villager = null;
          this._needPayload.amount = 6;
          eventBus.emit('villager:needMet', this._needPayload);
          this._extinguishPayload.x = burning.x;
          this._extinguishPayload.y = burning.y;
          this._extinguishPayload.saved = saved;
          eventBus.emit('CREATURE_EXTINGUISHED', this._extinguishPayload);
        }
        this._enterWander(c);
      } else if (c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    if (c.phase === 'wander') {
      c.fireScanTimer -= dt;
      if (c.fireScanTimer <= 0) {
        c.fireScanTimer = 1.5;
        if (this._tryStartExtinguish(c)) {
          return;
        }
      }
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.78);
      this._setWalkAnim(c, dt, arrived ? 2.5 : 7.5, arrived);
      if (arrived || c.stateTimer <= 0) {
        this._beginNextDecision(c);
      }
      return;
    }

    if (c.phase === 'approach') {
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
          const granary = this.world.findBuildingByType('granary');
          const res = this._findResourceById(c.targetId);
          c.carryingKind = res && res.kind === 'food' ? 'food' : 'wood';
          c.phase = 'carry';
          c.targetX = granary ? granary.x + 24 : gameState.world.island.cx;
          c.targetY = granary ? granary.y + 22 : gameState.world.island.cy;
          c.stateTimer = 10.0;
          this.world.spawnDust(c.x, c.y, 4, c.carryingKind === 'food' ? '#f4c542' : '#d4a373');
        } else {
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
        const carried = c.carryingKind || 'wood';
        c.carryingKind = null;
        const carryScale = c.growth >= 1.2 ? 1.35 : 1.0;
        if (carried === 'food') {
          gameState.village.food += Math.round(6 * carryScale);
        } else {
          gameState.village.wood += Math.round(7 * carryScale);
        }
        c.lastAction = CREATURE_ACTION.HELP_GATHER;
        c.lastActionTimer = MEMORY_WINDOW;
        this._addGrowth(c, 0.012);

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
      if (c.currentAction === CREATURE_ACTION.HELP_BUILD) {
        this._setAnim(c, 6, 0, dt, 7.5); // Hammering / Helping build (Row 6, cols 0..3)
        if (!c.actionDone && c.stateTimer < 1.4) {
          c.actionDone = true;
          const site = this.world.findUnfinishedBuilding();
          if (site) {
            const boost = Math.round(18 * c.growth);
            site.progress = Math.min(site.maxProgress, site.progress + boost);
            this.world.spawnDust(site.x, site.y - 8, 6, '#ffe082');
            this.world.spawnSpark(site.x, site.y - 36, '#ffe885');
            if (site.progress >= site.maxProgress && !site.built) {
              site.built = true;
              this._buildCompletePayload.building = site;
              eventBus.emit('village:buildingCompleted', this._buildCompletePayload);
            }
            this._boostNearbyVillagerFaith(site.x, site.y, 170, 12);
            this._emitAlignment(6, 'wolf_help_build');
            this._addGrowth(c, 0.015);
          }
        }
      } else if (c.currentAction === CREATURE_ACTION.ENTERTAIN) {
        this._setAnim(c, 2, 0, dt, 8.0);
        if (!c.actionDone && c.stateTimer < 1.6) {
          c.actionDone = true;
          this.world.spawnHeart(c.x, c.y - c.renderH);
          this.world.spawnSpark(c.x - 14, c.y - c.renderH + 8, '#ffe885');
          this._boostNearbyVillagerFaith(c.x, c.y, 160, 12);
          this._emitAlignment(4, 'wolf_entertain');
          this._shiftMood(c, 0.05);
          this._needPayload.villager = null;
          this._needPayload.amount = 4;
          eventBus.emit('villager:needMet', this._needPayload);
        }
      } else if (c.currentAction === CREATURE_ACTION.STEAL_FOOD) {
        this._setAnim(c, 5, 0, dt, 6.5);
        if (!c.actionDone && c.stateTimer < 1.8) {
          c.actionDone = true;
          gameState.village.food = Math.max(0, gameState.village.food - 10);
          this.world.spawnDust(c.x, c.y - 10, 5, '#f5a623');
          this._addGrowth(c, 0.018);
          this._emitAlignment(-6, 'wolf_steal_food');
        }
      } else if (c.currentAction === CREATURE_ACTION.SCARE_VILLAGER) {
        this._setAnim(c, 4, 4, dt, 7.5);
        if (!c.actionDone && c.stateTimer < 1.9) {
          c.actionDone = true;
          this.world.spawnDust(c.x, c.y, 7, '#ff8a80');
          this._scarePayload.x = c.x;
          this._scarePayload.y = c.y;
          this._scarePayload.radius = Math.round(135 * c.growth);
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

  _setWalkAnim(c, dt, fps, isIdlePose = false) {
    const isUrgent = c.phase === 'afraid' || c.phase === 'extinguish' || c.phase === 'follow_call';
    const isCub = c.wolfForm === 'fourLegged';
    const sign = c.facingSign < 0 ? -1 : 1;

    if (c.facingDir === 'down') {
      if (isCub) {
        const cols = sign < 0 ? CUB_DOWN_L : CUB_DOWN_R;
        this._setAnimSeq(c, 0, cols, dt, isUrgent ? 6.5 : 5.0, isIdlePose);
      } else {
        this._setAnim(c, 0, 0, dt, isIdlePose ? 0 : fps);
        if (isIdlePose) c.animFrame = 0;
      }
      return;
    }

    if (c.facingDir === 'up') {
      if (isCub) {
        const cols = sign < 0 ? CUB_UP_L : CUB_UP_R;
        this._setAnimSeq(c, 0, cols, dt, isUrgent ? 6.5 : 5.0, isIdlePose);
      } else {
        this._setAnim(c, 0, 4, dt, isIdlePose ? 0 : fps);
        if (isIdlePose) c.animFrame = 0;
      }
      return;
    }

    // Horizontal walk: Right (cols 0..3) / Left (cols 4..7)
    if (isCub) {
      const cols =
        c.facingDir === 'right'
          ? isUrgent
            ? CUB_WALK_R_RUN
            : CUB_WALK_R_CALM
          : isUrgent
            ? CUB_WALK_L_RUN
            : CUB_WALK_L_CALM;
      this._setAnimSeq(c, 1, cols, dt, isUrgent ? 9.0 : 6.2, isIdlePose);
    } else {
      const colOffset = c.facingDir === 'right' ? 0 : 4;
      this._setAnim(c, 1, colOffset, dt, isIdlePose ? 0 : isUrgent ? 9.0 : 6.8);
      if (isIdlePose) c.animFrame = 0;
    }
  }

  _setWonderAnim(c, dt, fps) {
    if (c.wolfForm === 'fourLegged') {
      this._setAnimSeq(c, 4, CUB_WONDER_COLS, dt, fps, false);
    } else {
      this._setAnim(c, 4, 0, dt, fps);
    }
  }

  _setAnimSeq(c, row, cols, dt, fps, isIdlePose) {
    c.animRow = row;
    c.animColOffset = 0;
    if (isIdlePose) {
      c.animFrame = cols[0];
      return;
    }
    c.animTimer += dt * fps;
    c.animFrame = cols[Math.floor(c.animTimer) % cols.length];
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
    const happyBounce =
      c.happyTimer > 0
        ? Math.abs(Math.sin(gameState.time * 14)) * 5
        : c.mood > 0.78
          ? Math.abs(Math.sin(gameState.time * 7)) * 2.5
          : 0;
    const sadDroop = c.mood < 0.28 && c.phase !== 'stunned' ? 3 : 0;
    const g = c.growth || 1;

    // 1. Ground shadow & Alignment aura ring scaled by growth
    const sunDx = this.world.getSunShadowOffsetX ? this.world.getSunShadowOffsetX() * 0.65 * g : 0;
    ctx.save();
    ctx.fillStyle = 'rgba(12, 28, 18, 0.36)';
    ctx.beginPath();
    ctx.ellipse(c.x + sunDx, c.y + 2, 30 * g, 13 * g, 0, 0, Math.PI * 2);
    ctx.fill();

    if (alignment >= 15) {
      const strength = Math.min(1, (alignment - 15) / 85);
      ctx.fillStyle = `rgba(255, 245, 170, ${(0.18 + strength * 0.24).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, (36 + strength * 6) * g, (16 + strength * 3) * g, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 248, 200, ${(0.45 + strength * 0.4).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (alignment <= -15) {
      const strength = Math.min(1, (-alignment - 15) / 85);
      ctx.fillStyle = `rgba(210, 35, 65, ${(0.2 + strength * 0.28).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, (36 + strength * 6) * g, (16 + strength * 3) * g, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 75, 95, ${(0.45 + strength * 0.45).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (isHovered) {
      ctx.strokeStyle = 'rgba(200, 245, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 34 * g, 15 * g, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 2. White Wolf sprite frame scaled smoothly by c.growth (cub 4-legged -> adult 2-legged)
    const img = gameState.assets.images[c.spriteKey] || gameState.assets.images.snow_wolf;
    const drawX = Math.round(c.x);
    const drawY = Math.round(c.y - happyBounce + sadDroop);

    ctx.save();
    ctx.translate(drawX, drawY);
    ctx.scale(c.scaleX, c.scaleY);

    if (img && img.complete && img.naturalWidth > 0) {
      // Dynamic cell size prevents mis-cropping if a stale SW cache serves a different sheet resolution.
      const cellW = img.naturalWidth / SHEET_COLS;
      const cellH = img.naturalHeight / SHEET_ROWS;
      const sx = Math.round((c.animColOffset + c.animFrame) * cellW);
      const sy = Math.round(c.animRow * cellH);
      const dstW = Math.round(c.renderW);
      const dstH = Math.round(c.renderH);
      // Both sheets have exact 13/256 (~5.1%) transparent foot padding below the paws.
      const footPad = Math.round(dstH * (13 / 256));
      const dstX = Math.round(-dstW * 0.5);
      const dstY = Math.round(-dstH + footPad);
      ctx.drawImage(
        img,
        sx,
        sy,
        Math.round(cellW),
        Math.round(cellH),
        dstX,
        dstY,
        dstW,
        dstH
      );

      if (alignment >= 35) {
        ctx.fillStyle = 'rgba(255, 250, 195, 0.14)';
        ctx.beginPath();
        ctx.arc(0, -dstH * 0.48, 28 * g, 0, Math.PI * 2);
        ctx.fill();
      } else if (alignment <= -35) {
        ctx.fillStyle = 'rgba(220, 30, 60, 0.18)';
        ctx.beginPath();
        ctx.arc(0, -dstH * 0.48, 28 * g, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = '#e8f4f8';
      ctx.fillRect(Math.round(-18 * g), Math.round(-46 * g), Math.round(36 * g), Math.round(36 * g));
      ctx.fillStyle = '#b0d8e8';
      ctx.fillRect(Math.round(-14 * g), Math.round(-14 * g), Math.round(28 * g), Math.round(12 * g));
    }

    if (c.carryingKind) {
      if (c.carryingKind === 'food') {
        ctx.fillStyle = '#e67e22';
        ctx.fillRect(-9, -c.renderH - 2, 18, 9);
        ctx.fillStyle = '#ffd97d';
        ctx.fillRect(-6, -c.renderH - 4, 12, 4);
      } else {
        ctx.fillStyle = '#8d5524';
        ctx.fillRect(-10, -c.renderH - 2, 20, 8);
        ctx.fillStyle = '#d4a373';
        ctx.fillRect(6, -c.renderH - 2, 4, 8);
      }
    }

    ctx.restore();

    // 3. Tiny action/feedback indicator above Wolf's head
    this._renderCreatureBadge(ctx, c, drawX, drawY - c.renderH - 6);
  }

  _renderCreatureBadge(ctx, c, x, y) {
    let icon = null;
    const hasBakedQuestion = c.animRow === 4 && c.animColOffset === 0;
    const hasBakedSleepZ = c.animRow === 5 && c.animColOffset === 4;
    if (c.feedbackType === 'confused') {
      icon = hasBakedQuestion ? null : 'confused';
    } else if (c.phase === 'stunned' || c.feedbackType === 'slap') {
      icon = 'stun';
    } else if (c.phase === 'afraid' || c.feedbackType === 'afraid') {
      icon = 'scare_villager';
    } else if (c.phase === 'curious' || c.feedbackType === 'curious') {
      icon = hasBakedQuestion ? null : 'curious';
    } else if (c.phase === 'extinguish' || c.feedbackType === 'extinguish') {
      icon = 'extinguish';
    } else if (c.phase === 'sleep') {
      icon = hasBakedSleepZ ? null : 'sleep';
    } else if (c.feedbackType === 'pet' || c.phase === 'eat_fed') {
      icon = 'heart';
    } else if (c.phase === 'perform' || c.phase === 'carry') {
      icon = c.currentAction;
    } else if (c.mood < 0.28) {
      icon = 'sad';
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
          : icon === 'extinguish' || icon === 'sad'
            ? 'rgba(128, 222, 255, 0.75)'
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
      } else if (icon === 'extinguish') {
        ctx.fillStyle = '#4fc3f7';
        ctx.fillRect(ix - 1, iy - 5, 2, 3);
        ctx.fillRect(ix - 3, iy - 2, 6, 3);
        ctx.fillRect(ix - 4, iy + 1, 8, 2);
        ctx.fillStyle = '#e1f5fe';
        ctx.fillRect(ix - 2, iy - 1, 2, 2);
      } else if (icon === 'sad') {
        ctx.fillStyle = '#90caf9';
        ctx.fillRect(ix - 4, iy - 3, 2, 2);
        ctx.fillRect(ix + 2, iy - 3, 2, 2);
        ctx.fillRect(ix - 3, iy + 1, 6, 1);
        ctx.fillRect(ix - 4, iy + 2, 2, 1);
        ctx.fillRect(ix + 2, iy + 2, 2, 1);
      } else if (icon === 'sleep') {
        ctx.fillStyle = '#b3e5fc';
        ctx.fillRect(ix - 4, iy - 4, 6, 2);
        ctx.fillRect(ix - 1, iy - 2, 2, 2);
        ctx.fillRect(ix - 4, iy, 6, 2);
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
      } else if (icon === 'help_gather' || icon === 'help_build') {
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
