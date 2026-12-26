import { eventBus } from '../core/eventBus.js';
import { gameState, BALANCE_CONFIG } from '../core/gameState.js';

/**
 * Miracle System (Milestone 10 — v1.0).
 * - Lightweight $1 Unistroke Recognizer (32-point resample + golden-section search)
 *   supporting 4 mouse & touch friendly gestures:
 *     1. Circle ('O') -> Rain (cost: 15 Mana)
 *     2. Zigzag ('Z' / 'V') -> Fireball (cost: 20 Mana)
 *     3. Spiral ('@') or continuous Plus ('+') -> Food (cost: 18 Mana)
 *     4. 'S' wave -> Heal (cost: 16 Mana)
 * - Supports Creature castMiniMiracle(type, x, y) at 0.55x radius with 0 Mana cost.
 * - Uses pre-allocated zone pools and WorldSystem's pooled particles for 60 FPS mobile perf.
 */

export const MIRACLE_TYPE = Object.freeze({
  RAIN: 'rain',
  FIRE: 'fire',
  FOOD: 'food',
  HEAL: 'heal',
  FOREST: 'forest',
});

export const MIRACLE_CONFIG = Object.freeze({
  rain: { cost: 15, label: 'Mưa', color: '#4dd0e1', glow: 'rgba(77, 208, 225, 0.35)', radius: 135, duration: 6.5 },
  fire: { cost: 20, label: 'Lửa', color: '#ff7043', glow: 'rgba(255, 112, 67, 0.38)', radius: 105, duration: 6.0 },
  food: { cost: 18, label: 'Thức ăn', color: '#ffd54f', glow: 'rgba(255, 213, 79, 0.38)', radius: 120, duration: 0 },
  heal: {
    cost: BALANCE_CONFIG.MIRACLE_HEAL_COST,
    label: 'Chữa lành',
    color: '#69f0ae',
    glow: 'rgba(105, 240, 174, 0.36)',
    radius: BALANCE_CONFIG.MIRACLE_HEAL_RADIUS,
    duration: 5.5,
  },
  forest: {
    cost: 14,
    label: 'Rừng',
    color: '#76ff03',
    glow: 'rgba(118, 255, 3, 0.36)',
    radius: 130,
    duration: 4.8,
  },
});

const NUM_POINTS = 32;
const SQUARE_SIZE = 200;
const HALF_DIAGONAL = 0.5 * Math.hypot(SQUARE_SIZE, SQUARE_SIZE);
const ANGLE_RANGE = (45 * Math.PI) / 180;
const ANGLE_PRECISION = (2 * Math.PI) / 180;
const PHI = 0.5 * (-1 + Math.sqrt(5));
const MIN_RECOGNIZE_SCORE = 0.62;
const MIN_STROKE_LENGTH = 52;

// --- Lightweight $1 Unistroke Recognizer Helpers (runs ONLY on gesture release) ---

function pathLength(pts, len) {
  let d = 0;
  for (let i = 1; i < len; i++) {
    d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return d;
}

function resample(rawPts, rawLen, n) {
  const total = pathLength(rawPts, rawLen);
  const interval = total / (n - 1);
  let D = 0;
  const out = [{ x: rawPts[0].x, y: rawPts[0].y }];

  let prevX = rawPts[0].x;
  let prevY = rawPts[0].y;

  for (let i = 1; i < rawLen; i++) {
    let curX = rawPts[i].x;
    let curY = rawPts[i].y;
    let d = Math.hypot(curX - prevX, curY - prevY);

    while (D + d >= interval && d > 0.0001) {
      const t = (interval - D) / d;
      const qx = prevX + t * (curX - prevX);
      const qy = prevY + t * (curY - prevY);
      out.push({ x: qx, y: qy });
      prevX = qx;
      prevY = qy;
      d = Math.hypot(curX - prevX, curY - prevY);
      D = 0;
      if (out.length === n) return out;
    }
    D += d;
    prevX = curX;
    prevY = curY;
  }

  while (out.length < n) {
    out.push({ x: rawPts[rawLen - 1].x, y: rawPts[rawLen - 1].y });
  }
  return out;
}

function centroid(pts) {
  let x = 0;
  let y = 0;
  for (let i = 0; i < pts.length; i++) {
    x += pts[i].x;
    y += pts[i].y;
  }
  return { x: x / pts.length, y: y / pts.length };
}

function rotateBy(pts, radians) {
  const c = centroid(pts);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - c.x;
    const dy = pts[i].y - c.y;
    out[i] = {
      x: dx * cos - dy * sin + c.x,
      y: dx * sin + dy * cos + c.y,
    };
  }
  return out;
}

function scaleToSquare(pts, size) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].x < minX) minX = pts[i].x;
    if (pts[i].x > maxX) maxX = pts[i].x;
    if (pts[i].y < minY) minY = pts[i].y;
    if (pts[i].y > maxY) maxY = pts[i].y;
  }
  const w = Math.max(12, maxX - minX);
  const h = Math.max(12, maxY - minY);
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    out[i] = {
      x: pts[i].x * (size / w),
      y: pts[i].y * (size / h),
    };
  }
  return out;
}

