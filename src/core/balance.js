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

export const LEASH_MODES = Object.freeze(['none', 'learning', 'compassion', 'aggression']);

const LEASH_META_MAP = Object.freeze({
  none: Object.freeze({
    mode: 'none',
    label: 'Tháo dây',
    shortLabel: 'Tự do',
    color: '#b0bec5',
    glow: 'rgba(176, 190, 197, 0.35)',
    learnMult: 1.0,
    hint: 'Sói tự quyết định theo bản tính',
  }),
  learning: Object.freeze({
    mode: 'learning',
    label: 'Dây Học Hỏi',
    shortLabel: 'Học Hỏi',
    color: '#80f5ff',
    glow: 'rgba(128, 245, 255, 0.6)',
    learnMult: 1.4,
    hint: 'Dẫn Sói quan sát & học nhanh (+40%)',
  }),
  compassion: Object.freeze({
    mode: 'compassion',
    label: 'Dây Nhân Từ',
    shortLabel: 'Nhân Từ',
    color: '#ffe082',
    glow: 'rgba(255, 224, 130, 0.62)',
    learnMult: 1.4,
    hint: 'Hướng Sói giúp làng, xây nhà & bảo vệ dân',
  }),
  aggression: Object.freeze({
    mode: 'aggression',
    label: 'Dây Hung Dữ',
    shortLabel: 'Hung Dữ',
    color: '#ff5252',
    glow: 'rgba(255, 82, 82, 0.62)',
    learnMult: 1.4,
    hint: 'Hướng Sói gầm dọa, gieo sợ hãi & phá phách',
  }),
});

export function cycleLeashMode(current) {
  const idx = LEASH_MODES.indexOf(current);
  if (idx < 0) return 'learning';
  return LEASH_MODES[(idx + 1) % LEASH_MODES.length];
}

export function getLeashMeta(mode) {
  return LEASH_META_MAP[mode] || LEASH_META_MAP.none;
}

/**
 * Computes Worship Circle Dance resonance bonus around Shrine / Altar / Wonder.
 */
export function computeWorshipDanceBonus(dancersCount) {
  const dancers = Math.max(0, Math.floor(dancersCount || 0));
  const active = dancers >= 2;
  const multiplier = active ? Number((1 + Math.min(0.6, (dancers - 1) * 0.25)).toFixed(2)) : 1.0;
  return { active, dancers, multiplier };
}

/**
 * Classifies villager internal emotional memory (-100 Terrified .. +100 Devout).
 */
export function classifyVillagerEmotion(emotion) {
  const e = Number.isFinite(emotion) ? emotion : 0;
  if (e >= 45) {
    return { key: 'devout', label: 'Kính Ngưỡng', color: '#ffe082', workMult: 1.18, isFearful: false };
  }
  if (e >= 12) {
    return { key: 'happy', label: 'Vui Vẻ', color: '#a5d6a7', workMult: 1.06, isFearful: false };
  }
  if (e <= -45) {
    return { key: 'terrified', label: 'Khiếp Sợ', color: '#ff8a80', workMult: 1.22, isFearful: true };
  }
  if (e <= -15) {
    return { key: 'anxious', label: 'Lo Âu', color: '#ffab91', workMult: 0.95, isFearful: true };
  }
  return { key: 'calm', label: 'Bình Thản', color: '#b3e5fc', workMult: 1.0, isFearful: false };
}

const DISCIPLE_ROLE_LABELS = Object.freeze({
  build: { label: 'Môn đồ Thợ Xây', color: '#ffe082' },
  farm: { label: 'Môn đồ Nông Dân', color: '#ffd54f' },
  wood: { label: 'Môn đồ Tiều Phu', color: '#a5d6a7' },
  stone: { label: 'Môn đồ Thợ Mỏ', color: '#80f5ff' },
  breeder: { label: 'Môn đồ Sinh Sản', color: '#ff80ab' },
  worship: { label: 'Môn đồ Cúng Tế', color: '#80f5ff' },
});

