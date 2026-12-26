import { eventBus } from '../core/eventBus.js';
import {
  gameState,
  WORLD_WIDTH,
  WORLD_HEIGHT,
  SEASON_CONFIG,
  SEASON_ORDER,
  SEASON_DURATION,
  SEASON_PARTICLE_POOL_SIZE,
  BALANCE_CONFIG,
} from '../core/gameState.js';
import {
  isPointInInfluenceEllipse,
  isPointInsideAnyFarm,
  getInfluenceRingColors,
  computeLandmarkBonuses,
  computeOfferingReward,
  createVillageWish,
  checkWishFulfilled,
  computeDayLighting,
  INFLUENCE_ASPECT_Y,
} from '../core/balance.js';

/**
 * World System (Milestone 10 — v1.0).
 * - Renders a cached pixel-art island terrain + animated ocean glints + shoreline foam.
 * - Manages the 4-season cycle, soil moisture, tree regrowth lifecycle (mature/stump/sapling),
 *   natural world events (storm, visitor boat, harvest festival), and whole-village auto-save.
 * - Zero-allocation Y-sorted rendering for buildings, resources, villagers, and creature.
 */

const GRAVITY = 1450;
const PIXEL_TILE = 5;
const DELIVERY_RADIUS = 74;
const VILLAGE_SAVE_KEY = 'bw2_pixel_village_save_v1';
const SEASON_STORAGE_KEY = 'bw2_pixel_season_v1';
const TUTORIAL_STORAGE_KEY = 'bw2_pixel_tutorial_done_v1';

const WHISPER_GOOD = [
  'Thần luôn chở che!',
  'Mùa màng tốt quá...',
  'Sói hiền thật đấy!',
  'Tạ ơn ánh sáng!',
];
const WHISPER_EVIL = [
  'Đáng sợ quá...',
  'Mau làm kẻo bị phạt!',
  'Bầu trời tối sầm...',
  'Đừng lại gần Sói!',
];
const WHISPER_WINTER = [
  'Lạnh quá, cần lửa!',
  'Kho còn đủ ăn không?',
];
const WHISPER_NEUTRAL = [
  'Gió biển mát thật.',
  'Sắp gặt lúa rồi!',
  'Thêm nhà mới nào.',
  'Đêm nay nhiều đom đóm.',
];

const RESOURCE_DEFS = {
  oak: {
    kind: 'wood',
    spriteKey: 'tree_oak',
    renderW: 72,
    renderH: 70,
    hitRadius: 32,
    mass: 1.0,
    bounce: 0.28,
    friction: 7.5,
  },
  pine: {
    kind: 'wood',
    spriteKey: 'tree_pine',
    renderW: 48,
    renderH: 82,
    hitRadius: 28,
    mass: 0.9,
    bounce: 0.3,
    friction: 7.2,
  },
  stone: {
    kind: 'stone',
    spriteKey: 'ore_crystal',
    renderW: 62,
    renderH: 58,
    hitRadius: 30,
    mass: 1.45,
    bounce: 0.36,
    friction: 8.8,
  },
  food: {
    kind: 'food',
    spriteKey: null,
    renderW: 34,
    renderH: 30,
    hitRadius: 20,
    mass: 0.65,
    bounce: 0.32,
    friction: 8.0,
  },
};

function compareRenderOrder(a, b) {
  const aGrab = a.grabbed ? 1 : 0;
  const bGrab = b.grabbed ? 1 : 0;
  if (aGrab !== bGrab) return aGrab - bGrab;
  return a.y - b.y;
}

