/**
 * Pure, deterministic gameplay balance & spatial calculation helpers for BW2-Pixel.
 * Kept DOM-free so core economy, alignment, influence, and construction rules
 * can be verified directly with Node's built-in test runner (`node --test`).
 */

export const INFLUENCE_BASE_RADIUS = 320;
export const INFLUENCE_MAX_RADIUS = 680;
export const INFLUENCE_ASPECT_Y = 0.72;
export const MAX_MANA_CAP = 500;
export const MANA_TIER_STEP = 50;

/**
 * Computes target Shrine Influence Ring X-radius from cumulative Belief.
 * Expands quickly early so the village feels responsive, then smoothly approaches cap.
 */
export function computeTargetInfluenceRadius(totalBelief) {
  const safeBelief = Math.max(0, Number.isFinite(totalBelief) ? totalBelief : 0);
  const span = INFLUENCE_MAX_RADIUS - INFLUENCE_BASE_RADIUS;
  // Smooth diminishing-returns curve: reaches ~50% span around 260 belief, caps cleanly at 680
  const progress = 1 - Math.exp(-safeBelief / 340);
  return Math.round(INFLUENCE_BASE_RADIUS + span * progress);
}

/**
 * Checks whether point (x, y) lies inside an axis-aligned ellipse centered at (cx, cy).
 */
export function isPointInInfluenceEllipse(x, y, cx, cy, radiusX, padding = 14) {
  const rx = Math.max(1, (radiusX || INFLUENCE_BASE_RADIUS) + padding);
  const ry = rx * INFLUENCE_ASPECT_Y;
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return dx * dx + dy * dy <= 1.0;
}

/**
 * Applies Belief gain to Mana & maxMana while preserving overflow when unlocking a higher Mana tier.
 */
export function applyBeliefGain(state, rawAmount) {
  const amount = Math.max(0, Number.isFinite(rawAmount) ? rawAmount : 0);
  if (amount <= 0) {
    return {
      mana: state.mana,
      maxMana: state.maxMana,
      totalBelief: state.totalBelief,
      expanded: false,
    };
  }

  let maxMana = Math.max(100, Math.min(MAX_MANA_CAP, state.maxMana || 100));
  const totalBelief = Math.max(0, (state.totalBelief || 0) + amount);
  let mana = Math.max(0, (state.mana || 0) + amount);
  let expanded = false;

  while (mana >= maxMana && maxMana < MAX_MANA_CAP) {
    maxMana = Math.min(MAX_MANA_CAP, maxMana + MANA_TIER_STEP);
    expanded = true;
  }

  mana = Math.min(maxMana, mana);
  return { mana, maxMana, totalBelief, expanded };
}

/**
 * Computes Evil Fear Belief gained when villagers panic (from Fire or Wolf Roar).
 * Rewards tyrannical playstyles with Mana without breaking balance.
 */
export function computeFearBeliefFromPanic(panickedCount, alignment, baseCap = 12) {
  const count = Math.max(0, Math.floor(panickedCount || 0));
  if (count <= 0) return 0;
  const evilBonus = alignment <= -20 ? 1.35 : 1.0;
  const perVillager = 3;
  return Math.min(baseCap, Math.round(count * perVillager * evilBonus));
}

/**
 * Resolves a single villager construction tick.
 * Requires wood (>= 2) to advance building progress so wood economy truly matters.
 */
export function resolveBuildTick({ villageWood, progress, maxProgress, isBuilder, schoolBonus = 0 }) {
  const wood = Math.max(0, Math.floor(villageWood || 0));
  const curProgress = Math.max(0, progress || 0);
  const targetMax = Math.max(1, maxProgress || 100);

  if (curProgress >= targetMax) {
    return {
      worked: false,
      needsWood: false,
      woodCost: 0,
      nextWood: wood,
      nextProgress: targetMax,
      completed: false,
    };
  }

  const woodCost = 2;
  if (wood < woodCost) {
    return {
      worked: false,
      needsWood: true,
      woodCost: 0,
      nextWood: wood,
      nextProgress: curProgress,
      completed: false,
    };
  }

  const extra = Math.max(0, Math.round(schoolBonus || 0));
  const gain = (isBuilder ? 11 : 8) + extra;
  const nextProgress = Math.min(targetMax, curProgress + gain);
  return {
    worked: true,
    needsWood: false,
    woodCost,
    nextWood: wood - woodCost,
    nextProgress,
    completed: nextProgress >= targetMax,
  };
}