const VILLAGER_TASK_LABELS = Object.freeze({
  farm: 'Đang canh tác đồng ruộng',
  Farm: 'Đang canh tác đồng ruộng',
  gather_wood: 'Đang đốn gỗ cho làng',
  GatherWood: 'Đang đốn gỗ cho làng',
  gather_stone: 'Đang khai thác đá quý',
  GatherStone: 'Đang khai thác đá quý',
  build: 'Đang xây dựng công trình',
  Build: 'Đang xây dựng công trình',
  eat: 'Đang dùng bữa ở Kho Lương',
  Eat: 'Đang dùng bữa ở Kho Lương',
  sleep: 'Đang nghỉ ngơi lấy sức',
  Sleep: 'Đang nghỉ ngơi lấy sức',
  pray: 'Đang thành tâm cầu nguyện',
  Pray: 'Đang thành tâm cầu nguyện',
  social: 'Đang trò chuyện vui vẻ',
  Social: 'Đang trò chuyện vui vẻ',
  shelter: 'Đang trú ẩn tránh bão',
  Shelter: 'Đang trú ẩn tránh bão',
  flee: 'Đang hoảng loạn bỏ chạy',
  Flee: 'Đang hoảng loạn bỏ chạy',
  grabbed: 'Đang trong Bàn Tay Thần',
  Grabbed: 'Đang trong Bàn Tay Thần',
  idle: 'Đang dạo quanh ngôi làng',
  Idle: 'Đang dạo quanh ngôi làng',
});

/**
 * Pure non-RPG contextual hover summary for any Villager.
 */
export function getVillagerHoverSummary(villager) {
  if (!villager) return null;
  const roleInfo =
    villager.discipleTimer > 0 && villager.discipleRole && DISCIPLE_ROLE_LABELS[villager.discipleRole]
      ? DISCIPLE_ROLE_LABELS[villager.discipleRole]
      : { label: villager.gender === 'female' ? 'Nữ Dân Làng' : 'Nam Dân Làng', color: '#e0f7fa' };

  const emo = classifyVillagerEmotion(villager.emotion);
  let taskLabel = VILLAGER_TASK_LABELS[villager.state] || 'Đang sinh hoạt trong làng';
  if ((villager.state === 'pray' || villager.state === 'Pray') && villager.inWorshipCircle) {
    taskLabel = 'Đang múa vòng tròn cầu nguyện';
  } else if (
    villager.discipleRole === 'breeder' &&
    villager.discipleTimer > 0 &&
    (villager.state === 'social' || villager.state === 'Social')
  ) {
    taskLabel = 'Đang kết đôi lập gia đình';
  }

  return {
    title: roleInfo.label,
    roleLabel: roleInfo.label,
    emotionLabel: emo.label,
    emotionColor: emo.color,
    taskLabel,
    accentColor: roleInfo.color,
  };
}

const GOOD_WOLF_ACTIONS = Object.freeze({
  help_gather: true,
  help_build: true,
  entertain: true,
});

const BAD_WOLF_ACTIONS = Object.freeze({
  steal_food: true,
  scare_villager: true,
});

/**
 * Picks the most accurate recent action from the White Wolf's 3-slot sliding memory ring (14s window)
 * so petting prefers recent good deeds and slapping prefers recent misdeeds.
 */
export function selectSlidingMemoryAction(memoryRing, isReward) {
  if (!Array.isArray(memoryRing) || memoryRing.length === 0) {
    return { action: null, index: -1 };
  }

  let bestMatchIdx = -1;
  let bestMatchTime = -1;
  let bestAnyIdx = -1;
  let bestAnyTime = -1;

  for (let i = 0; i < memoryRing.length; i++) {
    const slot = memoryRing[i];
    if (!slot || !slot.action || !(slot.timeLeft > 0)) continue;
    if (slot.timeLeft > bestAnyTime) {
      bestAnyTime = slot.timeLeft;
      bestAnyIdx = i;
    }
    const matches = isReward ? Boolean(GOOD_WOLF_ACTIONS[slot.action]) : Boolean(BAD_WOLF_ACTIONS[slot.action]);
    if (matches && slot.timeLeft > bestMatchTime) {
      bestMatchTime = slot.timeLeft;
      bestMatchIdx = i;
    }
  }

  const chosenIdx = bestMatchIdx >= 0 ? bestMatchIdx : bestAnyIdx;
  if (chosenIdx < 0) return { action: null, index: -1 };
  return { action: memoryRing[chosenIdx].action, index: chosenIdx };
}

