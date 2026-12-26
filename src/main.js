import { eventBus } from './core/eventBus.js';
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
  tree_oak: './assets/island/tree_oak.png?v=3',
  tree_pine: './assets/island/tree_pine.png?v=3',
  ore_crystal: './assets/island/ore_crystal.png?v=3',
  shrine: './assets/island/shrine.png?v=3',
  granary: './assets/island/granary.png?v=3',
  house: './assets/island/house.png?v=3',
  windmill: './assets/island/windmill.png?v=3',
  mine_tunnel: './assets/island/mine_tunnel.png?v=3',
  altar: './assets/island/altar.png?v=3',
  school: './assets/island/school.png?v=2',
  market: './assets/island/market.png?v=2',
  boat: './assets/island/boat.png?v=3',
  wonder: './assets/island/wonder.png?v=3',
  sanctuary_well: './assets/island/sanctuary_well.png?v=1',
  sanctuary_well_evil: './assets/island/sanctuary_well_evil.png?v=1',
  villager_male: './assets/villager_male.png',
  villager_female: './assets/villager_female.png',
  villager_male_sheet: './assets/villager_male_sheet.png?v=1',
  villager_female_sheet: './assets/villager_female_sheet.png?v=1',
  snow_wolf: './assets/snow_wolf_master_4frames.webp?v=3',
  snow_wolf_cub: './assets/wolf_good_master_4frames_v2.webp?v=3',
  snow_wolf_evil: './assets/wolf_evil_master_4frames.webp?v=1',
  snow_wolf_evil_cub: './assets/wolf_evil_cub_4frames.webp?v=1',
  wolf_good_actions: './assets/wolf_good_actions.webp?v=1',
  wolf_evil_actions: './assets/wolf_evil_actions.webp?v=1',
  kraken: './assets/kraken.webp?v=3',
  island_map: './assets/island_map.webp',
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

function resizeCanvas(canvas, isInitial = false) {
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

  // Dynamic fitZoom & minZoom/maxZoom ported from Bw2pixel-RPG respecting HUD safe area
  const cam = gameState.camera;
  const safeTop = Math.min(64, Math.max(44, Math.round(height * 0.075)));
  const safeBottom = 16;
  cam.safeTop = safeTop;
  cam.safeBottom = safeBottom;

  const availW = Math.max(220, width - 16);
  const availH = Math.max(180, height - safeTop - safeBottom - 8);
  const fitScale = Math.min(availW / WORLD_WIDTH, availH / WORLD_HEIGHT);
  const fitZoom = Math.max(0.75, Math.min(1.05, fitScale / Math.max(0.01, baseScale)));
  cam.fitZoom = fitZoom;
  cam.minZoom = Math.max(0.55, fitZoom * 0.8);
  cam.maxZoom = 2.4;

  if (isInitial) {
    const startZoom = Math.min(cam.maxZoom, Math.max(cam.minZoom, fitZoom * 1.04));
    cam.zoom = startZoom;
    cam.targetZoom = startZoom;
    cam.x = WORLD_WIDTH * 0.5;
    cam.y = WORLD_HEIGHT * 0.5 - (safeTop - safeBottom) / Math.max(0.2, startZoom * baseScale * 2);
  } else {
    cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom));
    cam.targetZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.targetZoom));
  }

  gameState.viewport.scale = baseScale * cam.zoom;
}