function translateToOrigin(pts) {
  const c = centroid(pts);
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    out[i] = { x: pts[i].x - c.x, y: pts[i].y - c.y };
  }
  return out;
}

function normalizeStroke(rawPts, rawLen) {
  let pts = resample(rawPts, rawLen, NUM_POINTS);
  const c = centroid(pts);
  const indicativeAngle = Math.atan2(c.y - pts[0].y, c.x - pts[0].x);
  pts = rotateBy(pts, -indicativeAngle);
  pts = scaleToSquare(pts, SQUARE_SIZE);
  pts = translateToOrigin(pts);
  return pts;
}

function pathDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    d += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  }
  return d / a.length;
}

function distanceAtAngle(pts, template, radians) {
  const rotated = rotateBy(pts, radians);
  return pathDistance(rotated, template);
}

function distanceAtBestAngle(pts, template, a, b, threshold) {
  let x1 = PHI * a + (1 - PHI) * b;
  let f1 = distanceAtAngle(pts, template, x1);
  let x2 = (1 - PHI) * a + PHI * b;
  let f2 = distanceAtAngle(pts, template, x2);

  while (Math.abs(b - a) > threshold) {
    if (f1 < f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = PHI * a + (1 - PHI) * b;
      f1 = distanceAtAngle(pts, template, x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = (1 - PHI) * a + PHI * b;
      f2 = distanceAtAngle(pts, template, x2);
    }
  }
  return Math.min(f1, f2);
}

function buildTemplates() {
  const templates = [];
  const add = (name, rawPts) => {
    templates.push({ name, points: normalizeStroke(rawPts, rawPts.length) });
  };

  // 1. Rain: Circle ('O') CW & CCW
  const circleCW = [];
  const circleCCW = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    circleCW.push({ x: Math.cos(a) * 100, y: Math.sin(a) * 100 });
    circleCCW.push({ x: Math.cos(-a) * 100, y: Math.sin(-a) * 100 });
  }
  add(MIRACLE_TYPE.RAIN, circleCW);
  add(MIRACLE_TYPE.RAIN, circleCCW);

  // 2. Fire: Zigzag ('Z') & Chevron ('V' / '^')
  add(MIRACLE_TYPE.FIRE, [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 0, y: 100 },
    { x: 100, y: 100 },
  ]);
  add(MIRACLE_TYPE.FIRE, [
    { x: 100, y: 0 },
    { x: 0, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ]);
  add(MIRACLE_TYPE.FIRE, [
    { x: 0, y: 0 },
    { x: 50, y: 100 },
    { x: 100, y: 0 },
  ]);
  add(MIRACLE_TYPE.FIRE, [
    { x: 0, y: 100 },
    { x: 50, y: 0 },
    { x: 100, y: 100 },
  ]);

  // 3. Food: Spiral ('@') CW/CCW & Continuous Plus ('+')
  const spiralCW = [];
  const spiralCCW = [];
  for (let i = 0; i <= 36; i++) {
    const t = i / 36;
    const r = 100 * (1 - t * 0.85);
    const a = t * Math.PI * 3.8;
    spiralCW.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    spiralCCW.push({ x: Math.cos(-a) * r, y: Math.sin(-a) * r });
  }
  add(MIRACLE_TYPE.FOOD, spiralCW);
  add(MIRACLE_TYPE.FOOD, spiralCCW);

  // Continuous '+' (down -> center -> left -> right)
  add(MIRACLE_TYPE.FOOD, [
    { x: 50, y: 0 },
    { x: 50, y: 100 },
    { x: 50, y: 50 },
    { x: 0, y: 50 },
    { x: 100, y: 50 },
  ]);
  // Continuous '+' (left -> right -> center -> up -> down)
  add(MIRACLE_TYPE.FOOD, [
    { x: 0, y: 50 },
    { x: 100, y: 50 },
    { x: 50, y: 50 },
    { x: 50, y: 0 },
    { x: 50, y: 100 },
  ]);

  // 4. Heal: Smooth 'S' wave (top -> bottom, plus reverse)
  const sCurve = [];
  const sCurveRev = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const x = 50 + Math.sin(t * Math.PI * 2) * 48;
    const y = t * 120;
    sCurve.push({ x, y });
    sCurveRev.push({ x: 100 - x, y });
  }
  add(MIRACLE_TYPE.HEAL, sCurve);
  add(MIRACLE_TYPE.HEAL, sCurveRev);

  // 5. Forest: Closed Triangle ('△' & '▽', CW & CCW, starting from apex or base corner)
  const triUpCW = [
    { x: 50, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
    { x: 50, y: 0 },
  ];
  const triUpCCW = [
    { x: 50, y: 0 },
    { x: 0, y: 100 },
    { x: 100, y: 100 },
    { x: 50, y: 0 },
  ];
  const triBaseCW = [
    { x: 0, y: 100 },
    { x: 50, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const triDownCW = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 50, y: 100 },
    { x: 0, y: 0 },
  ];
  add(MIRACLE_TYPE.FOREST, triUpCW);
  add(MIRACLE_TYPE.FOREST, triUpCCW);
  add(MIRACLE_TYPE.FOREST, triBaseCW);
  add(MIRACLE_TYPE.FOREST, triDownCW);

  return templates;
}