/**
 * Pure Zero-GC BDI (Beliefs – Desires – Intentions) evaluator for the White Wolf.
 * Writes directly into `out` when supplied so hot update loops allocate zero heap objects.
 */
export function evaluateCreatureBDI(params, out = null) {
  const res = out || {
    topAction: 'entertain',
    topDrive: 'habit',
    scores: {
      help_gather: 0,
      help_build: 0,
      entertain: 0,
      steal_food: 0,
      scare_villager: 0,
    },
  };
  const sc = res.scores;
  const w = params.weights || {};
  const d = params.desires || {};
  const leashMode = params.leashMode || 'none';
  const archetype = params.archetype || 'neutral';
  const alignment = Number.isFinite(params.alignment) ? params.alignment : 0;
  const hunger = Math.max(0, Math.min(100, Number.isFinite(d.hunger) ? d.hunger : 25));
  const fatigue = Math.max(0, Math.min(100, Number.isFinite(d.fatigue) ? d.fatigue : 15));
  const boredom = Math.max(0, Math.min(100, Number.isFinite(d.boredom) ? d.boredom : 20));
  const affection = Math.max(0, Math.min(100, Number.isFinite(d.affection) ? d.affection : 60));

  // Base Beliefs (learned habit weights)
  let sGather = Math.max(4, Number.isFinite(w.help_gather) ? w.help_gather : 35);
  let sBuild = Math.max(4, Number.isFinite(w.help_build) ? w.help_build : 30);
  let sEntertain = Math.max(4, Number.isFinite(w.entertain) ? w.entertain : 30);
  let sSteal = Math.max(4, Number.isFinite(w.steal_food) ? w.steal_food : 20);
  let sScare = Math.max(4, Number.isFinite(w.scare_villager) ? w.scare_villager : 16);

  // Biological Desires
  if (hunger >= 55) {
    const hFactor = (hunger - 55) / 45; // 0..1
    sSteal += 26 * hFactor;
    sGather += 10 * hFactor;
  } else if (hunger <= 20) {
    sSteal *= 0.65;
  }

  if (boredom >= 50) {
    const bFactor = (boredom - 50) / 50;
    sEntertain += 24 * bFactor;
    if (archetype === 'tyrant' || leashMode === 'aggression') {
      sScare += 18 * bFactor;
    }
  }

  if (fatigue >= 65) {
    const fPenalty = 1 - ((fatigue - 65) / 35) * 0.45;
    sBuild *= fPenalty;
    sGather *= fPenalty;
  }

  if (affection >= 70) {
    sGather += 8;
    sBuild += 8;
    sEntertain += 10;
    sScare *= 0.72;
  } else if (affection <= 28) {
    sScare += 14;
    sSteal += 10;
    sEntertain *= 0.7;
  }

  // Alignment & Archetype lean
  if (alignment >= 25 || archetype === 'guardian') {
    sGather += 6;
    sBuild += 8;
    sScare *= 0.75;
  } else if (alignment <= -25 || archetype === 'tyrant') {
    sScare += 12;
    sSteal += 8;
  }

  // Divine Leash Mode Influence (B&W 1 & 2 core pillar)
  if (leashMode === 'compassion') {
    sGather += 26;
    sBuild += 28;
    sEntertain += 22;
    sSteal = Math.max(2, sSteal - 24);
    sScare = Math.max(2, sScare - 26);
  } else if (leashMode === 'aggression') {
    sScare += 32;
    sSteal += 22;
    sGather = Math.max(2, sGather - 20);
    sBuild = Math.max(2, sBuild - 22);
    sEntertain = Math.max(2, sEntertain - 18);
  } else if (leashMode === 'learning') {
    if (params.hasUnfinished) sBuild += 14;
    if ((params.villageFood || 0) < 40 || (params.villageWood || 0) < 20) sGather += 14;
    sEntertain += 8;
  }

  // World Context Availability
  if ((params.villageFood || 0) < 35 || (params.villageWood || 0) < 16) {
    sGather += 14;
  }
  if (!params.hasUnfinished) {
    sBuild = 0;
  }
  if (!params.hasVillagers) {
    sEntertain = 0;
    sScare = 0;
  }
  if ((params.villageFood || 0) <= 6) {
    sSteal *= 0.22;
  }

  sc.help_gather = Math.max(0, Math.round(sGather));
  sc.help_build = Math.max(0, Math.round(sBuild));
  sc.entertain = Math.max(0, Math.round(sEntertain));
  sc.steal_food = Math.max(0, Math.round(sSteal));
  sc.scare_villager = Math.max(0, Math.round(sScare));

  let topAction = 'help_gather';
  let bestScore = sc.help_gather;
  if (sc.help_build > bestScore) {
    bestScore = sc.help_build;
    topAction = 'help_build';
  }
  if (sc.entertain > bestScore) {
    bestScore = sc.entertain;
    topAction = 'entertain';
  }
  if (sc.steal_food > bestScore) {
    bestScore = sc.steal_food;
    topAction = 'steal_food';
  }
  if (sc.scare_villager > bestScore) {
    topAction = 'scare_villager';
  }

  let topDrive = 'habit';
  if (leashMode !== 'none') topDrive = 'leash';
  else if (hunger >= 68) topDrive = 'hunger';
  else if (fatigue >= 72) topDrive = 'fatigue';
  else if (boredom >= 65) topDrive = 'boredom';

  res.topAction = topAction;
  res.topDrive = topDrive;
  return res;
}

