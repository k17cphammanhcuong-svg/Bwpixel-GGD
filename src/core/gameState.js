/**
 * Single Source of Truth for BW2-Pixel (v0.5-world-life).
 * Holds world dimensions, island bounds, viewport transform, resources,
 * buildings, villagers, White Wolf creature state, belief/mana/alignment,
 * 4-season cycle state, pooled effects, miracle stroke & active zones, and God Hand state.
 */

export const WORLD_WIDTH = 1600;
export const WORLD_HEIGHT = 1000;

export const HAND_STATE = Object.freeze({
  IDLE: 'Idle',
  GRAB: 'Grab',
  THROW: 'Throw',
  PET: 'Pet',
  SLAP: 'Slap',
  DRAW_MIRACLE: 'DrawMiracle',
});

export const SEASON_DURATION = 75;
export const SEASON_ORDER = Object.freeze(['spring', 'summer', 'autumn', 'winter']);
export const SEASON_PARTICLE_POOL_SIZE = 45;

export const SEASON_CONFIG = Object.freeze({
  spring: Object.freeze({
    name: 'spring',
    growthMult: 1.4,
    harvestMult: 1.2,
    harvestDryMult: 1.2,
    targetMoisture: 0.7,
    prayMult: 1.0,
    foodConsumeMult: 1.0,
    overlayColor: 'rgba(255, 224, 236, 0.06)',
    particleColor: '#ffd1dc',
  }),
  summer: Object.freeze({
    name: 'summer',
    growthMult: 1.1,
    harvestMult: 1.3,
    harvestDryMult: 0.6,
    targetMoisture: 0.25,
    prayMult: 1.0,
    foodConsumeMult: 1.0,
    overlayColor: 'rgba(255, 208, 105, 0.09)',
    particleColor: null,
  }),
  autumn: Object.freeze({
    name: 'autumn',
    growthMult: 0.8,
    harvestMult: 1.5,
    harvestDryMult: 1.5,
    targetMoisture: 0.55,
    prayMult: 1.25,
    foodConsumeMult: 1.0,
    overlayColor: 'rgba(232, 138, 62, 0.09)',
    particleColor: '#e8963c',
  }),
  winter: Object.freeze({
    name: 'winter',
    growthMult: 0.0,
    harvestMult: 0.25,
    harvestDryMult: 0.25,
    targetMoisture: 0.65,
    prayMult: 1.0,
    foodConsumeMult: 1.25,
    overlayColor: 'rgba(182, 220, 255, 0.11)',
    particleColor: '#eef8ff',
  }),
});

export const EFFECT_POOL_SIZE = 192;
export const FLOATING_TEXT_POOL_SIZE = 16;
export const MAX_STROKE_POINTS = 128;
export const MAX_MIRACLE_ZONES = 8;

function createFloatingTextPool() {
  const pool = new Array(FLOATING_TEXT_POOL_SIZE);
  for (let i = 0; i < FLOATING_TEXT_POOL_SIZE; i++) {
    pool[i] = {
      active: false,
      text: '',
      x: 0,
      y: 0,
      vy: -30,
      color: '#fff8e1',
      life: 0,
      maxLife: 1.25,
    };
  }
  return pool;
}

function createEffectPool() {
  const pool = new Array(EFFECT_POOL_SIZE);
  for (let i = 0; i < EFFECT_POOL_SIZE; i++) {
    pool[i] = {
      active: false,
      type: 'particle', // 'particle' | 'ring' | 'spark' | 'heart' | 'star' | 'raindrop' | 'flame'
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      radius: 0,
      maxRadius: 0,
      size: 4,
      color: '#ffffff',
      life: 0,
      maxLife: 1,
    };
  }
  return pool;
}

function createWeatherPool() {
  const pool = new Array(SEASON_PARTICLE_POOL_SIZE);
  for (let i = 0; i < SEASON_PARTICLE_POOL_SIZE; i++) {
    pool[i] = {
      x: (i * 113) % WORLD_WIDTH,
      y: (i * 71) % WORLD_HEIGHT,
      vx: -12 + (i % 5) * 4,
      vy: 18 + (i % 4) * 7,
      size: i % 3 === 0 ? 4 : 3,
      phase: i * 0.65,
    };
  }
  return pool;
}

function createStrokePool() {
  const pts = new Array(MAX_STROKE_POINTS);
  for (let i = 0; i < MAX_STROKE_POINTS; i++) {
    pts[i] = { x: 0, y: 0 };
  }
  return pts;
}

function createMiracleZonePool() {
  const zones = new Array(MAX_MIRACLE_ZONES);
  for (let i = 0; i < MAX_MIRACLE_ZONES; i++) {
    zones[i] = {
      active: false,
      type: 'rain', // 'rain' | 'fire' | 'campfire'
      x: 0,
      y: 0,
      radius: 120,
      life: 0,
      maxLife: 6,
      tickTimer: 0,
      effectTimer: 0,
    };
  }
  return zones;
}

export const BALANCE_CONFIG = Object.freeze({
  MIRACLE_HEAL_COST: 16,
  MIRACLE_HEAL_RADIUS: 130,
  MIRACLE_HEAL_ENERGY: 45,
  MIRACLE_HEAL_FAITH: 16,
  MIRACLE_HEAL_MOOD: 0.22,
  TREE_CHOPS_TO_STUMP: 5,
  STUMP_REGROW_SEC: 48,
  MIN_MATURE_TREES: 2,
  WOLF_MINI_MIRACLE_CD: 45,
  WOLF_MINI_SCALE: 0.55,
  WOLF_CALL_COOLDOWN: 6,
  WORLD_EVENT_MIN_SEC: 95,
  WORLD_EVENT_MAX_SEC: 120,
  FESTIVAL_MANA_BONUS: 28,
  AUTOSAVE_INTERVAL: 15,
});