export class MiracleSystem {
  /**
   * @param {import('./world.js').WorldSystem} worldSystem
   * @param {import('./beliefSystem.js').BeliefSystem} beliefSystem
   */
  constructor(worldSystem, beliefSystem) {
    this.world = worldSystem;
    this.belief = beliefSystem;
    this.templates = buildTemplates();

    // Pre-allocated event payloads & mini-miracle config (zero GC in update loop)
    this._castPayload = { type: null, x: 0, y: 0, radius: 120 };
    this._alignPayload = { delta: 0, reason: '' };
    this._fearBeliefPayload = { amount: 8 };
    this._synergyPayload = { x: 0, y: 0, kind: '' };
    this._miniCfg = { cost: 0, color: '#4dd0e1', glow: '', radius: 80, duration: 4 };
  }

  init() {
    // Nothing additional needed; pools are pre-allocated in gameState.
  }

  /**
   * Recognizes the drawn stroke using $1 Unistroke Recognizer.
   * Returns { name, score } or null if unrecognized / too short.
   */
  recognizeStroke(strokePts, strokeLen) {
    if (strokeLen < 3) return null;
    if (pathLength(strokePts, strokeLen) < MIN_STROKE_LENGTH) return null;

    const candidate = normalizeStroke(strokePts, strokeLen);
    let bestDist = Infinity;
    let bestName = null;

    for (let i = 0; i < this.templates.length; i++) {
      const tpl = this.templates[i];
      const d = distanceAtBestAngle(
        candidate,
        tpl.points,
        -ANGLE_RANGE,
        ANGLE_RANGE,
        ANGLE_PRECISION
      );
      if (d < bestDist) {
        bestDist = d;
        bestName = tpl.name;
      }
    }

    const score = 1 - bestDist / HALF_DIAGONAL;
    if (score >= MIN_RECOGNIZE_SCORE && bestName) {
      return { name: bestName, score };
    }
    return null;
  }

  /**
   * Called by GodHandSystem when the player finishes drawing a gesture.
   * If recognized and Mana is sufficient, deducts Mana and charges the miracle into the God Hand.
   */
  tryChargeFromStroke() {
    const m = gameState.miracle;
    const result = this.recognizeStroke(m.stroke, m.strokeLen);
    m.strokeLen = 0;

    if (!result) return null;

    const cfg = MIRACLE_CONFIG[result.name];
    if (!cfg) return null;

    if (!this.belief.spendMana(cfg.cost)) {
      // Insufficient Mana feedback puff + floating callout
      m.feedbackTimer = 0.55;
      m.feedbackColor = '#ef5350';
      this.world.spawnDust(gameState.godHand.x, gameState.godHand.y, 6, '#ef5350');
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText(
          `Thiếu Mana (${cfg.cost})`,
          gameState.godHand.x,
          gameState.godHand.y - 26,
          '#ff8a80'
        );
      }
      return null;
    }

    gameState.godHand.chargedMiracle = result.name;
    m.lastRecognized = result.name;
    m.feedbackTimer = 0.85;
    m.feedbackColor = cfg.color;