/**
 * Resolves a villager eating attempt from the Granary.
 * Supports partial rations when stock is low (1..cost-1) so food never silently vanishes,
 * and avoids energy-drain ping-pong loops when Granary is empty.
 */
export function resolveEatAction({ villageFood, hunger, energy, foodConsumeMult = 1.0 }) {
  const food = Math.max(0, Math.floor(villageFood || 0));
  const fullCost = Math.max(1, Math.round(8 * (foodConsumeMult || 1.0)));

  if (food >= fullCost) {
    return {
      ate: true,
      partial: false,
      consumed: fullCost,
      nextFood: food - fullCost,
      nextHunger: Math.max(0, hunger - 48),
      nextEnergy: energy,
      faithGain: 5,
    };
  }

  if (food > 0) {
    const ratio = food / fullCost;
    return {
      ate: true,
      partial: true,
      consumed: food,
      nextFood: 0,
      nextHunger: Math.max(0, hunger - Math.round(48 * ratio)),
      nextEnergy: energy,
      faithGain: 2,
    };
  }

  return {
    ate: false,
    partial: false,
    consumed: 0,
    nextFood: 0,
    nextHunger: hunger,
    nextEnergy: Math.max(15, energy - 10),
    faithGain: 0,
  };
}

/**
 * Checks whether a point overlaps any farm rectangle (with safety padding).
 */
export function isPointInsideAnyFarm(x, y, farms, padding = 28) {
  if (!Array.isArray(farms)) return false;
  for (let i = 0; i < farms.length; i++) {
    const f = farms[i];
    const halfW = (f.w || 140) * 0.5 + padding;
    const halfH = (f.h || 76) * 0.5 + padding;
    if (Math.abs(x - f.x) <= halfW && Math.abs(y - f.y) <= halfH) {
      return true;
    }
  }
  return false;
}

/**
 * Computes Alignment-tinted Influence Ring RGBA palette (Good = gold/cyan, Neutral = cyan/cream, Evil = crimson/violet).
 */
export function getInfluenceRingColors(alignment, pulseAlpha) {
  const a = Number.isFinite(alignment) ? alignment : 0;
  const outerAlpha = Math.max(0, Math.min(0.9, pulseAlpha * 0.45)).toFixed(2);
  const innerAlpha = Math.max(0, Math.min(0.92, pulseAlpha + 0.22)).toFixed(2);

  if (a >= 25) {
    return {
      outer: `rgba(255, 232, 130, ${outerAlpha})`,
      inner: `rgba(255, 248, 190, ${innerAlpha})`,
    };
  }
  if (a <= -25) {
    return {
      outer: `rgba(220, 48, 86, ${outerAlpha})`,
      inner: `rgba(255, 128, 148, ${innerAlpha})`,
    };
  }
  return {
    outer: `rgba(128, 245, 255, ${outerAlpha})`,
    inner: `rgba(255, 246, 186, ${innerAlpha})`,
  };
}

const ACTION_LABELS_VI = Object.freeze({
  help_gather: 'Gom tài nguyên',
  help_build: 'Giúp xây dựng',
  entertain: 'Vui đùa với dân',
  steal_food: 'Trộm lương thực',
  scare_villager: 'Dọa dân làng',
});

export function getCreatureActionLabel(action) {
  return ACTION_LABELS_VI[action] || 'Tự do';
}

/**
 * Pure non-RPG living personality summary for the White Wolf hover card.
 * Zero RPG stats/levels: strictly biological maturity, behavioral archetype, mood, and top habit.
 */