const CREATURE_INTENTION_LABELS = Object.freeze({
  wander: 'Tuần tra hòn đảo',
  help_gather: 'Gom tài nguyên cho làng',
  help_build: 'Giúp dân xây công trình',
  entertain: 'Múa vui cho dân làng',
  steal_food: 'Lẻn tìm đồ ăn ở Kho',
  scare_villager: 'Gầm dọa gieo nỗi sợ',
  petted: 'Hưởng thụ vuốt ve',
  slapped: 'Hoảng sợ vì bị răn đe',
  stunned: 'Choáng váng vì bị răn đe',
  eat_food: 'Ăn thức ăn Thần ban',
  eat_fed: 'Ăn thức ăn Thần ban',
  cast_miracle: 'Thi triển Phép màu học được',
  approach_miracle: 'Chạy tới nơi thi triển Phép',
  mini_miracle: 'Thi triển Phép màu học được',
  follow_leash: 'Đi theo Dây Xích Thần',
  rest: 'Nằm nghỉ lấy sức',
  sleep: 'Đang ngủ lấy lại sức',
  approach_sleep: 'Tìm chỗ ấm để nghỉ ngơi',
  hesitate: 'Do dự trước khi nghịch ngợm',
  beg: 'Đang xin Thần vuốt ve',
  curious: 'Đang tò mò quan sát học hỏi',
  afraid: 'Đang hoảng sợ chạy trốn',
  extinguish: 'Chạy đi dập lửa cứu rừng',
  fetch_go: 'Đang chạy nhặt đồ chơi',
  fetch_return: 'Mang đồ chơi về cho Thần',
});

/**
 * Pure non-RPG living personality summary for the White Wolf hover card.
 * Zero RPG stats/levels: strictly biological maturity, behavioral archetype, BDI drives, leash, and memory.
 */