export class WorldSystem {
  constructor() {
    this.terrainCanvas = null;
    this.waveSeeds = [];
    this._nextId = 1;
    this._villagerRenderer = null;
    this._creatureRenderer = null;
    this._miracleRenderer = null;

    // Pre-allocated render list (reused every frame, zero GC)
    this._renderList = [];

    // Sacred Village Well decorative landmark (192x192 -> 60x60 exact 1:1 ratio, zero overlap with shrine/buildings)
    this._sanctuaryWell = {
      entityType: 'sanctuary_well',
      x: 886,
      y: 392,
      renderW: 60,
      renderH: 60,
      radius: 26,
    };

    // Pre-allocated event payloads (zero GC)
    this._deliveredPayload = { resource: null, building: null, x: 0, y: 0, amount: 12 };
    this._offeringPayload = { resource: null, building: null, mana: 0, alignmentDelta: 0 };
    this._wishCompletedPayload = { kind: null, title: '', belief: 28 };
    this._buildCompletePayload = { building: null };
    this._landedPayload = { resource: null };
    this._splashPayload = { resource: null };
    this._seasonPayload = { index: 0, name: 'spring', year: 1, moisture: 0.7 };
    this._passiveBeliefPayload = { villager: null, amount: 2 };
    this._eventPhasePayload = { type: 'none', phase: 'calm' };
    this._dayLight = {
      phase: 'day',
      nightAlpha: 0,
      warmAlpha: 0,
      warmColor: '',
      lanternAlpha: 0,
      starAlpha: 0,
    };

    // Pre-allocated 7-point jagged lightning bolt buffer (ported from RPG proton_lightning.js)
    this._boltPts = [
      { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 },
      { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 },
    ];

    this._seasonSaveTimer = 0;
    this._autoSaveTimer = BALANCE_CONFIG.AUTOSAVE_INTERVAL;
    this._desireTimer = 0.25;
    this._savedVillagerCount = 0;
    this._summerFireTimer = 14;
    this._autumnDropTimer = 16;
    this._expansionTimer = 12;
    this._windmillTimer = 8;
    this._altarTimer = 10;
    this._mineTimer = 11;
    this._smokeSpawnTimer = 0.5;
    this._pathStampCtx = null;

    // Pre-allocated offering sky beam effect (zero GC)
    this._offeringBeam = { active: false, x: 0, y: 0, timer: 0, maxTimer: 0.95, color: '#ffe082' };

    // Pre-allocated soft cloud shadows drifting slowly across the island (zero GC)
    this._clouds = [
      { x: 180, y: 260, rx: 125, ry: 46, speed: 14 },
      { x: 690, y: 420, rx: 155, ry: 54, speed: 11 },
      { x: 1180, y: 310, rx: 135, ry: 48, speed: 16 },
      { x: 460, y: 740, rx: 145, ry: 50, speed: 12 },
    ];

    // Pre-allocated chimney smoke puffs rising from built houses/granary/market (zero GC)
    this._smokePuffs = [];
    for (let i = 0; i < 16; i++) {
      this._smokePuffs.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: -14,
        size: 4,
        life: 0,
        maxLife: 2.2,
        color: 'rgba(236, 244, 248, 0.52)',
      });
    }

    // Pre-allocated daytime butterflies over meadows/farms (zero GC)
    const bflyColors = ['#ffe082', '#f48fb1', '#80deea', '#fff59d', '#ce93d8', '#a5d6a7'];
    this._butterflies = [
      { baseX: 790, baseY: 690, x: 790, y: 690, speed: 1.5, phase: 0.2, color: bflyColors[0] },
      { baseX: 980, baseY: 700, x: 980, y: 700, speed: 1.8, phase: 1.6, color: bflyColors[1] },
      { baseX: 1120, baseY: 660, x: 1120, y: 660, speed: 1.4, phase: 3.1, color: bflyColors[2] },
      { baseX: 730, baseY: 470, x: 730, y: 470, speed: 1.6, phase: 4.2, color: bflyColors[3] },
      { baseX: 880, baseY: 440, x: 880, y: 440, speed: 1.7, phase: 5.0, color: bflyColors[4] },
      { baseX: 640, baseY: 540, x: 640, y: 540, speed: 1.3, phase: 2.4, color: bflyColors[5] },
    ];

    // Pre-allocated twinkling starlight reflections on surrounding ocean at night (zero GC)
    this._seaStars = [];
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2 + (i % 3) * 0.08;
      const dist = 1.12 + (i % 4) * 0.14;
      this._seaStars.push({
        x: Math.round(WORLD_WIDTH * 0.5 + Math.cos(ang) * 640 * dist),
        y: Math.round(WORLD_HEIGHT * 0.5 + Math.sin(ang) * 355 * dist),
        phase: i * 1.17,
        size: i % 3 === 0 ? 3 : 2,
      });
    }

    // Pre-allocated offshore jumping fish water ripple (zero GC)
    this._fishRipple = { active: false, x: 240, y: 840, timer: 0, maxTimer: 1.4, cooldown: 5.5 };

    // Pre-allocated nighttime firefly pool (zero GC)
    this._fireflies = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const dist = 0.25 + (i % 3) * 0.22;
      this._fireflies.push({
        baseX: WORLD_WIDTH * 0.5 + Math.cos(a) * 420 * dist,
        baseY: WORLD_HEIGHT * 0.5 + 10 + Math.sin(a) * 260 * dist,
        x: WORLD_WIDTH * 0.5,
        y: WORLD_HEIGHT * 0.5,
        phase: i * 1.37,
        speed: 0.7 + (i % 4) * 0.18,
      });
    }

    // Pre-allocated staggered shoreline foam dots along the beach edge
    this._foamSeeds = [];
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      this._foamSeeds.push({
        angle: a,
        phase: i * 0.85,
        len: 12 + (i % 3) * 6,
      });
    }

    // Pre-allocated gliding coastal seabirds (zero GC)
    this._birds = [
      { x: 460, y: 270, vx: 30, vy: 4, phase: 0.2 },
      { x: 1120, y: 310, vx: -26, vy: 5, phase: 2.1 },
      { x: 960, y: 730, vx: 24, vy: -3, phase: 4.3 },
    ];

    // Pre-allocated Winter snow drift patches on the island (zero GC)
    this._snowDrifts = [];
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + 0.2;
      const dist = 0.24 + (i % 4) * 0.17;
      this._snowDrifts.push({
        x: Math.round(WORLD_WIDTH * 0.5 + Math.cos(a) * 510 * dist),
        y: Math.round(WORLD_HEIGHT * 0.5 + 10 + Math.sin(a) * 310 * dist),
        rx: 26 + (i % 3) * 14,
        ry: 12 + (i % 3) * 6,
      });
    }
  }

  _applySeasonConfig(s) {
    const cfg = SEASON_CONFIG[s.name] || SEASON_CONFIG.spring;
    // Always assign directly from SEASON_CONFIG (never multiply *=)
    s.growthMult = cfg.growthMult;
    s.harvestMult =
      s.name === 'summer' && s.moisture < 0.4 ? cfg.harvestDryMult : cfg.harvestMult;
    s.prayMult = cfg.prayMult;
    s.foodConsumeMult = cfg.foodConsumeMult;
  }

  _loadSeason() {
    const s = gameState.season;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(SEASON_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.index === 'number' && Number.isFinite(parsed.index)) {
              const idx = ((Math.floor(parsed.index) % 4) + 4) % 4;
              s.index = idx;
              s.name = SEASON_ORDER[idx];
            }
            if (typeof parsed.year === 'number' && Number.isFinite(parsed.year) && parsed.year >= 1) {
              s.year = Math.floor(parsed.year);
            }
            if (typeof parsed.timer === 'number' && Number.isFinite(parsed.timer)) {
              s.timer = Math.max(0, Math.min(SEASON_DURATION - 0.1, parsed.timer));
            }
            if (typeof parsed.moisture === 'number' && Number.isFinite(parsed.moisture)) {
              s.moisture = Math.max(0, Math.min(1, parsed.moisture));
            }
          }
        }
      }
    } catch {
      // Ignore storage errors cleanly
    }
    this._applySeasonConfig(s);
  }

  _saveSeason() {
    const s = gameState.season;
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(
        SEASON_STORAGE_KEY,
        JSON.stringify({
          index: s.index,
          name: s.name,
          year: s.year,
          timer: Math.round(s.timer * 10) / 10,
          moisture: Math.round(s.moisture * 100) / 100,
        })
      );
    } catch {
      // Ignore quota / privacy mode errors
    }
  }

  _loadVillage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(VILLAGE_SAVE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) return;

      if (parsed.village && typeof parsed.village === 'object') {
        const pv = parsed.village;
        if (typeof pv.food === 'number' && Number.isFinite(pv.food)) {
          gameState.village.food = Math.max(0, Math.round(pv.food));
        }
        if (typeof pv.wood === 'number' && Number.isFinite(pv.wood)) {
          gameState.village.wood = Math.max(0, Math.round(pv.wood));
        }
        if (typeof pv.stone === 'number' && Number.isFinite(pv.stone)) {
          gameState.village.stone = Math.max(0, Math.round(pv.stone));
        }
        if (typeof pv.pop === 'number' && Number.isFinite(pv.pop)) {
          this._savedVillagerCount = Math.max(6, Math.min(gameState.village.maxPop, Math.floor(pv.pop)));
        }
        if (typeof pv.wolfTrust === 'number' && Number.isFinite(pv.wolfTrust)) {
          gameState.village.wolfTrust = Math.max(-100, Math.min(100, Math.round(pv.wolfTrust)));
        }
        if (typeof pv.wishesFulfilled === 'number' && Number.isFinite(pv.wishesFulfilled)) {
          gameState.village.wishesFulfilled = Math.max(0, Math.floor(pv.wishesFulfilled));
        }
      }

      if (parsed.belief && typeof parsed.belief === 'object') {
        const pb = parsed.belief;
        if (typeof pb.maxMana === 'number' && Number.isFinite(pb.maxMana)) {
          gameState.belief.maxMana = Math.max(100, Math.min(500, Math.round(pb.maxMana)));
        }
        if (typeof pb.mana === 'number' && Number.isFinite(pb.mana)) {
          gameState.belief.mana = Math.max(0, Math.min(gameState.belief.maxMana, Math.round(pb.mana)));
        }
        if (typeof pb.totalBelief === 'number' && Number.isFinite(pb.totalBelief)) {
          gameState.belief.totalBelief = Math.max(0, Math.round(pb.totalBelief));
        }
        if (typeof pb.alignment === 'number' && Number.isFinite(pb.alignment)) {
          gameState.belief.alignment = Math.max(-100, Math.min(100, Math.round(pb.alignment)));
        }
      }

      if (Array.isArray(parsed.buildings) && parsed.buildings.length > 0) {
        const valid = [];
        for (let i = 0; i < parsed.buildings.length; i++) {
          const b = parsed.buildings[i];
          if (b && typeof b.id === 'string' && typeof b.type === 'string' && Number.isFinite(b.x) && Number.isFinite(b.y)) {
            valid.push({
              id: b.id,
              entityType: 'building',
              type: b.type,
              spriteKey: b.spriteKey || b.type,
              x: b.x,
              y: b.y,
              renderW: Number.isFinite(b.renderW) ? b.renderW : 76,
              renderH: Number.isFinite(b.renderH) ? b.renderH : 78,
              radius: Number.isFinite(b.radius) ? b.radius : 36,
              built: Boolean(b.built),
              progress: Number.isFinite(b.progress) ? Math.max(0, Math.min(100, b.progress)) : 100,
              maxProgress: Number.isFinite(b.maxProgress) ? Math.max(1, b.maxProgress) : 100,
            });
          }
        }
        if (valid.length >= 3) {
          for (let i = 0; i < valid.length; i++) {
            const vb = valid[i];
            if (vb.type === 'boat') {
              if (vb.x < 740 || vb.y < 890) {
                vb.x = 812;
                vb.y = 912;
              }
              vb.renderW = 72;
              vb.renderH = 76;
            } else if (vb.type === 'windmill') {
              vb.renderW = 62;
              vb.renderH = 96;
            } else if (vb.type === 'wonder') {
              vb.renderW = 64;
              vb.renderH = 109;
            }
          }
          gameState.world.buildings = valid;
          this._recomputeHousingCap();
        }
      }

      if (Array.isArray(parsed.farms) && parsed.farms.length > 0) {
        const mappedSlots = [
          { id: 'farm_1', x: 780, y: 712, w: 152, h: 80 },
          { id: 'farm_2', x: 972, y: 712, w: 150, h: 80 },
          { id: 'farm_3', x: 1142, y: 712, w: 146, h: 80 },
          { id: 'farm_4', x: 1120, y: 648, w: 142, h: 42 },
        ];
        const validFarms = [];
        for (let i = 0; i < parsed.farms.length && i < 4; i++) {
          const f = parsed.farms[i];
          const slot = mappedSlots[i];
          if (f && typeof f.id === 'string' && Number.isFinite(f.x) && Number.isFinite(f.y)) {
            validFarms.push({
              id: slot.id,
              x: slot.x,
              y: slot.y,
              w: slot.w,
              h: slot.h,
              growth: Number.isFinite(f.growth) ? Math.max(0, Math.min(1, f.growth)) : 0.35,
              wateredTimer: 0,
            });
          }
        }
        if (validFarms.length >= 2) {
          gameState.world.farms = validFarms;
        }
      }
    } catch {
      // Fall back to fresh default village if save JSON is corrupted
    }
  }

  _saveVillage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const blds = gameState.world.buildings;
      const compactBlds = [];
      for (let i = 0; i < blds.length; i++) {
        const b = blds[i];
        compactBlds.push({
          id: b.id,
          type: b.type,
          spriteKey: b.spriteKey,
          x: Math.round(b.x),
          y: Math.round(b.y),
          renderW: b.renderW,
          renderH: b.renderH,
          radius: b.radius,
          built: b.built,
          progress: Math.round(b.progress),
          maxProgress: b.maxProgress,
        });
      }
      const farms = gameState.world.farms;
      const compactFarms = [];
      for (let i = 0; i < farms.length; i++) {
        const f = farms[i];
        compactFarms.push({
          id: f.id,
          x: Math.round(f.x),
          y: Math.round(f.y),
          growth: Math.round(f.growth * 100) / 100,
        });
      }
      localStorage.setItem(
        VILLAGE_SAVE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          village: {
            food: Math.max(0, Math.round(gameState.village.food)),
            wood: Math.max(0, Math.round(gameState.village.wood)),
            stone: Math.max(0, Math.round(gameState.village.stone)),
            pop: gameState.village.villagers.length,
            wolfTrust: Math.max(-100, Math.min(100, Math.round(gameState.village.wolfTrust || 0))),
            wishesFulfilled: Math.max(0, Math.floor(gameState.village.wishesFulfilled || 0)),
          },
          belief: {
            mana: Math.round(gameState.belief.mana),
            maxMana: Math.round(gameState.belief.maxMana),
            totalBelief: Math.round(gameState.belief.totalBelief),
            alignment: Math.round(gameState.belief.alignment),
          },
          buildings: compactBlds,
          farms: compactFarms,
        })
      );
    } catch {
      // Ignore quota / privacy mode errors cleanly
    }
  }

  saveNow() {
    this._saveVillage();
    this._saveSeason();
    if (this._creatureRenderer && typeof this._creatureRenderer._saveWeights === 'function' && gameState.creature) {
      this._creatureRenderer._saveWeights(gameState.creature.weights);
      if (typeof this._creatureRenderer._saveMeta === 'function') {
        this._creatureRenderer._saveMeta(gameState.creature);
      }
    }
  }

  findBuildingAt(x, y) {
    const buildings = gameState.world.buildings;
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const hitR = Math.max(30, (b.radius || 34) * 1.15);
      const dx = x - b.x;
      const dy = y - (b.y - (b.renderH || 70) * 0.32);
      const d = Math.hypot(dx, dy);
      if (d <= hitR && d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  static clearAllSaves() {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.removeItem(VILLAGE_SAVE_KEY);
      localStorage.removeItem(SEASON_STORAGE_KEY);
      localStorage.removeItem('bw2_pixel_creature_weights_v1');
      localStorage.removeItem('bw2_pixel_creature_meta_v1');
      localStorage.removeItem(TUTORIAL_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }

  /**
   * Registers the VillagerAISystem so villagers can be Y-depth sorted with trees & buildings.
   * @param {import('../entities/villagerAI.js').VillagerAISystem} villagerSystem
   */
  setVillagerSystem(villagerSystem) {
    this._villagerRenderer = villagerSystem;
  }

  /**
   * Registers the CreatureAISystem so the White Wolf is Y-depth sorted with the world.
   * @param {import('../entities/creatureAI.js').CreatureAISystem} creatureSystem
   */
  setCreatureSystem(creatureSystem) {
    this._creatureRenderer = creatureSystem;
  }

  /**
   * Registers MiracleSystem so active ground zones render cleanly underneath entities.
   * @param {import('./miracleSystem.js').MiracleSystem} miracleSystem
   */
  setMiracleSystem(miracleSystem) {
    this._miracleRenderer = miracleSystem;
  }

  destroy() {
    if (!this._unsubs) return;
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  init() {
    this.destroy();
    this._unsubs = [];

    this._buildTerrainCache();
    this._initWaveSeeds();
    this._spawnInitialBuildings();
    this._spawnInitialFarms();
    this._spawnInitialResources();
    this._loadSeason();
    this._loadVillage();

    this._unsubs.push(
      eventBus.on('godhand:grab', (payload) => {
        if (!payload) return;
        const target = payload.target || payload.resource;
        if (!target) return;
        this.spawnDust(target.x, target.y, 5, '#e8dfb8');
      }),
      eventBus.on('godhand:throw', (payload) => {
        if (!payload) return;
        const target = payload.target || payload.resource;
        if (!target) return;
        if (payload.speed > 260) {
          this.spawnDust(target.x, target.y, 4, '#ffffff');
        }
      }),
      eventBus.on('village:buildingCompleted', (payload) => {
        const b = payload && payload.building;
        if (!b) return;
        this._recomputeHousingCap();
        this._saveVillage();
        if (b.type === 'wonder') {
          this.addCameraTrauma(0.28);
          for (let i = 0; i < 10; i++) {
            const ang = (i / 10) * Math.PI * 2;
            this.spawnSpark(
              b.x + Math.cos(ang) * 44,
              b.y - 36 + Math.sin(ang) * 24,
              i % 2 === 0 ? '#ffe885' : '#80f5ff'
            );
          }
          this.spawnFloatingText('Kỳ Quan Hoàn Thành!', b.x, b.y - b.renderH - 22, '#ffe885');
          this._passiveBeliefPayload.amount = 60;
          eventBus.emit('villager:pray', this._passiveBeliefPayload);
          eventBus.emit('WORLD_WONDER_COMPLETED', { building: b });
        }
      }),
      eventBus.on('MIRACLE_CAST', (p) => {
        if (p && p.type) this._tryFulfillWish(p.type);
      }),
      eventBus.on('CAMPFIRE_CREATED', () => {
        this._tryFulfillWish('campfire');
      }),
      eventBus.on('village:offering', () => {
        this._tryFulfillWish('offering');
      }),
      eventBus.on('village:resourceDelivered', (p) => {
        if (p && p.building && p.building.type === 'granary') {
          this._tryFulfillWish('granary');
        }
      }),
      eventBus.on('CREATURE_PETTED', () => {
        this._tryFulfillWish('pet_wolf');
      })
    );
  }

  getIslandFactor(x, y) {
    const { cx, cy, rx, ry } = gameState.world.island;
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    const angle = Math.atan2(dy, dx);
    const wobble =
      0.065 * Math.sin(angle * 3 + 0.4) +
      0.04 * Math.cos(angle * 5 - 0.8) +
      0.025 * Math.sin(angle * 7 + 1.5);
    return Math.hypot(dx, dy) - wobble;
  }

  isPointOnIsland(x, y) {
    return this.getIslandFactor(x, y) <= 0.96;
  }

  _distToSegment(px, py, ax, ay, bx, by) {
    const vx = bx - ax;
    const vy = by - ay;
    const l2 = vx * vx + vy * vy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
  }

  /**
   * Detects the hand-painted western lake & stream on island_map.webp while keeping
   * the wooden bridge deck at (415, 520) safely walkable.
   */
  isPointInWesternWater(x, y) {
    if (!this._usingIslandMap) return false;
    if (x < 245 || x > 515 || y < 250 || y > 810) return false;
    // Wooden bridge deck corridor
    if (Math.hypot(x - 415, y - 520) < 40) return false;
    // Northwest turquoise lake
    const ldx = (x - 355) / 88;
    const ldy = (y - 328) / 62;
    if (ldx * ldx + ldy * ldy < 1) return true;
    // Upper stream curve (lake -> bend -> north edge of bridge)
    if (this._distToSegment(x, y, 315, 388, 290, 452) < 23) return true;
    if (this._distToSegment(x, y, 290, 452, 372, 486) < 19) return true;
    // Lower stream curve (south edge of bridge -> bend -> waterfall)
    if (this._distToSegment(x, y, 442, 552, 468, 610) < 22) return true;
    if (this._distToSegment(x, y, 468, 610, 342, 765) < 27) return true;
    return false;
  }

  /**
   * Zero-allocation path helper: if the straight walk segment crosses the western lake/stream
   * and the wooden bridge brings the walker closer to their destination, routes via (415, 520) first.
   */
  resolveWalkTarget(fromX, fromY, toX, toY, outPt) {
    outPt.x = toX;
    outPt.y = toY;
    if (!this._usingIslandMap) return outPt;
    if (Math.hypot(fromX - 415, fromY - 520) < 34) return outPt;
    // Never pull a walker backward once they have already crossed past the bridge
    if (Math.hypot(toX - 415, toY - 520) >= Math.hypot(toX - fromX, toY - fromY)) {
      return outPt;
    }
    // Quick bounding check before sampling
    const minX = fromX < toX ? fromX : toX;
    const maxX = fromX > toX ? fromX : toX;
    if (maxX < 250 || minX > 515) return outPt;

    for (let s = 1; s <= 4; s++) {
      const f = s * 0.2;
      const sx = fromX + (toX - fromX) * f;
      const sy = fromY + (toY - fromY) * f;
      if (this.isPointInWesternWater(sx, sy)) {
        outPt.x = 415;
        outPt.y = 520;
        return outPt;
      }
    }
    return outPt;
  }

  /**
   * Returns true if world coordinate (x, y) lies inside the Shrine's Influence Ring.
   */
  isPointInInfluence(x, y) {
    const shrine = this.findBuildingByType('shrine');
    const cx = shrine ? shrine.x : gameState.world.island.cx;
    const cy = shrine ? shrine.y : gameState.world.island.cy;
    return isPointInInfluenceEllipse(x, y, cx, cy, gameState.belief.influenceRadius, 14);
  }

  _buildTerrainCache() {
    const canvas = document.createElement('canvas');
    canvas.width = WORLD_WIDTH;
    canvas.height = WORLD_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const { cx, cy, rx, ry } = gameState.world.island;
    const hash = (gx, gy) => {
      const n = Math.sin(gx * 127.1 + gy * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };

    // 1. Base ocean + beach + 3 blended biomes (West mossy forest, East rocky quarry, South meadow)
    for (let y = 0; y < WORLD_HEIGHT; y += PIXEL_TILE) {
      for (let x = 0; x < WORLD_WIDTH; x += PIXEL_TILE) {
        const px = x + PIXEL_TILE * 0.5;
        const py = y + PIXEL_TILE * 0.5;
        const f = this.getIslandFactor(px, py);
        const noise = hash(x / PIXEL_TILE, y / PIXEL_TILE);
        const ndx = (px - cx) / rx;
        const ndy = (py - cy) / ry;

        let color;
        if (f > 1.26) {
          color = noise > 0.92 ? '#164063' : '#12314d';
        } else if (f > 1.07) {
          color = noise > 0.88 ? '#216288' : '#1b5073';
        } else if (f > 0.97) {
          color = noise > 0.78 ? '#5cc8cc' : '#3ba6b3';
        } else if (f > 0.87) {
          // Beach sand — slightly shaded along southern wet edge
          if (f > 0.93 && ndy > 0.15) {
            color = noise > 0.7 ? '#d6b676' : '#c9a664';
          } else {
            color = noise > 0.8 ? '#efe0aa' : '#e0c686';
          }
        } else if (f > 0.78 && ndy > 0.22 && f <= 0.87) {
          // 2.5D Southern earthen cliff lip making the island rise above the beach
          if (f > 0.84) {
            color = noise > 0.5 ? '#7c5a3c' : '#684a31';
          } else if (f > 0.81) {
            color = noise > 0.5 ? '#96714d' : '#856241';
          } else {
            color = noise > 0.7 ? '#5a9440' : '#4f8638';
          }
        } else {
          // Interior grass blended by biome
          const isWestForest = ndx < -0.24 + (noise - 0.5) * 0.16 && f < 0.84;
          const isEastQuarry = ndx > 0.28 + (noise - 0.5) * 0.16 && f < 0.84;
          const isSouthMeadow = ndy > 0.24 + (noise - 0.5) * 0.14 && f < 0.82 && !isEastQuarry;

          if (isEastQuarry && f > 0.36) {
            // Rocky highland soil around Eastern Crystal Quarry
            color = noise > 0.78 ? '#87987e' : noise < 0.22 ? '#6f806b' : '#7b8d74';
          } else if (isWestForest) {
            // Deep mossy forest turf on Western Forest
            color = noise > 0.78 ? '#5c9c48' : noise < 0.18 ? '#497d38' : '#538f40';
          } else if (isSouthMeadow) {
            // Sunlit golden-green meadow on Southern Meadow
            color = noise > 0.75 ? '#8ecc62' : noise < 0.15 ? '#76b54f' : '#83c258';
          } else if (f > 0.76) {
            color = noise > 0.75 ? '#6ba84e' : '#5c9943';
          } else if (f > 0.42) {
            color = noise > 0.78 ? '#7bbd56' : noise < 0.14 ? '#63a347' : '#70b14d';
          } else {
            color = noise > 0.75 ? '#88c961' : '#79bc54';
          }
        }

        ctx.fillStyle = color;
        ctx.fillRect(x, y, PIXEL_TILE, PIXEL_TILE);
      }
    }

    // 2. Village Cobblestone Plaza around the Shrine + stepping-stone paths to Granary & Houses
    const shrineX = cx;
    const shrineY = cy - 18;
    for (let y = shrineY - 64; y <= shrineY + 64; y += PIXEL_TILE) {
      for (let x = shrineX - 88; x <= shrineX + 88; x += PIXEL_TILE) {
        const d = Math.hypot((x - shrineX) / 76, (y - shrineY) / 48);
        const n = hash(x / PIXEL_TILE, y / PIXEL_TILE);
        if (d < 0.94 + (n - 0.5) * 0.14) {
          const isMortar = ((x / PIXEL_TILE + y / PIXEL_TILE) % 3 === 0) && n < 0.42;
          ctx.fillStyle = isMortar ? '#958e7e' : n > 0.65 ? '#d9d0b8' : n < 0.25 ? '#b7ae98' : '#cac1aa';
          ctx.fillRect(Math.round(x / PIXEL_TILE) * PIXEL_TILE, Math.round(y / PIXEL_TILE) * PIXEL_TILE, PIXEL_TILE, PIXEL_TILE);
        }
      }
    }

    // Stepping-stone spokes from Plaza -> Granary, House 1, House 2
    const spokes = [
      { tx: cx - 108, ty: cy + 20 },
      { tx: cx + 104, ty: cy + 16 },
      { tx: cx + 32, ty: cy + 92 },
    ];
    for (let s = 0; s < spokes.length; s++) {
      const sp = spokes[s];
      for (let step = 3; step <= 9; step++) {
        const t = step / 10;
        const sx = Math.round((shrineX + (sp.tx - shrineX) * t) / PIXEL_TILE) * PIXEL_TILE;
        const sy = Math.round((shrineY + (sp.ty - shrineY) * t) / PIXEL_TILE) * PIXEL_TILE;
        ctx.fillStyle = step % 2 === 0 ? '#c9bf9f' : '#b8ae8e';
        ctx.fillRect(sx - PIXEL_TILE, sy, PIXEL_TILE * 2, PIXEL_TILE);
      }
    }

    // 3. Static ground flora, forest mushrooms, quarry pebbles, and beach shells (zero runtime FPS cost)
    for (let i = 0; i < 120; i++) {
      const r1 = hash(i * 3.1, 11.7);
      const r2 = hash(i * 7.3, 29.3);
      const angle = r1 * Math.PI * 2;
      const dist = Math.sqrt(r2) * 0.93;
      const gx = Math.round((cx + Math.cos(angle) * rx * dist) / PIXEL_TILE) * PIXEL_TILE;
      const gy = Math.round((cy + Math.sin(angle) * ry * dist) / PIXEL_TILE) * PIXEL_TILE;
      const f = this.getIslandFactor(gx, gy);
      const ndx = (gx - cx) / rx;

      if (f > 0.87 && f < 0.95) {
        // Beach seashells & tiny coral starfish
        ctx.fillStyle = i % 3 === 0 ? '#ffab91' : '#fff8e1';
        ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
      } else if (f < 0.82 && Math.hypot(gx - shrineX, gy - shrineY) > 95) {
        if (ndx < -0.26 && i % 4 === 0) {
          // Western forest mushrooms (red cap + cream stem)
          ctx.fillStyle = '#fff3e0';
          ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
          ctx.fillStyle = '#e5534b';
          ctx.fillRect(gx - 2, gy - PIXEL_TILE, PIXEL_TILE + 4, PIXEL_TILE);
        } else if (ndx > 0.28 && i % 3 === 0) {
          // Eastern quarry pebbles
          ctx.fillStyle = '#607d8b';
          ctx.fillRect(gx, gy, PIXEL_TILE * 2, PIXEL_TILE);
          ctx.fillStyle = '#90a4ae';
          ctx.fillRect(gx, gy - 2, PIXEL_TILE, 3);
        } else if (i % 5 === 0) {
          // Multi-color wildflower clusters
          ctx.fillStyle = i % 10 === 0 ? '#fff2a6' : i % 15 === 0 ? '#b3e5fc' : '#ffd1dc';
          ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
          ctx.fillRect(gx + PIXEL_TILE, gy + PIXEL_TILE, PIXEL_TILE - 1, PIXEL_TILE - 1);
        } else {
          // Lush dual-pixel grass tuft
          ctx.fillStyle = '#4a8336';
          ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
          ctx.fillRect(gx + PIXEL_TILE, gy - PIXEL_TILE, PIXEL_TILE, PIXEL_TILE);
        }
      }
    }

    // 4. Pixel Wooden Pier extending from the southern beach alongside the Boat landmark
    const pierX = Math.round(cx - 178);
    const pierTop = Math.round(cy + 266);
    const pierW = 26;
    const pierH = 82;
    // Pier water shadow
    ctx.fillStyle = 'rgba(12, 30, 46, 0.3)';
    ctx.fillRect(pierX + 4, pierTop + 8, pierW, pierH - 2);
    ctx.fillRect(pierX + pierW, pierTop + pierH - 16, 26, 18);
    // Support pilings
    ctx.fillStyle = '#3e2723';
    ctx.fillRect(pierX - 2, pierTop + 6, 4, pierH + 2);
    ctx.fillRect(pierX + pierW - 2, pierTop + 6, 4, pierH + 2);
    // Wooden deck planks
    for (let py = pierTop; py < pierTop + pierH; py += 6) {
      ctx.fillStyle = py % 12 === 0 ? '#966138' : '#7d4f2c';
      ctx.fillRect(pierX, py, pierW, 5);
      ctx.fillStyle = '#b98354';
      ctx.fillRect(pierX + 1, py, pierW - 2, 2);
    }
    // Short side mooring arm reaching toward the moored boat
    const armY = pierTop + pierH - 20;
    for (let px = pierX + pierW; px < pierX + pierW + 24; px += 6) {
      ctx.fillStyle = px % 12 === 0 ? '#966138' : '#7d4f2c';
      ctx.fillRect(px, armY, 5, 16);
      ctx.fillStyle = '#b98354';
      ctx.fillRect(px, armY + 1, 4, 3);
    }
    // Pier mooring posts with rope cap
    ctx.fillStyle = '#4e342e';
    ctx.fillRect(pierX - 3, pierTop + pierH - 8, 6, 9);
    ctx.fillRect(pierX + pierW - 3, pierTop + pierH - 8, 6, 9);
    ctx.fillRect(pierX + pierW + 20, armY - 2, 6, 9);
    ctx.fillStyle = '#e0d3c3';
    ctx.fillRect(pierX - 2, pierTop + pierH - 8, 4, 2);
    ctx.fillRect(pierX + pierW - 2, pierTop + pierH - 8, 4, 2);
    ctx.fillRect(pierX + pierW + 21, armY - 2, 4, 2);

    // 5. Subtle deep-ocean corner vignette baked into static cache (0% runtime FPS cost)
    const vig = ctx.createRadialGradient(cx, cy, rx * 0.72, cx, cy, WORLD_WIDTH * 0.65);
    vig.addColorStop(0, 'rgba(6, 18, 32, 0)');
    vig.addColorStop(1, 'rgba(6, 18, 32, 0.34)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

    this.terrainCanvas = canvas;
    this._pathStampCtx = ctx;
  }

  /**
   * Stamps a tiny subtle dirt-path pixel onto the offscreen terrain canvas
   * where villagers frequently walk (Desire Paths).
   */
  stampPath(x, y) {
    if (this._usingIslandMap) return;
    const pctx = this._pathStampCtx;
    if (!pctx) return;
    if (this.getIslandFactor(x, y) >= 0.85) return;
    const gx = Math.round(x / PIXEL_TILE) * PIXEL_TILE;
    const gy = Math.round(y / PIXEL_TILE) * PIXEL_TILE;
    pctx.fillStyle = 'rgba(205, 178, 122, 0.09)';
    pctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
  }

  _initWaveSeeds() {
    this.waveSeeds = [];
    for (let i = 0; i < 48; i++) {
      const x = ((i * 227) % (WORLD_WIDTH - 40)) + 20;
      const y = ((i * 131) % (WORLD_HEIGHT - 40)) + 20;
      if (this.getIslandFactor(x, y) > 1.06) {
        this.waveSeeds.push({
          x,
          y,
          phase: i * 0.75,
          len: 10 + (i % 3) * 6,
        });
      }
    }
  }

  _spawnInitialBuildings() {
    const { cx, cy } = gameState.world.island;
    const buildings = gameState.world.buildings;
    buildings.length = 0;

    buildings.push(
      {
        id: 'bld_shrine',
        entityType: 'building',
        type: 'shrine',
        spriteKey: 'shrine',
        x: 800,
        y: 465,
        renderW: 78,
        renderH: 78,
        radius: 36,
        built: true,
        progress: 100,
        maxProgress: 100,
      },
      {
        id: 'bld_granary',
        entityType: 'building',
        type: 'granary',
        spriteKey: 'granary',
        x: 668,
        y: 540,
        renderW: 84,
        renderH: 76,
        radius: 38,
        built: true,
        progress: 100,
        maxProgress: 100,
      },
      {
        id: 'bld_house_1',
        entityType: 'building',
        type: 'house',
        spriteKey: 'house',
        x: 936,
        y: 518,
        renderW: 72,
        renderH: 78,
        radius: 34,
        built: true,
        progress: 100,
        maxProgress: 100,
      },
      {
        id: 'bld_house_2',
        entityType: 'building',
        type: 'house',
        spriteKey: 'house',
        x: 675,
        y: 345,
        renderW: 72,
        renderH: 78,
        radius: 34,
        built: false,
        progress: 25,
        maxProgress: 100,
      },
      {
        id: 'bld_boat',
        entityType: 'building',
        type: 'boat',
        spriteKey: 'boat',
        x: 812,
        y: 912,
        renderW: 72,
        renderH: 76,
        radius: 30,
        built: true,
        progress: 100,
        maxProgress: 100,
      }
    );

    this._recomputeHousingCap();
  }

  _recomputeHousingCap() {
    const buildings = gameState.world.buildings;
    let builtHouses = 0;
    for (let i = 0; i < buildings.length; i++) {
      if (buildings[i].type === 'house' && buildings[i].built) {
        builtHouses++;
      }
    }
    gameState.village.housingCap = Math.min(gameState.village.maxPop, Math.max(4, builtHouses * 4 + 4));
  }

  _spawnInitialFarms() {
    const { cx, cy } = gameState.world.island;
    const farms = gameState.world.farms;
    farms.length = 0;

    farms.push(
      {
        id: 'farm_1',
        x: 780,
        y: 712,
        w: 152,
        h: 80,
        growth: 0.72,
        wateredTimer: 0,
      },
      {
        id: 'farm_2',
        x: 972,
        y: 712,
        w: 150,
        h: 80,
        growth: 0.38,
        wateredTimer: 0,
      }
    );
  }

  findFarmById(id) {
    const farms = gameState.world.farms;
    for (let i = 0; i < farms.length; i++) {
      if (farms[i].id === id) return farms[i];
    }
    return null;
  }

  findFarmAt(x, y, radius = 64) {
    const farms = gameState.world.farms;
    let best = null;
    let bestDist = radius;
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      const d = Math.hypot(x - f.x, y - f.y);
      if (d <= bestDist) {
        bestDist = d;
        best = f;
      }
    }
    return best;
  }

  /**
   * Picks the best farm plot for a villager, prioritizing ripe crops and balanced labor.
   * @param {object} v
   */
  findBestFarm(v) {
    const farms = gameState.world.farms;
    const villagers = gameState.village.villagers;
    let best = null;
    let bestScore = -Infinity;

    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      let assigned = 0;
      for (let j = 0; j < villagers.length; j++) {
        const ov = villagers[j];
        if (ov.id !== v.id && ov.targetId === f.id) {
          assigned++;
        }
      }
      const d = Math.hypot(f.x - v.x, f.y - v.y);
      const ripeBonus = f.growth >= 1 ? 120 : f.growth * 35;
      const score = ripeBonus - assigned * 95 - d * 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  }

  waterFarmsInRadius(x, y, radius) {
    const farms = gameState.world.farms;
    let watered = 0;
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      if (Math.hypot(f.x - x, f.y - y) <= radius + 28) {
        f.growth = Math.min(1, f.growth + 0.35);
        f.wateredTimer = 18;
        this.spawnSpark(f.x, f.y - 10, '#80f5ff');
        watered++;
      }
    }
    return watered;
  }

  _updateFarms(dt) {
    const farms = gameState.world.farms;
    const s = gameState.season;
    const baseGrowth = s ? s.growthMult : 1.0;

    // Unlock up to 2 more farm plots organically as the village grows
    const { cx, cy } = gameState.world.island;
    if (farms.length === 2) {
      const windmill = this.findBuildingByType('windmill');
      if ((windmill && windmill.built) || gameState.village.villagers.length >= 8) {
        farms.push({
          id: 'farm_3',
          x: 1142,
          y: 712,
          w: 146,
          h: 80,
          growth: 0.25,
          wateredTimer: 0,
        });
      }
    } else if (farms.length === 3 && gameState.village.villagers.length >= 11) {
      farms.push({
        id: 'farm_4',
        x: 1120,
        y: 648,
        w: 142,
        h: 42,
        growth: 0.25,
        wateredTimer: 0,
      });
    }

    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      if (f.wateredTimer > 0) {
        f.wateredTimer = Math.max(0, f.wateredTimer - dt);
      }
      if (f.growth < 1 && baseGrowth > 0) {
        const dryFactor = s && s.name === 'summer' && s.moisture < 0.4 ? 0.5 : 1.0;
        const waterBoost = f.wateredTimer > 0 ? 1.8 : 1.0;
        f.growth = Math.min(1, f.growth + dt * 0.022 * baseGrowth * dryFactor * waterBoost);
      }
    }
  }

  _spawnInitialResources() {
    const placements = [
      // Near village (accessible right away inside Influence Ring)
      { variant: 'oak', x: 560, y: 390 },
      { variant: 'oak', x: 1030, y: 405 },
      { variant: 'pine', x: 750, y: 300 },
      { variant: 'stone', x: 1215, y: 445 },
      { variant: 'food', x: 735, y: 585 },
      { variant: 'food', x: 878, y: 590 },
      // Western Forest (across wooden bridge & beside waterfall stream)
      { variant: 'oak', x: 262, y: 515 },
      { variant: 'oak', x: 285, y: 605 },
      { variant: 'oak', x: 495, y: 475 },
      { variant: 'pine', x: 525, y: 575 },
      { variant: 'pine', x: 585, y: 655 },
      { variant: 'oak', x: 555, y: 745 },
      // Northern Pine Ridge
      { variant: 'pine', x: 645, y: 235 },
      { variant: 'oak', x: 920, y: 230 },
      { variant: 'pine', x: 1045, y: 225 },
      // Eastern Crystal Quarry Cliff
      { variant: 'stone', x: 1275, y: 360 },
      { variant: 'stone', x: 1355, y: 335 },
      { variant: 'stone', x: 1395, y: 440 },
      { variant: 'stone', x: 1325, y: 525 },
      { variant: 'stone', x: 1385, y: 565 },
      // Farm / Granary food sack
      { variant: 'food', x: 632, y: 602 },
    ];

    const list = gameState.world.resources;
    list.length = 0;
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      list.push(this.createResource(p.variant, p.x, p.y));
    }
  }

  createResource(variant, x, y) {
    const def = RESOURCE_DEFS[variant] || RESOURCE_DEFS.oak;
    return {
      id: `res_${this._nextId++}`,
      entityType: 'resource',
      variant,
      kind: def.kind,
      spriteKey: def.spriteKey,
      x,
      y,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: 0,
      angularVel: 0,
      scaleX: 1,
      scaleY: 1,
      renderW: def.renderW,
      renderH: def.renderH,
      hitRadius: def.hitRadius,
      mass: def.mass,
      bounce: def.bounce,
      friction: def.friction,
      grabbed: false,
      inWater: false,
      bobPhase: Math.random() * Math.PI * 2,
      // Tree lifecycle (only meaningful for kind === 'wood')
      stage: 'mature', // 'mature' | 'stump' | 'sapling'
      chopsLeft: BALANCE_CONFIG.TREE_CHOPS_TO_STUMP,
      regrow: 1,
    };
  }

  _countMatureTrees() {
    const resources = gameState.world.resources;
    let count = 0;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind === 'wood' && r.stage !== 'stump') count++;
    }
    return count;
  }

  /**
   * Decrements chops on a tree; turns into a regrowing stump while protecting at least MIN_MATURE_TREES.
   */
  chopTree(r) {
    if (!r || r.kind !== 'wood' || r.stage === 'stump') return;
    r.chopsLeft = (r.chopsLeft ?? BALANCE_CONFIG.TREE_CHOPS_TO_STUMP) - 1;
    if (r.chopsLeft <= 0) {
      if (this._countMatureTrees() > BALANCE_CONFIG.MIN_MATURE_TREES) {
        r.stage = 'stump';
        r.regrow = 0;
        r.burning = false;
        this.spawnDust(r.x, r.y - 6, 7, '#a1887f');
      } else {
        r.chopsLeft = 2;
      }
    }
  }

  regrowStumpsInRadius(x, y, radius, boost = 0.45) {
    const resources = gameState.world.resources;
    let regrown = 0;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind !== 'wood' || r.stage !== 'stump') continue;
      if (Math.hypot(r.x - x, r.y - y) <= radius) {
        r.regrow = Math.min(1, r.regrow + boost);
        if (r.regrow >= 1) {
          r.stage = 'mature';
          r.chopsLeft = BALANCE_CONFIG.TREE_CHOPS_TO_STUMP;
          r.scaleX = 0.72;
          r.scaleY = 1.25;
        } else if (r.regrow >= 0.45) {
          r.stage = 'sapling';
        }
        this.spawnSpark(r.x, r.y - 16, '#81c784');
        regrown++;
      }
    }
    return regrown;
  }

  /**
   * Forest Miracle ('△') effect: regrows stumps/saplings in radius, plants 1-2 new trees on valid
   * island turf, and blooms nearby farm crops. Synergy with Rain doubles growth & extra tree.
   */
  growForestInRadius(x, y, radius, isSynergy = false) {
    const resources = gameState.world.resources;
    let regrown = 0;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind !== 'wood' || r.grabbed) continue;
      if (Math.hypot(r.x - x, r.y - y) <= radius) {
        r.burning = false;
        if (r.stage !== 'mature') {
          r.stage = 'mature';
          r.regrow = 1;
          r.chopsLeft = BALANCE_CONFIG.TREE_CHOPS_TO_STUMP;
          regrown++;
        }
        r.scaleX = 0.76;
        r.scaleY = 1.28;
        this.spawnSpark(r.x, r.y - 26, '#76ff03');
      }
    }

    // Plant 1 (or 2 on Rain Synergy) fresh oak/pine tree(s) on valid open turf
    let planted = 0;
    const toPlant = isSynergy ? 2 : 1;
    const buildings = gameState.world.buildings;
    const farms = gameState.world.farms;
    for (let p = 0; p < toPlant && resources.length < 24; p++) {
      for (let attempt = 0; attempt < 14; attempt++) {
        const ang = (attempt * 1.37 + p * 2.1 + gameState.time) % (Math.PI * 2);
        const dist = 26 + ((attempt * 19) % Math.max(30, radius * 0.72));
        const sx = x + Math.cos(ang) * dist;
        const sy = y + Math.sin(ang) * dist * 0.68;
        if (!this.isPointOnIsland(sx, sy)) continue;
        if (this.isPointInWesternWater(sx, sy)) continue;
        if (isPointInsideAnyFarm(sx, sy, farms, 30)) continue;

        let blocked = false;
        for (let bi = 0; bi < buildings.length; bi++) {
          if (Math.hypot(sx - buildings[bi].x, sy - buildings[bi].y) < 62) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (let ri = 0; ri < resources.length; ri++) {
          if (Math.hypot(sx - resources[ri].x, sy - resources[ri].y) < 36) {
            blocked = true;
            break;
          }
        }
        if (!blocked) {
          const kind = (resources.length + p) % 3 === 0 ? 'pine' : 'oak';
          const tree = this.createResource(kind, sx, sy);
          tree.scaleX = 0.55;
          tree.scaleY = 1.35;
          resources.push(tree);
          this.spawnDust(sx, sy, 5, '#81c784');
          planted++;
          break;
        }
      }
    }

    // Bloom nearby farm plots
    let bloomedFarms = 0;
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      if (Math.hypot(f.x - x, f.y - y) <= radius + 60) {
        f.growth = isSynergy ? 1.0 : Math.min(1.0, f.growth + 0.45);
        f.wateredTimer = Math.max(f.wateredTimer, 20);
        this.spawnSpark(f.x, f.y - 12, '#ccff90');
        bloomedFarms++;
      }
    }
    return { regrown, planted, bloomedFarms };
  }

  _tryFulfillWish(eventKind) {
    const wish = gameState.world.wish;
    if (!wish || !wish.active) return false;
    if (!checkWishFulfilled(wish.kind, eventKind)) return false;

    const beliefGain = wish.rewardBelief || 28;
    const completedTitle = wish.title;
    const completedKind = wish.kind;
    wish.active = false;
    wish.cooldown = 44;

    gameState.village.wishesFulfilled = (gameState.village.wishesFulfilled || 0) + 1;

    // Celebratory golden sparks & floating text at the Shrine scroll anchor
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      this.spawnSpark(
        wish.x + Math.cos(ang) * 28,
        wish.y + Math.sin(ang) * 16,
        i % 2 === 0 ? '#ffe082' : '#80f5ff'
      );
    }
    this.spawnFloatingText(`+${beliefGain} Thỉnh Cầu!`, wish.x, wish.y - 16, '#ffe082');

    this._wishCompletedPayload.kind = completedKind;
    this._wishCompletedPayload.title = completedTitle;
    this._wishCompletedPayload.belief = beliefGain;
    eventBus.emit('WORLD_WISH_COMPLETED', this._wishCompletedPayload);
    this._saveVillage();
    return true;
  }

  _updatePrayerScroll(dt) {
    const wish = gameState.world.wish;
    if (!wish) return;
    if (wish.active) {
      wish.timer += dt;
      // Keep scroll gently anchored above the Shrine (or Granary for granary wishes)
      const anchor =
        wish.kind === 'granary'
          ? this.findBuildingByType('granary') || this.findBuildingByType('shrine')
          : this.findBuildingByType('shrine');
      if (anchor) {
        wish.x = anchor.x;
        wish.y = anchor.y - anchor.renderH - 22;
      }
      return;
    }

    wish.cooldown -= dt;
    if (wish.cooldown <= 0) {
      let matureTrees = 0;
      const res = gameState.world.resources;
      for (let i = 0; i < res.length; i++) {
        if (res[i].kind === 'wood' && res[i].stage === 'mature') matureTrees++;
      }
      const nextWish = createVillageWish({
        seasonName: gameState.season ? gameState.season.name : 'spring',
        moisture: gameState.season ? gameState.season.moisture : 0.7,
        villageFood: gameState.village.food,
        matureTrees,
        seed: wish.seq++,
      });
      const anchor =
        nextWish.kind === 'granary'
          ? this.findBuildingByType('granary') || this.findBuildingByType('shrine')
          : this.findBuildingByType('shrine');
      wish.active = true;
      wish.kind = nextWish.kind;
      wish.title = nextWish.title;
      wish.hint = nextWish.hint;
      wish.rewardBelief = nextWish.rewardBelief;
      wish.accent = nextWish.accent;
      wish.timer = 0;
      wish.x = anchor ? anchor.x : WORLD_WIDTH * 0.5;
      wish.y = anchor ? anchor.y - anchor.renderH - 22 : WORLD_HEIGHT * 0.5 - 48;
      this.spawnSpark(wish.x, wish.y, '#ffe082');
    }
  }

  triggerCallRing(x, y) {
    const cr = gameState.world.callRing;
    cr.active = true;
    cr.x = x;
    cr.y = y;
    cr.timer = cr.duration;
  }

  // --- Building & Resource Query Helpers (Zero Allocation) ---

  findBuildingByType(type) {
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      if (buildings[i].type === type) return buildings[i];
    }
    return null;
  }

  findBuiltHouse() {
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      if (buildings[i].type === 'house' && buildings[i].built) return buildings[i];
    }
    return null;
  }

  /**
   * Picks a distributed shelter (built house, or shrine fallback) so villagers spread
   * across all homes instead of piling onto the first built house.
   */
  findShelterBuilding(x, y, idSeed = 0) {
    const buildings = gameState.world.buildings;
    let best = null;
    let bestScore = Infinity;
    let houseIdx = 0;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.built || b.type !== 'house') continue;
      const dist = Math.hypot(b.x - x, b.y - y);
      // Slight deterministic preference so different villagers claim different houses
      const homeBias = houseIdx === (idSeed % 4) ? -140 : 0;
      const score = dist + homeBias;
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
      houseIdx++;
    }
    return best || this.findBuildingByType('shrine');
  }

  getNightFactor() {
    return this._getNightFactor();
  }

  findUnfinishedBuilding() {
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      if (!buildings[i].built) return buildings[i];
    }
    return null;
  }

  findNearestResource(x, y, kind) {
    const resources = gameState.world.resources;
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.grabbed || r.inWater) continue;
      if (kind && r.kind !== kind) continue;
      const d = Math.hypot(r.x - x, r.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    return best;
  }

  findResourceAt(x, y) {
    const resources = gameState.world.resources;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind === 'wood' && r.stage === 'stump') continue;
      const centerX = r.x;
      const centerY = r.y - r.z - r.renderH * 0.36;
      const dist = Math.hypot(x - centerX, y - centerY);
      const pickRadius = r.hitRadius * 1.2;

      if (dist <= pickRadius) {
        const score = dist - r.y * 0.01;
        if (score < bestScore) {
          bestScore = score;
          best = r;
        }
      }
    }

    return best;
  }

  // --- Pooled Visual Effects (Zero GC) ---

  _acquireEffect() {
    const pool = gameState.world.effects;
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].active) return pool[i];
    }
    return null;
  }

  spawnDust(x, y, count = 6, color = '#d9cfa3') {
    for (let i = 0; i < count; i++) {
      const fx = this._acquireEffect();
      if (!fx) return;
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const speed = 26 + Math.random() * 48;
      fx.active = true;
      fx.type = 'particle';
      fx.x = x;
      fx.y = y;
      fx.vx = Math.cos(angle) * speed;
      fx.vy = Math.sin(angle) * speed * 0.65 - 12;
      fx.size = PIXEL_TILE;
      fx.color = color;
      fx.life = 0.35 + Math.random() * 0.2;
      fx.maxLife = 0.55;
    }
  }

  spawnSpark(x, y, color = '#80f5ff') {
    const fx = this._acquireEffect();
    if (!fx) return;
    fx.active = true;
    fx.type = 'spark';
    fx.x = x;
    fx.y = y;
    fx.vx = (Math.random() - 0.5) * 14;
    fx.vy = -26 - Math.random() * 14;
    fx.size = 4;
    fx.color = color;
    fx.life = 0.75;
    fx.maxLife = 0.75;
  }

  spawnHeart(x, y) {
    const fx = this._acquireEffect();
    if (!fx) return;
    fx.active = true;
    fx.type = 'heart';
    fx.x = x;
    fx.y = y;
    fx.vx = (Math.random() - 0.5) * 18;
    fx.vy = -28 - Math.random() * 12;
    fx.size = 4;
    fx.color = '#ff6b81';
    fx.life = 0.9;
    fx.maxLife = 0.9;
  }

  spawnStar(x, y) {
    const fx = this._acquireEffect();
    if (!fx) return;
    fx.active = true;
    fx.type = 'star';
    fx.x = x;
    fx.y = y;
    fx.vx = (Math.random() - 0.5) * 34;
    fx.vy = -24 - Math.random() * 14;
    fx.size = 4;
    fx.color = '#ffd54f';
    fx.life = 0.75;
    fx.maxLife = 0.75;
  }

  spawnRaindrop(x, y) {
    const fx = this._acquireEffect();
    if (!fx) return;
    fx.active = true;
    fx.type = 'raindrop';
    fx.x = x;
    fx.y = y;
    fx.vx = -22;
    fx.vy = 230 + Math.random() * 50;
    fx.size = 2;
    fx.color = '#a6f4ff';
    fx.life = 0.42;
    fx.maxLife = 0.42;
  }

  spawnFlame(x, y) {
    const fx = this._acquireEffect();
    if (!fx) return;
    fx.active = true;
    fx.type = 'flame';
    fx.x = x;
    fx.y = y;
    fx.vx = (Math.random() - 0.5) * 24;
    fx.vy = -48 - Math.random() * 34;
    fx.size = 5;
    fx.color = Math.random() > 0.4 ? '#ff7043' : '#ffd54f';
    fx.life = 0.48 + Math.random() * 0.22;
    fx.maxLife = 0.7;
  }

  spawnSplash(x, y) {
    const fx = this._acquireEffect();
    if (fx) {
      fx.active = true;
      fx.type = 'ring';
      fx.x = x;
      fx.y = y;
      fx.radius = 8;
      fx.maxRadius = 42;
      fx.color = '#a8f0f0';
      fx.life = 0.5;
      fx.maxLife = 0.5;
    }
    this.spawnDust(x, y, 7, '#c9f7f7');
  }

  spawnFloatingText(text, x, y, color = '#fff8e1') {
    const pool = gameState.world.floatingTexts;
    if (!pool || !text) return;
    let slot = null;
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].active) {
        slot = pool[i];
        break;
      }
    }
    if (!slot) slot = pool[0];
    slot.active = true;
    slot.text = text;
    slot.x = x;
    slot.y = y;
    slot.vy = -28;
    slot.color = color;
    slot.life = 1.25;
    slot.maxLife = 1.25;
  }

  addCameraTrauma(amount) {
    if (!amount || amount <= 0) return;
    const cam = gameState.camera;
    cam.shakeTrauma = Math.min(1, (cam.shakeTrauma || 0) + amount);
  }

  triggerInfluenceFlash() {
    gameState.world.influenceFlashTimer = 0.65;
  }

  /**
   * Checks if a landed resource was dropped onto a construction site or the Granary.
   * If delivered, boosts building progress / village storage, emits belief event,
   * and respawns the resource cleanly on the island outskirts.
   */
  _tryDeliverResource(r) {
    const buildings = gameState.world.buildings;

    // 1. Check unfinished building (accepts wood or stone)
    if (r.kind === 'wood' || r.kind === 'stone') {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (!b.built && Math.hypot(r.x - b.x, r.y - b.y) <= DELIVERY_RADIUS) {
          b.progress = Math.min(b.maxProgress, b.progress + 25);
          this.spawnDust(b.x, b.y - 6, 8, '#fff2a6');
          this.spawnSpark(b.x, b.y - 36, '#ffe885');
          this.spawnFloatingText('+25% Xây', b.x, b.y - b.renderH - 4, '#ffe885');

          this._deliveredPayload.resource = r;
          this._deliveredPayload.building = b;
          this._deliveredPayload.x = b.x;
          this._deliveredPayload.y = b.y;
          this._deliveredPayload.amount = 14;
          eventBus.emit('village:resourceDelivered', this._deliveredPayload);

          if (b.progress >= b.maxProgress && !b.built) {
            b.built = true;
            this._recomputeHousingCap();
            this.spawnDust(b.x, b.y, 12, '#ffffff');
            this.spawnFloatingText('Hoàn thành!', b.x, b.y - b.renderH - 18, '#80f5ff');
            this._buildCompletePayload.building = b;
            eventBus.emit('village:buildingCompleted', this._buildCompletePayload);
            this._saveVillage();
          }

          this._relocateResourceToOutskirts(r);
          return true;
        }
      }
    }

    // 2. Check Granary (accepts food, wood, or stone)
    const granary = this.findBuildingByType('granary');
    if (granary && Math.hypot(r.x - granary.x, r.y - granary.y) <= DELIVERY_RADIUS) {
      if (r.kind === 'food') {
        gameState.village.food += 35;
        this.spawnFloatingText('+35 Lương', granary.x, granary.y - granary.renderH - 4, '#ffd54f');
      } else if (r.kind === 'wood') {
        gameState.village.wood += 18;
        this.spawnFloatingText('+18 Gỗ', granary.x, granary.y - granary.renderH - 4, '#e6b87a');
      } else if (r.kind === 'stone') {
        gameState.village.stone += 15;
        this.spawnFloatingText('+15 Đá', granary.x, granary.y - granary.renderH - 4, '#80f5ff');
      }

      this.spawnDust(granary.x, granary.y - 4, 7, '#ffe082');
      this.spawnSpark(granary.x, granary.y - 36, '#80f5ff');

      this._deliveredPayload.resource = r;
      this._deliveredPayload.building = granary;
      this._deliveredPayload.x = granary.x;
      this._deliveredPayload.y = granary.y;
      this._deliveredPayload.amount = 12;
      eventBus.emit('village:resourceDelivered', this._deliveredPayload);

      this._relocateResourceToOutskirts(r);
      return true;
    }

    // 3. Check built Shrine or Altar for Divine Offering (Hiến Tế -> instant Mana/Belief)
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.built || (b.type !== 'shrine' && b.type !== 'altar')) continue;
      if (Math.hypot(r.x - b.x, r.y - b.y) <= DELIVERY_RADIUS + 14) {
        const isAltar = b.type === 'altar';
        const reward = computeOfferingReward(r.kind, isAltar);
        const beamColor = isAltar ? '#ce93d8' : '#ffe082';

        this._offeringBeam.active = true;
        this._offeringBeam.x = b.x;
        this._offeringBeam.y = b.y - 12;
        this._offeringBeam.timer = 0.95;
        this._offeringBeam.maxTimer = 0.95;
        this._offeringBeam.color = beamColor;

        this.spawnDust(b.x, b.y - 6, 8, beamColor);
        this.spawnSpark(b.x, b.y - 42, beamColor);
        this.spawnSpark(b.x - 16, b.y - 26, '#ffffff');
        this.spawnSpark(b.x + 16, b.y - 26, '#80f5ff');
        this.spawnFloatingText(
          `+${reward.mana} Hiến Tế!`,
          b.x,
          b.y - b.renderH - 12,
          beamColor
        );

        this._offeringPayload.resource = r;
        this._offeringPayload.building = b;
        this._offeringPayload.mana = reward.mana;
        this._offeringPayload.alignmentDelta = reward.alignmentDelta;
        eventBus.emit('village:offering', this._offeringPayload);

        this._relocateResourceToOutskirts(r);
        return true;
      }
    }

    return false;
  }

  _relocateResourceToOutskirts(r) {
    const { cx, cy, rx, ry } = gameState.world.island;
    const buildings = gameState.world.buildings;
    const farms = gameState.world.farms;
    let bestX = cx + rx * 0.68;
    let bestY = cy;

    for (let attempt = 0; attempt < 20; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = 0.56 + Math.random() * 0.24;
      const candX = cx + Math.cos(angle) * rx * dist;
      const candY = cy + Math.sin(angle) * ry * dist;
      if (!this.isPointOnIsland(candX, candY)) continue;
      if (this.isPointInWesternWater(candX, candY)) continue;
      if (isPointInsideAnyFarm(candX, candY, farms, 30)) continue;

      let overlapsBuilding = false;
      for (let i = 0; i < buildings.length; i++) {
        if (Math.hypot(candX - buildings[i].x, candY - buildings[i].y) < 76) {
          overlapsBuilding = true;
          break;
        }
      }
      if (!overlapsBuilding) {
        bestX = candX;
        bestY = candY;
        break;
      }
    }

    r.x = bestX;
    r.y = bestY;
    r.z = 0;
    r.vx = 0;
    r.vy = 0;
    r.vz = 0;
    r.angle = 0;
    r.angularVel = 0;
    r.burning = false;
    if (r.kind === 'wood') {
      r.stage = 'mature';
      r.chopsLeft = BALANCE_CONFIG.TREE_CHOPS_TO_STUMP;
      r.regrow = 1;
    }
    r.scaleX = 0.7;
    r.scaleY = 1.25;
    this.spawnDust(r.x, r.y, 4, '#a5d6a7');
  }

  update(dt) {
    const resources = gameState.world.resources;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];

      r.scaleX += (1 - r.scaleX) * Math.min(1, dt * 12);
      r.scaleY += (1 - r.scaleY) * Math.min(1, dt * 12);

      if (r.grabbed) {
        r.inWater = false;
        continue;
      }

      if (r.z > 0 || r.vz > 0) {
        r.vz -= GRAVITY * dt;
        r.z += r.vz * dt;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.angle += r.angularVel * dt;

        const airDrag = Math.exp(-0.55 * dt);
        r.vx *= airDrag;
        r.vy *= airDrag;

        if (r.z <= 0) {
          r.z = 0;
          const impactSpeed = Math.abs(r.vz);

          if (!this.isPointOnIsland(r.x, r.y)) {
            r.inWater = true;
            r.vz = 0;
            r.vx *= 0.25;
            r.vy *= 0.25;
            r.angularVel = 0;
            r.angle = 0;
            this.spawnSplash(r.x, r.y);
            this._splashPayload.resource = r;
            eventBus.emit('world:resourceSplash', this._splashPayload);
          } else {
            r.inWater = false;
            if (this._tryDeliverResource(r)) {
              continue;
            }
            if (impactSpeed > 155) {
              r.vz = impactSpeed * r.bounce;
              r.vx *= 0.72;
              r.vy *= 0.72;
              r.angularVel *= 0.5;
              r.scaleX = 1.18;
              r.scaleY = 0.84;
              this.spawnDust(r.x, r.y, 6, '#e2d8aa');
            } else {
              r.vz = 0;
              r.angularVel = 0;
              if (impactSpeed > 50) {
                r.scaleX = 1.1;
                r.scaleY = 0.92;
                this.spawnDust(r.x, r.y, 4, '#d9cfa3');
              }
              this._landedPayload.resource = r;
              eventBus.emit('world:resourceLanded', this._landedPayload);
            }
          }
        }
      } else {
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.angle += (0 - r.angle) * Math.min(1, dt * 14);

        const damp = Math.exp(-r.friction * dt);
        r.vx *= damp;
        r.vy *= damp;

        if (Math.abs(r.vx) < 3) r.vx = 0;
        if (Math.abs(r.vy) < 3) r.vy = 0;

        // If sliding into a building, deliver it cleanly
        if ((Math.abs(r.vx) > 8 || Math.abs(r.vy) > 8) && this._tryDeliverResource(r)) {
          continue;
        }

        const onIsland = this.isPointOnIsland(r.x, r.y);
        if (!onIsland) {
          if (!r.inWater) {
            r.inWater = true;
            this.spawnSplash(r.x, r.y);
          }
          const { cx, cy } = gameState.world.island;
          const toCenterX = cx - r.x;
          const toCenterY = cy - r.y;
          const len = Math.hypot(toCenterX, toCenterY) || 1;
          r.x += (toCenterX / len) * 58 * dt;
          r.y += (toCenterY / len) * 58 * dt;
        } else {
          r.inWater = false;
        }
      }

      const pad = 28;
      if (r.x < pad) {
        r.x = pad;
        r.vx = Math.abs(r.vx) * 0.5;
      } else if (r.x > WORLD_WIDTH - pad) {
        r.x = WORLD_WIDTH - pad;
        r.vx = -Math.abs(r.vx) * 0.5;
      }
      if (r.y < pad + 20) {
        r.y = pad + 20;
        r.vy = Math.abs(r.vy) * 0.5;
      } else if (r.y > WORLD_HEIGHT - pad) {
        r.y = WORLD_HEIGHT - pad;
        r.vy = -Math.abs(r.vy) * 0.5;
      }
    }

    this._resolveResourceCollisions();
    this._updateEffects(dt);
    this._updateSeason(dt);
    this._updateFarms(dt);
    this._updateTrees(dt);
    this._updateWorldEvents(dt);
    this._updateCallRing(dt);
    this._updateDesireFlags(dt);
    this._updateKraken(dt);
    this._updateWhisper(dt);
    this._updatePrayerScroll(dt);
    this._updateAmbientLife(dt);
    this._updateWeather(dt);
    this._updateVillageExpansion(dt);

    // Periodic whole-village Auto-Save (never every frame)
    this._autoSaveTimer -= dt;
    if (this._autoSaveTimer <= 0) {
      this._autoSaveTimer = BALANCE_CONFIG.AUTOSAVE_INTERVAL;
      this._saveVillage();
    }

    // Hard safety clamp
    if (gameState.village.food < 0) gameState.village.food = 0;
  }

  _countBuildingType(type) {
    const buildings = gameState.world.buildings;
    let count = 0;
    for (let i = 0; i < buildings.length; i++) {
      if (buildings[i].type === type) count++;
    }
    return count;
  }

  _findOpenBuildSpot(cx, cy, maxR) {
    const buildings = gameState.world.buildings;
    const farms = gameState.world.farms;
    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = (attempt * 1.15) + (buildings.length * 0.7);
      const dist = 115 + (attempt % 4) * 44;
      if (dist > maxR) continue;
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist * INFLUENCE_ASPECT_Y;
      if (!this.isPointOnIsland(x, y)) continue;
      if (!this.isPointInInfluence(x, y)) continue;
      if (this.isPointInWesternWater(x, y)) continue;
      if (isPointInsideAnyFarm(x, y, farms, 44)) continue;

      let clear = true;
      for (let i = 0; i < buildings.length; i++) {
        if (Math.hypot(x - buildings[i].x, y - buildings[i].y) < 92) {
          clear = false;
          break;
        }
      }
      if (clear) return { x, y };
    }
    return null;
  }

  _updateVillageExpansion(dt) {
    this._recomputeHousingCap();

    // Passive Windmill food production
    const windmill = this.findBuildingByType('windmill');
    if (windmill && windmill.built) {
      this._windmillTimer -= dt;
      if (this._windmillTimer <= 0) {
        this._windmillTimer = 8.5;
        const mult = gameState.season ? gameState.season.harvestMult : 1.0;
        const gain = Math.max(1, Math.round(4 * mult));
        gameState.village.food += gain;
        this.spawnSpark(windmill.x, windmill.y - 48, '#ffd54f');
      }
    }

    // Passive Altar Belief pulse
    const altar = this.findBuildingByType('altar');
    if (altar && altar.built) {
      this._altarTimer -= dt;
      if (this._altarTimer <= 0) {
        this._altarTimer = 10.5;
        this.spawnSpark(altar.x, altar.y - 44, '#80f5ff');
        eventBus.emit('villager:pray', this._passiveBeliefPayload);
      }
    }

    // Passive Mine Tunnel stone extraction
    const mine = this.findBuildingByType('mine_tunnel');
    if (mine && mine.built) {
      this._mineTimer -= dt;
      if (this._mineTimer <= 0) {
        this._mineTimer = 11.5;
        const bonuses = computeLandmarkBonuses(gameState.world.buildings);
        if (bonuses.passiveStone > 0) {
          gameState.village.stone += bonuses.passiveStone;
          this.spawnSpark(mine.x, mine.y - 36, '#80f5ff');
        }
      }
    }

    // Check organic village expansion every 12s if no unfinished site exists
    this._expansionTimer -= dt;
    if (this._expansionTimer > 0) return;
    this._expansionTimer = 12;

    if (this.findUnfinishedBuilding()) return;
    if (gameState.world.buildings.length >= 13) return;

    const v = gameState.village;
    if (v.wood < 24 || v.stone < 10) return;

    const houses = this._countBuildingType('house');
    let nextDef = null;

    if (this._countBuildingType('windmill') === 0) {
      nextDef = { type: 'windmill', spriteKey: 'windmill', w: 62, h: 96, r: 34 };
    } else if (v.villagers.length >= v.housingCap - 1 && houses < 4) {
      nextDef = { type: 'house', spriteKey: 'house', w: 72, h: 78, r: 34 };
    } else if (this._countBuildingType('market') === 0 && houses >= 2) {
      nextDef = { type: 'market', spriteKey: 'market', w: 80, h: 80, r: 36 };
    } else if (this._countBuildingType('mine_tunnel') === 0 && houses >= 2) {
      nextDef = { type: 'mine_tunnel', spriteKey: 'mine_tunnel', w: 80, h: 72, r: 36 };
    } else if (this._countBuildingType('school') === 0 && houses >= 3) {
      nextDef = { type: 'school', spriteKey: 'school', w: 76, h: 86, r: 36 };
    } else if (this._countBuildingType('altar') === 0 && gameState.belief.totalBelief >= 110) {
      nextDef = { type: 'altar', spriteKey: 'altar', w: 78, h: 80, r: 36 };
    } else if (this._countBuildingType('wonder') === 0 && gameState.belief.totalBelief >= 220 && houses >= 3) {
      nextDef = { type: 'wonder', spriteKey: 'wonder', w: 64, h: 109, r: 38 };
    }

    if (!nextDef) return;

    const shrine = this.findBuildingByType('shrine');
    const cx = shrine ? shrine.x : gameState.world.island.cx;
    const cy = shrine ? shrine.y : gameState.world.island.cy;
    const spot = this._findOpenBuildSpot(cx, cy, Math.max(180, gameState.belief.influenceRadius - 40));
    if (!spot) return;

    v.wood = Math.max(0, v.wood - 20);
    v.stone = Math.max(0, v.stone - 10);

    gameState.world.buildings.push({
      id: `bld_${nextDef.type}_${this._nextId++}`,
      entityType: 'building',
      type: nextDef.type,
      spriteKey: nextDef.spriteKey,
      x: spot.x,
      y: spot.y,
      renderW: nextDef.w,
      renderH: nextDef.h,
      radius: nextDef.r,
      built: false,
      progress: 10,
      maxProgress: 100,
    });
    this.spawnDust(spot.x, spot.y, 8, '#fff2a6');
  }

  _updateSeason(dt) {
    const s = gameState.season;
    s.timer += dt;

    if (s.timer >= SEASON_DURATION) {
      s.timer -= SEASON_DURATION;
      s.index = (s.index + 1) % SEASON_ORDER.length;
      if (s.index === 0) {
        s.year += 1;
      }
      s.name = SEASON_ORDER[s.index];
      this._applySeasonConfig(s);
      this._saveSeason();

      this._seasonPayload.index = s.index;
      this._seasonPayload.name = s.name;
      this._seasonPayload.year = s.year;
      this._seasonPayload.moisture = s.moisture;
      eventBus.emit('SEASON_CHANGED', this._seasonPayload);
    }

    // Drift moisture smoothly toward the active season's target, clamped [0, 1]
    const cfg = SEASON_CONFIG[s.name] || SEASON_CONFIG.spring;
    const driftRate = s.name === 'summer' ? 0.018 : 0.012;
    if (s.moisture > cfg.targetMoisture) {
      s.moisture = Math.max(cfg.targetMoisture, s.moisture - driftRate * dt);
    } else if (s.moisture < cfg.targetMoisture) {
      s.moisture = Math.min(cfg.targetMoisture, s.moisture + driftRate * dt);
    }
    s.moisture = Math.max(0, Math.min(1, s.moisture));

    // Keep summer drought/wet harvest multiplier accurate without *= accumulation
    if (s.name === 'summer') {
      s.harvestMult = s.moisture < 0.4 ? cfg.harvestDryMult : cfg.harvestMult;

      // Tiny chance in drought for 1 dry tree to catch fire
      this._summerFireTimer -= dt;
      if (this._summerFireTimer <= 0) {
        this._summerFireTimer = 18;
        if (s.moisture < 0.35 && Math.random() < 0.28) {
          const resources = gameState.world.resources;
          for (let i = 0; i < resources.length; i++) {
            const r = resources[i];
            if (r.kind === 'wood' && !r.burning && !r.grabbed) {
              r.burning = true;
              this.spawnFlame(r.x, r.y - 28);
              break;
            }
          }
        }
      }
    } else if (s.name === 'autumn') {
      // Autumn occasional fallen wood/food drop
      this._autumnDropTimer -= dt;
      if (this._autumnDropTimer <= 0) {
        this._autumnDropTimer = 20;
        const resources = gameState.world.resources;
        if (resources.length < 16) {
          const tree = this.findNearestResource(
            gameState.world.island.cx,
            gameState.world.island.cy,
            'wood'
          );
          if (tree) {
            const drop = this.createResource('food', tree.x + (Math.random() - 0.5) * 44, tree.y + 18);
            drop.z = 16;
            drop.vz = 40;
            resources.push(drop);
            this.spawnDust(drop.x, drop.y, 4, '#e8963c');
          }
        }
      }
    }

    // Periodic save every 10s
    this._seasonSaveTimer += dt;
    if (this._seasonSaveTimer >= 10) {
      this._seasonSaveTimer = 0;
      this._saveSeason();
    }

    // Subtle flame particles on any burning dry tree
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.burning && Math.random() < dt * 4.5) {
        this.spawnFlame(r.x + (Math.random() - 0.5) * 18, r.y - 32);
      }
    }
  }

  _getNightFactor() {
    const dl = computeDayLighting(gameState.time, this._dayLight);
    return Math.max(0, Math.min(1, dl.nightAlpha / 0.19));
  }

  _updateAmbientLife(dt) {
    // 1. Offering sky beam decay
    const beam = this._offeringBeam;
    if (beam.active) {
      beam.timer -= dt;
      if (beam.timer <= 0) beam.active = false;
    }

    // 2. Chimney smoke puffs drifting up from built Houses / Granary / Market
    this._smokeSpawnTimer -= dt;
    if (this._smokeSpawnTimer <= 0) {
      this._smokeSpawnTimer = 0.55;
      const buildings = gameState.world.buildings;
      const isEvil = gameState.belief.alignment <= -45;
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (!b.built) continue;
        if (b.type !== 'house' && b.type !== 'granary' && b.type !== 'market') continue;
        if (Math.random() > 0.42) continue;
        for (let s = 0; s < this._smokePuffs.length; s++) {
          const puff = this._smokePuffs[s];
          if (!puff.active) {
            puff.active = true;
            puff.x = b.x + (b.type === 'house' ? 12 : -8) + (Math.random() - 0.5) * 4;
            puff.y = b.y - b.renderH + 14;
            puff.vx = 5 + Math.random() * 5;
            puff.vy = -12 - Math.random() * 6;
            puff.size = 4;
            puff.life = 2.1;
            puff.maxLife = 2.1;
            puff.color = isEvil ? 'rgba(92, 62, 96, 0.52)' : 'rgba(236, 244, 248, 0.52)';
            break;
          }
        }
      }
    }

    for (let i = 0; i < this._smokePuffs.length; i++) {
      const p = this._smokePuffs[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.size += dt * 2.4;
    }

    // 3. Daytime butterflies fluttering gently over farms & meadows
    const t = gameState.time;
    for (let i = 0; i < this._butterflies.length; i++) {
      const bf = this._butterflies[i];
      bf.x = bf.baseX + Math.sin(t * bf.speed + bf.phase) * 34;
      bf.y = bf.baseY + Math.cos(t * bf.speed * 1.25 + bf.phase) * 18;
    }

    // 4. Occasional offshore jumping fish splash ripple
    const fr = this._fishRipple;
    if (fr.active) {
      fr.timer += dt;
      if (fr.timer >= fr.maxTimer) {
        fr.active = false;
        fr.cooldown = 6.5 + Math.random() * 6;
      }
    } else {
      fr.cooldown -= dt;
      if (fr.cooldown <= 0) {
        const ang = Math.random() * Math.PI * 2;
        fr.x = Math.round(WORLD_WIDTH * 0.5 + Math.cos(ang) * 710);
        fr.y = Math.round(WORLD_HEIGHT * 0.5 + Math.sin(ang) * 415);
        fr.timer = 0;
        fr.active = true;
      }
    }
  }

  getSunShadowOffsetX() {
    // Gentle sun drift across the 110s cycle (-8px morning -> 0 noon -> +8px dusk)
    return Math.sin((gameState.time / 110) * Math.PI * 2) * 7.5;
  }

  _updateWeather(dt) {
    // Update drifting cloud shadows in all seasons
    const clouds = this._clouds;
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      c.x += c.speed * dt;
      if (c.x - c.rx > WORLD_WIDTH + 60) {
        c.x = -c.rx - 40;
      }
    }

    // Update gliding coastal seabirds
    const birds = this._birds;
    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      b.phase += dt * 7.5;
      b.x += b.vx * dt;
      b.y += b.vy * dt + Math.sin(b.phase * 0.4) * 5 * dt;
      if (b.x > WORLD_WIDTH + 40) b.x = -36;
      else if (b.x < -40) b.x = WORLD_WIDTH + 36;
      if (b.y > WORLD_HEIGHT + 30) b.y = -24;
      else if (b.y < -30) b.y = WORLD_HEIGHT + 24;
    }

    // Update nighttime fireflies (zero GC)
    const fireflies = this._fireflies;
    const t = gameState.time;
    for (let i = 0; i < fireflies.length; i++) {
      const f = fireflies[i];
      f.x = f.baseX + Math.sin(t * f.speed + f.phase) * 26;
      f.y = f.baseY + Math.cos(t * f.speed * 0.82 + f.phase) * 16;
    }

    // Subtle divine motes rising gently from the central Shrine (alignment-tinted)
    if (Math.random() < dt * 1.4) {
      const shrine = this.findBuildingByType('shrine');
      if (shrine && shrine.built) {
        const align = gameState.belief.alignment || 0;
        const moteColor = align >= 25 ? '#ffe885' : align <= -25 ? '#ff6e7f' : '#80f5ff';
        this.spawnSpark(
          shrine.x + (Math.random() - 0.5) * 34,
          shrine.y - shrine.renderH * 0.65,
          moteColor
        );
      }
    }

    const s = gameState.season;
    const cfg = SEASON_CONFIG[s.name] || SEASON_CONFIG.spring;
    if (!cfg.particleColor) return;

    const pool = s.weatherParticles;
    const isSnow = s.name === 'winter';
    const swayAmp = isSnow ? 14 : 26;

    for (let i = 0; i < SEASON_PARTICLE_POOL_SIZE; i++) {
      const p = pool[i];
      p.phase += dt * (isSnow ? 1.6 : 2.1);
      p.x += (p.vx + Math.sin(p.phase) * swayAmp) * dt;
      p.y += p.vy * dt;

      if (p.y > WORLD_HEIGHT + 8) {
        p.y = -8;
        p.x = (p.x + WORLD_WIDTH + 137) % WORLD_WIDTH;
      }
      if (p.x < -8) p.x = WORLD_WIDTH + 8;
      else if (p.x > WORLD_WIDTH + 8) p.x = -8;
    }
  }

  /**
   * Extinguishes burning trees inside the Rain radius and returns how many were saved.
   */
  extinguishTreesInRadius(x, y, radius) {
    let extinguished = 0;
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.burning && Math.hypot(r.x - x, r.y - y) <= radius) {
        r.burning = false;
        extinguished++;
        this.spawnDust(r.x, r.y - 24, 6, '#e0f7fa');
      }
    }
    return extinguished;
  }

  _resolveResourceCollisions() {
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const a = resources[i];
      if (a.grabbed || a.z > 24) continue;

      for (let j = i + 1; j < resources.length; j++) {
        const b = resources[j];
        if (b.grabbed || b.z > 24) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = (a.hitRadius + b.hitRadius) * 0.62;
        const dist = Math.hypot(dx, dy);

        if (dist > 0.001 && dist < minDist) {
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = minDist - dist;
          const totalMass = a.mass + b.mass;

          a.x -= nx * overlap * (b.mass / totalMass);
          a.y -= ny * overlap * (b.mass / totalMass);
          b.x += nx * overlap * (a.mass / totalMass);
          b.y += ny * overlap * (a.mass / totalMass);

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const relNormal = rvx * nx + rvy * ny;
          if (relNormal < 0) {
            const impulse = (-(1 + 0.35) * relNormal) / (1 / a.mass + 1 / b.mass);
            a.vx -= (impulse / a.mass) * nx;
            a.vy -= (impulse / a.mass) * ny;
            b.vx += (impulse / b.mass) * nx;
            b.vy += (impulse / b.mass) * ny;

            if (Math.abs(relNormal) > 90) {
              this.spawnDust((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 4, '#e8dfb8');
            }
          }
        }
      }
    }
  }

  _updateEffects(dt) {
    const pool = gameState.world.effects;
    for (let i = 0; i < pool.length; i++) {
      const fx = pool[i];
      if (!fx.active) continue;
      fx.life -= dt;
      if (fx.life <= 0) {
        fx.active = false;
        continue;
      }
      if (fx.type === 'particle') {
        fx.x += fx.vx * dt;
        fx.y += fx.vy * dt;
        const drag = Math.exp(-4 * dt);
        fx.vx *= drag;
        fx.vy *= drag;
      } else if (
        fx.type === 'spark' ||
        fx.type === 'heart' ||
        fx.type === 'star' ||
        fx.type === 'raindrop' ||
        fx.type === 'flame'
      ) {
        fx.x += fx.vx * dt;
        fx.y += fx.vy * dt;
      } else if (fx.type === 'ring') {
        const progress = 1 - fx.life / fx.maxLife;
        fx.radius = 8 + (fx.maxRadius - 8) * progress;
      }
    }

    // Update pooled floating feedback texts
    const texts = gameState.world.floatingTexts;
    if (texts) {
      for (let i = 0; i < texts.length; i++) {
        const ft = texts[i];
        if (!ft.active) continue;
        ft.life -= dt;
        if (ft.life <= 0) {
          ft.active = false;
          continue;
        }
        ft.y += ft.vy * dt;
        ft.vy *= Math.exp(-2.2 * dt);
      }
    }

    // Decay camera shake trauma & influence ring rejection flash
    if (gameState.camera.shakeTrauma > 0) {
      gameState.camera.shakeTrauma = Math.max(0, gameState.camera.shakeTrauma - dt * 1.85);
    }
    if (gameState.world.influenceFlashTimer > 0) {
      gameState.world.influenceFlashTimer = Math.max(0, gameState.world.influenceFlashTimer - dt);
    }
  }

  _updateTrees(dt) {
    const s = gameState.season;
    const growthMult = s ? s.growthMult : 1.0;
    if (growthMult <= 0) return;

    const matureCount = this._countMatureTrees();
    const emergencyBoost = matureCount < BALANCE_CONFIG.MIN_MATURE_TREES + 1 ? 2.0 : 1.0;
    const rate = (1 / BALANCE_CONFIG.STUMP_REGROW_SEC) * growthMult * emergencyBoost;

    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind !== 'wood' || r.stage === 'mature') continue;
      r.regrow = Math.min(1, r.regrow + dt * rate);
      if (r.stage === 'stump' && r.regrow >= 0.45) {
        r.stage = 'sapling';
        r.scaleX = 0.72;
        r.scaleY = 1.18;
      } else if (r.stage === 'sapling' && r.regrow >= 1) {
        r.stage = 'mature';
        r.chopsLeft = BALANCE_CONFIG.TREE_CHOPS_TO_STUMP;
        r.scaleX = 0.85;
        r.scaleY = 1.16;
        this.spawnSpark(r.x, r.y - 36, '#81c784');
      }
    }
  }

  _updateCallRing(dt) {
    const cr = gameState.world.callRing;
    if (!cr.active) return;
    cr.timer -= dt;
    if (cr.timer <= 0) {
      cr.active = false;
      cr.timer = 0;
    }
  }

  _updateWorldEvents(dt) {
    const ev = gameState.world.event;
    if (ev.lightningAlpha > 0) {
      ev.lightningAlpha = Math.max(0, ev.lightningAlpha - dt * 1.4);
    }

    if (ev.phase === 'calm') {
      ev.nextTimer -= dt;
      if (ev.nextTimer <= 0) {
        const s = gameState.season ? gameState.season.name : 'spring';
        // Choose a season-fitting natural event (NO combat waves)
        if (s === 'autumn' && gameState.village.food >= 70 && Math.random() < 0.65) {
          ev.type = 'festival';
        } else if ((s === 'summer' || s === 'autumn') && Math.random() < 0.45) {
          ev.type = 'storm';
        } else {
          ev.type = 'boat';
        }
        ev.phase = 'telegraph';
        ev.timer = 3.0;
        ev.dropDone = false;
        ev.lightningTimer = 2.0;

        if (ev.type === 'storm') {
          eventBus.emit('WORLD_THUNDER', {});
        } else if (ev.type === 'boat' || ev.type === 'festival') {
          eventBus.emit('WORLD_BOAT_BELL', {});
        }
        this._eventPhasePayload.type = ev.type;
        this._eventPhasePayload.phase = 'telegraph';
        eventBus.emit('WORLD_EVENT_PHASE', this._eventPhasePayload);
      }
      return;
    }

    ev.timer -= dt;

    if (ev.phase === 'telegraph') {
      if (ev.timer <= 0) {
        ev.phase = 'active';
        if (ev.type === 'storm') {
          ev.timer = 18.0;
          ev.lightningTimer = 2.5;
        } else if (ev.type === 'boat') {
          ev.timer = 22.0;
        } else if (ev.type === 'festival') {
          ev.timer = 12.0;
          this._passiveBeliefPayload.amount = BALANCE_CONFIG.FESTIVAL_MANA_BONUS;
          eventBus.emit('villager:pray', this._passiveBeliefPayload);
          eventBus.emit('WORLD_FESTIVAL', { duration: 12.0 });
        }
        this._eventPhasePayload.type = ev.type;
        this._eventPhasePayload.phase = 'active';
        eventBus.emit('WORLD_EVENT_PHASE', this._eventPhasePayload);
      }
      return;
    }

    // Active phase
    if (ev.type === 'storm') {
      if (Math.random() < dt * 10) {
        const rx = Math.random() * WORLD_WIDTH;
        const ry = Math.random() * (WORLD_HEIGHT * 0.6);
        this.spawnRaindrop(rx, ry);
      }
      ev.lightningTimer -= dt;
      if (ev.lightningTimer <= 0) {
        ev.lightningTimer = 5.5 + Math.random() * 4.0;
        const resources = gameState.world.resources;
        let hit = null;
        for (let i = 0; i < resources.length; i++) {
          const r = resources[i];
          if (r.kind === 'wood' && r.stage === 'mature' && !r.burning && !r.grabbed) {
            hit = r;
            if (Math.random() < 0.4) break;
          }
        }
        ev.lightningX = hit ? hit.x : gameState.world.island.cx + (Math.random() - 0.5) * 420;
        ev.lightningY = hit ? hit.y : gameState.world.island.cy + (Math.random() - 0.5) * 240;
        ev.lightningAlpha = 0.22;
        this._buildJaggedBolt(ev.lightningX - 18, Math.max(0, ev.lightningY - 240), ev.lightningX, ev.lightningY);
        this.addCameraTrauma(0.32);
        eventBus.emit('WORLD_THUNDER', {});
        if (hit && Math.random() < 0.55) {
          hit.burning = true;
          this.spawnFlame(hit.x, hit.y - 28);
        }
      }
    } else if (ev.type === 'boat' && !ev.dropDone && ev.timer < 18.0) {
      ev.dropDone = true;
      const boat = this.findBuildingByType('boat');
      const bx = boat ? boat.x : gameState.world.island.cx - 125;
      const by = boat ? boat.y - 54 : gameState.world.island.cy + 270;
      const giftKind = gameState.village.food < 20 ? 'food' : Math.random() < 0.55 ? 'food' : 'oak';
      if (gameState.world.resources.length < 24) {
        const crate = this.createResource(giftKind, bx, by);
        crate.z = 22;
        crate.vz = 90;
        gameState.world.resources.push(crate);
        this.spawnSpark(bx, by - 16, '#ffe885');
      }
      const v = gameState.village;
      if (this._villagerRenderer && v.villagers.length < Math.min(v.maxPop, v.housingCap)) {
        const gender = v.villagers.length % 2 === 0 ? 'male' : 'female';
        this._villagerRenderer.spawnVillager(gender, bx + 20, by + 6);
        this.spawnHeart(bx + 20, by - 22);
      }
    } else if (ev.type === 'festival') {
      if (Math.random() < dt * 2.5) {
        const shrine = this.findBuildingByType('shrine');
        const fx = (shrine ? shrine.x : gameState.world.island.cx) + (Math.random() - 0.5) * 180;
        const fy = (shrine ? shrine.y : gameState.world.island.cy) + (Math.random() - 0.5) * 100;
        this.spawnSpark(fx, fy - 24, Math.random() < 0.5 ? '#ffe885' : '#80f5ff');
      }
    }

    if (ev.timer <= 0) {
      ev.type = 'none';
      ev.phase = 'calm';
      ev.nextTimer =
        BALANCE_CONFIG.WORLD_EVENT_MIN_SEC +
        Math.random() * (BALANCE_CONFIG.WORLD_EVENT_MAX_SEC - BALANCE_CONFIG.WORLD_EVENT_MIN_SEC);
    }
  }

  _renderCallRing(ctx) {
    const cr = gameState.world.callRing;
    if (!cr.active) return;
    const p = 1 - Math.max(0, cr.timer / cr.duration);
    const alpha = Math.max(0, 1 - p);

    ctx.save();
    ctx.strokeStyle = `rgba(255, 232, 115, ${(alpha * 0.85).toFixed(2)})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(cr.x, cr.y, 12 + p * 54, 7 + p * 32, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (p > 0.2) {
      const p2 = (p - 0.2) / 0.8;
      ctx.strokeStyle = `rgba(255, 255, 255, ${((1 - p2) * 0.65).toFixed(2)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cr.x, cr.y, 8 + p2 * 40, 5 + p2 * 24, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _buildJaggedBolt(x1, y1, x2, y2) {
    // Ported from Bw2pixel-RPG/js/proton_lightning.js using pre-allocated 7-point buffer
    const pts = this._boltPts;
    const segments = pts.length - 1;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const offset = i === 0 || i === segments ? 0 : (Math.random() - 0.5) * 34;
      pts[i].x = x1 + dx * t + nx * offset;
      pts[i].y = y1 + dy * t + ny * offset;
    }
  }

  _updateDesireFlags(dt) {
    this._desireTimer -= dt;
    if (this._desireTimer > 0) return;
    this._desireTimer = 1.0;

    const desires = gameState.world.desires;
    for (let i = 0; i < desires.length; i++) desires[i].active = false;

    const v = gameState.village;
    const pop = v.villagers.length;
    const cap = Math.min(v.maxPop || 20, v.housingCap || 8);
    const season = gameState.season ? gameState.season.name : 'spring';
    const foodNeed = season === 'winter' || season === 'autumn' ? Math.max(30, pop * 5.2) : Math.max(24, pop * 4.0);
    const foodUrgent = Math.max(14, pop * 2.4);

    // 1. Food desire on Granary
    if (v.food < foodNeed) {
      const granary = this.findBuildingByType('granary');
      if (granary) {
        const d = desires[0];
        d.active = true;
        d.kind = 'food';
        d.urgent = v.food < foodUrgent;
        d.x = granary.x;
        d.y = granary.y - granary.renderH - 6;
        d.color = d.urgent ? '#ff7043' : '#ffd54f';
      }
    }

    // 2. Housing desire on built House
    if (pop >= Math.max(4, cap - 1) && cap < (v.maxPop || 20)) {
      const house = this.findBuiltHouse();
      if (house) {
        const d = desires[1];
        d.active = true;
        d.kind = 'housing';
        d.urgent = pop >= cap;
        d.x = house.x;
        d.y = house.y - house.renderH - 6;
        d.color = d.urgent ? '#ff9f59' : '#9ce8ff';
      }
    }

    // 3. Materials desire on unfinished building site
    const site = this.findUnfinishedBuilding();
    if (site && (v.wood < 20 || v.stone < 8)) {
      const d = desires[2];
      d.active = true;
      d.kind = 'materials';
      d.urgent = v.wood < 10;
      d.x = site.x;
      d.y = site.y - site.renderH - 12;
      d.color = '#e6b87a';
    }

    // 4. Faith / Mana desire on Shrine
    const b = gameState.belief;
    if (b.mana < b.maxMana * 0.25) {
      const shrine = this.findBuildingByType('shrine');
      if (shrine) {
        const d = desires[3];
        d.active = true;
        d.kind = 'faith';
        d.urgent = b.mana < b.maxMana * 0.12;
        d.x = shrine.x;
        d.y = shrine.y - shrine.renderH - 6;
        d.color = '#80f5ff';
      }
    }
  }

  _updateKraken(dt) {
    const k = gameState.world.kraken;
    if (!k) return;
    const isStorm = gameState.world.event && gameState.world.event.type === 'storm';
    const target = isStorm ? 1 : 0;
    const rate = isStorm ? 0.55 : 0.45;
    if (k.rise < target) k.rise = Math.min(target, k.rise + dt * rate);
    else if (k.rise > target) k.rise = Math.max(target, k.rise - dt * rate);
  }

  _updateWhisper(dt) {
    const w = gameState.world.whisper;
    if (!w) return;
    if (w.active) {
      w.timer -= dt;
      if (w.timer <= 0) {
        w.active = false;
        w.villagerId = null;
        w.cooldown = 12 + Math.random() * 7;
      }
      return;
    }
    w.cooldown -= dt;
    if (w.cooldown > 0) return;

    const list = gameState.village.villagers;
    if (list.length === 0) {
      w.cooldown = 6;
      return;
    }
    const v = list[Math.floor(Math.random() * list.length)];
    if (!v || v.grabbed || v.z > 0) {
      w.cooldown = 4;
      return;
    }

    const align = gameState.belief.alignment;
    const season = gameState.season ? gameState.season.name : 'spring';
    let pool = WHISPER_NEUTRAL;
    let tone = 'neutral';
    if (align >= 25) {
      pool = WHISPER_GOOD;
      tone = 'good';
    } else if (align <= -25) {
      pool = WHISPER_EVIL;
      tone = 'evil';
    } else if (season === 'winter') {
      pool = WHISPER_WINTER;
      tone = 'neutral';
    }
    w.active = true;
    w.villagerId = v.id;
    w.text = pool[Math.floor(Math.random() * pool.length)];
    w.timer = w.maxTimer;
    w.tone = tone;
  }

  _renderKraken(ctx) {
    const k = gameState.world.kraken;
    if (!k || k.rise <= 0.02) return;
    const img = gameState.assets.images.kraken;
    const sway = Math.sin(gameState.time * 1.9) * 6;
    const sinkOffset = (1 - k.rise) * 76;
    const x = Math.round(k.x + sway);
    const y = Math.round(k.y + sinkOffset);

    ctx.save();
    ctx.globalAlpha = Math.min(0.88, k.rise * 0.92);
    // Subtle ocean foam ring around the surfacing Kraken
    ctx.strokeStyle = 'rgba(210, 248, 255, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, k.y + 34, 54 * k.rise, 16 * k.rise, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (img && img.complete && img.naturalWidth > 0) {
      const rw = 112;
      const rh = 104;
      ctx.drawImage(img, x - rw * 0.5, y - rh + 38, rw, rh);
    } else {
      ctx.fillStyle = '#37474f';
      ctx.fillRect(x - 28, y - 34, 56, 36);
      ctx.fillStyle = '#ff5252';
      ctx.fillRect(x - 10, y - 22, 4, 4);
      ctx.fillRect(x + 6, y - 22, 4, 4);
    }
    ctx.restore();
  }

  _renderDesireFlags(ctx) {
    const desires = gameState.world.desires;
    const bob = Math.sin(gameState.time * 4.2) * 2.5;
    ctx.save();
    for (let i = 0; i < desires.length; i++) {
      const d = desires[i];
      if (!d.active) continue;
      const x = Math.round(d.x);
      const y = Math.round(d.y + bob);
      const pulse = d.urgent && Math.sin(gameState.time * 9) > 0;

      ctx.fillStyle = pulse ? 'rgba(130, 24, 24, 0.9)' : 'rgba(13, 27, 42, 0.8)';
      ctx.fillRect(x - 9, y - 9, 18, 16);
      ctx.strokeStyle = d.color;
      ctx.lineWidth = d.urgent ? 2 : 1.2;
      ctx.strokeRect(x - 9, y - 9, 18, 16);
      // Small downward pointer triangle
      ctx.fillStyle = d.color;
      ctx.fillRect(x - 2, y + 7, 4, 3);

      // Tiny crisp pixel glyph per desire kind
      if (d.kind === 'food') {
        ctx.fillStyle = '#f4c542';
        ctx.fillRect(x - 1, y - 5, 2, 8);
        ctx.fillRect(x - 4, y - 3, 3, 2);
        ctx.fillRect(x + 1, y - 2, 3, 2);
      } else if (d.kind === 'housing') {
        ctx.fillStyle = '#ffab91';
        ctx.fillRect(x - 4, y - 3, 8, 3);
        ctx.fillStyle = '#fff3e0';
        ctx.fillRect(x - 3, y, 6, 4);
      } else if (d.kind === 'materials') {
        ctx.fillStyle = '#a16b3b';
        ctx.fillRect(x - 5, y - 2, 10, 5);
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(x + 2, y - 2, 3, 5);
      } else {
        ctx.fillStyle = '#80f5ff';
        ctx.fillRect(x - 2, y - 5, 4, 8);
        ctx.fillRect(x - 4, y - 3, 8, 3);
      }
    }
    ctx.restore();
  }

  _renderWhisper(ctx) {
    const w = gameState.world.whisper;
    if (!w || !w.active || !w.text) return;

    const list = gameState.village.villagers;
    let target = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === w.villagerId) {
        target = list[i];
        break;
      }
    }
    if (!target || target.grabbed) return;

    const fade = Math.min(1, w.timer * 1.4, (w.maxTimer - w.timer) * 3.0);
    const x = Math.round(target.x);
    const y = Math.round(target.y - target.renderH - 28 - (1 - w.timer / w.maxTimer) * 8);

    ctx.save();
    ctx.globalAlpha = Math.max(0, fade);
    ctx.font = 'bold 10px monospace';
    const textW = Math.min(176, ctx.measureText ? ctx.measureText(w.text).width + 12 : w.text.length * 6 + 12);
    ctx.fillStyle =
      w.tone === 'evil'
        ? 'rgba(56, 18, 28, 0.86)'
        : w.tone === 'good'
          ? 'rgba(20, 42, 48, 0.86)'
          : 'rgba(13, 27, 42, 0.84)';
    ctx.fillRect(Math.round(x - textW * 0.5), y - 9, Math.round(textW), 16);
    ctx.strokeStyle =
      w.tone === 'evil'
        ? 'rgba(255, 110, 110, 0.7)'
        : w.tone === 'good'
          ? 'rgba(255, 232, 130, 0.75)'
          : 'rgba(190, 220, 240, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x - textW * 0.5), y - 9, Math.round(textW), 16);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = w.tone === 'evil' ? '#ffcdd2' : '#fff8e1';
    ctx.fillText(w.text, x, y);
    ctx.restore();
  }

  _renderWorldEventFX(ctx) {
    const ev = gameState.world.event;
    if (ev.lightningAlpha > 0.01) {
      const pts = this._boltPts;
      ctx.save();
      // Soft outer cyan glow
      ctx.strokeStyle = `rgba(128, 245, 255, ${Math.min(0.85, ev.lightningAlpha * 3.5).toFixed(2)})`;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();

      // Sharp bright core bolt
      ctx.strokeStyle = `rgba(255, 255, 255, ${Math.min(1, ev.lightningAlpha * 4.8).toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = '#e0f7fa';
      ctx.globalAlpha = Math.min(0.14, ev.lightningAlpha * 0.65);
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      ctx.restore();
    }
  }

  _renderIslandMap(ctx) {
    const mapImg = gameState.assets.images.island_map;
    if (!mapImg || !mapImg.complete || mapImg.naturalWidth <= 0) {
      if (this.terrainCanvas) {
        ctx.drawImage(this.terrainCanvas, 0, 0);
      }
      return false;
    }

    // Dynamic ocean edge RGB matched to island_map.webp corners (Day / Alignment shift)
    const align = gameState.belief.alignment || 0;
    const evilRatio = align < -15 ? Math.min(1, (-align - 15) / 85) : 0;
    const nightF = this._getNightFactor();

    let r = 25;
    let g = 86;
    let b = 136;
    if (nightF > 0.01) {
      const nt = nightF * 0.45;
      r = Math.round(r + (10 - r) * nt);
      g = Math.round(g + (34 - g) * nt);
      b = Math.round(b + (64 - b) * nt);
    }
    if (evilRatio > 0.01) {
      const et = evilRatio * 0.35;
      r = Math.round(r + (22 - r) * et);
      g = Math.round(g + (26 - g) * et);
      b = Math.round(b + (48 - b) * et);
    }
    const edgeSolid = `rgb(${r},${g},${b})`;
    const edgeZero = `rgba(${r},${g},${b},0)`;

    // 1. Seamless infinite ocean background for wide zooms / ultra-wide & tall portrait screens
    ctx.fillStyle = edgeSolid;
    ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);

    // 2. Cover-scaled pixel-art island_map.webp centered in WORLD_WIDTH x WORLD_HEIGHT
    const scale = Math.max(WORLD_WIDTH / mapImg.naturalWidth, WORLD_HEIGHT / mapImg.naturalHeight);
    const drawW = Math.round(mapImg.naturalWidth * scale);
    const drawH = Math.round(mapImg.naturalHeight * scale);
    const drawX = Math.round((WORLD_WIDTH - drawW) * 0.5);
    const drawY = Math.round((WORLD_HEIGHT - drawH) * 0.5);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapImg, drawX, drawY, drawW, drawH);

    // 3. Soft edge feather gradients so map edges vanish completely into the infinite ocean
    const fx = Math.round(drawW * 0.075);
    const fy = Math.round(drawH * 0.085);

    const gLeft = ctx.createLinearGradient(drawX, 0, drawX + fx, 0);
    gLeft.addColorStop(0, edgeSolid);
    gLeft.addColorStop(1, edgeZero);
    ctx.fillStyle = gLeft;
    ctx.fillRect(drawX - 2, drawY - 2, fx + 4, drawH + 4);

    const gRight = ctx.createLinearGradient(drawX + drawW, 0, drawX + drawW - fx, 0);
    gRight.addColorStop(0, edgeSolid);
    gRight.addColorStop(1, edgeZero);
    ctx.fillStyle = gRight;
    ctx.fillRect(drawX + drawW - fx - 2, drawY - 2, fx + 4, drawH + 4);

    const gTop = ctx.createLinearGradient(0, drawY, 0, drawY + fy);
    gTop.addColorStop(0, edgeSolid);
    gTop.addColorStop(1, edgeZero);
    ctx.fillStyle = gTop;
    ctx.fillRect(drawX - 2, drawY - 2, drawW + 4, fy + 4);

    const gBottom = ctx.createLinearGradient(0, drawY + drawH, 0, drawY + drawH - fy);
    gBottom.addColorStop(0, edgeSolid);
    gBottom.addColorStop(1, edgeZero);
    ctx.fillStyle = gBottom;
    ctx.fillRect(drawX - 2, drawY + drawH - fy - 2, drawW + 4, fy + 4);
    ctx.restore();

    return true;
  }

  render(ctx) {
    // 1. Hand-painted pixel-art island_map.webp blended into infinite ocean (fallback: terrainCanvas)
    this._usingIslandMap = this._renderIslandMap(ctx);

    // 2. Animated ocean wave glints + western lake/stream/waterfall shimmer
    this._renderWaves(ctx);
    this._renderIslandWaterLife(ctx);

    // 2a. Atmospheric Kraken cameo offshore during Storm events
    this._renderKraken(ctx);

    // 2a2. Seasonal ground surface shifts (Winter snow drifts / Summer drought dry glaze)
    this._renderSeasonGround(ctx);

    // 2b. Soft drifting 3-lobe cloud shadows over the island
    this._renderClouds(ctx);

    // 2c. Village farm plots (swaying golden wheat blended into terraced soil!)
    this._renderFarms(ctx);

    // 3. Influence Ring on ground around the Shrine
    this._renderInfluenceRing(ctx);

    // 3b. Active Miracle ground zones (Rain hydration / Fire scorch / Campfire / Heal)
    if (this._miracleRenderer) {
      this._miracleRenderer.renderZones(ctx);
    }

    // 3c. Soft Call Wolf golden ripple ring
    this._renderCallRing(ctx);

    // 4. Water splash rings
    this._renderRings(ctx);

    // 5. Unified Y-sorted draw pass (buildings + resources + villagers + creature, zero allocation)
    const list = this._renderList;
    list.length = 0;

    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) list.push(buildings[i]);

    if (this._sanctuaryWell) list.push(this._sanctuaryWell);

    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) list.push(resources[i]);

    const villagers = gameState.village.villagers;
    for (let i = 0; i < villagers.length; i++) list.push(villagers[i]);

    if (gameState.creature) list.push(gameState.creature);

    list.sort(compareRenderOrder);

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item.entityType === 'building') {
        this._renderBuilding(ctx, item);
      } else if (item.entityType === 'sanctuary_well') {
        this._renderSanctuaryWell(ctx, item);
      } else if (item.entityType === 'villager') {
        if (this._villagerRenderer) {
          this._villagerRenderer.renderVillager(ctx, item);
        }
      } else if (item.entityType === 'creature') {
        if (this._creatureRenderer) {
          this._creatureRenderer.renderCreature(ctx, item);
        }
      } else {
        this._renderResource(ctx, item);
      }
    }

    // 5b. Building-anchored Desire Flags, Village Whispers & Floating Prayer Scroll
    this._renderDesireFlags(ctx);
    this._renderWhisper(ctx);
    this._renderPrayerScroll(ctx);

    // 6. Dust, belief sparks, hearts, stun stars, raindrops, flames & living ambient life
    this._renderParticles(ctx);
    this._renderAmbientLife(ctx);

    // 6a. Pooled floating feedback texts (+Gỗ, +Lương, Thợ xây!, Mưa!, ...)
    this._renderFloatingTexts(ctx);

    // 6b. High-altitude gliding coastal seabirds
    this._renderSeabirds(ctx);

    // 7. Lightweight seasonal tint + Alignment shift + Day/Night cycle + fireflies + weather pool
    this._renderSeasonAtmosphere(ctx);

    // 8. World Event lightning bolt flash
    this._renderWorldEventFX(ctx);
  }

  _renderFarms(ctx) {
    const farms = gameState.world.farms;
    if (!farms || farms.length === 0) return;

    const isWinter = gameState.season && gameState.season.name === 'winter';
    const hasMap = Boolean(this._usingIslandMap);
    const t = gameState.time;

    ctx.save();
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      const left = Math.round(f.x - f.w * 0.5);
      const top = Math.round(f.y - f.h * 0.5);

      if (hasMap) {
        // Blend cleanly onto island_map.webp's pre-drawn terraced farmland soil
        if (f.wateredTimer > 0) {
          ctx.fillStyle = 'rgba(28, 18, 10, 0.34)';
          ctx.fillRect(left + 2, top + 2, f.w - 4, f.h - 4);
        } else if (isWinter) {
          ctx.fillStyle = 'rgba(232, 245, 255, 0.28)';
          ctx.fillRect(left + 2, top + 2, f.w - 4, f.h - 4);
        }
      } else {
        // Fallback bed & fence when island_map.webp is unavailable
        ctx.fillStyle = 'rgba(12, 28, 18, 0.25)';
        ctx.fillRect(left - 2, top + f.h + 1, f.w + 6, 4);
        ctx.fillStyle = f.wateredTimer > 0 ? '#3c2413' : '#56361c';
        ctx.fillRect(left - 1, top - 1, f.w + 2, f.h + 2);
        ctx.fillStyle = f.wateredTimer > 0 ? '#4e321c' : '#734b28';
        ctx.fillRect(left, top, f.w, f.h);
      }

      // Dynamic wind-wave crop rows sized to fit terraced farmland beds cleanly
      const rows = Math.max(2, Math.round(f.h / 18));
      const cols = Math.max(6, Math.round((f.w - 14) / 14));
      const rowStep = (f.h - 10) / rows;
      const colStep = (f.w - 16) / cols;

      for (let row = 0; row < rows; row++) {
        const ry = Math.round(top + 10 + row * rowStep);

        if (!hasMap) {
          ctx.fillStyle = f.wateredTimer > 0 ? '#5c3c22' : '#855832';
          ctx.fillRect(left + 3, ry - 1, f.w - 6, 2);
          ctx.fillStyle = f.wateredTimer > 0 ? '#341f10' : '#4e3018';
          ctx.fillRect(left + 3, ry + 1, f.w - 6, 3);
        }

        if (f.growth >= 0.12) {
          const isRipe = f.growth >= 1;
          const isSprout = f.growth < 0.6;
          const stalkH = isRipe ? 10 : isSprout ? 4 : 7;

          for (let col = 0; col < cols; col++) {
            const baseX = Math.round(left + 8 + col * colStep);
            const stagger = (col + row) % 2;
            const wave = Math.sin(t * 3.1 + baseX * 0.035 + row * 0.7);
            const dx = isRipe ? Math.round(wave * 1.8) : Math.round(wave * 0.7);
            const cx = baseX + dx;

            // Ground stalk contact shadow
            ctx.fillStyle = 'rgba(20, 12, 6, 0.25)';
            ctx.fillRect(baseX, ry + 1, 5, 2);

            // Base stalk / lower leaf
            ctx.fillStyle = isWinter
              ? '#90a4ae'
              : isRipe
                ? '#c48f1e'
                : isSprout
                  ? '#4ea128'
                  : '#348224';
            ctx.fillRect(baseX, ry - stalkH + 2 + stagger, 4, stalkH);

            // Upper stalk leaning in the breeze + drooping golden wheat ear
            ctx.fillStyle = isWinter
              ? '#eceff1'
              : isRipe
                ? '#f4c542'
                : isSprout
                  ? '#8bd852'
                  : '#66bb40';
            ctx.fillRect(cx, ry - stalkH + stagger, 4, Math.max(3, stalkH - 2));

            if (isRipe && !isWinter) {
              ctx.fillStyle = '#fff3a1';
              ctx.fillRect(cx + 1, ry - stalkH - 1 + stagger, 3, 2);
            }
          }
        }
      }

      if (!hasMap) {
        // Fallback wooden post-and-rail fence
        ctx.fillStyle = '#795030';
        ctx.fillRect(left - 3, top - 3, f.w + 6, 2);
        ctx.fillRect(left - 3, top + f.h + 1, f.w + 6, 2);
        ctx.fillRect(left - 3, top - 2, 2, f.h + 4);
        ctx.fillRect(left + f.w + 1, top - 2, 2, f.h + 4);
      }

      // Cute pixel Scarecrow guarding farm_1 and farm_2 corners
      if (i === 0 || i === 1) {
        const scX = left + (i === 0 ? 10 : f.w - 10);
        const scY = top + 2;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
        ctx.fillRect(scX - 5, scY, 10, 3);
        ctx.fillStyle = '#4e342e';
        ctx.fillRect(scX - 1, scY - 14, 2, 15);
        ctx.fillRect(scX - 7, scY - 10, 14, 2);
        ctx.fillStyle = '#e65100';
        ctx.fillRect(scX - 4, scY - 11, 8, 7);
        ctx.fillStyle = '#ff9800';
        ctx.fillRect(scX - 3, scY - 10, 4, 4);
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(scX - 3, scY - 16, 6, 5);
        ctx.fillStyle = '#5d4037';
        ctx.fillRect(scX - 6, scY - 17, 12, 2);
        ctx.fillStyle = '#8d6e4c';
        ctx.fillRect(scX - 4, scY - 21, 8, 4);
        ctx.fillStyle = '#d84315';
        ctx.fillRect(scX - 4, scY - 18, 8, 1);
      }

      // Subtle glowing harvest/watered status frame
      if (f.growth >= 1 && !isWinter) {
        ctx.strokeStyle = 'rgba(255, 232, 115, 0.72)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(left, top, f.w, f.h);
      } else if (f.wateredTimer > 0) {
        ctx.strokeStyle = 'rgba(128, 222, 255, 0.58)';
        ctx.lineWidth = 1;
        ctx.strokeRect(left, top, f.w, f.h);
      }
    }
    ctx.restore();
  }

  _renderSeasonGround(ctx) {
    const s = gameState.season;
    if (!s) return;
    const { cx, cy, rx, ry } = gameState.world.island;

    if (s.name === 'winter') {
      ctx.save();
      // Soft frosty ground blanket over the grass ellipse
      ctx.fillStyle = 'rgba(232, 245, 255, 0.24)';
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 0.84, ry * 0.84, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crisp pixel snow drifts scattered around the island
      const drifts = this._snowDrifts;
      ctx.fillStyle = 'rgba(245, 252, 255, 0.52)';
      for (let i = 0; i < drifts.length; i++) {
        const d = drifts[i];
        ctx.beginPath();
        ctx.ellipse(d.x, d.y, d.rx, d.ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (s.name === 'summer' && s.moisture < 0.38) {
      // Parched golden dry-grass glaze during Summer drought (clears visibly when Rain hits)
      const dryAlpha = Math.min(0.2, (0.38 - s.moisture) * 0.65);
      ctx.save();
      ctx.fillStyle = `rgba(218, 178, 72, ${dryAlpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 0.84, ry * 0.84, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderSeabirds(ctx) {
    const birds = this._birds;
    ctx.save();
    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      const bx = Math.round(b.x);
      const by = Math.round(b.y);
      const wingUp = Math.sin(b.phase) > 0 ? -3 : 2;
      // Soft drop shadow on water/island below
      ctx.fillStyle = 'rgba(10, 28, 44, 0.35)';
      ctx.fillRect(bx - 1, by + 10, 4, 2);
      // Crisp pixel gull silhouette with dark wingtips
      ctx.fillStyle = '#f8fdff';
      ctx.fillRect(bx - 1, by, 4, 2);
      ctx.fillRect(bx - 5, by + wingUp, 4, 2);
      ctx.fillRect(bx + 3, by + wingUp, 4, 2);
      ctx.fillStyle = '#90a4ae';
      ctx.fillRect(bx - 6, by + wingUp + (wingUp < 0 ? 1 : -1), 2, 2);
      ctx.fillRect(bx + 6, by + wingUp + (wingUp < 0 ? 1 : -1), 2, 2);
    }
    ctx.restore();
  }

  _renderClouds(ctx) {
    ctx.save();
    ctx.fillStyle = 'rgba(10, 28, 40, 0.11)';
    const clouds = this._clouds;
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      // 3-lobe fluffy cloud shadow cluster
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, c.rx * 0.72, c.ry * 0.82, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(c.x - c.rx * 0.42, c.y + c.ry * 0.16, c.rx * 0.46, c.ry * 0.58, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(c.x + c.rx * 0.44, c.y + c.ry * 0.12, c.rx * 0.48, c.ry * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderPrayerScroll(ctx) {
    const wish = gameState.world.wish;
    if (!wish || !wish.active) return;

    const bob = Math.round(Math.sin(gameState.time * 3.4) * 3.5);
    const sx = Math.round(wish.x);
    const sy = Math.round(wish.y + bob);
    const pulse = 0.65 + 0.35 * Math.sin(gameState.time * 5.2);

    ctx.save();
    // Soft golden divine aura behind floating parchment scroll
    ctx.fillStyle = `rgba(255, 224, 130, ${(0.22 * pulse).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, 16, 0, Math.PI * 2);
    ctx.fill();

    // Crisp pixel parchment scroll icon with wooden rollers
    ctx.fillStyle = '#5d4037';
    ctx.fillRect(sx - 9, sy - 8, 18, 3);
    ctx.fillRect(sx - 9, sy + 5, 18, 3);
    ctx.fillStyle = '#fff3c4';
    ctx.fillRect(sx - 7, sy - 5, 14, 10);
    ctx.fillStyle = '#d4a259';
    ctx.fillRect(sx - 5, sy - 2, 10, 2);
    ctx.fillRect(sx - 5, sy + 1, 7, 2);

    // Compact readable wish tag directly above scroll (no UI clutter, world-anchored)
    const label = `${wish.title} • ${wish.hint}`;
    ctx.font = 'bold 10px monospace';
    const textW = Math.max(94, label.length * 6.3 + 12);
    const bx = Math.round(sx - textW * 0.5);
    const by = sy - 30;
    ctx.fillStyle = 'rgba(13, 27, 42, 0.86)';
    ctx.fillRect(bx, by, textW, 17);
    ctx.strokeStyle = wish.accent || '#ffe082';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bx + 0.5, by + 0.5, textW - 1, 16);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff8e1';
    ctx.fillText(label, sx, by + 9);
    ctx.restore();
  }

  _renderAmbientLife(ctx) {
    const t = gameState.time;
    const dl = computeDayLighting(t, this._dayLight);

    ctx.save();
    // 1. Sacred Offering Sky Beam when player sacrifices a resource at Shrine/Altar
    const beam = this._offeringBeam;
    if (beam.active) {
      const fade = Math.max(0, beam.timer / beam.maxTimer);
      const bx = Math.round(beam.x);
      const by = Math.round(beam.y);
      ctx.globalAlpha = fade * 0.48;
      ctx.fillStyle = beam.color;
      ctx.fillRect(bx - 14, by - 220, 28, 224);
      ctx.globalAlpha = fade * 0.82;
      ctx.fillStyle = '#fffde7';
      ctx.fillRect(bx - 5, by - 220, 10, 224);
    }

    // 2. Rising chimney smoke puffs
    for (let i = 0; i < this._smokePuffs.length; i++) {
      const p = this._smokePuffs[i];
      if (!p.active) continue;
      const ratio = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = ratio * 0.65;
      ctx.fillStyle = p.color;
      const s = Math.round(p.size);
      ctx.fillRect(Math.round(p.x - s * 0.5), Math.round(p.y - s * 0.5), s, s);
    }

    // 3. Daytime butterflies in Spring/Summer when not stormy and not night
    const sName = gameState.season ? gameState.season.name : 'spring';
    const ev = gameState.world.event;
    const isStorm = ev && ev.type === 'storm' && ev.phase !== 'calm';
    if ((sName === 'spring' || sName === 'summer') && !isStorm && dl.nightAlpha < 0.05) {
      ctx.globalAlpha = 0.92;
      for (let i = 0; i < this._butterflies.length; i++) {
        const bf = this._butterflies[i];
        const wing = Math.sin(t * 18 + bf.phase) > 0 ? 3 : 1;
        const bx = Math.round(bf.x);
        const by = Math.round(bf.y);
        ctx.fillStyle = bf.color;
        ctx.fillRect(bx - wing - 1, by - 1, wing, 2);
        ctx.fillRect(bx + 1, by - 1, wing, 2);
        ctx.fillStyle = '#263238';
        ctx.fillRect(bx, by - 1, 1, 2);
      }
    }

    // 4. Occasional offshore jumping fish arc + ripple rings
    const fr = this._fishRipple;
    if (fr.active) {
      const prog = Math.min(1, fr.timer / fr.maxTimer);
      ctx.globalAlpha = (1 - prog) * 0.72;
      ctx.strokeStyle = '#b2ebf2';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(fr.x, fr.y, 6 + prog * 22, 3 + prog * 10, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (prog < 0.45) {
        const arc = Math.sin((prog / 0.45) * Math.PI);
        const fx = Math.round(fr.x - 10 + prog * 44);
        const fy = Math.round(fr.y - arc * 16);
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = '#e0f7fa';
        ctx.fillRect(fx - 3, fy - 1, 6, 3);
        ctx.fillStyle = '#4dd0e1';
        ctx.fillRect(fx - 5, fy - 2, 2, 4);
      }
    }
    ctx.restore();
  }

  _renderSeasonAtmosphere(ctx) {
    const s = gameState.season;
    const cfg = SEASON_CONFIG[s.name] || SEASON_CONFIG.spring;
    const t = gameState.time;

    // 1 subtle full-world seasonal tint (covers infinite ocean so wide/portrait zooms never show a seam)
    if (cfg.overlayColor) {
      ctx.fillStyle = cfg.overlayColor;
      ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
    }

    // Subtle Alignment World Shift + Shrine wildflowers (Good) / rising embers (Evil)
    const align = gameState.belief.alignment;
    if (align > 40) {
      ctx.fillStyle = 'rgba(255, 240, 150, 0.06)';
      ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
      const shrine = this.findBuildingByType('shrine');
      if (shrine && s.name !== 'winter') {
        ctx.save();
        for (let i = 0; i < 6; i++) {
          const ang = i * 1.05 + 0.4;
          const fx = Math.round(shrine.x + Math.cos(ang) * 56);
          const fy = Math.round(shrine.y + 8 + Math.sin(ang) * 26);
          ctx.fillStyle = i % 2 === 0 ? '#fff59d' : '#f8bbd0';
          ctx.fillRect(fx, fy, 3, 3);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(fx + 1, fy + 1, 1, 1);
        }
        ctx.restore();
      }
    } else if (align < -40) {
      ctx.fillStyle = 'rgba(95, 22, 42, 0.09)';
      ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
      const shrine = this.findBuildingByType('shrine');
      if (shrine) {
        ctx.save();
        for (let i = 0; i < 5; i++) {
          const phase = (t * 0.55 + i * 0.21) % 1;
          const ex = Math.round(shrine.x + Math.sin(t * 2 + i * 2) * 44);
          const ey = Math.round(shrine.y - 12 - phase * 58);
          ctx.globalAlpha = (1 - phase) * 0.85;
          ctx.fillStyle = i % 2 === 0 ? '#ff5252' : '#ffab40';
          ctx.fillRect(ex, ey, 3, 3);
        }
        ctx.restore();
      }
    }

    // 4-Phase Atmospheric Day / Dawn / Golden Hour Dusk / Starlit Night
    const dl = computeDayLighting(t, this._dayLight);

    // Active Storm darkening wash OR gentle Summer diagonal sunbeams
    const ev = gameState.world.event;
    const isStorm = ev && ev.type === 'storm' && ev.phase !== 'calm';
    if (isStorm) {
      ctx.fillStyle = 'rgba(14, 34, 58, 0.14)';
      ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
    } else if (s.name === 'summer' && dl.nightAlpha < 0.04) {
      const rayShift = Math.sin(t * 0.25) * 45;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 246, 185, 0.045)';
      for (let i = 0; i < 3; i++) {
        const rx = 280 + i * 440 + rayShift;
        ctx.beginPath();
        ctx.moveTo(rx, -60);
        ctx.lineTo(rx + 120, -60);
        ctx.lineTo(rx - 140, WORLD_HEIGHT + 60);
        ctx.lineTo(rx - 260, WORLD_HEIGHT + 60);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Dawn (rose-peach) & Golden Hour Dusk (warm amber) atmospheric tint (warmColor already includes alpha)
    if (dl.warmAlpha > 0.005 && dl.warmColor) {
      ctx.save();
      ctx.fillStyle = dl.warmColor;
      ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
      ctx.restore();
    }

    // Starlit Night wash + ocean starlight reflections + double-layer warm lantern halos + fireflies
    if (dl.nightAlpha > 0.005 || dl.lanternAlpha > 0.02) {
      if (dl.nightAlpha > 0.005) {
        ctx.save();
        ctx.globalAlpha = dl.nightAlpha;
        ctx.fillStyle = '#0d1b38';
        ctx.fillRect(-2400, -2400, WORLD_WIDTH + 4800, WORLD_HEIGHT + 4800);
        ctx.restore();
      }

      // Twinkling pixel starlight reflected on the surrounding ocean
      if (dl.starAlpha > 0.04) {
        ctx.save();
        for (let i = 0; i < this._seaStars.length; i++) {
          const st = this._seaStars[i];
          const twinkle = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * 2.8 + st.phase));
          ctx.globalAlpha = dl.starAlpha * twinkle;
          ctx.fillStyle = i % 4 === 0 ? '#ffe082' : '#e0f7fa';
          ctx.fillRect(st.x, st.y, st.size, st.size);
        }
        ctx.restore();
      }

      // Double-layer warm flickering lantern/window halos on built village buildings
      if (dl.lanternAlpha > 0.02) {
        const buildings = gameState.world.buildings;
        const isEvilGlow = gameState.belief.alignment <= -45;
        ctx.save();
        for (let i = 0; i < buildings.length; i++) {
          const b = buildings[i];
          if (!b.built) continue;
          const flicker = 0.88 + 0.12 * Math.sin(t * 7.5 + i * 1.9);
          if (b.type === 'shrine' || b.type === 'wonder' || b.type === 'altar') {
            const cy = b.y - b.renderH * 0.55;
            ctx.globalAlpha = dl.lanternAlpha * 0.65 * flicker;
            ctx.fillStyle = isEvilGlow ? '#ff5277' : '#80f5ff';
            ctx.beginPath();
            ctx.arc(b.x, cy, 34, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = dl.lanternAlpha * 1.05 * flicker;
            ctx.fillStyle = isEvilGlow ? '#ffab91' : '#e0f7fa';
            ctx.beginPath();
            ctx.arc(b.x, cy, 13, 0, Math.PI * 2);
            ctx.fill();
          } else if (
            b.type === 'house' ||
            b.type === 'market' ||
            b.type === 'school' ||
            b.type === 'granary'
          ) {
            const cy = b.y - 18;
            ctx.globalAlpha = dl.lanternAlpha * 0.62 * flicker;
            ctx.fillStyle = isEvilGlow ? '#ff7043' : '#ffb74d';
            ctx.beginPath();
            ctx.arc(b.x, cy, 26, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = dl.lanternAlpha * 1.0 * flicker;
            ctx.fillStyle = isEvilGlow ? '#ffcc80' : '#fff59d';
            ctx.beginPath();
            ctx.arc(b.x, cy, 9, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // Flickering nighttime fireflies around forest and village edges
      if (dl.nightAlpha > 0.06) {
        const fireflies = this._fireflies;
        const baseA = Math.min(0.92, (dl.nightAlpha - 0.05) * 6.5);
        ctx.save();
        for (let i = 0; i < fireflies.length; i++) {
          const f = fireflies[i];
          const blink = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 3.8 + f.phase * 2));
          ctx.globalAlpha = baseA * blink;
          const fx = Math.round(f.x);
          const fy = Math.round(f.y);
          ctx.fillStyle = '#c6ff00';
          ctx.fillRect(fx - 2, fy - 2, 5, 5);
          ctx.fillStyle = '#faffd1';
          ctx.fillRect(fx, fy, 2, 2);
        }
        ctx.restore();
      }
    }

    // Reusable 45-particle pool for Spring blossoms / Autumn leaves / Winter snow
    if (cfg.particleColor) {
      ctx.fillStyle = cfg.particleColor;
      const pool = s.weatherParticles;
      for (let i = 0; i < SEASON_PARTICLE_POOL_SIZE; i++) {
        const p = pool[i];
        ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
      }
    }
  }

  _renderInfluenceRing(ctx) {
    const shrine = this.findBuildingByType('shrine');
    const cx = shrine ? shrine.x : gameState.world.island.cx;
    const cy = shrine ? shrine.y : gameState.world.island.cy;
    const belief = gameState.belief;
    const rx = belief.influenceRadius;
    const ry = rx * INFLUENCE_ASPECT_Y;

    const pulseAlpha = 0.28 + Math.sin(gameState.time * 2.4) * 0.08 + belief.pulse * 0.3;
    const flash = gameState.world.influenceFlashTimer || 0;
    const colors =
      flash > 0.01
        ? {
            outer: `rgba(239, 83, 80, ${Math.min(0.65, 0.25 + flash * 0.6).toFixed(2)})`,
            inner: `rgba(255, 138, 128, ${Math.min(0.95, 0.5 + flash * 0.7).toFixed(2)})`,
          }
        : getInfluenceRingColors(belief.alignment, pulseAlpha);

    ctx.save();
    // Soft translucent divine aura inside ring edge
    ctx.strokeStyle = colors.outer;
    ctx.lineWidth = 6 + belief.pulse * 3 + (flash > 0 ? 2 : 0);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp inner dashed boundary
    ctx.strokeStyle = colors.inner;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = -gameState.time * 14;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _renderFloatingTexts(ctx) {
    const pool = gameState.world.floatingTexts;
    if (!pool) return;
    ctx.save();
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < pool.length; i++) {
      const ft = pool[i];
      if (!ft.active) continue;
      const alpha = Math.min(1, ft.life / 0.4);
      ctx.globalAlpha = Math.max(0, alpha);
      const tx = Math.round(ft.x);
      const ty = Math.round(ft.y);
      ctx.fillStyle = 'rgba(7, 16, 25, 0.85)';
      ctx.fillText(ft.text, tx + 1, ty + 1);
      ctx.fillText(ft.text, tx - 1, ty);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, tx, ty);
    }
    ctx.restore();
  }

  _renderWaves(ctx) {
    const t = gameState.time;
    for (let i = 0; i < this.waveSeeds.length; i++) {
      const w = this.waveSeeds[i];
      const offset = Math.round(Math.sin(t * 1.4 + w.phase) * 6);
      const alpha = 0.2 + 0.25 * (0.5 + 0.5 * Math.sin(t * 1.9 + w.phase));
      ctx.fillStyle = `rgba(182, 238, 245, ${alpha.toFixed(2)})`;
      ctx.fillRect(Math.round(w.x + offset), Math.round(w.y), w.len, 3);
    }

    // Staggered shoreline foam along the outer beach ellipse
    const { cx, cy, rx, ry } = gameState.world.island;
    const foam = this._foamSeeds;
    ctx.fillStyle = 'rgba(232, 250, 255, 0.34)';
    for (let i = 0; i < foam.length; i++) {
      const f = foam[i];
      const pulse = Math.sin(t * 1.8 + f.phase) * 5;
      const fx = cx + Math.cos(f.angle) * (rx + 18 + pulse);
      const fy = cy + Math.sin(f.angle) * (ry + 12 + pulse * 0.65);
      ctx.fillRect(Math.round(fx - f.len * 0.5), Math.round(fy), f.len, 2);
    }

    // Gentle animated water ripples under the boat landmark
    const boat = this.findBuildingByType('boat');
    if (boat) {
      const ripple = Math.round(Math.sin(t * 3.1) * 3);
      ctx.fillStyle = 'rgba(220, 248, 255, 0.48)';
      ctx.fillRect(Math.round(boat.x - 28 - ripple), Math.round(boat.y + 4), 14, 2);
      ctx.fillRect(Math.round(boat.x + 14 + ripple), Math.round(boat.y + 4), 14, 2);
      ctx.fillRect(Math.round(boat.x - 16), Math.round(boat.y + 8 + (ripple > 0 ? 1 : 0)), 32, 2);
    }
  }

  _renderIslandWaterLife(ctx) {
    if (!this._usingIslandMap) return;
    const t = gameState.time;
    const isWinter = gameState.season && gameState.season.name === 'winter';

    ctx.save();
    // 1. Sunlit pixel glints shimmering across the western freshwater lake
    ctx.fillStyle = isWinter ? 'rgba(240, 250, 255, 0.48)' : 'rgba(218, 252, 255, 0.52)';
    for (let i = 0; i < 6; i++) {
      const phase = t * 2.2 + i * 1.15;
      const blink = Math.sin(phase);
      if (blink <= 0.05) continue;
      const lx = Math.round(330 + (i % 3) * 38 + Math.sin(t * 0.9 + i) * 6);
      const ly = Math.round(335 + Math.floor(i / 3) * 46 + (i % 2) * 14);
      const w = blink > 0.65 ? 10 : 6;
      ctx.fillRect(lx, ly, w, 2);
    }

    // 2. Flowing current streaks drifting down the winding western stream
    if (!isWinter) {
      ctx.fillStyle = 'rgba(224, 252, 255, 0.58)';
      for (let i = 0; i < 4; i++) {
        const p = (t * 0.38 + i * 0.25) % 1;
        // Upper stream curve (lake outlet -> bridge -> cliff)
        let sx = 0;
        let sy = 0;
        if (p < 0.45) {
          const u = p / 0.45;
          sx = 342 + u * 124;
          sy = 466 + u * 96;
        } else {
          const u = (p - 0.45) / 0.55;
          sx = 466 - u * 96;
          sy = 562 + u * 158;
        }
        ctx.fillRect(Math.round(sx), Math.round(sy), 7, 2);
      }
    }

    // 3. Cascading waterfall foam streaks + lively mist puffs at the cliff base
    const wfX = 368;
    const wfTop = 734;
    for (let i = 0; i < 4; i++) {
      const p = (t * 1.55 + i * 0.25) % 1;
      const fx = wfX - 6 + (i % 3) * 6;
      const fy = Math.round(wfTop + p * 64);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.78)' : 'rgba(186, 244, 255, 0.65)';
      ctx.fillRect(fx, fy, 3, 10);
    }
    const sprayPulse = Math.sin(t * 6.2);
    ctx.fillStyle = 'rgba(236, 252, 255, 0.68)';
    ctx.fillRect(wfX - 14 + Math.round(sprayPulse * 3), 800, 12, 4);
    ctx.fillRect(wfX + 2 - Math.round(sprayPulse * 3), 802, 12, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(wfX - 8, 795 - Math.round(Math.abs(sprayPulse) * 3), 16, 3);
    ctx.restore();
  }

  _renderRings(ctx) {
    const pool = gameState.world.effects;
    for (let i = 0; i < pool.length; i++) {
      const fx = pool[i];
      if (!fx.active || fx.type !== 'ring') continue;
      const alpha = Math.max(0, fx.life / fx.maxLife);
      ctx.save();
      ctx.strokeStyle = `rgba(190, 248, 248, ${(alpha * 0.85).toFixed(2)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(fx.x, fx.y, fx.radius, fx.radius * 0.55, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  _renderParticles(ctx) {
    const pool = gameState.world.effects;
    for (let i = 0; i < pool.length; i++) {
      const fx = pool[i];
      if (!fx.active || fx.type === 'ring') continue;
      const alpha = Math.max(0, fx.life / fx.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fx.color;
      const px = Math.round(fx.x);
      const py = Math.round(fx.y);
      if (fx.type === 'raindrop') {
        ctx.fillRect(px, py, 2, 9);
      } else if (fx.type === 'flame') {
        ctx.fillRect(px - 2, py - 2, fx.size, fx.size);
        ctx.fillStyle = '#fff59d';
        ctx.fillRect(px - 1, py - 1, 2, 2);
      } else if (fx.type === 'spark') {
        ctx.fillRect(px - 1, py - 4, 2, 8);
        ctx.fillRect(px - 4, py - 1, 8, 2);
      } else if (fx.type === 'heart') {
        ctx.fillRect(px - 4, py - 3, 3, 3);
        ctx.fillRect(px + 1, py - 3, 3, 3);
        ctx.fillRect(px - 5, py - 1, 10, 3);
        ctx.fillRect(px - 3, py + 2, 6, 2);
        ctx.fillRect(px - 1, py + 4, 2, 2);
      } else if (fx.type === 'star') {
        ctx.fillRect(px - 1, py - 5, 2, 10);
        ctx.fillRect(px - 5, py - 1, 10, 2);
        ctx.fillRect(px - 3, py - 3, 6, 6);
      } else {
        ctx.fillRect(px, py, fx.size, fx.size);
      }
      ctx.restore();
    }
  }

  _renderSanctuaryWell(ctx, well) {
    const align = gameState.belief.alignment || 0;
    const isEvil = align <= -25;
    const key = isEvil ? 'sanctuary_well_evil' : 'sanctuary_well';
    const img = gameState.assets.images[key] || gameState.assets.images.sanctuary_well;
    if (!img || !img.complete || img.naturalWidth === 0) return;

    const sunDx = this.getSunShadowOffsetX();
    const wx = Math.round(well.x);
    const wy = Math.round(well.y);
    const rw = Math.round(well.renderW);
    const rh = Math.round(well.renderH);

    ctx.save();
    ctx.fillStyle = 'rgba(12, 28, 18, 0.28)';
    ctx.beginPath();
    ctx.ellipse(wx + sunDx * 0.7, wy + 2, well.radius * 1.05, well.radius * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle sacred water shimmer aura around the well basin
    const pulse = 0.5 + 0.5 * Math.sin(gameState.time * 2.8);
    ctx.fillStyle = isEvil
      ? `rgba(220, 48, 86, ${(0.08 + pulse * 0.08).toFixed(2)})`
      : align >= 25
        ? `rgba(255, 232, 130, ${(0.09 + pulse * 0.08).toFixed(2)})`
        : `rgba(128, 245, 255, ${(0.08 + pulse * 0.07).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(wx, wy - rh * 0.34, 18 + pulse * 3, 10 + pulse * 2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, Math.round(wx - rw * 0.5), Math.round(wy - rh + 4), rw, rh);

    // Subtle twinkling pixel sparkle rising from the well
    const mote = (gameState.time * 0.65) % 1;
    const mx = Math.round(wx + Math.sin(gameState.time * 3.1) * 7);
    const my = Math.round(wy - 22 - mote * 18);
    ctx.fillStyle = isEvil ? 'rgba(255, 110, 128, 0.75)' : 'rgba(180, 252, 255, 0.8)';
    ctx.fillRect(mx, my, 2, 2);
    ctx.restore();
  }

  _renderBuilding(ctx, b) {
    const sunDx = this.getSunShadowOffsetX();
    // Ground shadow shifted subtly by sun angle
    ctx.save();
    ctx.fillStyle = 'rgba(12, 28, 18, 0.3)';
    ctx.beginPath();
    ctx.ellipse(b.x + sunDx, b.y + 4, b.radius * 1.05 + Math.abs(sunDx) * 0.4, b.radius * 0.45, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle drop-zone ring when player is holding a resource (including Shrine/Altar offerings)
    if (
      gameState.godHand.grabbedType === 'resource' &&
      (!b.built || b.type === 'granary' || b.type === 'shrine' || b.type === 'altar')
    ) {
      const isOfferingSpot = b.built && (b.type === 'shrine' || b.type === 'altar');
      ctx.strokeStyle = isOfferingSpot
        ? b.type === 'altar'
          ? 'rgba(206, 147, 216, 0.8)'
          : 'rgba(255, 224, 130, 0.8)'
        : 'rgba(255, 244, 179, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(b.x, b.y + 4, b.radius * 1.35, b.radius * 0.65, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    const img = gameState.assets.images[b.spriteKey];

    ctx.save();
    ctx.translate(b.x, b.y);

    if (!b.built) {
      // Unfinished building: foundation + faded ghost sprite + scaffolding
      ctx.fillStyle = '#8d6e63';
      ctx.fillRect(-28, -10, 56, 14);
      ctx.fillStyle = '#bcaaa4';
      ctx.fillRect(-24, -8, 48, 10);

      const ratio = Math.max(0.15, b.progress / b.maxProgress);
      if (img && img.complete && img.naturalWidth > 0) {
        ctx.globalAlpha = 0.35 + ratio * 0.5;
        ctx.drawImage(img, -b.renderW * 0.5, -b.renderH + 8, b.renderW, b.renderH);
        ctx.globalAlpha = 1;
      }

      // Wooden scaffold beams
      ctx.fillStyle = '#a16b3b';
      ctx.fillRect(-26, -34, 4, 34);
      ctx.fillRect(22, -34, 4, 34);
      ctx.fillRect(-28, -22, 56, 3);

      // Minimal construction progress bar
      const barW = 44;
      ctx.fillStyle = 'rgba(13, 27, 42, 0.8)';
      ctx.fillRect(-barW * 0.5, -b.renderH - 2, barW, 6);
      ctx.fillStyle = '#ffd54f';
      ctx.fillRect(-barW * 0.5 + 1, -b.renderH - 1, Math.round((barW - 2) * (b.progress / b.maxProgress)), 4);
    } else if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -b.renderW * 0.5, -b.renderH + 8, b.renderW, b.renderH);
    } else {
      ctx.fillStyle = '#795548';
      ctx.fillRect(-24, -44, 48, 44);
    }

    // Diegetic Granary fullness indicator (grain sacks outside door / pulsing amber dot when low)
    if (b.built && b.type === 'granary') {
      const food = gameState.village.food;
      if (food >= 30) {
        ctx.fillStyle = '#8d6e4c';
        ctx.fillRect(-34, -6, 10, 8);
        ctx.fillStyle = '#f4c542';
        ctx.fillRect(-33, -5, 8, 6);
      }
      if (food >= 60) {
        ctx.fillStyle = '#8d6e4c';
        ctx.fillRect(-23, -5, 10, 7);
        ctx.fillStyle = '#ffd97d';
        ctx.fillRect(-22, -4, 8, 5);
      }
      if (food >= 95) {
        ctx.fillStyle = '#8d6e4c';
        ctx.fillRect(-29, -13, 10, 8);
        ctx.fillStyle = '#fff3a1';
        ctx.fillRect(-28, -12, 8, 6);
      }
      if (food < 15 && Math.sin(gameState.time * 6) > 0) {
        ctx.fillStyle = '#ff7043';
        ctx.fillRect(-4, -b.renderH - 4, 8, 8);
        ctx.fillStyle = '#ffe082';
        ctx.fillRect(-2, -b.renderH - 2, 4, 4);
      }
    }

    // Pulsing Shrine & Wonder Spire Halo (reflects Alignment + Belief pulse in all lighting)
    if (b.built && (b.type === 'shrine' || b.type === 'wonder')) {
      const align = gameState.belief.alignment || 0;
      const isWonder = b.type === 'wonder';
      const pulse = 0.5 + 0.5 * Math.sin(gameState.time * (isWonder ? 2.8 : 3.2)) + (gameState.belief.pulse || 0) * 0.5;
      ctx.fillStyle =
        isWonder
          ? align <= -30
            ? `rgba(255, 102, 128, ${(0.24 + pulse * 0.16).toFixed(2)})`
            : `rgba(255, 232, 125, ${(0.24 + pulse * 0.16).toFixed(2)})`
          : align >= 25
            ? `rgba(255, 236, 150, ${(0.18 + pulse * 0.14).toFixed(2)})`
            : align <= -25
              ? `rgba(255, 82, 110, ${(0.2 + pulse * 0.16).toFixed(2)})`
              : `rgba(128, 245, 255, ${(0.18 + pulse * 0.14).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(0, -b.renderH + (isWonder ? 24 : 26), (isWonder ? 20 : 13) + pulse * (isWonder ? 6 : 4), 0, Math.PI * 2);
      ctx.fill();

      if (isWonder) {
        // Ascending luminous motes orbiting the Wonder crown
        for (let m = 0; m < 4; m++) {
          const phase = (gameState.time * 0.7 + m * 0.25) % 1;
          const mx = Math.round(Math.sin(gameState.time * 2.2 + m * 1.6) * 20);
          const my = Math.round(-b.renderH + 34 - phase * 42);
          ctx.fillStyle = align <= -30 ? 'rgba(255, 138, 128, 0.85)' : 'rgba(255, 248, 190, 0.88)';
          ctx.fillRect(mx - 1, my - 1, 3, 3);
        }
      }
    }

    // Festive golden bunting flags on Shrine & Market for high Good alignment
    if (b.built && gameState.belief.alignment >= 45 && (b.type === 'shrine' || b.type === 'market')) {
      const flutter = Math.round(Math.sin(gameState.time * 5 + b.x) * 1.5);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(-20, -b.renderH + 14 + flutter, 6, 4);
      ctx.fillStyle = '#80f5ff';
      ctx.fillRect(-8, -b.renderH + 16 - flutter, 6, 4);
      ctx.fillStyle = '#ffab91';
      ctx.fillRect(4, -b.renderH + 15 + flutter, 6, 4);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(16, -b.renderH + 13 - flutter, 6, 4);
    }

    // Animated spinning pixel windmill sails on built Windmill
    if (b.built && b.type === 'windmill') {
      const isStorm = gameState.world.event && gameState.world.event.type === 'storm' && gameState.world.event.phase !== 'calm';
      const spin = gameState.time * (isStorm ? 4.8 : 1.9);
      ctx.save();
      ctx.translate(0, -b.renderH * 0.62);
      ctx.rotate(spin);
      ctx.fillStyle = '#5d4037';
      ctx.fillRect(-18, -2, 36, 4);
      ctx.fillRect(-2, -18, 4, 36);
      ctx.fillStyle = '#fff3e0';
      ctx.fillRect(-16, -6, 12, 4);
      ctx.fillRect(4, 2, 12, 4);
      ctx.fillRect(2, -16, 4, 12);
      ctx.fillRect(-6, 4, 4, 12);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(-3, -3, 6, 6);
      ctx.restore();
    }

    // Twinkling crystal ore glints at built Mine Tunnel entrance
    if (b.built && b.type === 'mine_tunnel') {
      const glint = Math.sin(gameState.time * 4.5 + b.x);
      if (glint > 0.15) {
        ctx.fillStyle = '#80f5ff';
        ctx.fillRect(-12, -16, 4, 4);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-11, -15, 2, 2);
      }
      if (glint < -0.1) {
        ctx.fillStyle = '#b3e5fc';
        ctx.fillRect(10, -12, 3, 3);
      }
    }

    // Crisp Winter snow caps resting on built roofs
    if (b.built && b.type !== 'boat' && gameState.season && gameState.season.name === 'winter') {
      const capY = Math.round(-b.renderH + 16);
      ctx.fillStyle = 'rgba(242, 250, 255, 0.88)';
      ctx.fillRect(-16, capY, 32, 4);
      ctx.fillRect(-10, capY - 3, 20, 4);
      ctx.fillRect(-22, capY + 3, 10, 3);
      ctx.fillRect(12, capY + 3, 10, 3);
    }

    ctx.restore();
  }

  _renderResource(ctx, r) {
    const isHovered =
      gameState.godHand.hoveredType === 'resource' &&
      gameState.godHand.hoveredId === r.id &&
      !r.grabbed;
    const heightScale = Math.max(0.45, 1 - r.z / 280);
    const shadowAlpha = Math.max(0.12, 0.34 * heightScale);
    const waterBob = r.inWater ? Math.sin(gameState.time * 4.5 + r.bobPhase) * 3 : 0;
    const sunDx = this.getSunShadowOffsetX() * heightScale * 0.7;

    ctx.save();
    ctx.fillStyle = `rgba(12, 28, 18, ${shadowAlpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(
      r.x + sunDx,
      r.y + 2,
      r.hitRadius * 0.78 * heightScale,
      r.hitRadius * 0.34 * heightScale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // Autumn fallen leaves scattered lightly around rooted trees
    const seasonName = gameState.season ? gameState.season.name : 'spring';
    if (seasonName === 'autumn' && r.kind === 'wood' && !r.grabbed && r.z === 0) {
      ctx.fillStyle = '#ff9800';
      ctx.fillRect(Math.round(r.x - 16), Math.round(r.y + 3), 4, 3);
      ctx.fillStyle = '#ffd54f';
      ctx.fillRect(Math.round(r.x + 12), Math.round(r.y + 2), 4, 3);
      ctx.fillStyle = '#e65100';
      ctx.fillRect(Math.round(r.x - 4), Math.round(r.y + 6), 3, 2);
    }

    if (isHovered) {
      ctx.strokeStyle = 'rgba(255, 244, 179, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y + 2, r.hitRadius * 0.92, r.hitRadius * 0.44, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    const drawX = r.x;
    const drawY = r.y - r.z + waterBob;
    const img = r.spriteKey ? gameState.assets.images[r.spriteKey] : null;

    // Gentle wind sway for rooted trees (stronger during Storm event)
    let windSway = 0;
    if (r.kind === 'wood' && r.stage !== 'stump' && !r.grabbed && r.z === 0) {
      const isStorm = gameState.world.event && gameState.world.event.type === 'storm';
      const amp = isStorm ? 0.075 : 0.024;
      const freq = isStorm ? 5.2 : 2.0;
      windSway = Math.sin(gameState.time * freq + r.bobPhase) * amp;
    }

    ctx.save();
    ctx.translate(drawX, drawY);
    if (r.angle !== 0 || windSway !== 0) {
      ctx.rotate(r.angle + windSway);
    }
    ctx.scale(r.scaleX, r.scaleY);

    if (r.kind === 'wood' && r.stage === 'stump') {
      // Crisp pixel wooden stump with growth rings & tiny sprouting shoot
      ctx.fillStyle = '#5d4037';
      ctx.fillRect(-10, -10, 20, 12);
      ctx.fillStyle = '#8d6e63';
      ctx.fillRect(-8, -12, 16, 4);
      ctx.fillStyle = '#d7ccc8';
      ctx.fillRect(-6, -11, 12, 2);
      if (r.regrow > 0.25) {
        ctx.fillStyle = '#66bb6a';
        ctx.fillRect(2, -16, 3, 5);
        ctx.fillRect(4, -18, 4, 3);
      }
    } else if (img && img.complete && img.naturalWidth > 0) {
      const sap = r.kind === 'wood' && r.stage === 'sapling' ? 0.68 : 1.0;
      const rw = r.renderW * sap;
      const rh = r.renderH * sap;
      ctx.drawImage(img, -rw * 0.5, -rh + 6, rw, rh);

      // Winter snow frost sitting on tree canopy
      if (seasonName === 'winter' && r.kind === 'wood') {
        ctx.fillStyle = 'rgba(242, 250, 255, 0.84)';
        ctx.fillRect(Math.round(-rw * 0.24), Math.round(-rh + 12), Math.round(rw * 0.48), 5);
        ctx.fillRect(Math.round(-rw * 0.14), Math.round(-rh + 8), Math.round(rw * 0.28), 4);
      }
    } else {
      this._renderFallbackSprite(ctx, r);
    }

    // Persistent flame indicator + charred tint when a dry tree is burning
    if (r.burning) {
      ctx.fillStyle = 'rgba(62, 24, 14, 0.36)';
      ctx.beginPath();
      ctx.ellipse(0, -r.renderH * 0.45, r.renderW * 0.38, r.renderH * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      const flick = Math.round(Math.sin(gameState.time * 18 + r.bobPhase) * 2);
      ctx.fillStyle = '#ff5722';
      ctx.fillRect(-7, -r.renderH * 0.58 + flick, 14, 10);
      ctx.fillStyle = '#ffd54f';
      ctx.fillRect(-4, -r.renderH * 0.58 + 2 + flick, 8, 6);
    }
    ctx.restore();
  }

  _renderFallbackSprite(ctx, r) {
    if (r.kind === 'food') {
      // Rounded cinched burlap grain sack + tiny red apple (matches pixel-art buildings)
      ctx.fillStyle = '#4e342e';
      ctx.fillRect(-10, -16, 20, 15);
      ctx.fillRect(-12, -13, 24, 10);
      ctx.fillRect(-7, -21, 14, 5);
      // Warm shaded burlap body
      ctx.fillStyle = '#b98842';
      ctx.fillRect(-10, -12, 20, 9);
      ctx.fillStyle = '#ddb15e';
      ctx.fillRect(-9, -15, 18, 9);
      ctx.fillStyle = '#f5d487';
      ctx.fillRect(-7, -14, 10, 5);
      // Tied sack ruffle at top + red twine knot
      ctx.fillStyle = '#e5be6b';
      ctx.fillRect(-6, -20, 12, 4);
      ctx.fillStyle = '#c62828';
      ctx.fillRect(-8, -16, 16, 2);
      ctx.fillRect(-3, -15, 6, 3);
      // Tiny red apple tucked beside the sack
      ctx.fillStyle = '#d32f2f';
      ctx.fillRect(7, -6, 6, 5);
      ctx.fillStyle = '#ff8a80';
      ctx.fillRect(8, -5, 2, 2);
      ctx.fillStyle = '#66bb6a';
      ctx.fillRect(9, -8, 2, 2);
    } else if (r.kind === 'stone') {
      ctx.fillStyle = '#5a6b78';
      ctx.fillRect(-20, -28, 40, 26);
      ctx.fillStyle = '#7c92a1';
      ctx.fillRect(-16, -34, 28, 16);
      ctx.fillStyle = '#59e0ec';
      ctx.fillRect(-4, -30, 8, 12);
    } else {
      ctx.fillStyle = '#6b4226';
      ctx.fillRect(-6, -24, 12, 24);
      ctx.fillStyle = '#2e7d32';
      ctx.fillRect(-22, -56, 44, 34);
      ctx.fillStyle = '#4caf50';
      ctx.fillRect(-16, -62, 32, 20);
    }
  }
}