export function getWolfPersonalitySummary(creature) {
  if (!creature) {
    return {
      stageLabel: 'Sói Trắng',
      archetypeLabel: 'Hoang Dã',
      moodLabel: 'Bình tĩnh',
      topHabitLabel: 'Khám phá',
      accentColor: '#b3e5fc',
    };
  }

  const stage = creature.growthStage || 'cub';
  const stageLabel =
    stage === 'titan'
      ? 'Đại Thần Sói'
      : stage === 'adult'
        ? 'Sói Trưởng Thành'
        : stage === 'adolescent'
          ? 'Sói Thiếu Niên'
          : 'Sói Con';

  const arch = creature.archetype || 'neutral';
  let archetypeLabel = 'Hoang Dã';
  let accentColor = '#b3e5fc';
  if (arch === 'guardian') {
    archetypeLabel = 'Hộ Vệ';
    accentColor = '#ffe082';
  } else if (arch === 'trickster') {
    archetypeLabel = 'Tinh Nghịch';
    accentColor = '#69f0ae';
  } else if (arch === 'tyrant') {
    archetypeLabel = 'Bạo Chúa';
    accentColor = '#ff8a80';
  }

  const mood = typeof creature.mood === 'number' ? creature.mood : 0.6;
  const moodLabel = mood >= 0.72 ? 'Vui vẻ' : mood <= 0.32 ? 'Buồn bã' : 'Ổn định';

  let topKey = 'entertain';
  let topVal = -1;
  const w = creature.weights;
  if (w) {
    const keys = ['help_gather', 'help_build', 'entertain', 'steal_food', 'scare_villager'];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof w[k] === 'number' && w[k] > topVal) {
        topVal = w[k];
        topKey = k;
      }
    }
  }

  return {
    stageLabel,
    archetypeLabel,
    moodLabel,
    topHabitLabel: getCreatureActionLabel(topKey),
    accentColor,
  };
}

/**
 * Computes live drop-target preview when holding a resource or villager with the God Hand.
 * Writes directly into `out` when provided so hot render loops allocate zero heap objects.
 */
export function computeDropPreviewAction(params, out = null) {
  const res = out || {
    active: false,
    kind: null,
    label: '',
    color: '#ffe082',
    targetX: 0,
    targetY: 0,
    radius: 36,
  };
  res.active = false;
  res.kind = null;
  res.label = '';

  const { grabbedType, grabbedKind, x, y, buildings, farms, resources, creature } = params;

  if (grabbedType === 'resource') {
    // 1. Feeding the White Wolf with Food
    if (grabbedKind === 'food' && creature) {
      const feedDist = Math.max(105, (creature.hitRadius || 30) * 2.5);
      if (Math.hypot(x - creature.x, y - creature.y) <= feedDist) {
        res.active = true;
        res.kind = 'feed_wolf';
        res.label = 'Cho Sói ăn!';
        res.color = '#ff80ab';
        res.targetX = creature.x;
        res.targetY = creature.y;
        res.radius = Math.max(36, (creature.hitRadius || 32) * 1.15);
        return res;
      }
    }

    // 2. Delivering wood/stone to an unfinished building
    if ((grabbedKind === 'wood' || grabbedKind === 'stone') && Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (!b.built && Math.hypot(x - b.x, y - b.y) <= 95) {
          res.active = true;
          res.kind = 'build';
          res.label = '+25% Xây';
          res.color = '#ffe082';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 36) * 1.35;
          return res;
        }
      }
    }

    // 3. Delivering food/wood/stone to the Granary
    if (Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (b.type === 'granary' && Math.hypot(x - b.x, y - b.y) <= 95) {
          res.active = true;
          res.kind = 'store';
          res.label =
            grabbedKind === 'food' ? '+35 Lương' : grabbedKind === 'wood' ? '+18 Gỗ' : '+15 Đá';
          res.color =
            grabbedKind === 'food' ? '#ffd54f' : grabbedKind === 'wood' ? '#e6b87a' : '#80f5ff';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 36) * 1.35;
          return res;
        }
      }
    }

    // 4. Divine Offering / Tribute at built Shrine or Altar (Black & White inspired!)
    if (Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (b.built && (b.type === 'shrine' || b.type === 'altar') && Math.hypot(x - b.x, y - b.y) <= 95) {
          const reward = computeOfferingReward(grabbedKind, b.type === 'altar');
          res.active = true;
          res.kind = 'offer_shrine';
          res.label = `+${reward.mana} Hiến Tế`;
          res.color = '#e1bee7';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 38) * 1.4;
          return res;
        }
      }
    }

    return res;
  }

  if (grabbedType === 'villager') {
    // 1. Unfinished building -> Disciple Builder
    if (Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (!b.built && Math.hypot(x - b.x, y - b.y) <= 105) {
          res.active = true;
          res.kind = 'disciple_build';
          res.label = 'Thợ xây';
          res.color = '#ffe082';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 36) * 1.3;
          return res;
        }
      }
    }

    // 2. Farm bed -> Disciple Farmer
    if (Array.isArray(farms)) {
      for (let i = 0; i < farms.length; i++) {
        const f = farms[i];
        if (Math.hypot(x - f.x, y - f.y) <= 105) {
          res.active = true;
          res.kind = 'disciple_farm';
          res.label = 'Nông dân';
          res.color = '#ffd54f';
          res.targetX = f.x;
          res.targetY = f.y;
          res.radius = 64;
          return res;
        }
      }
    }

    // 3. Nearest mature tree or stone ore -> Disciple Lumberjack / Miner
    if (Array.isArray(resources)) {
      let best = null;
      let bestD = 92;
      for (let i = 0; i < resources.length; i++) {
        const r = resources[i];
        if (r.grabbed || r.inWater) continue;
        if (r.kind !== 'wood' && r.kind !== 'stone') continue;
        if (r.kind === 'wood' && r.stage === 'stump') continue;
        const d = Math.hypot(x - r.x, y - r.y);
        if (d < bestD) {
          bestD = d;
          best = r;
        }
      }
      if (best) {
        res.active = true;
        res.kind = best.kind === 'wood' ? 'disciple_wood' : 'disciple_stone';
        res.label = best.kind === 'wood' ? 'Tiều phu' : 'Thợ mỏ';
        res.color = best.kind === 'wood' ? '#a5d6a7' : '#80f5ff';
        res.targetX = best.x;
        res.targetY = best.y;
        res.radius = (best.hitRadius || 24) * 1.3;
        return res;
      }
    }
  }

  return res;
}