export function createInitialGameState() {
  return {
    time: 0,
    screen: 'title', // 'title' | 'playing'
    paused: false,
    viewport: {
      width: window.innerWidth || 960,
      height: window.innerHeight || 600,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      baseScale: 1,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    },
    camera: {
      x: WORLD_WIDTH * 0.5,
      y: WORLD_HEIGHT * 0.5,
      zoom: 1.0,
      targetZoom: 1.0,
      fitZoom: 1.0,
      minZoom: 0.62,
      maxZoom: 2.4,
      safeTop: 52,
      safeBottom: 18,
      focusTarget: null,
      shakeTrauma: 0,
    },
    world: {
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
      island: {
        cx: WORLD_WIDTH * 0.5,
        cy: WORLD_HEIGHT * 0.5,
        rx: 640,
        ry: 355,
      },
      /** @type {Array<object>} */
      resources: [],
      /** @type {Array<object>} */
      buildings: [],
      /** @type {Array<object>} */
      farms: [],
      /** @type {Array<object>} */
      effects: createEffectPool(),
      /** @type {Array<object>} */
      floatingTexts: createFloatingTextPool(),
      influenceFlashTimer: 0,
      event: {
        type: 'none', // 'none' | 'storm' | 'boat' | 'festival'
        phase: 'calm', // 'calm' | 'telegraph' | 'active'
        timer: 0,
        nextTimer: 100,
        lightningTimer: 0,
        lightningAlpha: 0,
        lightningX: WORLD_WIDTH * 0.5,
        lightningY: WORLD_HEIGHT * 0.5,
        dropDone: false,
      },
      callRing: {
        active: false,
        x: 0,
        y: 0,
        timer: 0,
        duration: 1.1,
      },
      // Pre-allocated Desire Flag slots (zero GC, ported from RPG computeVillageDesires)
      desires: [
        { active: false, kind: 'food', urgent: false, x: 0, y: 0, color: '#ffd54f' },
        { active: false, kind: 'housing', urgent: false, x: 0, y: 0, color: '#9ce8ff' },
        { active: false, kind: 'materials', urgent: false, x: 0, y: 0, color: '#e6b87a' },
        { active: false, kind: 'faith', urgent: false, x: 0, y: 0, color: '#80f5ff' },
      ],
      // Single pre-allocated Village Whisper slot (atmospheric villager thoughts)
      whisper: {
        active: false,
        villagerId: null,
        text: '',
        timer: 0,
        maxTimer: 3.8,
        cooldown: 8,
        tone: 'neutral', // 'good' | 'evil' | 'neutral'
      },
      // Atmospheric Kraken cameo during Storm event (strictly NO HP / NO combat)
      kraken: {
        rise: 0, // 0 = hidden beneath ocean, 1 = visible offshore
        x: WORLD_WIDTH - 190,
        y: WORLD_HEIGHT - 125,
      },
      // Pre-allocated optional Village Prayer Scroll (iconic Black & White golden wish scroll)
      wish: {
        active: false,
        kind: null,
        title: '',
        hint: '',
        rewardBelief: 28,
        accent: '#ffe082',
        x: WORLD_WIDTH * 0.5,
        y: WORLD_HEIGHT * 0.5 - 38,
        timer: 0,
        cooldown: 22,
        seq: 0,
      },
    },
    season: {
      index: 0,
      name: 'spring',
      year: 1,
      timer: 0,
      duration: SEASON_DURATION,
      moisture: SEASON_CONFIG.spring.targetMoisture,
      growthMult: SEASON_CONFIG.spring.growthMult,
      harvestMult: SEASON_CONFIG.spring.harvestMult,
      prayMult: SEASON_CONFIG.spring.prayMult,
      foodConsumeMult: SEASON_CONFIG.spring.foodConsumeMult,
      weatherParticles: createWeatherPool(),
    },
    village: {
      /** @type {Array<object>} */
      villagers: [],
      food: 55,
      wood: 24,
      stone: 14,
      housingCap: 8,
      maxPop: 20,
      wolfTrust: 10, // -100 (deep dread) to +100 (beloved guardian)
      wishesFulfilled: 0,
    },
    creature: null,
    belief: {
      mana: 35,
      maxMana: 100,
      totalBelief: 35,
      alignment: 0, // -100 (Evil) to +100 (Good)
      influenceRadius: 355,
      targetInfluenceRadius: 355,
      pulse: 0,
    },
    miracle: {
      stroke: createStrokePool(),
      strokeLen: 0,
      zones: createMiracleZonePool(),
      lastRecognized: null, // 'rain' | 'fire' | 'food' | null
      feedbackTimer: 0,
      feedbackColor: '#80f5ff',
    },
    godHand: {
      state: HAND_STATE.IDLE,
      x: WORLD_WIDTH / 2,
      y: WORLD_HEIGHT / 2,
      visible: false,
      pointerType: 'mouse',
      hoveredId: null,
      hoveredType: null, // 'resource' | 'villager' | 'creature' | null
      grabbedId: null,
      grabbedType: null, // 'resource' | 'villager' | null
      chargedMiracle: null, // 'rain' | 'fire' | 'food' | null
      grabOffsetX: 0,
      grabOffsetY: 0,
      throwAnimTimer: 0,
      petAnimTimer: 0,
      slapAnimTimer: 0,
      releaseSpeed: 0,
    },
    assets: {
      images: {},
      loaded: false,
    },
  };
}

export const gameState = createInitialGameState();
