import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from './core/gameState.js';
import { InputController } from './core/input.js';
import { WorldSystem } from './systems/world.js';
import { GodHandSystem } from './systems/godHand.js';
import { BeliefSystem } from './systems/beliefSystem.js';
import { MiracleSystem } from './systems/miracleSystem.js';
import { VillagerAISystem } from './entities/villagerAI.js';
import { CreatureAISystem } from './entities/creatureAI.js';
import { HudUI } from './ui/hud.js';

/**
 * Main entrypoint for BW2-Pixel (Milestone 4 — v0.4-miracles).
 * Initializes Canvas, loads island/building/villager/wolf sprites, binds unified input,
 * and runs a zero-allocation 60 FPS game loop with Unistroke Gesture Miracles.
 */

const ASSET_MANIFEST = {
  tree_oak: './assets/island/tree_oak.png',
  tree_pine: './assets/island/tree_pine.png',
  ore_crystal: './assets/island/ore_crystal.png',
  shrine: './assets/island/shrine.png',
  granary: './assets/island/granary.png',
  house: './assets/island/house.png',
  villager_male: './assets/villager_male.png',
  villager_female: './assets/villager_female.png',
  snow_wolf: './assets/snow_wolf_master_4frames.webp',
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
  const onResize = () => resizeCanvas(canvas);
  window.addEventListener('resize', onResize);

  const worldSystem = new WorldSystem();
  const villagerSystem = new VillagerAISystem(worldSystem);
  const creatureSystem = new CreatureAISystem(worldSystem);
  const beliefSystem = new BeliefSystem();
  const miracleSystem = new MiracleSystem(worldSystem, beliefSystem);
  const godHandSystem = new GodHandSystem(worldSystem, villagerSystem, creatureSystem, miracleSystem);
  const hudUI = new HudUI();
  const inputController = new InputController(canvas);

  worldSystem.setVillagerSystem(villagerSystem);
  worldSystem.setCreatureSystem(creatureSystem);
  worldSystem.setMiracleSystem(miracleSystem);
  worldSystem.init();
  villagerSystem.init();
  creatureSystem.init();
  beliefSystem.init();
  miracleSystem.init();
  godHandSystem.init();

  await loadAssets(ASSET_MANIFEST);

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    gameState.time += dt;

    // Update systems (zero allocations)
    godHandSystem.update(dt);
    villagerSystem.update(dt);
    creatureSystem.update(dt);
    miracleSystem.update(dt);
    worldSystem.update(dt);
    beliefSystem.update(dt);
    hudUI.update(dt);

    // Render world space
    const { width, height, dpr, scale, offsetX, offsetY } = gameState.viewport;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = '#163b5c';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = false;

    worldSystem.render(ctx);
    miracleSystem.renderStroke(ctx);
    godHandSystem.render(ctx);
    ctx.restore();

    // Render minimalist HUD in screen space
    ctx.imageSmoothingEnabled = false;
    hudUI.render(ctx);

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);

  window.__BW2__ = {
    gameState,
    inputController,
    worldSystem,
    villagerSystem,
    creatureSystem,
    beliefSystem,
    miracleSystem,
    godHandSystem,
    hudUI,
  };
}

bootstrap();