/**
 * Formats crisp Vietnamese atmospheric banners for Seasons, World Events, and Wolf Milestones.
 */
export function getWorldBannerInfo(kind, payload = {}) {
  if (kind === 'season') {
    const names = {
      spring: { title: 'Mùa Xuân', color: '#f48fb1' },
      summer: { title: 'Mùa Hạ', color: '#ffd54f' },
      autumn: { title: 'Mùa Thu', color: '#ffab40' },
      winter: { title: 'Mùa Đông', color: '#81d4fa' },
    };
    const info = names[payload.name] || names.spring;
    return {
      text: `${info.title} • Năm ${payload.year || 1}`,
      color: info.color,
    };
  }
  if (kind === 'event_storm') {
    return {
      text: payload.phase === 'telegraph' ? 'Mây bão đang kéo đến...' : 'Cơn Bão Đổ Bộ!',
      color: '#80f5ff',
    };
  }
  if (kind === 'event_boat') {
    return {
      text: payload.phase === 'telegraph' ? 'Thuyền thương nhân sắp cập bến...' : 'Thuyền Hàng Tiếp Tế!',
      color: '#ffe082',
    };
  }
  if (kind === 'event_festival') {
    return {
      text: 'Lễ Hội Cầu Mùa! (+Mana)',
      color: '#ffd54f',
    };
  }
  if (kind === 'wolf_evolved') {
    const stageText =
      payload.stage === 'titan'
        ? 'Đại Thần Sói Khổng Lồ!'
        : payload.stage === 'adult'
          ? 'Sói Trắng Trưởng Thành!'
          : 'Sói Trắng Đứng Hai Chân!';
    return { text: stageText, color: '#ffe885' };
  }
  if (kind === 'wolf_archetype') {
    const map = {
      guardian: { text: 'Sói Trắng trở thành Hộ Vệ!', color: '#ffe082' },
      trickster: { text: 'Sói Trắng hóa Tinh Nghịch!', color: '#69f0ae' },
      tyrant: { text: 'Sói Trắng hóa Bạo Chúa!', color: '#ff8a80' },
      neutral: { text: 'Sói Trắng trở lại Hoang Dã', color: '#b3e5fc' },
    };
    return map[payload.archetype] || map.neutral;
  }
  if (kind === 'wonder_completed') {
    return {
      text: 'Kỳ Quan Hoàn Thành! Đỉnh Cao Ngôi Làng!',
      color: '#ffe885',
    };
  }
  if (kind === 'landmark_completed') {
    const labels = {
      windmill: { text: 'Cối Xay Gió hoàn thành! (+Lương tự động)', color: '#ffd54f' },
      market: { text: 'Chợ Làng mở cửa! (+25% Niềm Tin)', color: '#ffab91' },
      mine_tunnel: { text: 'Hầm Mỏ hoạt động! (+Đá tự động)', color: '#80f5ff' },
      school: { text: 'Trường Học khai giảng! (Sói học nhanh hơn)', color: '#69f0ae' },
      altar: { text: 'Tế Đàn hoàn thành! (+Niềm Tin định kỳ)', color: '#b3e5fc' },
    };
    return labels[payload.type] || null;
  }
  if (kind === 'wish_completed') {
    return {
      text: `Đáp Ứng Thỉnh Cầu: ${payload.title || 'Nguyện Ước'} (+${payload.belief || 28} Mana)`,
      color: '#ffe885',
    };
  }
  if (kind === 'synergy_steam') {
    return {
      text: 'Hơi Nước Màu Mỡ! Ruộng xanh tốt (+10 Mana)',
      color: '#b2ebf2',
    };
  }
  if (kind === 'synergy_bloom') {
    return {
      text: 'Đại Rừng Sinh Sôi! (+12 Mana)',
      color: '#b9f6ca',
    };
  }
  return null;
}

