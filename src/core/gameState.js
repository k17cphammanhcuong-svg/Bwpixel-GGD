/**
 * Single Source of Truth for BW2-Pixel (v0.1-godhand).
 * Holds world dimensions, island bounds, viewport transform, resources,
 * visual effects, and God Hand state.
 */

export const WORLD_WIDTH = 960;
export const WORLD_HEIGHT = 600;

export const HAND_STATE = Object.freeze({
  IDLE: 'Idle',
  GRAB: 'Grab',
  THROW: 'Throw',
});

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
      decorations: [],
      /** @type {Array<object>} */
      effects: [],
    },
    godHand: {
      state: HAND_STATE.IDLE,
      x: WORLD_WIDTH / 2,
      y: WORLD_HEIGHT / 2,
      visible: false,
      pointerType: 'mouse',
      hoveredId: null,
      grabbedId: null,
      grabOffsetX: 0,
      grabOffsetY: 0,
      throwAnimTimer: 0,
      releaseSpeed: 0,
    },
    assets: {
      images: {},
      loaded: false,
    },
  };
}

export const gameState = createInitialGameState();
