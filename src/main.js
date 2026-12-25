import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from './core/gameState.js';
import { InputController } from './core/input.js';
import { AudioSystem } from './core/audio.js';
import { WorldSystem } from './systems/world.js';
import { GodHandSystem } from './systems/godHand.js';
import { BeliefSystem } from './systems/beliefSystem.js';
import { MiracleSystem } from './systems/miracleSystem.js';
import { VillagerAISystem } from './entities/villagerAI.js';
import { CreatureAISystem } from './entities/creatureAI.js';
import { HudUI } from './ui/hud.js';

/**
 * Main entrypoint for BW2-Pixel (Milestone 6 — v0.6-living-island).
 * Initializes Canvas with Camera Pan/Zoom, loads island/building/villager/wolf sprites,
 * binds unified input & single-AudioContext 8-bit SFX, and runs a 60 FPS game loop.
 */

const ASSET_MANIFEST = {
  tree_oak: './assets/island/tree_oak.png',
  tree_pine: './assets/island/tree_pine.png',
  ore_crystal: './assets/island/ore_crystal.png',
  shrine: './assets/island/shrine.png',
  granary: './assets/island/granary.png',
  house: './assets/island/house.png',
  windmill: './assets/island/windmill.png',
  mine_tunnel: './assets/island/mine_tunnel.png',
  altar: './assets/island/altar.png',
  school: './assets/island/school.png',
  market: './assets/island/market.png',
  boat: './assets/island/boat.png',
  wonder: './assets/island/wonder.png',
  villager_male: './assets/villager_male.png',
  villager_female: './assets/villager_female.png',
  snow_wolf: './assets/snow_wolf_master_4frames.webp?v=2',
  snow_wolf_cub: './assets/wolf_good_master_4frames_v2.webp?v=2',
  kraken: './assets/kraken.webp',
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

  const baseScale = Math.min(width / WORLD_WIDTH, height / WORLD_HEIGHT);
  gameState.viewport.width = width;
  gameState.viewport.height = height;
  gameState.viewport.dpr = dpr;
  gameState.viewport.baseScale = baseScale;
  gameState.viewport.scale = baseScale * gameState.camera.zoom;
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

  const audioSystem = new AudioSystem();
  const worldSystem = new WorldSystem();
  const villagerSystem = new VillagerAISystem(worldSystem);
  const creatureSystem = new CreatureAISystem(worldSystem);
  const beliefSystem = new BeliefSystem();
  const miracleSystem = new MiracleSystem(worldSystem, beliefSystem);
  const godHandSystem = new GodHandSystem(worldSystem, villagerSystem, creatureSystem, miracleSystem);
  const hudUI = new HudUI(audioSystem);
  const inputController = new InputController(canvas);

  inputController.setHudTapHandler((sx, sy) => hudUI.handleScreenTap(sx, sy));

  worldSystem.setVillagerSystem(villagerSystem);
  worldSystem.setCreatureSystem(creatureSystem);
  worldSystem.setMiracleSystem(miracleSystem);
  creatureSystem.setMiracleSystem(miracleSystem);

  audioSystem.init();
  worldSystem.init();
  villagerSystem.init();
  creatureSystem.init();
  beliefSystem.init();
  miracleSystem.init();
  godHandSystem.init();
  hudUI.init();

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

    // Render world space using Camera Pan & Zoom transform
    const vp = gameState.viewport;
    const cam = gameState.camera;
    const effScale = Math.max(0.01, vp.baseScale * cam.zoom);
    vp.scale = effScale;

    ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = '#163b5c';
    ctx.fillRect(0, 0, vp.width, vp.height);

    ctx.save();
    ctx.translate(vp.width * 0.5, vp.height * 0.5);
    ctx.scale(effScale, effScale);
    ctx.translate(-cam.x, -cam.y);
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
    audioSystem,
    inputController,
    worldSystem,
    villagerSystem,
    creatureSystem,
    beliefSystem,
    miracleSystem,
    godHandSystem,
    hudUI,
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  const tryLandscape = () => {
    try {
      const orient = window.screen && window.screen.orientation;
      if (orient && typeof orient.lock === 'function') {
        orient.lock('landscape').catch(() => {});
      }
    } catch {
      // Expected on iOS Safari / desktop browsers
    }
  };
  window.addEventListener('pointerdown', tryLandscape, { once: true, passive: true });
}

bootstrap();