/**
 * Computes Belief/Mana & Alignment reward for sacrificing a resource at the Shrine or Altar.
 */
export function computeOfferingReward(resourceKind, isAltar = false) {
  const baseMana = resourceKind === 'stone' ? 28 : resourceKind === 'food' ? 24 : 22;
  const mana = isAltar ? Math.round(baseMana * 1.25) : baseMana;
  return {
    mana,
    alignmentDelta: 3,
  };
}

/**
 * Generates an optional Black & White-inspired Village Prayer Scroll wish suited to current world state.
 */
export function createVillageWish({ seasonName = 'spring', moisture = 0.6, matureTrees = 8, villageFood = 55, seed = 0 }) {
  const candidates = [];
  if (seasonName === 'winter') {
    candidates.push({
      kind: 'campfire',
      title: 'Đốt Lửa Sưởi Ấm',
      hint: 'Vẽ Lửa (Z/V) lên đất trống',
      rewardBelief: 30,
      accent: '#ffab91',
    });
  }
  if (moisture < 0.55 || seasonName === 'summer') {
    candidates.push({
      kind: 'rain',
      title: 'Cầu Mưa Cho Ruộng',
      hint: 'Vẽ Mưa (O) tưới đồng ruộng',
      rewardBelief: 28,
      accent: '#80f5ff',
    });
  }
  if (matureTrees <= 7 || seasonName === 'spring') {
    candidates.push({
      kind: 'forest',
      title: 'Ươm Mầm Rừng Xanh',
      hint: 'Vẽ Rừng (△) trồng thêm cây',
      rewardBelief: 28,
      accent: '#76ff03',
    });
  }
  if (villageFood < 45) {
    candidates.push({
      kind: 'granary',
      title: 'Tiếp Tế Kho Lương',
      hint: 'Thả tài nguyên vào Kho Lương',
      rewardBelief: 26,
      accent: '#ffd54f',
    });
  }
  candidates.push(
    {
      kind: 'offering',
      title: 'Hiến Tế Đền Thờ',
      hint: 'Thả gỗ/đá/lương vào Đền Thờ',
      rewardBelief: 28,
      accent: '#e1bee7',
    },
    {
      kind: 'pet_wolf',
      title: 'Vỗ Về Thần Thú',
      hint: 'Xoa đầu hoặc cho Sói Trắng ăn',
      rewardBelief: 26,
      accent: '#ff80ab',
    }
  );

  const idx = Math.abs(Math.floor(seed)) % candidates.length;
  return candidates[idx];
}

/**
 * Checks whether an incoming gameplay event fulfills the active Village Prayer Scroll.
 */
export function checkWishFulfilled(activeWishKind, eventKind) {
  if (!activeWishKind || !eventKind) return false;
  return activeWishKind === eventKind;
}

