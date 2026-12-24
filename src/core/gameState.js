/**
 * Single Source of Truth for BW2-Pixel (v0.4-miracles).
 * Holds world dimensions, island bounds, viewport transform, resources,
 * buildings, villagers, White Wolf creature state, belief/mana/alignment,
 * pooled effects, miracle stroke & active zones, and God Hand state.
 */

export const WORLD_WIDTH = 960;
export const WORLD_HEIGHT = 600;

export const HAND_STATE = Object.freeze({
  IDLE: 'Idle',
  GRAB: 'Grab',
  THROW: 'Throw',
  PET: 'Pet',
  SLAP: 'Slap',
  DRAW_MIRACLE: 'DrawMiracle',
});

export const EFFECT_POOL_SIZE = 192;
export const MAX_STROKE_POINTS = 128;
export const MAX_MIRACLE_ZONES = 8;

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
      type: 'rain', // 'rain' | 'fire'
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

export function createInitialGameState() {
  return {
    time: 0,
    viewport: {
      width: window.innerWidth || WORLD_WIDTH,
      height: window.innerHeight || WORLD_HEIGHT,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    },
    world: {
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
      island: {
        cx: WORLD_WIDTH / 2,
        cy: WORLD_HEIGHT / 2 + 12,
        rx: 345,
        ry: 215,
      },
      /** @type {Array<object>} */
      resources: [],
      /** @type {Array<object>} */
      buildings: [],
      /** @type {Array<object>} */
      effects: createEffectPool(),
    },
    village: {
      /** @type {Array<object>} */
      villagers: [],
      food: 55,
      wood: 20,
      stone: 10,
    },
    creature: null,
    belief: {
      mana: 35,
      maxMana: 100,
      totalBelief: 35,
      alignment: 0, // -100 (Evil) to +100 (Good)
      influenceRadius: 165,
      targetInfluenceRadius: 165,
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
