import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT, BALANCE_CONFIG } from '../core/gameState.js';
import {
  getCreatureActionLabel,
  computeLandmarkBonuses,
  cycleLeashMode,
  getLeashMeta,
  selectSlidingMemoryAction,
  evaluateCreatureBDI,
} from '../core/balance.js';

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

export const CREATURE_ARCHETYPE = Object.freeze({
  NEUTRAL: 'neutral',
  GUARDIAN: 'guardian',
  TRICKSTER: 'trickster',
  TYRANT: 'tyrant',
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
const CUB_UP_L = [6, 7];
const CUB_UP_R = [4, 5];
const ADULT_DOWN_L = [0, 1];
const ADULT_DOWN_R = [2, 3];
const ADULT_UP_WALK = [4, 5, 6]; // Skips mirrored r0c7 to prevent mid-walk tail/body flip pop
const CUB_WONDER_COLS = [0, 1, 3]; // Skips abrupt sitting frame col 2
const ACTION_SHEET_COLS = 4;
const ACTION_SHEET_ROWS = 5;
const ACTION_ROW_SIT = 0;
const ACTION_ROW_RUN = 1;
const ACTION_ROW_CAST = 2;
const ACTION_ROW_SLAPPED = 3;
const ACTION_ROW_PETTED = 4;
const WALK_SPEED = 66;
const MIN_WEIGHT = 5;
const MAX_WEIGHT = 100;
const MEMORY_WINDOW = 14.0;
const BASE_REWARD = 18;
const BASE_PUNISH = -22;
const MIN_GROWTH = 0.68;
const MAX_GROWTH = 1.85; // Peak colossal deity wolf (~200x133 px, 2.57x newborn cub!)
const INITIAL_GROWTH = 0.72;
const EVOLVE_GROWTH_THRESHOLD = 1.05; // < 1.05: 4-legged cub | >= 1.05: 2-legged standing wolf
const ADULT_GROWTH_THRESHOLD = 1.36; // Towers over village cottages
const TITAN_GROWTH_THRESHOLD = 1.64; // Colossal elder beast with heavy footsteps & wider miracles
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
    this._fetchPayload = { x: 0, y: 0, kind: 'wood' };
    this._evolvedPayload = { x: 0, y: 0, form: 'twoLegged', stage: 'adolescent', growth: 1.05 };
    this._archetypePayload = { archetype: CREATURE_ARCHETYPE.NEUTRAL, prev: CREATURE_ARCHETYPE.NEUTRAL, x: 0, y: 0 };
    this._miniMiraclePayload = { type: 'rain', outcome: 'rain', x: 0, y: 0, archetype: CREATURE_ARCHETYPE.NEUTRAL, growth: 1 };
    this._miraclePlan = { type: null, x: 0, y: 0 };
    this._steerPt = { x: 0, y: 0 };
    this._bdiOut = {
      topAction: CREATURE_ACTION.ENTERTAIN,
      topDrive: 'habit',
      scores: {
        help_gather: 0,
        help_build: 0,
        entertain: 0,
        steal_food: 0,
        scare_villager: 0,
      },
    };
    this._bdiParams = {
      weights: null,
      desires: null,
      leashMode: 'none',
      archetype: CREATURE_ARCHETYPE.NEUTRAL,
      alignment: 0,
      villageFood: 50,
      villageWood: 25,
      hasUnfinished: false,
      hasVillagers: true,
      seasonName: 'spring',
    };
    this._leashPayload = { mode: 'none', prev: 'none', label: '', color: '#b0bec5', x: 0, y: 0 };
    this._observePayload = { kind: '', x: 0, y: 0 };

    this._onPetted = this._onPetted.bind(this);
    this._onSlapped = this._onSlapped.bind(this);
    this._onMiracleCast = this._onMiracleCast.bind(this);
    this._onResourceLanded = this._onResourceLanded.bind(this);
    this._onResourceDelivered = this._onResourceDelivered.bind(this);
    this._onGodHandThrow = this._onGodHandThrow.bind(this);
    this._onSeasonChanged = this._onSeasonChanged.bind(this);
    this._onDiscipleAssigned = this._onDiscipleAssigned.bind(this);
    this._onCallWolf = this._onCallWolf.bind(this);
    this._onCycleLeash = this._onCycleLeash.bind(this);
    this._onLeashLead = this._onLeashLead.bind(this);
    this._onOffering = this._onOffering.bind(this);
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
    const miracleAffinity = { rain: 0, fire: 0, food: 0, heal: 0, forest: 0 };
    try {
      if (typeof localStorage === 'undefined') return { growth, mood, miracleAffinity };
      const raw = localStorage.getItem(META_STORAGE_KEY);
      if (!raw) return { growth, mood, miracleAffinity };
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.growth === 'number' && Number.isFinite(parsed.growth)) {
        growth = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, parsed.growth));
      }
      if (parsed && typeof parsed.mood === 'number' && Number.isFinite(parsed.mood)) {
        mood = Math.max(0, Math.min(1, parsed.mood));
      }
      if (parsed && parsed.miracleAffinity && typeof parsed.miracleAffinity === 'object') {
        const aff = parsed.miracleAffinity;
        if (typeof aff.rain === 'number' && Number.isFinite(aff.rain)) {
          miracleAffinity.rain = Math.max(0, Math.min(100, Math.round(aff.rain)));
        }
        if (typeof aff.fire === 'number' && Number.isFinite(aff.fire)) {
          miracleAffinity.fire = Math.max(0, Math.min(100, Math.round(aff.fire)));
        }
        if (typeof aff.food === 'number' && Number.isFinite(aff.food)) {
          miracleAffinity.food = Math.max(0, Math.min(100, Math.round(aff.food)));
        }
        if (typeof aff.heal === 'number' && Number.isFinite(aff.heal)) {
          miracleAffinity.heal = Math.max(0, Math.min(100, Math.round(aff.heal)));
        }
        if (typeof aff.forest === 'number' && Number.isFinite(aff.forest)) {
          miracleAffinity.forest = Math.max(0, Math.min(100, Math.round(aff.forest)));
        }
      }
    } catch {
      // Ignore
    }
    return { growth, mood, miracleAffinity };
  }

  _saveMeta(growth, mood, miracleAffinity) {
    try {
      if (typeof localStorage === 'undefined') return;
      const safeGrowth = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, growth));
      const safeMood = Math.max(0, Math.min(1, mood));
      const c = gameState.creature;
      const aff = miracleAffinity || (c && c.miracleAffinity) || { rain: 0, fire: 0, food: 0, heal: 0, forest: 0 };
      localStorage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({
          growth: Math.round(safeGrowth * 1000) / 1000,
          mood: Math.round(safeMood * 1000) / 1000,
          miracleAffinity: {
            rain: Math.round(aff.rain || 0),
            fire: Math.round(aff.fire || 0),
            food: Math.round(aff.food || 0),
            heal: Math.round(aff.heal || 0),
            forest: Math.round(aff.forest || 0),
          },
        })
      );
    } catch {
      // Ignore
    }
  }

  _getGrowthStage(growth) {
    if (growth >= TITAN_GROWTH_THRESHOLD) return 'titan';
    if (growth >= ADULT_GROWTH_THRESHOLD) return 'adult';
    if (growth >= EVOLVE_GROWTH_THRESHOLD) return 'adolescent';
    return 'cub';
  }

  _syncSizeFromGrowth(c) {
    const g = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, c.growth || INITIAL_GROWTH));
    c.growth = g;
    c.growthStage = this._getGrowthStage(g);
    c.wolfForm = g >= EVOLVE_GROWTH_THRESHOLD ? 'twoLegged' : 'fourLegged';
    c.spriteKey = c.wolfForm === 'twoLegged' ? 'snow_wolf' : 'snow_wolf_cub';
    // Exact 3:2 sprite aspect ratio (matching 192x128 sheet cells) scaling smoothly from 73x49 -> 200x133 px
    c.renderW = Math.round(108 * g);
    c.renderH = Math.round(72 * g);
    c.hitRadius = Math.round(36 * g);
  }

  _addGrowth(c, amount) {
    if (!c || amount <= 0) return;
    const prev = c.growth;
    const prevStage = c.growthStage || this._getGrowthStage(prev);
    const next = Math.max(MIN_GROWTH, Math.min(MAX_GROWTH, c.growth + amount));
    if (next > c.growth + 0.0005) {
      c.growth = next;
      this._syncSizeFromGrowth(c);

      // Tangible visual growth pop on noticeable growth spurts (e.g., direct feeding / seasons)
      if (next - prev >= 0.04) {
        c.scaleX = Math.max(c.scaleX, 1.13);
        c.scaleY = Math.max(c.scaleY, 1.09);
        this.world.spawnSpark(c.x, c.y - c.renderH * 0.7, '#ffe885');
      }

      // Biological form shift & maturity milestones (strictly organic size growth, NO RPG Level/EXP!)
      if (prev < EVOLVE_GROWTH_THRESHOLD && next >= EVOLVE_GROWTH_THRESHOLD) {
        c.scaleX = 1.26;
        c.scaleY = 0.82;
        c.happyTimer = 2.4;
        this.world.spawnSpark(c.x, c.y - c.renderH * 0.5, '#ffe885');
        this.world.spawnSpark(c.x - 22, c.y - c.renderH * 0.72, '#80f5ff');
        this.world.spawnSpark(c.x + 22, c.y - c.renderH * 0.72, '#80f5ff');
        this.world.spawnDust(c.x, c.y, 12, '#fff8c4');
        this.world.spawnHeart(c.x, c.y - c.renderH);
        this._evolvedPayload.x = c.x;
        this._evolvedPayload.y = c.y;
        this._evolvedPayload.form = 'twoLegged';
        this._evolvedPayload.stage = c.growthStage;
        this._evolvedPayload.growth = next;
        eventBus.emit('CREATURE_EVOLVED', this._evolvedPayload);
      } else if (c.growthStage !== prevStage && (c.growthStage === 'adult' || c.growthStage === 'titan')) {
        c.scaleX = 1.22;
        c.scaleY = 0.85;
        c.happyTimer = 2.2;
        this.world.spawnSpark(c.x, c.y - c.renderH * 0.65, '#ffe885');
        this.world.spawnSpark(c.x - 28, c.y - c.renderH * 0.5, '#80f5ff');
        this.world.spawnSpark(c.x + 28, c.y - c.renderH * 0.5, '#80f5ff');
        this.world.spawnDust(c.x, c.y, 14, '#fff8c4');
        this._evolvedPayload.x = c.x;
        this._evolvedPayload.y = c.y;
        this._evolvedPayload.form = c.wolfForm;
        this._evolvedPayload.stage = c.growthStage;
        this._evolvedPayload.growth = next;
        eventBus.emit('CREATURE_GROWTH_STAGE', this._evolvedPayload);
      }

      this._saveMeta(c.growth, c.mood, c.miracleAffinity);
    }
  }

  _shiftMood(c, delta, persist = false) {
    if (!c || !delta) return;
    c.mood = Math.max(0, Math.min(1, c.mood + delta));
    if (persist) {
      this._saveMeta(c.growth, c.mood, c.miracleAffinity);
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
      growthStage: this._getGrowthStage(initialGrowth),
      archetype: CREATURE_ARCHETYPE.NEUTRAL,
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
      stepDustTimer: 0.35,
      // Learned behavior weight table (persisted via localStorage)
      weights: initialWeights,
      // Learned mini-miracle affinity (0..100, persisted via localStorage)
      miracleAffinity: meta.miracleAffinity,
      miniMiracleCooldown: BALANCE_CONFIG.WOLF_MINI_MIRACLE_CD * 0.55,
      miniMiracleType: null,
      // Active & remembered action
      currentAction: null,
      phase: 'wander', // 'wander' | 'approach' | 'approach_sleep' | 'approach_miracle' | 'hesitate' | 'fetch_go' | 'fetch_return' | 'beg' | 'carry' | 'perform' | 'stunned' | 'curious' | 'afraid' | 'sleep' | 'eat_fed' | 'extinguish' | 'mini_miracle'
      lastAction: null,
      lastActionTimer: 0,
      carryingKind: null, // 'wood' | 'stone' | 'food' | null
      fetchResId: null,
      fetchCooldown: 0,
      lonelyTimer: 0,
      targetX: cx + 76,
      targetY: cy - 58,
      targetId: null,
      stateTimer: 1.4,
      fireScanTimer: 1.2,
      actionDone: false,
      happyTimer: 0,
      stunTimer: 0,
      feedbackType: null,
      feedbackTimer: 0,
      actionSheetRow: -1,
      actionSheetFrame: 0,
      actionSheetTimer: 0,
      _prevActionRow: -1,
      learnSign: null,
      learnSignTimer: 0,
      // BDI Cognitive Engine & 3-Mode Divine Leash (Black & White 1 & 2 inspired)
      desires: {
        hunger: 26,
        fatigue: 15,
        boredom: 18,
        affection: 62,
      },
      leash: {
        mode: 'none', // 'none' | 'learning' | 'compassion' | 'aggression'
        targetX: cx + 76,
        targetY: cy - 58,
        hasTarget: false,
        tension: 0,
        leadTimer: 0,
      },
      memoryRing: [
        { action: null, timeLeft: 0 },
        { action: null, timeLeft: 0 },
        { action: null, timeLeft: 0 },
      ],
      thought: {
        active: false,
        text: '',
        accent: '#ffe082',
        timer: 0,
      },
      bdiTopDrive: 'habit',
    };

    this._syncSizeFromGrowth(gameState.creature);
    this._recomputeArchetype(gameState.creature, true);

    this.destroy();
    this._unsubs = [
      eventBus.on('CREATURE_PETTED', this._onPetted),
      eventBus.on('CREATURE_SLAPPED', this._onSlapped),
      eventBus.on('MIRACLE_CAST', this._onMiracleCast),
      eventBus.on('world:resourceLanded', this._onResourceLanded),
      eventBus.on('village:resourceDelivered', this._onResourceDelivered),
      eventBus.on('village:offering', this._onOffering),
      eventBus.on('godhand:throw', this._onGodHandThrow),
      eventBus.on('SEASON_CHANGED', this._onSeasonChanged),
      eventBus.on('villager:discipleAssigned', this._onDiscipleAssigned),
      eventBus.on('GODHAND_CALL_WOLF', this._onCallWolf),
      eventBus.on('input:cycleLeash', this._onCycleLeash),
      eventBus.on('GODHAND_LEASH_LEAD', this._onLeashLead),
    ];
  }

  destroy() {
    if (!this._unsubs) return;
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  _recomputeArchetype(c, silent = false) {
    if (!c || !c.weights) return;
    const w = c.weights;
    const align = gameState.belief.alignment || 0;
    const trust = gameState.village.wolfTrust || 0;
    const helpScore = (w.help_gather || 0) + (w.help_build || 0);
    const evilScore = (w.steal_food || 0) + (w.scare_villager || 0);
    const funScore = w.entertain || 0;

    let next = CREATURE_ARCHETYPE.NEUTRAL;
    if (evilScore >= 52 || (align <= -22 && trust <= -15) || align <= -40) {
      next = CREATURE_ARCHETYPE.TYRANT;
    } else if (helpScore >= 56 && helpScore >= evilScore + 12 && (align >= 10 || trust >= 22)) {
      next = CREATURE_ARCHETYPE.GUARDIAN;
    } else if (funScore >= 34 && funScore >= (w.scare_villager || 0) + 10 && align > -22) {
      next = CREATURE_ARCHETYPE.TRICKSTER;
    }

    if (next !== c.archetype) {
      const prev = c.archetype;
      c.archetype = next;
      if (!silent) {
        c.scaleX = 1.18;
        c.scaleY = 0.86;
        const sparkColor =
          next === CREATURE_ARCHETYPE.GUARDIAN
            ? '#ffe885'
            : next === CREATURE_ARCHETYPE.TRICKSTER
              ? '#69f0ae'
              : next === CREATURE_ARCHETYPE.TYRANT
                ? '#ff5252'
                : '#b3e5fc';
        this.world.spawnSpark(c.x, c.y - c.renderH * 0.65, sparkColor);
        this.world.spawnSpark(c.x - 18, c.y - c.renderH * 0.45, sparkColor);
        this.world.spawnSpark(c.x + 18, c.y - c.renderH * 0.45, sparkColor);
        this._archetypePayload.archetype = next;
        this._archetypePayload.prev = prev;
        this._archetypePayload.x = c.x;
        this._archetypePayload.y = c.y;
        eventBus.emit('CREATURE_ARCHETYPE_CHANGED', this._archetypePayload);
      }
    }
  }

  _observeWeightNudge(c, action, delta) {
    if (!c || c.weights[action] === undefined) return;
    c.weights[action] = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, c.weights[action] + delta));
    this._saveWeights(c.weights);
    c.learnSign = delta > 0 ? '+' : '-';
    c.learnSignTimer = 1.2;
    this._recomputeArchetype(c);
  }

  _onSeasonChanged() {
    const c = gameState.creature;
    if (!c) return;
    // Steady organic biological growth across seasons (visibly grows larger over years)
    this._addGrowth(c, 0.055);
  }

  _shiftWolfTrust(delta) {
    if (!delta) return;
    const prev = gameState.village.wolfTrust || 0;
    gameState.village.wolfTrust = Math.max(-100, Math.min(100, Math.round(prev + delta)));
    if (gameState.creature) {
      this._recomputeArchetype(gameState.creature);
    }
  }

  /**
   * Direct God Hand feeding & Play Fetch:
   * - Dropping food near the Wolf lets him eat, grow visibly larger, recover stamina, and unlearn stealing
   *   (extra teaching bonus if fed during the `hesitate` window!).
   * - Throwing wood/stone onto open ground nearby triggers playful Fetch & Return.
   */
  _onResourceLanded(payload) {
    const c = gameState.creature;
    if (!c || !payload || !payload.resource) return;
    const r = payload.resource;
    if (r.grabbed || r.inWater || r.burning) return;
    if (c.phase === 'stunned' || c.phase === 'afraid') return;

    const dist = Math.hypot(r.x - c.x, r.y - c.y);

    // 1. Direct feeding (including Teaching Moment intervention during `hesitate`)
    if (r.kind === 'food') {
      if (dist <= Math.max(105, c.hitRadius * 2.5)) {
        const wasStealHesitate =
          c.phase === 'hesitate' && c.currentAction === CREATURE_ACTION.STEAL_FOOD;
        const wasBegging = c.phase === 'beg';
        if (this.world._relocateResourceToOutskirts) {
          this.world._relocateResourceToOutskirts(r);
        }
        c.phase = 'eat_fed';
        c.currentAction = null;
        c.carryingKind = null;
        c.fetchResId = null;
        c.lonelyTimer = 0;
        c.stateTimer = 2.4;
        c.stamina = Math.min(100, c.stamina + 28);
        c.happyTimer = 1.8;
        c.feedbackType = 'pet';
        c.feedbackTimer = 1.8;
        c.scaleX = 1.16;
        c.scaleY = 0.88;
        if (c.desires) {
          c.desires.hunger = Math.max(0, c.desires.hunger - 58);
          c.desires.affection = Math.min(100, c.desires.affection + 16);
          c.desires.boredom = Math.max(0, c.desires.boredom - 18);
        }

        this._addGrowth(c, 0.085);
        this._shiftMood(c, wasStealHesitate ? 0.24 : wasBegging ? 0.25 : 0.2, true);
        this._observeWeightNudge(c, CREATURE_ACTION.STEAL_FOOD, wasStealHesitate ? -12 : -6);
        this._shiftWolfTrust(wasStealHesitate ? 5 : 2);
        this._setThought(c, wasStealHesitate ? 'Con sẽ không ăn vụng nữa!' : 'Ngon tuyệt, cảm ơn Thần!', '#ff80ab', 2.8);

        this.world.spawnHeart(c.x, c.y - c.renderH);
        this.world.spawnSpark(c.x + 12, c.y - c.renderH + 8, '#ffe885');
        if (this.world.spawnFloatingText) {
          this.world.spawnFloatingText(
            wasStealHesitate ? 'Ngoan lắm!' : 'Ngon quá!',
            c.x,
            c.y - c.renderH - 14,
            '#ff80ab'
          );
        }
        this._emitAlignment(wasStealHesitate ? 5 : 4, wasStealHesitate ? 'teach_feed_steal' : 'feed_creature');
      }
      return;
    }

    // 2. Play Fetch when a wood/stone toy lands on open ground near a receptive Wolf
    const fetchRange = c.archetype === CREATURE_ARCHETYPE.TRICKSTER ? 330 : 270;
    if (
      (r.kind === 'wood' || r.kind === 'stone') &&
      r.stage !== 'stump' &&
      c.fetchCooldown <= 0 &&
      c.mood >= 0.3 &&
      dist <= fetchRange &&
      (c.phase === 'wander' || c.phase === 'curious' || c.phase === 'beg')
    ) {
      c.phase = 'fetch_go';
      c.fetchResId = r.id;
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.lonelyTimer = 0;
      c.targetX = r.x;
      c.targetY = r.y + 8;
      c.stateTimer = 8.0;
      c.happyTimer = 1.0;
      c.feedbackType = 'fetch';
      c.feedbackTimer = 1.8;
      c.scaleX = 1.12;
      c.scaleY = 0.9;
      this.world.spawnSpark(c.x, c.y - c.renderH, '#ffe885');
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

  _setThought(c, text, accent = '#ffe082', duration = 2.8) {
    if (!c || !c.thought || !text) return;
    c.thought.active = true;
    c.thought.text = text;
    c.thought.accent = accent;
    c.thought.timer = duration;
  }

  _pushMemory(c, action) {
    if (!c || !action) return;
    c.lastAction = action;
    c.lastActionTimer = MEMORY_WINDOW;
    if (!Array.isArray(c.memoryRing)) return;
    // Refresh existing slot or overwrite oldest/empty slot (Zero-GC)
    let replaceIdx = 0;
    let lowestTime = Infinity;
    for (let i = 0; i < c.memoryRing.length; i++) {
      const slot = c.memoryRing[i];
      if (slot.action === action) {
        slot.timeLeft = MEMORY_WINDOW;
        return;
      }
      if (slot.timeLeft < lowestTime) {
        lowestTime = slot.timeLeft;
        replaceIdx = i;
      }
    }
    c.memoryRing[replaceIdx].action = action;
    c.memoryRing[replaceIdx].timeLeft = MEMORY_WINDOW;
  }

  _emitObserved(c, kind, thoughtText, accent = '#80f5ff') {
    this._setThought(c, thoughtText, accent, 2.9);
    this._observePayload.kind = kind;
    this._observePayload.x = c.x;
    this._observePayload.y = c.y;
    eventBus.emit('CREATURE_OBSERVED', this._observePayload);
  }

  _onCycleLeash() {
    const c = gameState.creature;
    if (!c || !c.leash) return;
    const prev = c.leash.mode || 'none';
    const next = cycleLeashMode(prev);
    const meta = getLeashMeta(next);
    c.leash.mode = next;
    c.leash.hasTarget = false;
    c.leash.tension = 0;
    c.leash.leadTimer = 0;

    if (c.phase === 'follow_leash' && next === 'none') {
      this._enterWander(c);
    }

    const thoughtText =
      next === 'learning'
        ? 'Dây Học Hỏi: Con đang chú ý!'
        : next === 'compassion'
          ? 'Dây Nhân Từ: Sẽ giúp làng!'
          : next === 'aggression'
            ? 'Dây Hung Dữ: Gừừ... sẵn sàng!'
            : 'Đã tháo dây tự do!';
    this._setThought(c, thoughtText, meta.color, 2.9);
    c.scaleX = 1.1;
    c.scaleY = 0.92;
    this.world.spawnSpark(c.x, c.y - c.renderH * 0.75, meta.color);
    this.world.spawnSpark(c.x + 8, c.y - c.renderH * 0.65, '#ffffff');

    this._leashPayload.mode = next;
    this._leashPayload.prev = prev;
    this._leashPayload.label = meta.label;
    this._leashPayload.color = meta.color;
    this._leashPayload.x = c.x;
    this._leashPayload.y = c.y;
    eventBus.emit('CREATURE_LEASH_CHANGED', this._leashPayload);
  }

  /**
   * Directing a Leashed White Wolf to a world location or contextual target (B&W 1 & 2 Leash Leading).
   */
  _onLeashLead(payload) {
    const c = gameState.creature;
    if (!c || !c.leash || c.leash.mode === 'none' || !payload) return;
    if (c.phase === 'stunned' || c.phase === 'afraid') return;

    const meta = getLeashMeta(c.leash.mode);
    c.leash.targetX = payload.x;
    c.leash.targetY = payload.y;
    c.leash.hasTarget = true;
    c.leash.leadTimer = 9.0;
    c.lonelyTimer = 0;
    if (c.desires) c.desires.boredom = Math.max(0, c.desires.boredom - 14);

    // Check contextual target near the lead point for instant intelligent action!
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.built && Math.hypot(payload.x - b.x, payload.y - b.y) <= 88 && c.leash.mode !== 'aggression') {
        c.currentAction = CREATURE_ACTION.HELP_BUILD;
        this._pushMemory(c, CREATURE_ACTION.HELP_BUILD);
        c.phase = 'approach';
        c.targetId = b.id;
        c.targetX = b.x + (c.x < b.x ? -38 : 38);
        c.targetY = b.y + 16;
        c.actionDone = false;
        c.stateTimer = 9.0;
        this._setThought(c, 'Đi giúp dân xây nhà!', meta.color, 2.8);
        return;
      }
    }

    const villagers = gameState.village.villagers;
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      if (!v.grabbed && Math.hypot(payload.x - v.x, payload.y - v.y) <= 72) {
        const act =
          c.leash.mode === 'aggression' ? CREATURE_ACTION.SCARE_VILLAGER : CREATURE_ACTION.ENTERTAIN;
        c.currentAction = act;
        this._pushMemory(c, act);
        c.phase = 'approach';
        c.targetId = v.id;
        c.targetX = v.x + (c.x < v.x ? -32 : 32);
        c.targetY = v.y + 6;
        c.actionDone = false;
        c.stateTimer = 7.5;
        this._setThought(
          c,
          act === CREATURE_ACTION.SCARE_VILLAGER ? 'Gừừ... hù dọa dân làng!' : 'Chạy ra mua vui cho dân!',
          meta.color,
          2.8
        );
        return;
      }
    }

    c.phase = 'follow_leash';
    c.currentAction = null;
    c.carryingKind = null;
    c.fetchResId = null;
    c.targetX = payload.x;
    c.targetY = payload.y;
    c.stateTimer = 8.5;
    this._setThought(c, 'Đi theo Dây Xích!', meta.color, 2.4);
  }

  /**
   * Observational Learning: watching the player offer Tribute at the Shrine/Altar.
   */
  _onOffering(payload) {
    const c = gameState.creature;
    if (!c || !payload || c.phase === 'stunned' || c.phase === 'sleep') return;
    if (Math.hypot(c.x - payload.x, c.y - payload.y) <= 340) {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 3);
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 2);
      if (c.desires) c.desires.affection = Math.min(100, c.desires.affection + 5);
      this._emitObserved(c, 'offering', 'Đang học Hiến Tế!', '#e1bee7');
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
      c.phase === 'extinguish' ||
      c.phase === 'hesitate' ||
      c.phase === 'fetch_go' ||
      c.phase === 'fetch_return' ||
      c.phase === 'approach_miracle' ||
      c.phase === 'mini_miracle'
    ) {
      return;
    }

    const v = payload.villager;
    if (Math.hypot(c.x - v.x, c.y - v.y) > 360) return;

    let thought = 'Đang quan sát học hỏi!';
    if (payload.role === 'build') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_BUILD, 3);
      thought = 'Ồ, dân đang xây nhà!';
    } else if (payload.role === 'wood' || payload.role === 'stone') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 3);
      thought = 'Đang học cách gom tài nguyên!';
    } else if (payload.role === 'farm') {
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 2);
      thought = 'Ồ, dân đang làm ruộng!';
    } else if (payload.role === 'worship') {
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 2);
      thought = 'Dân đang múa cầu nguyện!';
    } else if (payload.role === 'breeder') {
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 2);
      thought = 'Ngôi làng thật ấm áp!';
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
    this._emitObserved(c, `disciple_${payload.role}`, thought, '#80f5ff');
    this.world.spawnSpark(c.x, c.y - c.renderH, '#80f5ff');
  }

  _onCallWolf(payload) {
    const c = gameState.creature;
    if (!c || !payload) return;
    if (c.phase === 'stunned' || c.phase === 'afraid') return;
    c.lonelyTimer = 0;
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
    c.fetchResId = null;
    c.targetX = payload.x;
    c.targetY = payload.y;
    c.stateTimer = 4.5;
    c.feedbackType = 'curious';
    c.feedbackTimer = 2.0;
    this._setThought(c, 'Thần gọi, con tới ngay!', '#ffe885', 2.4);
    this.world.spawnSpark(c.x, c.y - c.renderH, '#ffe885');
  }

  _onMiracleCast(payload) {
    const c = gameState.creature;
    if (!c || !payload || c.phase === 'stunned') return;

    const dx = c.x - payload.x;
    const dy = c.y - payload.y;
    const dist = Math.hypot(dx, dy);
    const leashBoost = c.leash && c.leash.mode === 'learning' ? 1.4 : 1.0;

    // Build persisted mini-miracle affinity when watching the player cast nearby (all 5 miracles incl. Forest!)
    if (dist <= 380 && c.miracleAffinity && c.miracleAffinity[payload.type] !== undefined) {
      c.miracleAffinity[payload.type] = Math.min(
        100,
        Math.round(c.miracleAffinity[payload.type] + 14 * leashBoost)
      );
      this._saveMeta(c.growth, c.mood, c.miracleAffinity);
    }

    if (payload.type === 'fire' && dist <= 260) {
      const nx = dist > 1 ? dx / dist : 1;
      const ny = dist > 1 ? dy / dist : 0;
      c.phase = 'afraid';
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.fetchResId = null;
      c.targetX = c.x + nx * 150;
      c.targetY = c.y + ny * 110;
      c.stateTimer = 2.4;
      c.feedbackType = 'afraid';
      c.feedbackTimer = 2.2;
      c.scaleX = 0.88;
      c.scaleY = 1.14;
      this._setThought(c, 'Nóng quá! Lửa đáng sợ!', '#ff8a80', 2.6);
      this._observeWeightNudge(c, CREATURE_ACTION.SCARE_VILLAGER, 4);
    } else if (payload.type === 'heal' && dist <= 340) {
      c.happyTimer = 1.6;
      c.feedbackType = 'pet';
      c.feedbackTimer = 1.8;
      this.world.spawnSpark(c.x, c.y - c.renderH, '#69f0ae');
      this._emitObserved(c, 'miracle_heal', 'Đang học phép Hồi Phục!', '#69f0ae');
      this._observeWeightNudge(c, CREATURE_ACTION.ENTERTAIN, 3);
    } else if (payload.type === 'forest' && dist <= 360) {
      c.phase = 'curious';
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.fetchResId = null;
      c.targetX = payload.x + (c.x < payload.x ? -46 : 46);
      c.targetY = payload.y + 12;
      c.stateTimer = 2.8;
      c.feedbackType = 'curious';
      c.feedbackTimer = 2.5;
      this.world.spawnSpark(c.x, c.y - c.renderH, '#76ff03');
      this._emitObserved(c, 'miracle_forest', 'Đang học phép Rừng Cây!', '#b9f6ca');
      this._observeWeightNudge(c, CREATURE_ACTION.HELP_GATHER, 3);
    } else if ((payload.type === 'rain' || payload.type === 'food') && dist <= 340) {
      c.phase = 'curious';
      c.currentAction = null;
      c.actionDone = false;
      c.carryingKind = null;
      c.fetchResId = null;
      c.targetX = payload.x + (c.x < payload.x ? -42 : 42);
      c.targetY = payload.y + 12;
      c.stateTimer = 2.6;
      c.feedbackType = 'curious';
      c.feedbackTimer = 2.4;
      this.world.spawnSpark(c.x, c.y - c.renderH, payload.type === 'food' ? '#ffd54f' : '#80f5ff');
      this._emitObserved(
        c,
        `miracle_${payload.type}`,
        payload.type === 'food' ? 'Đang học phép Lương Thực!' : 'Đang học phép Mưa Rào!',
        payload.type === 'food' ? '#ffd54f' : '#80f5ff'
      );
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

  _applyLearning(c, action, baseDelta, forceFullDecay = false, customTimeLeft = null) {
    const timeVal = typeof customTimeLeft === 'number' ? customTimeLeft : c.lastActionTimer;
    const decay = forceFullDecay ? 1.0 : Math.max(0.25, Math.min(1, timeVal / MEMORY_WINDOW));
    const schoolMult = computeLandmarkBonuses(gameState.world.buildings).wolfLearnMult;
    const leashMult = getLeashMeta(c.leash ? c.leash.mode : 'none').learnMult;
    let delta = Math.round(baseDelta * decay * schoolMult * leashMult);
    if (delta === 0) {
      delta = baseDelta > 0 ? 1 : -1;
    }

    const nextWeight = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, c.weights[action] + delta));
    c.weights[action] = nextWeight;
    this._saveWeights(c.weights);
    this._recomputeArchetype(c);

    c.learnSign = delta > 0 ? '+' : '-';
    c.learnSignTimer = 1.6;
    if (this.world.spawnFloatingText) {
      const verb = delta > 0 ? 'Học' : 'Bỏ';
      this.world.spawnFloatingText(
        `${verb}: ${getCreatureActionLabel(action)}`,
        c.x,
        c.y - c.renderH - 18,
        delta > 0 ? '#b9f6ca' : '#ff8a80'
      );
    }

    this._learnedPayload.action = action;
    this._learnedPayload.delta = delta;
    this._learnedPayload.newWeight = nextWeight;
    this._learnedPayload.decay = decay;
    eventBus.emit('CREATURE_LEARNED', this._learnedPayload);
  }

  _onPetted() {
    const c = gameState.creature;
    if (!c) return;

    c.lonelyTimer = 0;
    if (c.desires) {
      c.desires.affection = Math.min(100, c.desires.affection + 14);
      c.desires.boredom = Math.max(0, c.desires.boredom - 24);
    }
    const wasHesitating = c.phase === 'hesitate' && c.currentAction;
    const wasBegging = c.phase === 'beg';
    const picked = selectSlidingMemoryAction(c.memoryRing, true);
    const hasMemory = Boolean(
      picked.action && c.weights[picked.action] !== undefined
    );
    const rememberedAction = wasHesitating ? c.currentAction : hasMemory ? picked.action : null;
    const memTimeLeft = picked.index >= 0 ? c.memoryRing[picked.index].timeLeft : c.lastActionTimer;

    if (rememberedAction) {
      this._applyLearning(c, rememberedAction, BASE_REWARD, Boolean(wasHesitating), memTimeLeft);
      if (c.phase !== 'stunned') {
        c.feedbackType = 'pet';
        c.feedbackTimer = 1.6;
      }
      this._setThought(c, `Ghi nhớ: ${getCreatureActionLabel(rememberedAction)}!`, '#b9f6ca', 2.6);
    } else if (wasBegging) {
      c.feedbackType = 'pet';
      c.feedbackTimer = 1.8;
      this._setThought(c, 'Thích được xoa đầu quá!', '#ff80ab', 2.4);
    } else if (c.phase !== 'stunned' && c.phase !== 'sleep') {
      this._emitConfused(c);
    }

    if (c.phase !== 'stunned') {
      c.happyTimer = 1.8;
      c.scaleX = 1.14;
      c.scaleY = 0.88;
      this._addGrowth(c, 0.014);
      this._shiftMood(c, wasBegging ? 0.22 : 0.16, true);
    }

    // Petting during Hesitate gives green light to commit the impulse immediately!
    if (wasHesitating) {
      c.phase = 'perform';
      c.stateTimer = 2.4;
      c.actionDone = false;
    } else if (wasBegging) {
      this._enterWander(c);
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

    c.lonelyTimer = 0;
    if (c.desires) {
      c.desires.affection = Math.max(0, c.desires.affection - 16);
    }
    const wasSleeping = c.phase === 'sleep';
    const wasHesitatingEvil = c.phase === 'hesitate' && this._isEvilAction(c.currentAction);
    const picked = selectSlidingMemoryAction(c.memoryRing, false);
    const hasMemory = Boolean(
      picked.action && c.weights[picked.action] !== undefined
    );
    const rememberedAction = wasHesitatingEvil ? c.currentAction : hasMemory ? picked.action : null;
    const memTimeLeft = picked.index >= 0 ? c.memoryRing[picked.index].timeLeft : c.lastActionTimer;

    if (rememberedAction) {
      // Early discipline during the Teaching Moment hits harder and cancels the misdeed!
      const punish = wasHesitatingEvil ? Math.round(BASE_PUNISH * 1.15) : BASE_PUNISH;
      this._applyLearning(c, rememberedAction, punish, Boolean(wasHesitatingEvil), memTimeLeft);
      this._setThought(c, `Con chừa: ${getCreatureActionLabel(rememberedAction)}!`, '#ff8a80', 2.6);
    } else {
      this._emitConfused(c);
    }

    c.phase = 'stunned';
    c.currentAction = null;
    c.actionDone = false;
    c.stunTimer = 1.9;
    c.carryingKind = null;
    c.fetchResId = null;
    c.feedbackType = rememberedAction ? 'slap' : 'confused';
    c.feedbackTimer = 1.8;
    c.scaleX = 0.84;
    c.scaleY = 1.16;
    this._shiftMood(c, wasSleeping ? -0.3 : -0.24, true);

    if (payload && payload.vx) {
      const dir = payload.vx >= 0 ? 1 : -1;
      const nx = c.x + dir * 18;
      if (this.world.isPointOnIsland(nx, c.y) && !this.world.isPointInWesternWater(nx, c.y)) {
        c.x = nx;
      }
    }

    this.world.spawnStar(c.x - 12, c.y - c.renderH + 2);
    this.world.spawnStar(c.x + 12, c.y - c.renderH + 4);
    this.world.spawnDust(c.x, c.y, 5, '#e8dfb8');

    if (wasHesitatingEvil) {
      this._shiftWolfTrust(3);
      this._emitAlignment(4, 'slap_prevent_mischief');
    } else if (!wasSleeping && this._isEvilAction(rememberedAction)) {
      this._emitAlignment(3, 'slap_evil_discipline');
    } else {
      this._emitAlignment(-10, wasSleeping ? 'slap_sleeping' : 'slap_cruel');
    }
  }

  /**
   * Zero-GC BDI (Beliefs – Desires – Intentions) weighted decision engine.
   */
  _pickWeightedAction() {
    const c = gameState.creature;
    const cw = this._contextWeights;
    const village = gameState.village;

    const p = this._bdiParams;
    p.weights = c.weights;
    p.desires = c.desires;
    p.leashMode = c.leash ? c.leash.mode : 'none';
    p.archetype = c.archetype || CREATURE_ARCHETYPE.NEUTRAL;
    p.alignment = gameState.belief.alignment || 0;
    p.villageFood = village.food || 0;
    p.villageWood = village.wood || 0;
    p.hasUnfinished = Boolean(this.world.findUnfinishedBuilding());
    p.hasVillagers = village.villagers.length > 0;
    p.seasonName = gameState.season ? gameState.season.name : 'spring';

    const bdi = evaluateCreatureBDI(p, this._bdiOut);
    c.bdiTopDrive = bdi.topDrive;

    let total = 0;
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      const val = bdi.scores[ACTION_KEYS[i]] || 0;
      cw[i] = val;
      total += val;
    }

    if (total <= 0) return CREATURE_ACTION.HELP_GATHER;

    // Under active Compassion/Aggression leash or urgent biological drive, bias strongly toward top BDI intent
    if ((p.leashMode === 'compassion' || p.leashMode === 'aggression') && Math.random() < 0.65) {
      return bdi.topAction;
    }

    let roll = Math.random() * total;
    for (let i = 0; i < ACTION_KEYS.length; i++) {
      roll -= cw[i];
      if (roll <= 0) return ACTION_KEYS[i];
    }
    return bdi.topAction || CREATURE_ACTION.HELP_GATHER;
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

  _findDriestFarm() {
    const farms = gameState.world.farms;
    if (!farms || farms.length === 0) return null;
    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      const score = (f.wateredTimer > 0 ? 1.5 : 0) + (f.growth || 0);
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  }

  _hasActiveZone(type) {
    const zones = gameState.miracle.zones;
    for (let i = 0; i < zones.length; i++) {
      if (zones[i].active && zones[i].type === type) return true;
    }
    return false;
  }

  _tryStartExtinguish(c) {
    const minAlign = c.archetype === CREATURE_ARCHETYPE.GUARDIAN ? 5 : 15;
    if (gameState.belief.alignment < minAlign) return false;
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

  /**
   * Context-Smart Mini-Miracle planner (zero GC: writes directly into outPlan).
   * Inspects live island conditions (fires, winter cold, low food, tired/fleeing villagers,
   * dry farms, or Tyrant intimidation) and selects the exact spell + world coordinates.
   */
  _selectSmartMiniMiracle(c, outPlan) {
    const aff = c.miracleAffinity;
    if (!aff) return false;

    const arch = c.archetype || CREATURE_ARCHETYPE.NEUTRAL;
    const align = gameState.belief.alignment || 0;
    const season = gameState.season;
    const seasonName = season ? season.name : 'spring';
    const rainMin = arch === CREATURE_ARCHETYPE.GUARDIAN ? 22 : 34;
    const healMin = arch === CREATURE_ARCHETYPE.GUARDIAN ? 22 : 34;
    const foodMin = arch === CREATURE_ARCHETYPE.TRICKSTER ? 22 : 34;
    const fireMin = arch === CREATURE_ARCHETYPE.TYRANT ? 22 : 36;

    // 1. Emergency Rain over a burning tree
    const burning = this._findBurningTree(c);
    if (burning && aff.rain >= rainMin) {
      outPlan.type = 'rain';
      outPlan.x = burning.x;
      outPlan.y = burning.y;
      return true;
    }

    // 2. Smart Winter Campfire Rescue on open ground near Shrine (even Good/Trickster Wolf!)
    if (seasonName === 'winter' && aff.fire >= 22 && !this._hasActiveZone('campfire')) {
      const shrine = this.world.findBuildingByType('shrine');
      const sx = shrine ? shrine.x : gameState.world.island.cx;
      const sy = shrine ? shrine.y : gameState.world.island.cy;
      const ox0 = sx + 78;
      const oy0 = sy + 52;
      const ox1 = sx - 82;
      const oy1 = sy + 56;
      const ox2 = sx + 10;
      const oy2 = sy + 92;
      const isOpen = this._miracleSystem && this._miracleSystem._isOpenGround;
      if (!isOpen || this._miracleSystem._isOpenGround(ox0, oy0)) {
        outPlan.type = 'fire';
        outPlan.x = ox0;
        outPlan.y = oy0;
        return true;
      }
      if (this._miracleSystem._isOpenGround(ox1, oy1)) {
        outPlan.type = 'fire';
        outPlan.x = ox1;
        outPlan.y = oy1;
        return true;
      }
      if (this._miracleSystem._isOpenGround(ox2, oy2)) {
        outPlan.type = 'fire';
        outPlan.x = ox2;
        outPlan.y = oy2;
        return true;
      }
    }

    // Scan villager needs once (zero allocations)
    const villagers = gameState.village.villagers;
    let hungryCount = 0;
    let tiredCount = 0;
    let fleeingCount = 0;
    let tiredSumX = 0;
    let tiredSumY = 0;
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      if (v.hunger >= 62) hungryCount++;
      if (v.energy < 36 || v.state === 'Flee') {
        tiredCount++;
        tiredSumX += v.x;
        tiredSumY += v.y;
        if (v.state === 'Flee') fleeingCount++;
      }
    }

    // 3. Low village food or hungry villagers -> Food Mini-Miracle at the Granary
    if ((gameState.village.food < 22 || hungryCount >= 2) && aff.food >= foodMin) {
      const granary = this.world.findBuildingByType('granary');
      outPlan.type = 'food';
      outPlan.x = granary ? granary.x + 28 : gameState.world.island.cx;
      outPlan.y = granary ? granary.y + 26 : gameState.world.island.cy;
      return true;
    }

    // 4. Exhausted / fleeing villagers -> Heal Mini-Miracle at villager cluster
    if ((tiredCount >= 2 || fleeingCount >= 1) && aff.heal >= healMin) {
      outPlan.type = 'heal';
      outPlan.x = tiredSumX / tiredCount;
      outPlan.y = tiredSumY / tiredCount;
      return true;
    }

    // 5. Summer drought or dry farm plots -> Rain Mini-Miracle over driest farm
    const driestFarm = this._findDriestFarm();
    const isDrySeason = season && season.moisture < 0.48;
    const farmNeedsWater = driestFarm && driestFarm.wateredTimer <= 0 && driestFarm.growth < 0.78;
    if ((isDrySeason || farmNeedsWater) && driestFarm && aff.rain >= rainMin) {
      outPlan.type = 'rain';
      outPlan.x = driestFarm.x;
      outPlan.y = driestFarm.y;
      return true;
    }

    // 5b. Forest reforestation mini-miracle when trained and mature trees are sparse or stumps exist
    const forestMin = arch === CREATURE_ARCHETYPE.GUARDIAN ? 22 : 32;
    if ((aff.forest || 0) >= forestMin) {
      const resources = gameState.world.resources;
      let matureTrees = 0;
      let stump = null;
      for (let i = 0; i < resources.length; i++) {
        const r = resources[i];
        if (r.kind !== 'wood' || r.inWater || r.grabbed) continue;
        if (r.stage === 'stump') stump = stump || r;
        else matureTrees++;
      }
      if (stump || matureTrees <= 6) {
        outPlan.type = 'forest';
        outPlan.x = stump ? stump.x : gameState.world.island.cx - 110;
        outPlan.y = stump ? stump.y : gameState.world.island.cy + 45;
        return true;
      }
    }

    // 6. Tyrant / Evil intimidation Fire outside winter (generates Fear Belief!)
    if ((arch === CREATURE_ARCHETYPE.TYRANT || align <= -15) && seasonName !== 'winter' && aff.fire >= fireMin) {
      const targetV = this._findRandomVillager();
      outPlan.type = 'fire';
      outPlan.x = targetV ? targetV.x + (c.x < targetV.x ? -68 : 68) : c.x;
      outPlan.y = targetV ? targetV.y + 12 : c.y;
      if (!this.world.isPointOnIsland(outPlan.x, outPlan.y)) {
        outPlan.x = gameState.world.island.cx + 80;
        outPlan.y = gameState.world.island.cy;
      }
      return true;
    }

    // 7. Ambient mastery cast when highly trained (>= 52)
    if (Math.random() > 0.35) return false;
    let bestType = null;
    let bestVal = 50;
    if (aff.rain > bestVal) { bestVal = aff.rain; bestType = 'rain'; }
    if (aff.heal > bestVal) { bestVal = aff.heal; bestType = 'heal'; }
    if (aff.food > bestVal) { bestVal = aff.food; bestType = 'food'; }
    if ((aff.forest || 0) > bestVal) { bestVal = aff.forest; bestType = 'forest'; }
    if (!bestType) return false;

    outPlan.type = bestType;
    if (bestType === 'rain' && driestFarm) {
      outPlan.x = driestFarm.x;
      outPlan.y = driestFarm.y;
    } else if (bestType === 'food') {
      const granary = this.world.findBuildingByType('granary');
      outPlan.x = granary ? granary.x + 28 : c.x;
      outPlan.y = granary ? granary.y + 26 : c.y;
    } else if (bestType === 'forest') {
      outPlan.x = gameState.world.island.cx - 95;
      outPlan.y = gameState.world.island.cy + 36;
    } else {
      const shrine = this.world.findBuildingByType('shrine');
      outPlan.x = shrine ? shrine.x : c.x;
      outPlan.y = shrine ? shrine.y + 38 : c.y;
    }
    return true;
  }

  _tryStartMiniMiracle(c) {
    if (!this._miracleSystem || c.stamina < 40 || c.miniMiracleCooldown > 0) return false;
    if (!this._selectSmartMiniMiracle(c, this._miraclePlan)) return false;

    c.miniMiracleType = this._miraclePlan.type;
    c.targetX = this._miraclePlan.x;
    c.targetY = this._miraclePlan.y;
    c.actionDone = false;
    c.currentAction = null;
    c.carryingKind = null;
    c.fetchResId = null;
    c.feedbackType = 'mini_miracle';
    c.feedbackTimer = 3.2;

    if (Math.hypot(c.targetX - c.x, c.targetY - c.y) <= 72) {
      c.phase = 'mini_miracle';
      c.stateTimer = 1.65;
    } else {
      c.phase = 'approach_miracle';
      c.stateTimer = 9.0;
    }
    return true;
  }

  _setCozyRestTarget(c) {
    // 1. Prefer an active Winter Campfire when cold
    const zones = gameState.miracle.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.active && z.type === 'campfire') {
        c.targetX = z.x + 42;
        c.targetY = z.y + 14;
        return;
      }
    }
    // 2. Else curl up beside the Golden Wolf Wonder Statue or central Shrine
    const wonder = this.world.findBuildingByType('wonder');
    if (wonder && wonder.built) {
      c.targetX = wonder.x + 46;
      c.targetY = wonder.y + 24;
      return;
    }
    const shrine = this.world.findBuildingByType('shrine');
    if (shrine) {
      c.targetX = shrine.x + 56;
      c.targetY = shrine.y + 34;
      return;
    }
    c.targetX = c.x;
    c.targetY = c.y;
  }

  _beginNextDecision(c) {
    this._recomputeArchetype(c);

    // Good/Guardian Wolf rushes to extinguish burning summer trees autonomously
    if (this._tryStartExtinguish(c)) {
      return;
    }

    // Trained Wolf reads island needs and walks to cast a Context-Smart Mini-Miracle
    if (this._tryStartMiniMiracle(c)) {
      return;
    }

    // Walk home to a cozy spot (Campfire / Wonder / Shrine) BEFORE curling up to sleep!
    const sleepThreshold = c.mood < 0.28 ? 38 : 24;
    if (c.stamina <= sleepThreshold) {
      this._setCozyRestTarget(c);
      c.phase = 'approach_sleep';
      c.currentAction = null;
      c.carryingKind = null;
      c.fetchResId = null;
      c.stateTimer = 9.0;
      return;
    }

    // Lonely or sad Wolf trots toward the plaza/God Hand and begs gently for attention
    if ((c.mood < 0.42 || c.lonelyTimer >= 55) && Math.random() < 0.48) {
      const hand = gameState.godHand;
      const shrine = this.world.findBuildingByType('shrine');
      if (
        hand.visible &&
        this.world.isPointOnIsland(hand.x, hand.y) &&
        !this.world.isPointInWesternWater(hand.x, hand.y)
      ) {
        c.targetX = hand.x + (c.x < hand.x ? -48 : 48);
        c.targetY = hand.y + 18;
      } else if (shrine) {
        c.targetX = shrine.x + 12;
        c.targetY = shrine.y + 54;
      } else {
        c.targetX = gameState.world.island.cx;
        c.targetY = gameState.world.island.cy + 36;
      }
      c.phase = 'beg';
      c.currentAction = null;
      c.carryingKind = null;
      c.fetchResId = null;
      c.stateTimer = 6.5;
      c.feedbackType = 'beg';
      c.feedbackTimer = 4.0;
      return;
    }

    // Sad Wolf tends to wander quietly away more often
    if (c.mood < 0.28 && Math.random() < 0.45) {
      this._enterWander(c);
      return;
    }

    const action = this._pickWeightedAction();
    c.currentAction = action;
    this._pushMemory(c, action);
    c.actionDone = false;
    c.carryingKind = null;
    c.fetchResId = null;

    // Show crisp selective BDI Thought Bubble when biological drive or clear intent shifts
    if (c.desires && c.desires.hunger >= 70 && action === CREATURE_ACTION.STEAL_FOOD) {
      this._setThought(c, 'Đói quá... lẻn tìm đồ ăn!', '#ffb74d', 2.9);
    } else if (c.desires && c.desires.boredom >= 66 && action === CREATURE_ACTION.ENTERTAIN) {
      this._setThought(c, 'Chán quá, múa cho dân vui!', '#69f0ae', 2.8);
    } else if (action === CREATURE_ACTION.HELP_BUILD) {
      this._setThought(c, 'Đi giúp dân xây nhà!', '#ffe082', 2.6);
    } else if (action === CREATURE_ACTION.SCARE_VILLAGER && c.leash && c.leash.mode === 'aggression') {
      this._setThought(c, 'Gừừ... đi hù dọa dân!', '#ff8a80', 2.6);
    }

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
    for (let tries = 0; tries < 8; tries++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = 0.22 + Math.random() * 0.48;
      const wx = cx + Math.cos(angle) * rx * dist;
      const wy = cy + Math.sin(angle) * ry * dist;
      if (!this.world.isPointInWesternWater || !this.world.isPointInWesternWater(wx, wy)) {
        c.targetX = wx;
        c.targetY = wy;
        break;
      }
    }
    c.phase = 'wander';
    c.currentAction = null;
    c.fetchResId = null;
    c.actionSheetRow = -1;
    c._prevActionRow = -1;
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
    if (Math.hypot(tx - c.x, ty - c.y) <= 22) return true;

    // Route smoothly across the wooden bridge when crossing the western stream (zero GC)
    const pt = this.world.resolveWalkTarget
      ? this.world.resolveWalkTarget(c.x, c.y, tx, ty, this._steerPt)
      : ((this._steerPt.x = tx), (this._steerPt.y = ty), this._steerPt);

    const dx = pt.x - c.x;
    const dy = pt.y - c.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0.5) return true;

    // Larger wolves stride slightly heavier yet steady; mood & archetype gently shape gait
    const moodSpeed = c.mood < 0.28 ? 0.84 : c.mood > 0.78 ? 1.08 : 1.0;
    const archSpeed =
      c.archetype === CREATURE_ARCHETYPE.TRICKSTER
        ? 1.1
        : c.archetype === CREATURE_ARCHETYPE.TYRANT
          ? 0.94
          : c.archetype === CREATURE_ARCHETYPE.GUARDIAN
            ? 1.02
            : 1.0;
    const sizeFactor = Math.max(0.76, 1.08 - (c.growth - MIN_GROWTH) * 0.14);
    const sizeSpeed = speed * sizeFactor * moodSpeed * archSpeed;
    const step = sizeSpeed * dt;
    const nx = dx / dist;
    const ny = dy / dist;
    const nextX = c.x + nx * step;
    const nextY = c.y + ny * step;

    const inWestWater = this.world.isPointInWesternWater && this.world.isPointInWesternWater(nextX, nextY);
    if (this.world.isPointOnIsland(nextX, nextY) && !inWestWater) {
      c.x = nextX;
      c.y = nextY;
    } else if (inWestWater) {
      // Slide cleanly along dry bank toward the wooden bridge at (415, 520)
      const bdx = 415 - c.x;
      const bdy = 520 - c.y;
      const blen = Math.hypot(bdx, bdy) || 1;
      const bx = c.x + (bdx / blen) * step;
      const by = c.y + (bdy / blen) * step;
      if (this.world.isPointOnIsland(bx, by) && !this.world.isPointInWesternWater(bx, by)) {
        c.x = bx;
        c.y = by;
      } else {
        const t1x = c.x - ny * step;
        const t1y = c.y + nx * step;
        const t2x = c.x + ny * step;
        const t2y = c.y - nx * step;
        const ok1 = this.world.isPointOnIsland(t1x, t1y) && !this.world.isPointInWesternWater(t1x, t1y);
        const ok2 = this.world.isPointOnIsland(t2x, t2y) && !this.world.isPointInWesternWater(t2x, t2y);
        if (ok1 && (!ok2 || Math.hypot(t1x - 415, t1y - 520) <= Math.hypot(t2x - 415, t2y - 520))) {
          c.x = t1x;
          c.y = t1y;
        } else if (ok2) {
          c.x = t2x;
          c.y = t2y;
        }
      }
    } else {
      const { cx, cy } = gameState.world.island;
      const ix = cx - c.x;
      const iy = cy - c.y;
      const ilen = Math.hypot(ix, iy) || 1;
      c.x += (ix / ilen) * step;
      c.y += (iy / ilen) * step;
    }

    // Giant Adult/Titan wolves kick up subtle paw dust puffs as they stride across the island
    if (c.growth >= ADULT_GROWTH_THRESHOLD) {
      c.stepDustTimer = (c.stepDustTimer || 0) - dt;
      if (c.stepDustTimer <= 0) {
        c.stepDustTimer = c.growth >= TITAN_GROWTH_THRESHOLD ? 0.36 : 0.54;
        this.world.spawnDust(c.x, c.y + 2, c.growth >= TITAN_GROWTH_THRESHOLD ? 3 : 2, '#d8cfb0');
      }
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

    // Track neglect time so the Wolf occasionally asks the God Hand for attention
    if (c.phase !== 'sleep' && c.phase !== 'eat_fed' && c.phase !== 'fetch_go' && c.phase !== 'fetch_return') {
      c.lonelyTimer = Math.min(120, (c.lonelyTimer || 0) + dt);
    }

    if (c.happyTimer > 0) c.happyTimer = Math.max(0, c.happyTimer - dt);
    if (c.fetchCooldown > 0) c.fetchCooldown = Math.max(0, c.fetchCooldown - dt);
    if (c.miniMiracleCooldown > 0) c.miniMiracleCooldown = Math.max(0, c.miniMiracleCooldown - dt);
    if (c.feedbackTimer > 0) {
      c.feedbackTimer = Math.max(0, c.feedbackTimer - dt);
      if (c.feedbackTimer === 0) c.feedbackType = null;
    }
    if (c.learnSignTimer > 0) {
      c.learnSignTimer = Math.max(0, c.learnSignTimer - dt);
      if (c.learnSignTimer === 0) c.learnSign = null;
    }

    // Stamina drain / recovery & BDI Biological Desires tick (Zero-GC)
    if (c.phase === 'sleep') {
      c.stamina = Math.min(100, c.stamina + dt * 12);
    } else {
      c.stamina = Math.max(0, c.stamina - dt * 1.15);
    }
    if (c.desires) {
      const hungerRate = c.phase === 'sleep' ? 0.25 : 0.65;
      c.desires.hunger = Math.min(100, c.desires.hunger + dt * hungerRate);
      c.desires.fatigue = Math.max(0, Math.min(100, Math.round(100 - c.stamina)));
      if (c.phase === 'wander' || c.phase === 'beg') {
        c.desires.boredom = Math.min(100, c.desires.boredom + dt * 0.9);
      } else if (
        c.phase === 'fetch_go' ||
        c.phase === 'fetch_return' ||
        c.phase === 'follow_leash' ||
        c.phase === 'mini_miracle' ||
        c.currentAction === CREATURE_ACTION.ENTERTAIN
      ) {
        c.desires.boredom = Math.max(0, c.desires.boredom - dt * 4.5);
      }
      if (c.desires.affection > 52) c.desires.affection = Math.max(52, c.desires.affection - dt * 0.08);
      else if (c.desires.affection < 48) c.desires.affection = Math.min(48, c.desires.affection + dt * 0.08);
    }

    // Decay thought bubble timer
    if (c.thought && c.thought.active) {
      c.thought.timer -= dt;
      if (c.thought.timer <= 0) {
        c.thought.timer = 0;
        c.thought.active = false;
      }
    }

    // Decay 3-slot sliding memory ring + legacy lastActionTimer (kept fresh during perform/hesitate)
    if (c.phase !== 'perform' && c.phase !== 'hesitate') {
      if (c.lastActionTimer > 0) {
        c.lastActionTimer -= dt;
        if (c.lastActionTimer <= 0) {
          c.lastActionTimer = 0;
          c.lastAction = null;
        }
      }
      if (Array.isArray(c.memoryRing)) {
        for (let i = 0; i < c.memoryRing.length; i++) {
          const s = c.memoryRing[i];
          if (s.timeLeft > 0) {
            s.timeLeft -= dt;
            if (s.timeLeft <= 0) {
              s.timeLeft = 0;
              s.action = null;
            }
          }
        }
      }
    }

    // Update Leash tension relative to God Hand
    if (c.leash && c.leash.mode !== 'none') {
      const hand = gameState.godHand;
      if (hand.visible) {
        const hd = Math.hypot(hand.x - c.x, hand.y - c.y);
        c.leash.tension = Math.max(0, Math.min(1, (hd - 90) / 220));
        // Gentle elastic leash tug when wandering too far from the God Hand
        if (
          c.phase === 'wander' &&
          hd > 235 &&
          this.world.isPointOnIsland(hand.x, hand.y) &&
          !this.world.isPointInWesternWater(hand.x, hand.y)
        ) {
          c.targetX = hand.x + (c.x < hand.x ? -46 : 46);
          c.targetY = hand.y + 16;
        }
      } else {
        c.leash.tension = 0;
      }
    } else if (c.leash) {
      c.leash.tension = 0;
    }

    // Stunned state (after Slap — uses action sheet row 3 slapped, fallback wonder)
    if (c.phase === 'stunned') {
      c.stunTimer -= dt;
      this._setWonderAnim(c, dt, 4.8);
      this._setActionAnim(c, ACTION_ROW_SLAPPED, dt, 6.0);
      if (c.stunTimer <= 0) {
        c.actionSheetRow = -1;
        this._enterWander(c);
      }
      return;
    }

    c.stateTimer -= dt;

    // Active Divine Leash Leading phase: walk briskly to target point, then act on context
    if (c.phase === 'follow_leash') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.18);
      this._setWalkAnim(c, dt, 9.6, arrived);
      if (arrived || c.stateTimer <= 0) {
        if (c.leash) c.leash.hasTarget = false;
        this._beginNextDecision(c);
      }
      return;
    }

    // Walk home to cozy rest spot (Campfire / Wonder / Shrine) before curling up
    if (c.phase === 'approach_sleep') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.78);
      this._setWalkAnim(c, dt, 6.2, arrived);
      if (arrived || c.stateTimer <= 0) {
        c.phase = 'sleep';
        c.stateTimer = c.mood < 0.28 ? 7.5 : 6.5;
      }
      return;
    }

    // Sleep state (Row 5, cols 4..7)
    if (c.phase === 'sleep') {
      this._setAnim(c, 5, 4, dt, 3.2);
      if (c.stamina >= 90 || c.stateTimer <= 0) {
        this._enterWander(c);
      }
      return;
    }

    // Teaching Moment (`hesitate`): Wolf pauses 2.6s before naughty acts so player can Slap / Feed / Pet!
    if (c.phase === 'hesitate') {
      const hand = gameState.godHand;
      if (hand.visible) {
        c.facingSign = hand.x >= c.x ? 1 : -1;
      }
      this._setWonderAnim(c, dt, 3.6);
      c.feedbackType = 'hesitate';
      c.feedbackTimer = 0.25;
      if (c.stateTimer <= 0) {
        c.phase = 'perform';
        c.stateTimer = 2.6;
        c.actionDone = false;
        c.feedbackType = null;
        c.lastAction = c.currentAction;
        c.lastActionTimer = MEMORY_WINDOW;
      }
      return;
    }

    // Play Fetch — Phase 1: Sprint excitedly to thrown wood/stone toy
    if (c.phase === 'fetch_go') {
      const res = this._findResourceById(c.fetchResId);
      if (!res || res.grabbed || res.inWater || res.burning) {
        c.fetchResId = null;
        this._enterWander(c);
        return;
      }
      c.targetX = res.x;
      c.targetY = res.y + 8;
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.24);
      this._setWalkAnim(c, dt, 9.5, false);
      if (arrived) {
        c.carryingKind = res.kind;
        c.phase = 'fetch_return';
        const hand = gameState.godHand;
        const shrine = this.world.findBuildingByType('shrine');
        if (
          hand.visible &&
          this.world.isPointOnIsland(hand.x, hand.y) &&
          !this.world.isPointInWesternWater(hand.x, hand.y)
        ) {
          c.targetX = hand.x;
          c.targetY = hand.y + 18;
        } else if (shrine) {
          c.targetX = shrine.x + 16;
          c.targetY = shrine.y + 44;
        } else {
          c.targetX = gameState.world.island.cx;
          c.targetY = gameState.world.island.cy + 28;
        }
        c.stateTimer = 9.0;
        this.world.spawnDust(c.x, c.y, 4, '#ffe082');
      } else if (c.stateTimer <= 0) {
        c.fetchResId = null;
        this._enterWander(c);
      }
      return;
    }

    // Play Fetch — Phase 2: Carry toy back and drop playfully near God Hand / Plaza
    if (c.phase === 'fetch_return') {
      const res = this._findResourceById(c.fetchResId);
      if (!res || res.grabbed || res.inWater) {
        c.carryingKind = null;
        c.fetchResId = null;
        this._enterWander(c);
        return;
      }
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.12);
      this._setWalkAnim(c, dt, 8.8, false);
      if (arrived || c.stateTimer <= 0) {
        const carried = c.carryingKind || 'wood';
        const dropX = c.x + (c.facingSign || 1) * 18;
        const dropY = c.y + 4;
        if (this.world.isPointOnIsland(dropX, dropY) && !this.world.isPointInWesternWater(dropX, dropY)) {
          res.x = dropX;
          res.y = dropY;
        } else {
          res.x = c.x;
          res.y = c.y;
        }
        res.vx = (c.facingSign || 1) * 18;
        res.vy = 0;
        res.vz = 115;
        res.z = 2;
        c.carryingKind = null;
        c.fetchResId = null;
        c.fetchCooldown = c.archetype === CREATURE_ARCHETYPE.TRICKSTER ? 3.0 : 4.5;
        c.lastAction = CREATURE_ACTION.ENTERTAIN;
        c.lastActionTimer = MEMORY_WINDOW;
        c.happyTimer = 2.0;
        c.lonelyTimer = 0;
        c.scaleX = 1.18;
        c.scaleY = 0.85;
        c.feedbackType = 'pet';
        c.feedbackTimer = 1.8;
        this._shiftMood(c, 0.14, true);
        this._addGrowth(c, 0.012);
        this._shiftWolfTrust(3);
        this._emitAlignment(3, 'wolf_play_fetch');
        this.world.spawnHeart(c.x, c.y - c.renderH);
        this.world.spawnSpark(c.x + 10, c.y - c.renderH + 6, '#ffe885');
        this._fetchPayload.x = c.x;
        this._fetchPayload.y = c.y;
        this._fetchPayload.kind = carried;
        eventBus.emit('CREATURE_FETCH_RETURN', this._fetchPayload);
        this._enterWander(c);
      }
      return;
    }

    // Beg for Attention when sad or neglected
    if (c.phase === 'beg') {
      const arrived = this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 0.88);
      if (arrived) {
        const hand = gameState.godHand;
        if (hand.visible) c.facingSign = hand.x >= c.x ? 1 : -1;
        this._setWonderAnim(c, dt, 3.2);
        this._setActionAnim(c, ACTION_ROW_SIT, dt, 3.2);
        c.feedbackType = 'beg';
        c.feedbackTimer = 0.25;
      } else {
        this._setWalkAnim(c, dt, 7.2, false);
      }
      if (c.stateTimer <= 0) {
        c.lonelyTimer = 20;
        c.feedbackType = null;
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

    // Context-Smart Mini-Miracle — Phase 1: Sprint to exact location needing intervention
    if (c.phase === 'approach_miracle') {
      const distToSpot = Math.hypot(c.targetX - c.x, c.targetY - c.y);
      const arrived = distToSpot <= 58 || this._moveToward(c, c.targetX, c.targetY, dt, WALK_SPEED * 1.12);
      this._setWalkAnim(c, dt, 9.2, false);
      c.feedbackType = 'mini_miracle';
      c.feedbackTimer = 0.3;
      if (arrived || c.stateTimer <= 0) {
        c.phase = 'mini_miracle';
        c.stateTimer = 1.65;
        c.actionDone = false;
      }
      return;
    }

    // Context-Smart Mini-Miracle — Phase 2: Channel & cast growth-scaled spell
    if (c.phase === 'mini_miracle') {
      const mType = c.miniMiracleType || 'rain';
      if (mType === 'fire') {
        this._setAnim(c, 4, 4, dt, 7.5);
      } else {
        this._setAnim(c, 2, 0, dt, 8.0);
      }
      this._setActionAnim(c, ACTION_ROW_CAST, dt, 6.2);
      c.feedbackType = 'mini_miracle';
      c.feedbackTimer = 0.3;
      if (!c.actionDone && c.stateTimer < 0.85) {
        c.actionDone = true;
        c.miniMiracleCooldown = BALANCE_CONFIG.WOLF_MINI_MIRACLE_CD;
        const castScale = Math.min(0.9, BALANCE_CONFIG.WOLF_MINI_SCALE * (0.78 + c.growth * 0.32));
        let outcome = mType;
        if (this._miracleSystem && this._miracleSystem.castMiniMiracle) {
          outcome = this._miracleSystem.castMiniMiracle(mType, c.targetX, c.targetY, castScale) || mType;
        }
        this._shiftWolfTrust(outcome === 'fire' ? -10 : 8);
        c.stamina = Math.max(0, c.stamina - 14);
        this._addGrowth(c, 0.024);
        this.world.spawnSpark(c.x, c.y - c.renderH, '#ffe885');
        this._miniMiraclePayload.type = mType;
        this._miniMiraclePayload.outcome = outcome;
        this._miniMiraclePayload.x = c.targetX;
        this._miniMiraclePayload.y = c.targetY;
        this._miniMiraclePayload.archetype = c.archetype;
        this._miniMiraclePayload.growth = c.growth;
        eventBus.emit('CREATURE_MINI_MIRACLE', this._miniMiraclePayload);
      }
      if (c.stateTimer <= 0) {
        c.miniMiracleType = null;
        c.feedbackType = null;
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
          if (this.world.spawnFloatingText) {
            this.world.spawnFloatingText('Sói chữa cháy!', burning.x, burning.y - 42, '#80f5ff');
          }
          this._boostNearbyVillagerFaith(burning.x, burning.y, 180, 12);
          this._emitAlignment(5, 'wolf_extinguish_fire');
          this._shiftWolfTrust(10);
          this._shiftMood(c, 0.08);
          c.happyTimer = 1.2;
          this._addGrowth(c, 0.018);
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
        c.fireScanTimer = c.archetype === CREATURE_ARCHETYPE.GUARDIAN ? 1.0 : 1.5;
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
        } else if (this._isEvilAction(c.currentAction)) {
          // Teaching Moment: hesitate 2.6s (2.8s for Trickster) before stealing food or scaring!
          c.phase = 'hesitate';
          c.stateTimer = c.archetype === CREATURE_ARCHETYPE.TRICKSTER ? 2.8 : 2.6;
          c.actionDone = false;
          c.lastAction = c.currentAction;
          c.lastActionTimer = MEMORY_WINDOW;
          c.feedbackType = 'hesitate';
          c.feedbackTimer = 2.9;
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
        // Larger mature Wolves naturally haul far more wood/food per trip
        const carryScale =
          c.growth >= TITAN_GROWTH_THRESHOLD
            ? 1.65
            : c.growth >= ADULT_GROWTH_THRESHOLD
              ? 1.35
              : c.growth >= EVOLVE_GROWTH_THRESHOLD
                ? 1.15
                : 1.0;
        if (carried === 'food') {
          gameState.village.food += Math.round(6 * carryScale);
        } else {
          gameState.village.wood += Math.round(7 * carryScale);
        }
        c.lastAction = CREATURE_ACTION.HELP_GATHER;
        c.lastActionTimer = MEMORY_WINDOW;
        this._addGrowth(c, 0.015);

        this.world.spawnSpark(c.x, c.y - Math.round(c.renderH * 0.65), '#ffe885');
        this.world.spawnDust(c.x, c.y, 5, '#e8dfb8');
        this._boostNearbyVillagerFaith(c.x, c.y, Math.round(160 * Math.max(1, c.growth * 0.85)), 10);
        this._shiftWolfTrust(5);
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
            const guardianBonus = c.archetype === CREATURE_ARCHETYPE.GUARDIAN ? 1.25 : 1.0;
            const boost = Math.round(18 * c.growth * guardianBonus);
            site.progress = Math.min(site.maxProgress, site.progress + boost);
            this.world.spawnDust(site.x, site.y - 8, 6, '#ffe082');
            this.world.spawnSpark(site.x, site.y - 36, '#ffe885');
            if (site.progress >= site.maxProgress && !site.built) {
              site.built = true;
              this._buildCompletePayload.building = site;
              eventBus.emit('village:buildingCompleted', this._buildCompletePayload);
            }
            this._boostNearbyVillagerFaith(site.x, site.y, 175, c.archetype === CREATURE_ARCHETYPE.GUARDIAN ? 15 : 12);
            this._shiftWolfTrust(7);
            this._emitAlignment(6, 'wolf_help_build');
            this._addGrowth(c, 0.018);
          }
        }
      } else if (c.currentAction === CREATURE_ACTION.ENTERTAIN) {
        this._setAnim(c, 2, 0, dt, 8.0);
        if (!c.actionDone && c.stateTimer < 1.6) {
          c.actionDone = true;
          const isTrickster = c.archetype === CREATURE_ARCHETYPE.TRICKSTER;
          this.world.spawnHeart(c.x, c.y - c.renderH);
          this.world.spawnSpark(c.x - 14, c.y - c.renderH + 8, isTrickster ? '#69f0ae' : '#ffe885');
          this._boostNearbyVillagerFaith(c.x, c.y, 170, isTrickster ? 15 : 12, isTrickster ? 8 : 0);
          this._shiftWolfTrust(6);
          this._emitAlignment(4, 'wolf_entertain');
          this._shiftMood(c, 0.05);
          this._addGrowth(c, 0.012);
          this._needPayload.villager = null;
          this._needPayload.amount = isTrickster ? 6 : 4;
          eventBus.emit('villager:needMet', this._needPayload);
        }
      } else if (c.currentAction === CREATURE_ACTION.STEAL_FOOD) {
        this._setAnim(c, 5, 0, dt, 6.5);
        if (!c.actionDone && c.stateTimer < 1.8) {
          c.actionDone = true;
          gameState.village.food = Math.max(0, gameState.village.food - 10);
          this.world.spawnDust(c.x, c.y - 10, 5, '#f5a623');
          this._addGrowth(c, 0.022);
          this._shiftWolfTrust(-8);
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
          if (c.archetype === CREATURE_ARCHETYPE.TYRANT) {
            this._needPayload.villager = null;
            this._needPayload.amount = 5;
            eventBus.emit('MIRACLE_FEAR_BELIEF', this._needPayload);
          }
          this._addGrowth(c, 0.012);
          this._shiftWolfTrust(-12);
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

  _boostNearbyVillagerFaith(x, y, radius, amount, energyBonus = 0) {
    const villagers = gameState.village.villagers;
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      if (Math.hypot(v.x - x, v.y - y) <= radius) {
        v.faith = Math.min(100, v.faith + amount);
        if (energyBonus > 0) {
          v.energy = Math.min(100, v.energy + energyBonus);
          v.celebrateTimer = Math.max(v.celebrateTimer || 0, 1.0);
        }
      }
    }
  }

  _setWalkAnim(c, dt, fps, isIdlePose = false) {
    const isUrgent =
      c.phase === 'afraid' ||
      c.phase === 'extinguish' ||
      c.phase === 'follow_call' ||
      c.phase === 'fetch_go' ||
      c.phase === 'approach_miracle';
    const isCub = c.wolfForm === 'fourLegged';
    const sign = c.facingSign < 0 ? -1 : 1;

    if (c.facingDir === 'down') {
      if (isCub) {
        const cols = sign < 0 ? CUB_DOWN_L : CUB_DOWN_R;
        this._setAnimSeq(c, 0, cols, dt, isUrgent ? 6.5 : 5.0, isIdlePose);
      } else {
        const cols = sign < 0 ? ADULT_DOWN_L : ADULT_DOWN_R;
        this._setAnimSeq(c, 0, cols, dt, isUrgent ? 6.8 : 5.2, isIdlePose);
      }
    } else if (c.facingDir === 'up') {
      if (isCub) {
        const cols = sign < 0 ? CUB_UP_L : CUB_UP_R;
        this._setAnimSeq(c, 0, cols, dt, isUrgent ? 6.5 : 5.0, isIdlePose);
      } else {
        this._setAnimSeq(c, 0, ADULT_UP_WALK, dt, isUrgent ? 6.8 : 5.2, isIdlePose);
      }
    } else if (isCub) {
      // Horizontal walk: Right (cols 0..3) / Left (cols 4..7)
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

    if (c.happyTimer > 0 && c.feedbackType === 'pet') {
      this._setActionAnim(c, ACTION_ROW_PETTED, dt, 6.2);
    } else if (isIdlePose) {
      this._setActionAnim(c, ACTION_ROW_SIT, dt, 2.8);
    } else if (isUrgent) {
      this._setActionAnim(c, ACTION_ROW_RUN, dt, 8.8);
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
    c._prevActionRow = c.actionSheetRow;
    c.actionSheetRow = -1;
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
    c._prevActionRow = c.actionSheetRow;
    c.actionSheetRow = -1;
    c.animTimer += dt * fps;
    c.animFrame = Math.floor(c.animTimer) % 4;
  }

  _setActionAnim(c, row, dt, fps) {
    const prevRow = c.actionSheetRow >= 0 ? c.actionSheetRow : c._prevActionRow;
    if (prevRow !== row) {
      c.actionSheetRow = row;
      c._prevActionRow = row;
      c.actionSheetTimer = 0;
      c.actionSheetFrame = 0;
    } else {
      c.actionSheetRow = row;
      c._prevActionRow = row;
      c.actionSheetTimer += dt * fps;
      c.actionSheetFrame = Math.floor(c.actionSheetTimer) % ACTION_SHEET_COLS;
    }
  }

  /**
   * Renders the White Wolf inside WorldSystem's unified Y-depth sorted pass.
   */
  renderCreature(ctx, c) {
    const alignment = gameState.belief.alignment;
    const arch = c.archetype || CREATURE_ARCHETYPE.NEUTRAL;
    const isHovered = gameState.godHand.hoveredType === 'creature';
    const t = gameState.time;
    const happyBounce =
      c.happyTimer > 0
        ? Math.abs(Math.sin(t * 14)) * 5
        : c.phase === 'beg'
          ? Math.abs(Math.sin(t * 5.5)) * 3
          : arch === CREATURE_ARCHETYPE.TRICKSTER && c.phase !== 'sleep' && c.phase !== 'stunned'
            ? Math.abs(Math.sin(t * 8.2)) * 2.4
            : c.mood > 0.78
              ? Math.abs(Math.sin(t * 7)) * 2.5
              : 0;
    const sadDroop = c.mood < 0.28 && c.phase !== 'stunned' ? 3 : 0;
    const g = c.growth || 1;

    // 1. Ground shadow, Archetype/Alignment sigil & Colossal Titan halo (all scaled by growth)
    const sunDx = this.world.getSunShadowOffsetX ? this.world.getSunShadowOffsetX() * 0.65 * g : 0;
    ctx.save();
    ctx.fillStyle = 'rgba(12, 28, 18, 0.36)';
    ctx.beginPath();
    ctx.ellipse(c.x + sunDx, c.y + 2, 30 * g, 13 * g, 0, 0, Math.PI * 2);
    ctx.fill();

    if (alignment >= 15 || arch === CREATURE_ARCHETYPE.GUARDIAN) {
      const strength = Math.min(1, Math.max(0.25, (alignment - 10) / 90));
      ctx.fillStyle = `rgba(255, 245, 170, ${(0.18 + strength * 0.22).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, (36 + strength * 6) * g, (16 + strength * 3) * g, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle =
        arch === CREATURE_ARCHETYPE.GUARDIAN
          ? 'rgba(180, 248, 255, 0.72)'
          : `rgba(255, 248, 200, ${(0.45 + strength * 0.4).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (alignment <= -15 || arch === CREATURE_ARCHETYPE.TYRANT) {
      const strength = Math.min(1, Math.max(0.28, (-alignment - 10) / 90));
      ctx.fillStyle = `rgba(210, 35, 65, ${(0.2 + strength * 0.26).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, (36 + strength * 6) * g, (16 + strength * 3) * g, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 75, 95, ${(0.48 + strength * 0.42).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (arch === CREATURE_ARCHETYPE.TRICKSTER) {
      ctx.fillStyle = 'rgba(105, 240, 174, 0.16)';
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 36 * g, 16 * g, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 232, 133, 0.62)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (isHovered) {
      ctx.strokeStyle = 'rgba(200, 245, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 34 * g, 15 * g, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Colossal Titan outer majesty ring when mature (growth >= 1.64)
    if (g >= TITAN_GROWTH_THRESHOLD) {
      const pulse = 0.85 + Math.sin(t * 2.8) * 0.15;
      ctx.strokeStyle =
        arch === CREATURE_ARCHETYPE.TYRANT
          ? 'rgba(255, 90, 110, 0.42)'
          : arch === CREATURE_ARCHETYPE.TRICKSTER
            ? 'rgba(105, 240, 174, 0.42)'
            : arch === CREATURE_ARCHETYPE.GUARDIAN
              ? 'rgba(255, 236, 150, 0.48)'
              : 'rgba(210, 242, 255, 0.36)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 2, 44 * g * pulse, 19 * g * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 2. White/Evil Wolf sprite frame scaled smoothly by c.growth (action sheet -> master sheet fallback)
    const isEvilWolf = alignment <= -25 || arch === CREATURE_ARCHETYPE.TYRANT;
    const masterKey = isEvilWolf
      ? c.wolfForm === 'twoLegged'
        ? 'snow_wolf_evil'
        : 'snow_wolf_evil_cub'
      : c.spriteKey;
    const img =
      gameState.assets.images[masterKey] ||
      gameState.assets.images[c.spriteKey] ||
      gameState.assets.images.snow_wolf;
    const actionKey = isEvilWolf ? 'wolf_evil_actions' : 'wolf_good_actions';
    const actionImg =
      gameState.assets.images[actionKey] || gameState.assets.images.wolf_good_actions;
    const activeActionRow =
      c.happyTimer > 0 &&
      c.feedbackType === 'pet' &&
      c.phase !== 'stunned' &&
      c.phase !== 'sleep' &&
      c.phase !== 'eat_fed' &&
      c.phase !== 'mini_miracle'
        ? ACTION_ROW_PETTED
        : c.actionSheetRow;
    const useActionSheet =
      activeActionRow >= 0 &&
      activeActionRow < ACTION_SHEET_ROWS &&
      Boolean(actionImg && actionImg.complete && actionImg.naturalWidth > 0);
    const drawX = Math.round(c.x);
    const drawY = Math.round(c.y - happyBounce + sadDroop);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(drawX, drawY);
    ctx.scale(c.scaleX, c.scaleY);

    if (useActionSheet) {
      const cellW = actionImg.naturalWidth / ACTION_SHEET_COLS;
      const cellH = actionImg.naturalHeight / ACTION_SHEET_ROWS;
      const col =
        activeActionRow === ACTION_ROW_PETTED && c.actionSheetRow !== ACTION_ROW_PETTED
          ? Math.floor(t * 6.2) % ACTION_SHEET_COLS
          : Math.max(0, Math.min(ACTION_SHEET_COLS - 1, c.actionSheetFrame || 0));
      const sx = Math.round(col * cellW);
      const sy = Math.round(activeActionRow * cellH);
      const dstW = Math.round(c.renderW);
      const dstH = Math.round(c.renderH);
      // Action sheets use anchorY = 121/128 matching the master sheet baseline.
      const footPad = Math.round(dstH * ((128 - 121) / 128));
      const dstX = Math.round(-dstW * 0.5);
      const dstY = Math.round(-dstH + footPad);
      const flipX = c.facingSign < 0 ? -1 : 1;
      ctx.save();
      if (flipX < 0) ctx.scale(-1, 1);
      ctx.drawImage(
        actionImg,
        sx,
        sy,
        Math.round(cellW),
        Math.round(cellH),
        dstX,
        dstY,
        dstW,
        dstH
      );
      ctx.restore();

      if (alignment >= 35 || arch === CREATURE_ARCHETYPE.GUARDIAN) {
        ctx.fillStyle = 'rgba(255, 250, 195, 0.13)';
        ctx.beginPath();
        ctx.arc(0, -dstH * 0.48, 28 * g, 0, Math.PI * 2);
        ctx.fill();
      } else if (alignment <= -35 || arch === CREATURE_ARCHETYPE.TYRANT) {
        ctx.fillStyle = 'rgba(220, 30, 60, 0.16)';
        ctx.beginPath();
        ctx.arc(0, -dstH * 0.48, 28 * g, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (img && img.complete && img.naturalWidth > 0) {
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

      if (alignment >= 35 || arch === CREATURE_ARCHETYPE.GUARDIAN) {
        ctx.fillStyle = 'rgba(255, 250, 195, 0.13)';
        ctx.beginPath();
        ctx.arc(0, -dstH * 0.48, 28 * g, 0, Math.PI * 2);
        ctx.fill();
      } else if (alignment <= -35 || arch === CREATURE_ARCHETYPE.TYRANT) {
        ctx.fillStyle = 'rgba(220, 30, 60, 0.16)';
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

    // Subtle orbiting archetype pixel sparkles (zero GC, zero shadowBlur)
    if (arch === CREATURE_ARCHETYPE.GUARDIAN) {
      for (let i = 0; i < 3; i++) {
        const a = t * 1.9 + i * 2.094;
        const px = Math.round(Math.cos(a) * 28 * g);
        const py = Math.round(-c.renderH * 0.52 + Math.sin(a) * 10 * g);
        ctx.fillStyle = i === 0 ? '#80f5ff' : '#ffe885';
        ctx.fillRect(px - 1, py - 1, 3, 3);
      }
    } else if (arch === CREATURE_ARCHETYPE.TRICKSTER) {
      for (let i = 0; i < 3; i++) {
        const a = t * 3.1 + i * 2.094;
        const px = Math.round(Math.sin(a) * 26 * g);
        const py = Math.round(-c.renderH * 0.48 + Math.sin(a * 2) * 11 * g);
        ctx.fillStyle = i === 1 ? '#ffd54f' : '#69f0ae';
        ctx.fillRect(px - 1, py - 1, 3, 3);
      }
    } else if (arch === CREATURE_ARCHETYPE.TYRANT) {
      for (let i = 0; i < 3; i++) {
        const prog = (t * 0.95 + i * 0.333) % 1;
        const px = Math.round(Math.sin(t * 2.4 + i * 2.1) * 20 * g);
        const py = Math.round(-6 - prog * c.renderH * 0.78);
        ctx.fillStyle = prog < 0.5 ? '#ff5252' : '#ff9800';
        ctx.fillRect(px - 1, py - 1, 3, 3);
      }
    }

    if (c.carryingKind) {
      const s = Math.max(1, g * 0.85);
      const topY = Math.round(-c.renderH - 2);
      if (c.carryingKind === 'food') {
        ctx.fillStyle = '#e67e22';
        ctx.fillRect(Math.round(-9 * s), topY, Math.round(18 * s), Math.round(9 * s));
        ctx.fillStyle = '#ffd97d';
        ctx.fillRect(Math.round(-6 * s), Math.round(topY - 2 * s), Math.round(12 * s), Math.round(4 * s));
      } else if (c.carryingKind === 'stone') {
        ctx.fillStyle = '#607d8b';
        ctx.fillRect(Math.round(-8 * s), Math.round(topY - 1), Math.round(16 * s), Math.round(9 * s));
        ctx.fillStyle = '#80f5ff';
        ctx.fillRect(Math.round(-3 * s), Math.round(topY - 3 * s), Math.round(6 * s), Math.round(5 * s));
      } else {
        ctx.fillStyle = '#8d5524';
        ctx.fillRect(Math.round(-10 * s), topY, Math.round(20 * s), Math.round(8 * s));
        ctx.fillStyle = '#d4a373';
        ctx.fillRect(Math.round(6 * s), topY, Math.round(4 * s), Math.round(8 * s));
      }
    }

    ctx.restore();

    // 3. Concise Thought Bubble (priority) OR tiny action/feedback badge above Wolf's head (never overlapping)
    const showThought = Boolean(c.thought && c.thought.active && c.thought.timer > 0 && c.thought.text);
    if (showThought) {
      this._renderThoughtBubble(ctx, c, drawX, drawY - c.renderH - 16);
    } else {
      this._renderCreatureBadge(ctx, c, drawX, drawY - c.renderH - 6);
    }
  }

  _renderThoughtBubble(ctx, c, x, y) {
    const alpha = Math.min(1, c.thought.timer * 1.4);
    const tx = Math.round(x);
    const ty = Math.round(y + Math.sin(gameState.time * 3.8) * 1.5);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = 'bold 10px monospace';
    const textW = Math.ceil(ctx.measureText(c.thought.text).width);
    const bw = textW + 14;
    const bh = 18;
    const bx = Math.round(tx - bw * 0.5);
    const by = Math.round(ty - bh);

    ctx.fillStyle = 'rgba(11, 23, 36, 0.88)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = c.thought.accent || '#ffe082';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);

    // Two tiny descending pixel thought dots toward the Wolf's head
    ctx.fillStyle = c.thought.accent || '#ffe082';
    ctx.fillRect(tx - 2, by + bh + 2, 4, 3);
    ctx.fillRect(tx - 1, by + bh + 6, 2, 2);

    ctx.fillStyle = '#fff9e6';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(c.thought.text, tx, by + bh * 0.5 + 0.5);
    ctx.restore();
  }

  _renderCreatureBadge(ctx, c, x, y) {
    let icon = null;
    const hasBakedQuestion = c.animRow === 4 && c.animColOffset === 0;
    const hasBakedSleepZ = c.animRow === 5 && c.animColOffset === 4;
    if (c.phase === 'hesitate' || c.feedbackType === 'hesitate') {
      // Always show high-contrast warning badge during Teaching Moment so player can intervene!
      icon = 'hesitate';
    } else if (c.phase === 'approach_miracle' || c.phase === 'mini_miracle' || c.feedbackType === 'mini_miracle') {
      icon = 'mini_miracle';
    } else if (c.phase === 'beg' || c.feedbackType === 'beg') {
      icon = 'beg';
    } else if (c.phase === 'fetch_go' || c.phase === 'fetch_return' || c.feedbackType === 'fetch') {
      icon = 'fetch';
    } else if (c.feedbackType === 'confused') {
      icon = hasBakedQuestion ? null : 'confused';
    } else if (c.phase === 'stunned' || c.feedbackType === 'slap') {
      icon = 'stun';
    } else if (c.phase === 'afraid' || c.feedbackType === 'afraid') {
      icon = 'scare_villager';
    } else if (c.phase === 'curious' || c.feedbackType === 'curious') {
      icon = hasBakedQuestion ? null : 'curious';
    } else if (c.phase === 'extinguish' || c.feedbackType === 'extinguish') {
      icon = 'extinguish';
    } else if (c.phase === 'sleep' || c.phase === 'approach_sleep') {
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
      ctx.fillStyle = 'rgba(13, 27, 42, 0.82)';
      ctx.fillRect(ix - 9, iy - 8, 18, 15);
      ctx.strokeStyle =
        icon === 'steal_food' || icon === 'scare_villager' || icon === 'stun' || icon === 'hesitate'
          ? 'rgba(255, 110, 110, 0.85)'
          : icon === 'extinguish' || icon === 'sad' || icon === 'mini_miracle'
            ? 'rgba(128, 222, 255, 0.85)'
            : 'rgba(255, 240, 175, 0.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(ix - 9, iy - 8, 18, 15);

      if (icon === 'heart' || icon === 'entertain') {
        ctx.fillStyle = '#ff6b81';
        ctx.fillRect(ix - 4, iy - 4, 3, 3);
        ctx.fillRect(ix + 1, iy - 4, 3, 3);
        ctx.fillRect(ix - 5, iy - 2, 10, 3);
        ctx.fillRect(ix - 3, iy + 1, 6, 2);
        ctx.fillRect(ix - 1, iy + 3, 2, 2);
      } else if (icon === 'mini_miracle') {
        // Glowing spell diamond tinted by chosen context-smart miracle
        const mType = c.miniMiracleType || 'rain';
        ctx.fillStyle =
          mType === 'fire'
            ? '#ff7043'
            : mType === 'heal'
              ? '#69f0ae'
              : mType === 'food'
                ? '#ffd54f'
                : '#4dd0e1';
        ctx.fillRect(ix - 1, iy - 5, 2, 10);
        ctx.fillRect(ix - 4, iy - 2, 8, 4);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(ix - 1, iy - 1, 2, 2);
      } else if (icon === 'hesitate') {
        // Amber/Red '? !' Teaching Moment alert
        ctx.fillStyle = '#ffb74d';
        ctx.fillRect(ix - 6, iy - 5, 5, 2);
        ctx.fillRect(ix - 3, iy - 3, 2, 2);
        ctx.fillRect(ix - 4, iy - 1, 2, 2);
        ctx.fillRect(ix - 4, iy + 2, 2, 2);
        ctx.fillStyle = '#ff5252';
        ctx.fillRect(ix + 3, iy - 5, 2, 6);
        ctx.fillRect(ix + 3, iy + 2, 2, 2);
      } else if (icon === 'beg') {
        // Warm golden paw-heart asking for affection
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(ix - 5, iy - 4, 2, 2);
        ctx.fillRect(ix - 1, iy - 5, 2, 2);
        ctx.fillRect(ix + 3, iy - 4, 2, 2);
        ctx.fillStyle = '#ff80ab';
        ctx.fillRect(ix - 3, iy - 1, 6, 4);
        ctx.fillRect(ix - 1, iy + 3, 2, 1);
      } else if (icon === 'fetch') {
        // Bright playful sparkle star
        ctx.fillStyle = '#ffe885';
        ctx.fillRect(ix - 1, iy - 5, 2, 10);
        ctx.fillRect(ix - 5, iy - 1, 10, 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(ix - 2, iy - 2, 4, 4);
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