/**
 * Computes rich 4-phase Day/Dawn/Dusk/Night atmospheric lighting from cyclic time (period = 150s).
 * Writes into optional `out` object to avoid per-frame allocations.
 */
export function computeDayLighting(timeSec, out = null) {
  const res = out || {
    phase: 'day',
    nightAlpha: 0,
    warmAlpha: 0,
    warmColor: 'rgba(255, 160, 86, 0)',
    lanternAlpha: 0,
    starAlpha: 0,
  };
  const cycle = ((Number.isFinite(timeSec) ? timeSec : 0) % 150) / 150; // 0..1

  // 0.00..0.10 Dawn, 0.10..0.56 Day, 0.56..0.70 Golden Dusk, 0.70..0.94 Night, 0.94..1.00 Pre-Dawn
  let night = 0;
  let warm = 0;
  let phase = 'day';
  let warmColor = 'rgba(255, 160, 86, 0)';

  if (cycle < 0.1) {
    phase = 'dawn';
    const k = Math.sin((cycle / 0.1) * Math.PI);
    warm = k * 0.095;
    night = (1 - cycle / 0.1) * 0.12;
    warmColor = `rgba(255, 190, 148, ${warm.toFixed(3)})`;
  } else if (cycle < 0.56) {
    phase = 'day';
    warm = 0;
    night = 0;
  } else if (cycle < 0.7) {
    phase = 'dusk';
    const t = (cycle - 0.56) / 0.14;
    warm = Math.sin(t * Math.PI) * 0.14;
    night = Math.max(0, (t - 0.45) / 0.55) * 0.13;
    warmColor = `rgba(255, 138, 66, ${warm.toFixed(3)})`;
  } else if (cycle < 0.94) {
    phase = 'night';
    const t = (cycle - 0.7) / 0.24;
    const bell = Math.sin(t * Math.PI);
    night = 0.13 + bell * 0.06;
    warm = 0;
  } else {
    phase = 'dawn';
    const t = (cycle - 0.94) / 0.06;
    night = 0.13 * (1 - t * 0.2);
    warm = t * 0.04;
    warmColor = `rgba(255, 184, 140, ${warm.toFixed(3)})`;
  }

  res.phase = phase;
  res.nightAlpha = Math.max(0, Math.min(0.19, night));
  res.warmAlpha = warm;
  res.warmColor = warmColor;
  res.lanternAlpha = Math.max(0, Math.min(0.42, (night + warm * 0.55) * 2.1));
  res.starAlpha = night > 0.09 ? Math.min(0.88, (night - 0.09) * 8.5) : 0;
  return res;
}

export const LANDMARK_TYPES = Object.freeze([
  'shrine',
  'granary',
  'windmill',
  'market',
  'mine_tunnel',
  'school',
  'altar',
  'wonder',
]);

/**
 * Computes active non-RPG living-world bonuses from built village landmarks.
 */
export function computeLandmarkBonuses(buildings) {
  let hasMarket = false;
  let hasSchool = false;
  let hasMineTunnel = false;
  let hasWonder = false;
  const seen = new Set();

  if (Array.isArray(buildings)) {
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b || !b.built) continue;
      if (LANDMARK_TYPES.includes(b.type)) {
        seen.add(b.type);
      }
      if (b.type === 'market') hasMarket = true;
      else if (b.type === 'school') hasSchool = true;
      else if (b.type === 'mine_tunnel') hasMineTunnel = true;
      else if (b.type === 'wonder') hasWonder = true;
    }
  }

  return {
    hasMarket,
    hasSchool,
    hasMineTunnel,
    hasWonder,
    prayMultBonus: hasMarket ? 1.25 : 1.0,
    wolfLearnMult: hasSchool ? 1.35 : 1.0,
    buildBonus: hasSchool ? 2 : 0,
    passiveStone: hasMineTunnel ? 2 : 0,
    landmarksBuilt: seen.size,
    landmarksTotal: LANDMARK_TYPES.length,
  };
}

/**
 * Maps Good/Evil alignment (-100..+100) to a living Vietnamese deity title.
 */