    this.world.spawnSpark(gameState.godHand.x, gameState.godHand.y - 12, cfg.color);
    this.world.spawnSpark(gameState.godHand.x + 12, gameState.godHand.y - 6, '#ffffff');
    if (this.world.spawnFloatingText) {
      this.world.spawnFloatingText(
        `${cfg.label}!`,
        gameState.godHand.x,
        gameState.godHand.y - 28,
        cfg.color
      );
    }
    return result.name;
  }

  /**
   * Cancels the currently charged Miracle in the God Hand and refunds 100% of its Mana.
   */
  cancelChargedMiracle() {
    const hand = gameState.godHand;
    const type = hand.chargedMiracle;
    if (!type) return false;
    const cfg = MIRACLE_CONFIG[type];
    hand.chargedMiracle = null;
    if (cfg && this.belief && this.belief.refundMana) {
      this.belief.refundMana(cfg.cost);
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText(
          `Hủy phép (+${cfg.cost})`,
          hand.x,
          hand.y - 26,
          '#b0bec5'
        );
      }
    }
    this.world.spawnDust(hand.x, hand.y - 8, 5, '#cfd8dc');
    return true;
  }

  /**
   * Casts the currently charged miracle at world coordinates (x, y).
   */
  castMiracle(type, x, y) {
    const cfg = MIRACLE_CONFIG[type];
    if (!cfg) return false;

    if (type === MIRACLE_TYPE.RAIN) {
      this._castRain(x, y, cfg);
    } else if (type === MIRACLE_TYPE.FIRE) {
      const outcome = this._castFire(x, y, cfg);
      if (outcome === 'campfire') {
        return true;
      }
    } else if (type === MIRACLE_TYPE.FOOD) {
      this._castFood(x, y, cfg);
    } else if (type === MIRACLE_TYPE.HEAL) {
      this._castHeal(x, y, cfg, 1.0);
    } else if (type === MIRACLE_TYPE.FOREST) {
      this._castForest(x, y, cfg, false);
    }

    this._castPayload.type = type;
    this._castPayload.x = x;
    this._castPayload.y = y;
    this._castPayload.radius = cfg.radius;
    eventBus.emit('MIRACLE_CAST', this._castPayload);

    return true;
  }

  /**
   * Autonomous mini-miracle cast by a trained White Wolf (scales with Wolf size, 0 player Mana).
   * Reuses pre-allocated _miniCfg for zero GC allocations.
   */
  castMiniMiracle(type, x, y, scaleOverride) {
    const cfg = MIRACLE_CONFIG[type];
    if (!cfg) return null;
    const scale =
      typeof scaleOverride === 'number' && Number.isFinite(scaleOverride) && scaleOverride > 0
        ? Math.max(0.45, Math.min(0.95, scaleOverride))
        : BALANCE_CONFIG.WOLF_MINI_SCALE;

    const miniCfg = this._miniCfg;
    miniCfg.cost = 0;
    miniCfg.color = cfg.color;
    miniCfg.glow = cfg.glow;
    miniCfg.radius = Math.round(cfg.radius * scale);
    miniCfg.duration = Math.max(0, cfg.duration * (0.55 + scale * 0.25));

    if (type === MIRACLE_TYPE.RAIN) {
      this._castRain(x, y, miniCfg, true);
      return 'rain';
    }
    if (type === MIRACLE_TYPE.HEAL) {
      this._castHeal(x, y, miniCfg, scale);
      return 'heal';
    }
    if (type === MIRACLE_TYPE.FOREST) {
      this._castForest(x, y, miniCfg, true);
      return 'forest';
    }
    if (type === MIRACLE_TYPE.FOOD) {
      const foodGain = Math.max(10, Math.round(22 * scale));
      gameState.village.food += foodGain;
      if (this.world.isPointOnIsland(x, y) && gameState.world.resources.length < 18) {
        const foodRes = this.world.createResource('food', x, y);
        foodRes.z = 22;
        foodRes.vz = 55;
        foodRes.scaleX = 0.82;
        foodRes.scaleY = 1.2;
        gameState.world.resources.push(foodRes);
      }
      this.world.spawnSpark(x, y - 18, '#ffd54f');
      this.world.spawnDust(x, y, 5, '#ffe082');
      this._alignPayload.delta = 3;
      this._alignPayload.reason = 'wolf_mini_food';
      eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);
      return 'food';
    }
    if (type === MIRACLE_TYPE.FIRE) {
      return this._castFire(x, y, miniCfg, true);
    }
    return null;
  }

  _acquireZone() {
    const zones = gameState.miracle.zones;
    for (let i = 0; i < zones.length; i++) {
      if (!zones[i].active) return zones[i];
    }
    // Recycle oldest zone if pool is full
    return zones[0];
  }

  _isOpenGround(x, y) {
    const buildings = gameState.world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (Math.hypot(x - b.x, y - b.y) <= (b.radius || 36) + 22) return false;
    }
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind === 'wood' && Math.hypot(x - r.x, y - r.y) <= 44) return false;
    }
    return this.world.isPointOnIsland(x, y);
  }

  _castRain(x, y, cfg, isMini = false) {
    // Extinguish any active fire zones within range -> triggers Fertile Steam Synergy!
    const zones = gameState.miracle.zones;
    let extinguishedZones = 0;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.active && z.type === MIRACLE_TYPE.FIRE) {
        if (Math.hypot(z.x - x, z.y - y) <= cfg.radius + z.radius) {
          z.active = false;
          extinguishedZones++;
          this.world.spawnDust(z.x, z.y, 12, '#e0f7fa');
        }
      }
    }

    // Restore soil moisture (clamped [0, 1]) and extinguish burning dry trees
    const s = gameState.season;
    s.moisture = Math.max(0, Math.min(1, s.moisture + (isMini ? 0.24 : 0.38)));
    const savedTrees = this.world.extinguishTreesInRadius
      ? this.world.extinguishTreesInRadius(x, y, cfg.radius)
      : 0;
    const wateredFarms = this.world.waterFarmsInRadius
      ? this.world.waterFarmsInRadius(x, y, cfg.radius)
      : 0;

    // Elemental Synergy: Rain + Fire -> Fertile Steam Cloud!
    if (extinguishedZones > 0 || savedTrees > 0) {
      s.moisture = Math.min(1, s.moisture + 0.35);
      const farms = gameState.world.farms;
      for (let i = 0; i < farms.length; i++) {
        const f = farms[i];
        if (Math.hypot(f.x - x, f.y - y) <= cfg.radius + 95) {
          f.growth = Math.min(1, f.growth + 0.35);
          f.wateredTimer = Math.max(f.wateredTimer, 26);
          this.world.spawnSpark(f.x, f.y - 12, '#b2ebf2');
        }
      }
      this.world.spawnDust(x, y - 10, 14, '#e0f7fa');
      this.world.spawnSpark(x, y - 28, '#80deea');
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText('Hơi Nước Màu Mỡ! (+10)', x, y - 42, '#b2ebf2');
      }
      this._fearBeliefPayload.amount = 10;
      eventBus.emit('villager:needMet', this._fearBeliefPayload);
      this._synergyPayload.x = x;
      this._synergyPayload.y = y;
      this._synergyPayload.kind = 'steam';
      eventBus.emit('MIRACLE_SYNERGY_STEAM', this._synergyPayload);
    }

    const zone = this._acquireZone();
    zone.active = true;
    zone.type = MIRACLE_TYPE.RAIN;
    zone.x = x;
    zone.y = y;
    zone.radius = cfg.radius;
    zone.life = cfg.duration;
    zone.maxLife = cfg.duration;
    zone.tickTimer = 0.8;
    zone.effectTimer = 0;

    this.world.spawnSpark(x, y - 24, '#80f5ff');

    const isSummerBonus = s.name === 'summer' || savedTrees > 0 || wateredFarms > 0;
    this._alignPayload.delta = isMini ? (isSummerBonus ? 5 : 3) : isSummerBonus ? 10 : 6;
    this._alignPayload.reason = isSummerBonus ? 'miracle_rain_summer' : 'miracle_rain';
    eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);

    if (savedTrees > 0) {
      const villagers = gameState.village.villagers;
      for (let i = 0; i < villagers.length; i++) {
        const v = villagers[i];
        if (Math.hypot(v.x - x, v.y - y) <= cfg.radius + 90) {
          v.faith = Math.min(100, v.faith + 12);
          this.world.spawnSpark(v.x, v.y - 34, '#ffe885');
        }
      }
      this._fearBeliefPayload.amount = 6 * savedTrees;
      eventBus.emit('villager:needMet', this._fearBeliefPayload);
    }
  }

  _castFire(x, y, cfg, isMini = false) {
    // In Winter, casting Fire onto open ground creates a cozy Campfire (28s) instead of destruction
    if (gameState.season.name === 'winter' && this._isOpenGround(x, y)) {
      const zone = this._acquireZone();
      zone.active = true;
      zone.type = 'campfire';
      zone.x = x;
      zone.y = y;
      zone.radius = 120;
      zone.life = 28;
      zone.maxLife = 28;
      zone.tickTimer = 1.0;
      zone.effectTimer = 0;

      for (let i = 0; i < 6; i++) {
        this.world.spawnFlame(x + (Math.random() - 0.5) * 18, y - 6);
      }
      this.world.spawnSpark(x, y - 22, '#ffe082');

      this._alignPayload.delta = isMini ? 5 : 8;
      this._alignPayload.reason = 'winter_campfire';
      eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);

      this._castPayload.type = 'campfire';
      this._castPayload.x = x;
      this._castPayload.y = y;
      this._castPayload.radius = 120;
      eventBus.emit('CAMPFIRE_CREATED', this._castPayload);
      return 'campfire';
    }

    const zone = this._acquireZone();
    zone.active = true;
    zone.type = MIRACLE_TYPE.FIRE;
    zone.x = x;
    zone.y = y;
    zone.radius = cfg.radius;
    zone.life = cfg.duration;
    zone.maxLife = cfg.duration;
    zone.tickTimer = 1.0;
    zone.effectTimer = 0;

    // Immediate fiery impact burst + subtle impact camera shake
    for (let i = 0; i < 8; i++) {
      this.world.spawnFlame(
        x + (Math.random() - 0.5) * 48,
        y + (Math.random() - 0.5) * 28
      );
    }
    this.world.spawnDust(x, y, 7, '#ffab91');
    if (this.world.addCameraTrauma) {
      this.world.addCameraTrauma(isMini ? 0.22 : 0.42);
    }

    // Immediately ignite any mature trees right in the Fire impact zone
    this._tickFireScorch(zone);

    // Fire shifts alignment Evil AND generates Belief from Dread/Fear
    this._alignPayload.delta = isMini ? -5 : -12;
    this._alignPayload.reason = isMini ? 'wolf_mini_fire' : 'miracle_fire';
    eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);

    this._fearBeliefPayload.amount = isMini ? 5 : 8;
    eventBus.emit('MIRACLE_FEAR_BELIEF', this._fearBeliefPayload);

    return 'fire';
  }

  _castFood(x, y) {
    // Spawn a fresh grabbable food bundle on land (if island has room) + refill village food
    if (this.world.isPointOnIsland(x, y) && gameState.world.resources.length < 18) {
      const foodRes = this.world.createResource('food', x, y);
      foodRes.z = 26;
      foodRes.vz = 60;
      foodRes.scaleX = 0.8;
      foodRes.scaleY = 1.25;
      gameState.world.resources.push(foodRes);
    }
    gameState.village.food += 30;

    this.world.spawnSpark(x, y - 22, '#ffd54f');
    this.world.spawnSpark(x - 14, y - 14, '#fff59d');
    this.world.spawnSpark(x + 14, y - 14, '#fff59d');
    this.world.spawnDust(x, y, 6, '#ffe082');

    this._alignPayload.delta = 8;
    this._alignPayload.reason = 'miracle_food';
    eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);
  }

  _castHeal(x, y, cfg, scale = 1.0) {
    const r = cfg.radius;
    const villagers = gameState.village.villagers;
    const energyGain = Math.round(BALANCE_CONFIG.MIRACLE_HEAL_ENERGY * scale);
    const faithGain = Math.round(BALANCE_CONFIG.MIRACLE_HEAL_FAITH * scale);

    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i];
      if (Math.hypot(v.x - x, v.y - y) <= r + 40) {
        v.energy = Math.min(100, v.energy + energyGain);
        v.faith = Math.min(100, v.faith + faithGain);
        v.celebrateTimer = 1.8;
        if (v.state === 'Flee') {
          v.fleeTimer = 0;
          v.state = 'Idle';
        }
        this.world.spawnSpark(v.x, v.y - 34, '#69f0ae');
      }
    }

    const wolf = gameState.creature;
    if (wolf && Math.hypot(wolf.x - x, wolf.y - y) <= r + 45) {
      wolf.stamina = Math.min(100, wolf.stamina + Math.round(35 * scale));
      wolf.mood = Math.min(1, (wolf.mood ?? 0.6) + BALANCE_CONFIG.MIRACLE_HEAL_MOOD * scale);
      wolf.happyTimer = 1.6;
      if (wolf.phase === 'stunned' || wolf.phase === 'afraid') {
        wolf.phase = 'wander';
        wolf.stunTimer = 0;
        wolf.feedbackType = 'pet';
        wolf.feedbackTimer = 1.4;
      }
      this.world.spawnHeart(wolf.x, wolf.y - wolf.renderH);
    }

    const zone = this._acquireZone();
    zone.active = true;
    zone.type = MIRACLE_TYPE.HEAL;
    zone.x = x;
    zone.y = y;
    zone.radius = r;
    zone.life = cfg.duration;
    zone.maxLife = cfg.duration;
    zone.tickTimer = 1.6;
    zone.effectTimer = 0;

    this.world.spawnSpark(x, y - 20, '#69f0ae');
    this.world.spawnSpark(x - 16, y - 10, '#b9f6ca');
    this.world.spawnSpark(x + 16, y - 10, '#b9f6ca');

    if (scale >= 0.9) {
      this._alignPayload.delta = 8;
      this._alignPayload.reason = 'miracle_heal';
      eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);
      eventBus.emit('MIRACLE_HEAL', { x, y, radius: r });
    }
  }

  _castForest(x, y, cfg, isMini = false) {
    // Check Elemental Synergy: Forest cast over an active Rain zone or rich soil (>= 0.75 moisture)
    let nearRain = (gameState.season ? gameState.season.moisture : 0) >= 0.75;
    if (!nearRain) {
      const zones = gameState.miracle.zones;
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i];
        if (z.active && z.type === MIRACLE_TYPE.RAIN) {
          if (Math.hypot(z.x - x, z.y - y) <= cfg.radius + z.radius) {
            nearRain = true;
            break;
          }
        }
      }
    }

    if (this.world.growForestInRadius) {
      this.world.growForestInRadius(x, y, cfg.radius, nearRain);
    }

    const zone = this._acquireZone();
    zone.active = true;
    zone.type = MIRACLE_TYPE.FOREST;
    zone.x = x;
    zone.y = y;
    zone.radius = cfg.radius;
    zone.life = cfg.duration;
    zone.maxLife = cfg.duration;
    zone.tickTimer = 1.8;
    zone.effectTimer = 0;

    this.world.spawnDust(x, y, 8, '#a5d6a7');
    this.world.spawnSpark(x, y - 22, '#76ff03');
    this.world.spawnSpark(x - 18, y - 12, '#b9f6ca');
    this.world.spawnSpark(x + 18, y - 12, '#ccff90');

    this._alignPayload.delta = isMini ? 3 : nearRain ? 8 : 5;
    this._alignPayload.reason = nearRain ? 'miracle_forest_bloom' : 'miracle_forest';
    eventBus.emit('ALIGNMENT_CHANGED', this._alignPayload);

    if (nearRain && !isMini) {
      if (this.world.spawnFloatingText) {
        this.world.spawnFloatingText('Đại Rừng Sinh Sôi! (+12)', x, y - 42, '#b9f6ca');
      }
      this._fearBeliefPayload.amount = 12;
      eventBus.emit('villager:needMet', this._fearBeliefPayload);
      this._synergyPayload.x = x;
      this._synergyPayload.y = y;
      this._synergyPayload.kind = 'bloom';
      eventBus.emit('MIRACLE_SYNERGY_BLOOM', this._synergyPayload);
    }
  }

  update(dt) {
    const m = gameState.miracle;
    if (m.feedbackTimer > 0) {
      m.feedbackTimer = Math.max(0, m.feedbackTimer - dt);
    }

    const zones = m.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z.active) continue;

      z.life -= dt;
      if (z.life <= 0) {
        z.active = false;
        continue;
      }

      // Lightweight pooled particle spawning (capped for 60 FPS mobile)
      z.effectTimer -= dt;
      if (z.effectTimer <= 0) {
        if (z.type === MIRACLE_TYPE.RAIN) {
          z.effectTimer = 0.045;
          const rx = z.x + (Math.random() - 0.5) * z.radius * 1.45;
          const ry = z.y + (Math.random() - 0.5) * z.radius * 0.85;
          this.world.spawnRaindrop(rx, ry - 90);
        } else if (z.type === MIRACLE_TYPE.FIRE) {
          z.effectTimer = 0.055;
          const fx = z.x + (Math.random() - 0.5) * z.radius * 1.1;
          const fy = z.y + (Math.random() - 0.5) * z.radius * 0.65;
          this.world.spawnFlame(fx, fy);
        } else if (z.type === MIRACLE_TYPE.HEAL) {
          z.effectTimer = 0.16;
          const hx = z.x + (Math.random() - 0.5) * z.radius * 1.1;
          const hy = z.y + (Math.random() - 0.5) * z.radius * 0.65;
          this.world.spawnSpark(hx, hy - 6, '#69f0ae');
        } else if (z.type === MIRACLE_TYPE.FOREST) {
          z.effectTimer = 0.18;
          const gx = z.x + (Math.random() - 0.5) * z.radius * 1.15;
          const gy = z.y + (Math.random() - 0.5) * z.radius * 0.65;
          this.world.spawnSpark(gx, gy - 8, '#76ff03');
        } else if (z.type === 'campfire') {
          z.effectTimer = 0.11;
          const fx = z.x + (Math.random() - 0.5) * 14;
          const fy = z.y - 4;
          this.world.spawnFlame(fx, fy);
        }
      }

      // Periodic gameplay ticks (tree growth for Rain, scorch pulse for Fire)
      z.tickTimer -= dt;
      if (z.tickTimer <= 0) {
        if (z.type === MIRACLE_TYPE.RAIN) {
          z.tickTimer = 1.9;
          this._tickRainGrowth(z);
        } else if (z.type === MIRACLE_TYPE.FIRE) {
          z.tickTimer = 1.6;
          this._tickFireScorch(z);
        } else if (z.type === MIRACLE_TYPE.HEAL) {
          z.tickTimer = 1.8;
        } else if (z.type === MIRACLE_TYPE.FOREST) {
          z.tickTimer = 2.0;
        } else if (z.type === 'campfire') {
          z.tickTimer = 2.0;
        }
      }
    }
  }

  _tickRainGrowth(z) {
    // Regrow stumps inside Rain radius immediately (+45%)
    if (this.world.regrowStumpsInRadius) {
      this.world.regrowStumpsInRadius(z.x, z.y, z.radius, 0.45);
    }

    // Hydrate nearby trees with a happy lush growth bounce
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (r.kind === 'wood' && r.stage !== 'stump' && Math.hypot(r.x - z.x, r.y - z.y) <= z.radius) {
        r.scaleX = 1.14;
        r.scaleY = 0.88;
        this.world.spawnSpark(r.x, r.y - 46, '#a5d6a7');
      }
    }

    // Respect seasonal growth multiplier (Winter = 0.0 stops new sprouting)
    const growthMult = gameState.season.growthMult;
    if (growthMult <= 0) return;

    // Sprout a new oak tree if space permits on the island
    if (resources.length < 16 && this.world.isPointOnIsland(z.x, z.y) && Math.random() < Math.min(1, growthMult * 0.75)) {
      const sx = z.x + (Math.random() - 0.5) * 70;
      const sy = z.y + (Math.random() - 0.5) * 44;
      if (this.world.isPointOnIsland(sx, sy)) {
        const sapling = this.world.createResource('oak', sx, sy);
        sapling.scaleX = 0.6;
        sapling.scaleY = 1.3;
        resources.push(sapling);
        this.world.spawnDust(sx, sy, 5, '#81c784');
      }
    }
  }

  _tickFireScorch(z) {
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      if (
        r.kind === 'wood' &&
        r.stage !== 'stump' &&
        !r.grabbed &&
        Math.hypot(r.x - z.x, r.y - z.y) <= z.radius
      ) {
        r.burning = true;
        r.scaleX = 0.9;
        r.scaleY = 1.1;
        this.world.spawnFlame(r.x, r.y - 24);
      }
    }
    // Scorch unwatered farms inside Fire radius slightly
    const farms = gameState.world.farms;
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      if (f.wateredTimer <= 0 && Math.hypot(f.x - z.x, f.y - z.y) <= z.radius + 24) {
        f.growth = Math.max(0.08, f.growth - 0.14);
      }
    }
  }

  /**
   * Renders ground overlays for active Rain/Fire/Campfire zones (called underneath entities).
   */
  renderZones(ctx) {
    const zones = gameState.miracle.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z.active) continue;

      const fade = Math.min(1, z.life / 1.0);
      ctx.save();
      if (z.type === MIRACLE_TYPE.RAIN) {
        // Hydrated moist soil tint
        ctx.fillStyle = `rgba(38, 166, 154, ${(0.22 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(z.x, z.y, z.radius * 0.85, z.radius * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();

        // Soft pixel rain cloud shadow overhead
        ctx.fillStyle = `rgba(22, 48, 72, ${(0.28 * fade).toFixed(2)})`;
        ctx.fillRect(Math.round(z.x - 42), Math.round(z.y - 108), 84, 18);
        ctx.fillRect(Math.round(z.x - 30), Math.round(z.y - 118), 60, 12);
      } else if (z.type === 'campfire') {
        // Cozy warm hearth glow circle
        ctx.fillStyle = `rgba(255, 193, 7, ${(0.22 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(z.x, z.y, z.radius * 0.72, z.radius * 0.44, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 224, 130, ${(0.45 * fade).toFixed(2)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Crossed pixel firewood logs
        const cx = Math.round(z.x);
        const cy = Math.round(z.y);
        ctx.fillStyle = '#5d4037';
        ctx.fillRect(cx - 12, cy - 2, 24, 5);
        ctx.fillStyle = '#795548';
        ctx.fillRect(cx - 8, cy - 5, 16, 4);
        ctx.fillStyle = '#ff9800';
        ctx.fillRect(cx - 5, cy - 10, 10, 8);
        ctx.fillStyle = '#fff59d';
        ctx.fillRect(cx - 2, cy - 8, 4, 5);
      } else if (z.type === MIRACLE_TYPE.HEAL) {
        // Emerald healing sanctuary ring with crisp pixel cross
        ctx.fillStyle = `rgba(105, 240, 174, ${(0.22 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(z.x, z.y, z.radius * 0.72, z.radius * 0.44, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(185, 246, 202, ${(0.6 * fade).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.stroke();

        const cx = Math.round(z.x);
        const cy = Math.round(z.y - 4);
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.78 * fade).toFixed(2)})`;
        ctx.fillRect(cx - 2, cy - 7, 4, 14);
        ctx.fillRect(cx - 7, cy - 2, 14, 4);
      } else if (z.type === MIRACLE_TYPE.FOREST) {
        // Lush emerald bloom sanctuary ring with pixel leaf sprouts
        ctx.fillStyle = `rgba(118, 255, 3, ${(0.18 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(z.x, z.y, z.radius * 0.78, z.radius * 0.46, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(185, 246, 202, ${(0.58 * fade).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.stroke();

        const cx = Math.round(z.x);
        const cy = Math.round(z.y - 4);
        ctx.fillStyle = `rgba(118, 255, 3, ${(0.82 * fade).toFixed(2)})`;
        ctx.fillRect(cx - 2, cy - 8, 4, 12);
        ctx.fillRect(cx - 7, cy - 5, 5, 4);
        ctx.fillRect(cx + 2, cy - 6, 5, 4);
      } else if (z.type === MIRACLE_TYPE.FIRE) {
        // Scorched glowing ember ring
        ctx.fillStyle = `rgba(255, 87, 34, ${(0.26 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(z.x, z.y, z.radius * 0.72, z.radius * 0.44, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 183, 77, ${(0.55 * fade).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Renders the glowing pixel-art gesture stroke while drawing a Miracle.
   */
  renderStroke(ctx) {
    const m = gameState.miracle;
    const len = m.strokeLen;
    if (len < 2) return;

    const pts = m.stroke;
    const align = gameState.belief.alignment || 0;
    const outerGlow =
      align >= 25
        ? 'rgba(255, 232, 130, 0.34)'
        : align <= -25
          ? 'rgba(255, 92, 118, 0.36)'
          : 'rgba(128, 245, 255, 0.36)';
    const sparkColor = align >= 25 ? '#ffe082' : align <= -25 ? '#ff8a80' : '#80f5ff';
    const coreColor = align <= -25 ? '#ffe0b2' : '#fffde7';
    const t = gameState.time;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Wide mystical outer aura
    ctx.strokeStyle = outerGlow;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < len; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();

    // Mid bright ribbon
    ctx.strokeStyle = sparkColor;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 5;
    ctx.stroke();

    // Inner crisp pixel-bright core
    ctx.globalAlpha = 1;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Twinkling pixel stars along the drawn path
    ctx.fillStyle = sparkColor;
    for (let i = 0; i < len; i += 4) {
      const px = Math.round(pts[i].x);
      const py = Math.round(pts[i].y);
      const pulse = Math.sin(t * 14 + i) > 0 ? 1 : 0;
      ctx.fillRect(px - 2 - pulse, py - 1, 4 + pulse * 2, 2);
      ctx.fillRect(px - 1, py - 2 - pulse, 2, 4 + pulse * 2);
    }

    // Glowing brush tip orb at the active end of the stroke
    const tip = pts[len - 1];
    ctx.fillStyle = outerGlow;
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(Math.round(tip.x - 2), Math.round(tip.y - 2), 4, 4);

    ctx.restore();
  }
}