async function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  if (!canvas) {
    throw new Error('Missing #game-canvas element.');
  }

  const ctx = canvas.getContext('2d', { alpha: false });
  resizeCanvas(canvas, true);
  const onResize = () => resizeCanvas(canvas, false);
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

  const titleOverlay = document.getElementById('title-overlay');
  const startBtn = document.getElementById('btn-start-game');
  const newIslandBtn = document.getElementById('btn-new-island');

  const hasSavedIsland = (() => {
    try {
      return typeof localStorage !== 'undefined' && Boolean(localStorage.getItem('bw2_pixel_village_save_v1'));
    } catch {
      return false;
    }
  })();

  if (hasSavedIsland && startBtn) {
    startBtn.textContent = 'Tiếp Tục';
    if (newIslandBtn) newIslandBtn.hidden = false;
  }

  const syncBodyState = () => {
    if (gameState.screen === 'title') {
      document.body.dataset.state = 'title';
      if (titleOverlay) titleOverlay.hidden = false;
    } else {
      document.body.dataset.state = gameState.paused ? 'paused' : 'playing';
      if (titleOverlay) titleOverlay.hidden = true;
    }
  };

  const startPlaying = () => {
    if (gameState.screen === 'playing') return;
    gameState.screen = 'playing';
    gameState.paused = false;
    syncBodyState();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    inputController.resetOverview();
    audioSystem.unlockAndStartAmbient();
    eventBus.emit('game:started');
  };

  if (startBtn) {
    startBtn.addEventListener('click', (e) => {
      e.preventDefault();
      startBtn.blur();
      startPlaying();
    });
  }

  if (newIslandBtn) {
    newIslandBtn.addEventListener('click', (e) => {
      e.preventDefault();
      newIslandBtn.blur();
      WorldSystem.clearAllSaves();
      window.location.href = `${window.location.pathname}?autostart=1`;
    });
  }

  const togglePause = () => {
    if (gameState.screen === 'title') return;
    gameState.paused = !gameState.paused;
    syncBodyState();
    if (gameState.paused) {
      eventBus.emit('game:paused');
    } else {
      eventBus.emit('game:resumed');
    }
  };

  const params = new URLSearchParams(window.location.search);
  if (params.get('autostart') === '1') {
    gameState.screen = 'playing';
  }

  eventBus.on('game:start', startPlaying);
  eventBus.on('input:togglePause', togglePause);
  eventBus.on('game:togglePause', togglePause);
  eventBus.on('input:focusShrine', () => {
    const shrine = worldSystem.findBuildingByType('shrine');
    const tx = shrine ? shrine.x : WORLD_WIDTH * 0.5;
    const ty = shrine ? shrine.y : WORLD_HEIGHT * 0.5;
    inputController.focusOn(tx, ty, 1.15);
  });
  eventBus.on('input:focusWolf', () => {
    const c = gameState.creature;
    if (c) inputController.focusOn(c.x, c.y, 1.32);
  });
  eventBus.on('game:saveNow', () => {
    worldSystem.saveNow();
  });
  syncBodyState();

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    if (!gameState.paused) {
      gameState.time += dt;

      if (gameState.screen === 'title') {
        // Gentle scenic camera drift over the sunlit living island
        const cam = gameState.camera;
        cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.fitZoom * 1.12));
        cam.targetZoom = cam.zoom;
        cam.x = WORLD_WIDTH * 0.5 + Math.sin(gameState.time * 0.16) * 75;
        cam.y = WORLD_HEIGHT * 0.5 + Math.cos(gameState.time * 0.12) * 32;
      } else {
        inputController.update(dt);
        godHandSystem.update(dt);
      }

      // World, villagers, wolf, and ambient seasons stay alive on both Title and Playing!
      villagerSystem.update(dt);
      creatureSystem.update(dt);
      miracleSystem.update(dt);
      worldSystem.update(dt);
      beliefSystem.update(dt);
      audioSystem.update(dt);
    }
    hudUI.update(dt);

    // Render world space using Camera Pan & Zoom transform
    const vp = gameState.viewport;
    const cam = gameState.camera;
    const effScale = Math.max(0.01, vp.baseScale * cam.zoom);
    vp.scale = effScale;

    ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    // Base ocean matches island_map.webp corner edge color so wide zooms are seamless
    ctx.fillStyle = '#195688';
    ctx.fillRect(0, 0, vp.width, vp.height);

    const trauma = cam.shakeTrauma || 0;
    const shake = trauma * trauma;
    const shakeX = shake > 0.001 ? Math.sin(now * 0.055) * 8 * shake : 0;
    const shakeY = shake > 0.001 ? Math.cos(now * 0.071) * 6 * shake : 0;

    ctx.save();
    ctx.translate(Math.round(vp.width * 0.5), Math.round(vp.height * 0.5));
    ctx.scale(effScale, effScale);
    ctx.translate(-Math.round(cam.x + shakeX), -Math.round(cam.y + shakeY));
    ctx.imageSmoothingEnabled = false;

    worldSystem.render(ctx);
    if (gameState.screen === 'playing') {
      miracleSystem.renderStroke(ctx);
      godHandSystem.render(ctx);
    }
    ctx.restore();

    // Render minimalist HUD in screen space (hidden during Living World Title Screen)
    if (gameState.screen === 'playing') {
      ctx.imageSmoothingEnabled = false;
      hudUI.render(ctx);
    }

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
    startPlaying,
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
