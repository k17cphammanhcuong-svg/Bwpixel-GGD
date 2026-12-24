import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from './core/gameState.js';
import { InputController } from './core/input.js';
import { WorldSystem } from './systems/world.js';
import { GodHandSystem } from './systems/godHand.js';

/**
 * Main entrypoint for BW2-Pixel (Milestone 1 — v0.1-godhand).
 * Initializes Canvas, loads island resource assets, binds unified input,
 * and runs a fixed-safe 60 FPS game loop.
 */

const ASSET_MANIFEST = {
  tree_oak: './assets/island/tree_oak.png',
  tree_pine: './assets/island/tree_pine.png',
  ore_crystal: './assets/island/ore_crystal.png',
};

function loadAssets(manifest) {
  const entries = Object.entries(manifest);
  return Promise.all(
    entries.map(
      ([key, src]) =>
        new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            gameState.assets.images[key] = img;
            resolve();
          };
          img.onerror = () => {
            // WorldSystem gracefully renders pixel-art fallbacks if an asset is missing.
            resolve();
          };
          img.src = src;
        })
    )
  ).then(() => {
    gameState.assets.loaded = true;
  });
}

function resizeCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;

  canvas.width = Math.max(1, Math.floor(width * dpr));
  canvas.height = Math.max(1, Math.floor(height * dpr));

  const scale = Math.min(width / WORLD_WIDTH, height / WORLD_HEIGHT);
  const offsetX = (width - WORLD_WIDTH * scale) * 0.5;
  const offsetY = (height - WORLD_HEIGHT * scale) * 0.5;

  gameState.viewport.width = width;
  gameState.viewport.height = height;
  gameState.viewport.dpr = dpr;
  gameState.viewport.scale = scale;
  gameState.viewport.offsetX = offsetX;
  gameState.viewport.offsetY = offsetY;
}

async function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  if (!canvas) {
    throw new Error('Missing #game-canvas element.');
  }

  const ctx = canvas.getContext('2d', { alpha: false });
  resizeCanvas(canvas);
  window.addEventListener('resize', () => resizeCanvas(canvas));

  const worldSystem = new WorldSystem();
  const godHandSystem = new GodHandSystem(worldSystem);
  const inputController = new InputController(canvas);

  worldSystem.init();
  godHandSystem.init();

  await loadAssets(ASSET_MANIFEST);

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    gameState.time += dt;

    // Update systems
    godHandSystem.update(dt);
    worldSystem.update(dt);

    // Render
    const { width, height, dpr, scale, offsetX, offsetY } = gameState.viewport;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    // Seamless deep-ocean backdrop outside logical world bounds
    ctx.fillStyle = '#163b5c';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = false;

    worldSystem.render(ctx);
    godHandSystem.render(ctx);

    ctx.restore();

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);

  // Clean reference for inspection/debugging if needed
  window.__BW2__ = { gameState, inputController, worldSystem, godHandSystem };
}

bootstrap();