export function getAlignmentTitle(alignment) {
  const a = Number.isFinite(alignment) ? alignment : 0;
  if (a >= 45) return { label: 'Thần Ánh Sáng', color: '#ffe082' };
  if (a >= 15) return { label: 'Thần Nhân Từ', color: '#fff59d' };
  if (a <= -45) return { label: 'Thần Bóng Tối', color: '#ff8a80' };
  if (a <= -15) return { label: 'Thần Nghiêm Khắc', color: '#ffab91' };
  return { label: 'Thần Cân Bằng', color: '#80f5ff' };
}

/**
 * Returns crisp Vietnamese contextual hover details for any island building.
 */
export function getBuildingHoverSummary(building, villageFood = 0) {
  if (!building) return null;
  const meta = {
    shrine: {
      title: 'Đền Thờ',
      detail: 'Thả tài nguyên để Hiến Tế (+Mana) & mở rộng Vùng Ảnh Hưởng',
      color: '#80f5ff',
    },
    granary: {
      title: 'Kho Lương',
      detail: `Dự trữ ${Math.max(0, Math.floor(villageFood))} lương thực • Thả tài nguyên vào đây`,
      color: '#ffd54f',
    },
    house: {
      title: 'Nhà Dân',
      detail: 'Tăng sức chứa làng (+4 dân) & giữ ấm mùa Đông',
      color: '#ffe082',
    },
    windmill: {
      title: 'Cối Xay Gió',
      detail: 'Tự động xay thêm lương thực theo mùa',
      color: '#ffd54f',
    },
    market: {
      title: 'Chợ Làng',
      detail: 'Ngôi làng nhộn nhịp • +25% Niềm Tin cầu nguyện',
      color: '#ffab91',
    },
    mine_tunnel: {
      title: 'Hầm Mỏ',
      detail: 'Tự động khai thác Đá cho công trình mới',
      color: '#80f5ff',
    },
    school: {
      title: 'Trường Học',
      detail: 'Sói học nhanh hơn (+35%) & dân xây nhanh hơn',
      color: '#69f0ae',
    },
    altar: {
      title: 'Tế Đàn',
      detail: 'Hiến tế nhận +25% Mana & tự sinh Niềm Tin định kỳ',
      color: '#b3e5fc',
    },
    wonder: {
      title: 'Kỳ Quan Thần Thánh',
      detail: 'Biểu tượng rực rỡ nhất của cả hòn đảo!',
      color: '#ffe885',
    },
    boat: {
      title: 'Bến Thuyền',
      detail: 'Nơi thuyền thương nhân cập bến tiếp tế',
      color: '#90caf9',
    },
  };

  const info = meta[building.type] || {
    title: 'Công trình',
    detail: 'Công trình của ngôi làng',
    color: '#ffe082',
  };

  if (!building.built) {
    const pct = Math.max(
      0,
      Math.min(100, Math.round(((building.progress || 0) / Math.max(1, building.maxProgress || 100)) * 100))
    );
    return {
      title: `${info.title} • Đang xây ${pct}%`,
      detail: 'Thả gỗ/đá hoặc dân làng để xây nhanh hơn',
      accentColor: '#ffe082',
    };
  }

  return {
    title: info.title,
    detail: info.detail,
    accentColor: info.color,
  };
}

/**
 * Aggregates clean non-RPG village chronicle stats for the Pause modal / Wonder milestone view.
 */
export function getVillageMilestoneSummary({
  buildings,
  alignment,
  creature,
  season,
  villagersCount,
  housingCap,
  wishesFulfilled = 0,
}) {
  const bonuses = computeLandmarkBonuses(buildings);
  const deity = getAlignmentTitle(alignment);
  const wolf = getWolfPersonalitySummary(creature);
  return {
    year: season && season.year ? season.year : 1,
    popText: `${villagersCount || 0}/${housingCap || 8}`,
    deityLabel: deity.label,
    deityColor: deity.color,
    landmarksBuilt: bonuses.landmarksBuilt,
    landmarksTotal: bonuses.landmarksTotal,
    wonderBuilt: bonuses.hasWonder,
    wishesFulfilled: Math.max(0, Math.floor(wishesFulfilled || 0)),
    wolfTitle: `${wolf.stageLabel} • ${wolf.archetypeLabel}`,
    wolfColor: wolf.accentColor,
  };
}