export function getWolfPersonalitySummary(creature) {
  if (!creature) {
    return {
      stageLabel: 'Sói Trắng',
      archetypeLabel: 'Hoang Dã',
      moodLabel: 'Bình tĩnh',
      topHabitLabel: 'Khám phá',
      accentColor: '#b3e5fc',
      leashLabel: 'Tự do',
      leashColor: '#b0bec5',
      intentionLabel: 'Khám phá đảo',
      driveSummary: 'No đủ • Sung sức • Hào hứng',
      lastMemoryLabel: null,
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

  const leashMeta = getLeashMeta(creature.leash ? creature.leash.mode : 'none');
  const d = creature.desires || {};
  const hungerText = (d.hunger || 0) >= 65 ? 'Đang đói' : (d.hunger || 0) <= 22 ? 'No bụng' : 'Bình thường';
  const fatigueVal = typeof d.fatigue === 'number' ? d.fatigue : 100 - (typeof creature.stamina === 'number' ? creature.stamina : 80);
  const fatigueText = fatigueVal >= 65 ? 'Hơi mệt' : 'Sung sức';
  const boredomText = (d.boredom || 0) >= 62 ? 'Buồn chán' : moodLabel;

  let lastMemoryLabel = null;
  if (Array.isArray(creature.memoryRing)) {
    let freshestTime = 0;
    let freshestAction = null;
    for (let i = 0; i < creature.memoryRing.length; i++) {
      const s = creature.memoryRing[i];
      if (s && s.action && s.timeLeft > freshestTime) {
        freshestTime = s.timeLeft;
        freshestAction = s.action;
      }
    }
    if (freshestAction) {
      lastMemoryLabel = getCreatureActionLabel(freshestAction);
    }
  } else if (creature.lastAction && creature.lastActionTimer > 0) {
    lastMemoryLabel = getCreatureActionLabel(creature.lastAction);
  }

  const phaseKey = creature.phase || creature.state;
  let intentionLabel = 'Tuần tra hòn đảo';
  if (
    (phaseKey === 'approach' || phaseKey === 'carry' || phaseKey === 'perform') &&
    creature.currentAction &&
    CREATURE_INTENTION_LABELS[creature.currentAction]
  ) {
    intentionLabel = CREATURE_INTENTION_LABELS[creature.currentAction];
  } else if (phaseKey && CREATURE_INTENTION_LABELS[phaseKey]) {
    intentionLabel = CREATURE_INTENTION_LABELS[phaseKey];
  } else if (creature.currentAction && CREATURE_INTENTION_LABELS[creature.currentAction]) {
    intentionLabel = CREATURE_INTENTION_LABELS[creature.currentAction];
  }

  return {
    stageLabel,
    archetypeLabel,
    moodLabel,
    topHabitLabel: getCreatureActionLabel(topKey),
    accentColor,
    leashLabel: leashMeta.shortLabel,
    leashColor: leashMeta.color,
    intentionLabel,
    driveSummary: `${hungerText} • ${fatigueText} • ${boredomText}`,
    lastMemoryLabel,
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

    // 3. Built Shrine / Altar -> Disciple Worshipper (Worship Circle Dance!)
    if (Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (b.built && (b.type === 'shrine' || b.type === 'altar') && Math.hypot(x - b.x, y - b.y) <= 98) {
          res.active = true;
          res.kind = 'disciple_worship';
          res.label = 'Cúng tế';
          res.color = '#80f5ff';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 38) * 1.45;
          return res;
        }
      }
    }

    // 4. Built House -> Disciple Breeder (B&W family growth!)
    if (Array.isArray(buildings)) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (b.built && b.type === 'house' && Math.hypot(x - b.x, y - b.y) <= 92) {
          res.active = true;
          res.kind = 'disciple_breeder';
          res.label = 'Sinh sản';
          res.color = '#ff80ab';
          res.targetX = b.x;
          res.targetY = b.y;
          res.radius = (b.radius || 34) * 1.3;
          return res;
        }
      }
    }

    // 5. Nearest mature tree or stone ore -> Disciple Lumberjack / Miner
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


