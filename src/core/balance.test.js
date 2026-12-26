import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INFLUENCE_BASE_RADIUS,
  INFLUENCE_MAX_RADIUS,
  computeTargetInfluenceRadius,
  isPointInInfluenceEllipse,
  applyBeliefGain,
  computeFearBeliefFromPanic,
  resolveBuildTick,
  resolveEatAction,
  isPointInsideAnyFarm,
  getInfluenceRingColors,
  getCreatureActionLabel,
  getWolfPersonalitySummary,
  computeDropPreviewAction,
  getWorldBannerInfo,
  computeLandmarkBonuses,
  getAlignmentTitle,
  getBuildingHoverSummary,
  getVillageMilestoneSummary,
  computeOfferingReward,
  createVillageWish,
  checkWishFulfilled,
  computeDayLighting,
  LEASH_MODES,
  cycleLeashMode,
  getLeashMeta,
  computeWorshipDanceBonus,
  classifyVillagerEmotion,
  getVillagerHoverSummary,
  selectSlidingMemoryAction,
  evaluateCreatureBDI,
} from './balance.js';

test('initial influence ring reaches starting farms and food sacks while keeping outer quarry outside', () => {
  const startRadius = computeTargetInfluenceRadius(35);
  assert.ok(startRadius > INFLUENCE_BASE_RADIUS);
  assert.ok(startRadius < INFLUENCE_MAX_RADIUS);

  // Shrine at (800, 465)
  const shrineX = 800;
  const shrineY = 465;

  // Starting farm_1 (780, 712) upper half and nearby food sack (632, 602) should be inside
  assert.equal(isPointInInfluenceEllipse(780, 712, shrineX, shrineY, startRadius), true);
  assert.equal(isPointInInfluenceEllipse(632, 602, shrineX, shrineY, startRadius), true);
  assert.equal(isPointInInfluenceEllipse(675, 345, shrineX, shrineY, startRadius), true);

  // Outer Eastern Crystal Quarry (1355, 335) and Western Forest (262, 515) should remain outside initially
  assert.equal(isPointInInfluenceEllipse(1355, 335, shrineX, shrineY, startRadius), false);
  assert.equal(isPointInInfluenceEllipse(262, 515, shrineX, shrineY, startRadius), false);

  // High belief expands ring smoothly toward cap without exceeding INFLUENCE_MAX_RADIUS
  const lateRadius = computeTargetInfluenceRadius(5000);
  assert.ok(lateRadius <= INFLUENCE_MAX_RADIUS);
  assert.ok(lateRadius >= INFLUENCE_MAX_RADIUS - 2);
});

test('applyBeliefGain preserves mana overflow when unlocking higher mana tier', () => {
  const next = applyBeliefGain({ mana: 95, maxMana: 100, totalBelief: 95 }, 20);
  assert.equal(next.maxMana, 150);
  assert.equal(next.mana, 115);
  assert.equal(next.totalBelief, 115);
  assert.equal(next.expanded, true);

  const capped = applyBeliefGain({ mana: 490, maxMana: 500, totalBelief: 900 }, 30);
  assert.equal(capped.maxMana, 500);
  assert.equal(capped.mana, 500);
  assert.equal(capped.expanded, false);
});

test('resolveBuildTick enforces wood requirement and completes construction cleanly', () => {
  const blocked = resolveBuildTick({ villageWood: 1, progress: 40, maxProgress: 100, isBuilder: false });
  assert.equal(blocked.worked, false);
  assert.equal(blocked.needsWood, true);
  assert.equal(blocked.nextProgress, 40);
  assert.equal(blocked.nextWood, 1);

  const normal = resolveBuildTick({ villageWood: 10, progress: 40, maxProgress: 100, isBuilder: false });
  assert.equal(normal.worked, true);
  assert.equal(normal.nextWood, 8);
  assert.equal(normal.nextProgress, 48);
  assert.equal(normal.completed, false);

  const finish = resolveBuildTick({ villageWood: 4, progress: 92, maxProgress: 100, isBuilder: true });
  assert.equal(finish.worked, true);
  assert.equal(finish.nextWood, 2);
  assert.equal(finish.nextProgress, 100);
  assert.equal(finish.completed, true);
});

test('resolveEatAction supports full meal, partial ration, and empty granary without losing food', () => {
  const full = resolveEatAction({ villageFood: 20, hunger: 70, energy: 80, foodConsumeMult: 1.25 });
  assert.equal(full.ate, true);
  assert.equal(full.partial, false);
  assert.equal(full.consumed, 10);
  assert.equal(full.nextFood, 10);
  assert.equal(full.nextHunger, 22);

  const partial = resolveEatAction({ villageFood: 5, hunger: 70, energy: 80, foodConsumeMult: 1.25 });
  assert.equal(partial.ate, true);
  assert.equal(partial.partial, true);
  assert.equal(partial.consumed, 5);
  assert.equal(partial.nextFood, 0);
  assert.equal(partial.nextHunger, 46);

  const empty = resolveEatAction({ villageFood: 0, hunger: 70, energy: 20, foodConsumeMult: 1.25 });
  assert.equal(empty.ate, false);
  assert.equal(empty.nextEnergy, 15);
});

test('computeFearBeliefFromPanic rewards evil playstyle and caps per event', () => {
  assert.equal(computeFearBeliefFromPanic(0, -50), 0);
  assert.equal(computeFearBeliefFromPanic(2, 0), 6);
  assert.equal(computeFearBeliefFromPanic(2, -35), 8);
  assert.equal(computeFearBeliefFromPanic(10, -80, 12), 12);
});

test('isPointInsideAnyFarm detects overlap with farm beds + padding', () => {
  const farms = [{ id: 'farm_1', x: 780, y: 712, w: 152, h: 80 }];
  assert.equal(isPointInsideAnyFarm(780, 712, farms, 24), true);
  assert.equal(isPointInsideAnyFarm(875, 712, farms, 24), true);
  assert.equal(isPointInsideAnyFarm(920, 712, farms, 24), false);
});

test('getInfluenceRingColors shifts palette cleanly across Good, Neutral, and Evil alignment', () => {
  const good = getInfluenceRingColors(40, 0.4);
  const neutral = getInfluenceRingColors(0, 0.4);
  const evil = getInfluenceRingColors(-45, 0.4);
  assert.ok(good.outer.includes('255, 232, 130'));
  assert.ok(neutral.outer.includes('128, 245, 255'));
  assert.ok(evil.outer.includes('220, 48, 86'));
});

test('computeDropPreviewAction predicts resource delivery, wolf feeding, and disciple jobs accurately', () => {
  const buildings = [
    { type: 'granary', built: true, x: 668, y: 540, radius: 36 },
    { type: 'house', built: false, x: 675, y: 345, radius: 34 },
  ];
  const farms = [{ id: 'farm_1', x: 780, y: 712, w: 152, h: 80 }];
  const resources = [
    { kind: 'wood', stage: 'mature', x: 520, y: 400, hitRadius: 24, grabbed: false, inWater: false },
    { kind: 'wood', stage: 'stump', x: 560, y: 400, hitRadius: 24, grabbed: false, inWater: false },
    { kind: 'stone', x: 1200, y: 420, hitRadius: 26, grabbed: false, inWater: false },
  ];
  const creature = { x: 860, y: 450, hitRadius: 30 };

  const feed = computeDropPreviewAction({
    grabbedType: 'resource',
    grabbedKind: 'food',
    x: 870,
    y: 455,
    buildings,
    farms,
    resources,
    creature,
  });
  assert.equal(feed.active, true);
  assert.equal(feed.kind, 'feed_wolf');
  assert.equal(feed.label, 'Cho Sói ăn!');

  const build = computeDropPreviewAction({
    grabbedType: 'resource',
    grabbedKind: 'wood',
    x: 680,
    y: 350,
    buildings,
    farms,
    resources,
    creature,
  });
  assert.equal(build.kind, 'build');
  assert.equal(build.label, '+25% Xây');

  const farmJob = computeDropPreviewAction({
    grabbedType: 'villager',
    grabbedKind: null,
    x: 785,
    y: 710,
    buildings,
    farms,
    resources,
    creature,
  });
  assert.equal(farmJob.kind, 'disciple_farm');
  assert.equal(farmJob.label, 'Nông dân');

  // Stumps should never trigger lumberjack disciple preview
  const stumpCheck = computeDropPreviewAction({
    grabbedType: 'villager',
    grabbedKind: null,
    x: 560,
    y: 400,
    buildings,
    farms,
    resources: [resources[1]],
    creature,
  });
  assert.equal(stumpCheck.active, false);
});

test('getWolfPersonalitySummary and getWorldBannerInfo format clean non-RPG Vietnamese summaries', () => {
  const summary = getWolfPersonalitySummary({
    growthStage: 'titan',
    archetype: 'guardian',
    mood: 0.85,
    weights: { help_gather: 30, help_build: 62, entertain: 20, steal_food: 5, scare_villager: 5 },
  });
  assert.equal(summary.stageLabel, 'Đại Thần Sói');
  assert.equal(summary.archetypeLabel, 'Hộ Vệ');
  assert.equal(summary.moodLabel, 'Vui vẻ');
  assert.equal(summary.topHabitLabel, getCreatureActionLabel('help_build'));

  const winterBanner = getWorldBannerInfo('season', { name: 'winter', year: 2 });
  assert.equal(winterBanner.text, 'Mùa Đông • Năm 2');
  const stormBanner = getWorldBannerInfo('event_storm', { phase: 'active' });
  assert.equal(stormBanner.text, 'Cơn Bão Đổ Bộ!');
  const wonderBanner = getWorldBannerInfo('wonder_completed');
  assert.ok(wonderBanner && wonderBanner.text.includes('Kỳ Quan'));
});

test('computeLandmarkBonuses and resolveBuildTick schoolBonus reward built village landmarks', () => {
  const early = computeLandmarkBonuses([
    { type: 'shrine', built: true },
    { type: 'granary', built: true },
    { type: 'school', built: false },
  ]);
  assert.equal(early.landmarksBuilt, 2);
  assert.equal(early.landmarksTotal, 8);
  assert.equal(early.prayMultBonus, 1.0);
  assert.equal(early.wolfLearnMult, 1.0);
  assert.equal(early.passiveStone, 0);

  const late = computeLandmarkBonuses([
    { type: 'shrine', built: true },
    { type: 'granary', built: true },
    { type: 'windmill', built: true },
    { type: 'market', built: true },
    { type: 'mine_tunnel', built: true },
    { type: 'school', built: true },
    { type: 'altar', built: true },
    { type: 'wonder', built: true },
  ]);
  assert.equal(late.landmarksBuilt, 8);
  assert.equal(late.hasWonder, true);
  assert.equal(late.prayMultBonus, 1.25);
  assert.equal(late.wolfLearnMult, 1.35);
  assert.equal(late.buildBonus, 2);
  assert.equal(late.passiveStone, 2);

  const boosted = resolveBuildTick({
    villageWood: 10,
    progress: 40,
    maxProgress: 100,
    isBuilder: true,
    schoolBonus: late.buildBonus,
  });
  assert.equal(boosted.nextProgress, 53);
});

test('getBuildingHoverSummary, getAlignmentTitle, and getVillageMilestoneSummary stay clean & non-RPG', () => {
  const unfinished = getBuildingHoverSummary({ type: 'house', built: false, progress: 45, maxProgress: 100 }, 55);
  assert.equal(unfinished.title, 'Nhà Dân • Đang xây 45%');

  const granary = getBuildingHoverSummary({ type: 'granary', built: true, progress: 100, maxProgress: 100 }, 88.7);
  assert.equal(granary.title, 'Kho Lương');
  assert.ok(granary.detail.includes('88'));

  assert.equal(getAlignmentTitle(60).label, 'Thần Ánh Sáng');
  assert.equal(getAlignmentTitle(0).label, 'Thần Cân Bằng');
  assert.equal(getAlignmentTitle(-60).label, 'Thần Bóng Tối');

  const summary = getVillageMilestoneSummary({
    buildings: [
      { type: 'shrine', built: true },
      { type: 'granary', built: true },
      { type: 'wonder', built: true },
    ],
    alignment: 55,
    creature: { growthStage: 'adult', archetype: 'guardian', mood: 0.8 },
    season: { year: 3 },
    villagersCount: 12,
    housingCap: 16,
  });
  assert.equal(summary.deityLabel, 'Thần Ánh Sáng');
  assert.equal(summary.landmarksBuilt, 3);
  assert.equal(summary.wonderBuilt, true);
  assert.equal(summary.popText, '12/16');
  assert.equal(summary.year, 3);
});

test('Shrine Offerings, Prayer Scrolls, and 4-phase Day/Dusk/Night lighting work deterministically', () => {
  const shrineOffer = computeOfferingReward('stone', false);
  const altarOffer = computeOfferingReward('stone', true);
  assert.equal(shrineOffer.mana, 28);
  assert.equal(altarOffer.mana, 35);

  const preview = computeDropPreviewAction({
    grabbedType: 'resource',
    grabbedKind: 'stone',
    x: 805,
    y: 468,
    buildings: [{ type: 'shrine', built: true, x: 800, y: 465, radius: 42 }],
    farms: [],
    resources: [],
    creature: null,
  });
  assert.equal(preview.active, true);
  assert.equal(preview.kind, 'offer_shrine');
  assert.equal(preview.label, '+28 Hiến Tế');

  const winterWish = createVillageWish({ seasonName: 'winter', moisture: 0.7, matureTrees: 9, villageFood: 60, seed: 0 });
  assert.equal(winterWish.kind, 'campfire');
  assert.equal(checkWishFulfilled(winterWish.kind, 'campfire'), true);
  assert.equal(checkWishFulfilled(winterWish.kind, 'rain'), false);

  const dayLight = computeDayLighting(40);
  const duskLight = computeDayLighting(94);
  const nightLight = computeDayLighting(123);
  assert.equal(dayLight.phase, 'day');
  assert.equal(dayLight.nightAlpha, 0);
  assert.equal(duskLight.phase, 'dusk');
  assert.ok(duskLight.warmAlpha > 0.05);
  assert.equal(nightLight.phase, 'night');
  assert.ok(nightLight.starAlpha > 0.4);
  assert.ok(nightLight.lanternAlpha > 0.25);

  assert.ok(getWorldBannerInfo('synergy_steam').text.includes('Hơi Nước'));
  assert.ok(getWorldBannerInfo('wish_completed', { title: 'Hiến Tế', belief: 28 }).text.includes('28'));
});

test('3-mode Divine Leash cycles cleanly and provides 1.4x learning boost when active', () => {
  assert.deepEqual(LEASH_MODES, ['none', 'learning', 'compassion', 'aggression']);
  assert.equal(cycleLeashMode('none'), 'learning');
  assert.equal(cycleLeashMode('learning'), 'compassion');
  assert.equal(cycleLeashMode('compassion'), 'aggression');
  assert.equal(cycleLeashMode('aggression'), 'none');

  assert.equal(getLeashMeta('none').learnMult, 1.0);
  assert.equal(getLeashMeta('learning').learnMult, 1.4);
  assert.equal(getLeashMeta('compassion').color, '#ffe082');
  assert.equal(getLeashMeta('aggression').color, '#ff5252');
});

test('Worship Circle Dance, Villager Emotional Memory, and Breeder/Worshipper drop previews work deterministically', () => {
  const solo = computeWorshipDanceBonus(1);
  assert.equal(solo.active, false);
  assert.equal(solo.multiplier, 1.0);

  const pair = computeWorshipDanceBonus(2);
  assert.equal(pair.active, true);
  assert.equal(pair.multiplier, 1.25);

  const circle = computeWorshipDanceBonus(5);
  assert.equal(circle.active, true);
  assert.equal(circle.multiplier, 1.6);

  assert.equal(classifyVillagerEmotion(60).label, 'Kính Ngưỡng');
  assert.equal(classifyVillagerEmotion(60).workMult, 1.18);
  assert.equal(classifyVillagerEmotion(-60).label, 'Khiếp Sợ');
  assert.equal(classifyVillagerEmotion(-60).workMult, 1.22);
  assert.equal(classifyVillagerEmotion(0).label, 'Bình Thản');

  const hover = getVillagerHoverSummary({
    gender: 'female',
    discipleRole: 'worship',
    discipleTimer: 30,
    emotion: 55,
    state: 'pray',
    inWorshipCircle: true,
  });
  assert.equal(hover.roleLabel, 'Môn đồ Cúng Tế');
  assert.equal(hover.emotionLabel, 'Kính Ngưỡng');
  assert.ok(hover.taskLabel.includes('múa vòng tròn'));

  const buildings = [
    { type: 'shrine', built: true, x: 800, y: 465, radius: 42 },
    { type: 'house', built: true, x: 675, y: 345, radius: 34 },
  ];
  const worshipPreview = computeDropPreviewAction({
    grabbedType: 'villager',
    grabbedKind: null,
    x: 810,
    y: 470,
    buildings,
    farms: [],
    resources: [],
    creature: null,
  });
  assert.equal(worshipPreview.kind, 'disciple_worship');
  assert.equal(worshipPreview.label, 'Cúng tế');

  const breederPreview = computeDropPreviewAction({
    grabbedType: 'villager',
    grabbedKind: null,
    x: 680,
    y: 350,
    buildings,
    farms: [],
    resources: [],
    creature: null,
  });
  assert.equal(breederPreview.kind, 'disciple_breeder');
  assert.equal(breederPreview.label, 'Sinh sản');
});

test('White Wolf BDI cognitive engine and 3-slot sliding memory pick intent and reward/punish accurately', () => {
  const ring = [
    { action: 'steal_food', timeLeft: 9.5 },
    { action: 'help_gather', timeLeft: 12.0 },
    { action: null, timeLeft: 0 },
  ];
  // Petting prefers recent good action even if an evil one is in memory
  assert.equal(selectSlidingMemoryAction(ring, true).action, 'help_gather');
  // Slapping prefers recent bad action even if a good action happened more recently
  assert.equal(selectSlidingMemoryAction(ring, false).action, 'steal_food');

  const baseWeights = {
    help_gather: 30,
    help_build: 30,
    entertain: 25,
    steal_food: 22,
    scare_villager: 20,
  };
  const out = {
    topAction: '',
    topDrive: '',
    scores: { help_gather: 0, help_build: 0, entertain: 0, steal_food: 0, scare_villager: 0 },
  };

  // Compassion leash + unfinished building -> strongly prioritizes help_build
  evaluateCreatureBDI(
    {
      weights: baseWeights,
      desires: { hunger: 20, fatigue: 15, boredom: 20, affection: 75 },
      leashMode: 'compassion',
      archetype: 'guardian',
      alignment: 40,
      villageFood: 60,
      villageWood: 30,
      hasUnfinished: true,
      hasVillagers: true,
    },
    out
  );
  assert.equal(out.topAction, 'help_build');
  assert.equal(out.topDrive, 'leash');

  // Aggression leash -> strongly prioritizes scare_villager
  evaluateCreatureBDI(
    {
      weights: baseWeights,
      desires: { hunger: 25, fatigue: 15, boredom: 30, affection: 35 },
      leashMode: 'aggression',
      archetype: 'tyrant',
      alignment: -40,
      villageFood: 60,
      villageWood: 30,
      hasUnfinished: true,
      hasVillagers: true,
    },
    out
  );
  assert.equal(out.topAction, 'scare_villager');

  // High hunger with no leash -> pushes hunger drive & elevates steal_food temptation
  evaluateCreatureBDI(
    {
      weights: { help_gather: 18, help_build: 18, entertain: 18, steal_food: 30, scare_villager: 12 },
      desires: { hunger: 88, fatigue: 10, boredom: 15, affection: 50 },
      leashMode: 'none',
      archetype: 'neutral',
      alignment: 0,
      villageFood: 55,
      villageWood: 40,
      hasUnfinished: false,
      hasVillagers: true,
    },
    out
  );
  assert.equal(out.topDrive, 'hunger');
  assert.equal(out.topAction, 'steal_food');

  const wolfCard = getWolfPersonalitySummary({
    growthStage: 'adult',
    archetype: 'guardian',
    mood: 0.8,
    state: 'help_build',
    leash: { mode: 'compassion' },
    desires: { hunger: 18, fatigue: 20, boredom: 15 },
    memoryRing: ring,
    weights: baseWeights,
  });
  assert.equal(wolfCard.leashLabel, 'Nhân Từ');
  assert.ok(wolfCard.driveSummary.includes('No bụng'));
  assert.equal(wolfCard.lastMemoryLabel, 'Gom tài nguyên');
});

test('CreatureAISystem action-sheet rows advance across ticks, revert to -1, and eat_fed/mini_miracle beat petted', async () => {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  if (!hadWindow) {
    globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  }

  let savedImages = null;
  let savedTime = 0;
  let savedAlign = 0;
  let gameStateRef = null;
  try {
    const [{ CreatureAISystem }, { gameState }] = await Promise.all([
      import('../entities/creatureAI.js'),
      import('./gameState.js'),
    ]);
    gameStateRef = gameState;
    savedImages = gameState.assets.images;
    savedTime = gameState.time;
    savedAlign = gameState.belief.alignment;

    const sys = Object.create(CreatureAISystem.prototype);
    sys.world = { getSunShadowOffsetX: () => 0, isPointInWesternWater: () => false };

    const makeCreature = () => ({
      x: 800,
      y: 480,
      wolfForm: 'fourLegged',
      facingDir: 'right',
      facingSign: 1,
      phase: 'wander',
      animRow: 0,
      animColOffset: 0,
      animFrame: 0,
      animTimer: 0,
      actionSheetRow: -1,
      actionSheetFrame: 0,
      actionSheetTimer: 0,
      _prevActionRow: -1,
      happyTimer: 0,
      feedbackType: null,
      feedbackTimer: 0,
      growth: 0.72,
      renderW: 78,
      renderH: 52,
      scaleX: 1,
      scaleY: 1,
      mood: 0.5,
      archetype: 'neutral',
      spriteKey: 'wolf_good_cub',
      thought: null,
      carryingKind: null,
    });

    // 1. All 5 action-sheet rows advance through frames [0, 1, 2, 3] across 10 dt=0.1s ticks
    const cases = [
      {
        name: 'sit',
        row: 0,
        step: (c) => {
          c.phase = 'beg';
          sys._setWonderAnim(c, 0.1, 3.2);
          sys._setActionAnim(c, 0, 0.1, 6.0);
        },
      },
      {
        name: 'run',
        row: 1,
        step: (c) => {
          c.phase = 'afraid';
          sys._setWalkAnim(c, 0.1, 12.0, false);
        },
      },
      {
        name: 'cast',
        row: 2,
        step: (c) => {
          c.phase = 'mini_miracle';
          sys._setAnim(c, 2, 0, 0.1, 8.0);
          sys._setActionAnim(c, 2, 0.1, 6.2);
        },
      },
      {
        name: 'slapped',
        row: 3,
        step: (c) => {
          c.phase = 'stunned';
          sys._setWonderAnim(c, 0.1, 4.8);
          sys._setActionAnim(c, 3, 0.1, 6.0);
        },
      },
      {
        name: 'petted',
        row: 4,
        step: (c) => {
          c.phase = 'wander';
          c.happyTimer = 2.0;
          c.feedbackType = 'pet';
          sys._setWalkAnim(c, 0.1, 7.5, false);
        },
      },
    ];

    for (const tc of cases) {
      const c = makeCreature();
      const frames = [];
      for (let i = 0; i < 10; i++) {
        tc.step(c);
        assert.equal(c.actionSheetRow, tc.row, `${tc.name} tick ${i} should stay on row ${tc.row}`);
        frames.push(c.actionSheetFrame);
      }
      assert.deepEqual(
        [0, 1, 2, 3].every((f) => frames.includes(f)),
        true,
        `${tc.name} should advance through all 4 frames [0,1,2,3], got ${JSON.stringify(frames)}`
      );
      assert.ok(c.actionSheetTimer > 0, `${tc.name} timer should advance`);

      // Switching to a different action row resets timer and frame to 0
      const nextRow = (tc.row + 1) % 5;
      sys._setWonderAnim(c, 0.1, 3.2);
      sys._setActionAnim(c, nextRow, 0.1, 6.0);
      assert.equal(c.actionSheetRow, nextRow);
      assert.equal(c.actionSheetFrame, 0);
      assert.equal(c.actionSheetTimer, 0);

      // Regular walk / sleep / eat_fed cleanly revert actionSheetRow to -1
      c.happyTimer = 0;
      c.feedbackType = null;
      c.phase = 'wander';
      sys._setWalkAnim(c, 0.1, 7.5, false);
      assert.equal(c.actionSheetRow, -1, `${tc.name} -> calm walk must reset actionSheetRow to -1`);

      sys._setActionAnim(c, tc.row, 0.1, 6.0);
      sys._setAnim(c, 5, 4, 0.1, 3.2); // sleep
      assert.equal(c.actionSheetRow, -1, `${tc.name} -> sleep must reset actionSheetRow to -1`);

      sys._setActionAnim(c, tc.row, 0.1, 6.0);
      sys._setAnim(c, 5, 0, 0.1, 6.5); // eat_fed
      assert.equal(c.actionSheetRow, -1, `${tc.name} -> eat_fed must reset actionSheetRow to -1`);
    }

    // 2. _enterWander clears _prevActionRow so re-entering the same action row starts at frame 0
    const rw = makeCreature();
    sys._setWonderAnim(rw, 0.1, 4.8);
    sys._setActionAnim(rw, 3, 0.1, 6.0);
    sys._setWonderAnim(rw, 0.1, 4.8);
    sys._setActionAnim(rw, 3, 0.1, 6.0);
    assert.ok(rw.actionSheetTimer > 0);
    sys._enterWander(rw);
    assert.equal(rw.actionSheetRow, -1);
    assert.equal(rw._prevActionRow, -1);
    sys._setWonderAnim(rw, 0.1, 4.8);
    sys._setActionAnim(rw, 3, 0.1, 6.0);
    assert.equal(rw.actionSheetTimer, 0);
    assert.equal(rw.actionSheetFrame, 0);

    // 3. renderCreature priority: eat_fed and mini_miracle must not be shadowed by ACTION_ROW_PETTED
    const masterImg = { name: 'master', complete: true, naturalWidth: 1536, naturalHeight: 896 };
    const actionImg = { name: 'action', complete: true, naturalWidth: 768, naturalHeight: 640 };
    gameState.assets.images = {
      wolf_good_cub: masterImg,
      snow_wolf: masterImg,
      wolf_good_actions: actionImg,
    };
    gameState.belief.alignment = 0;
    gameState.time = 1.0;

    const draws = [];
    const noop = () => {};
    const mockCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      beginPath: noop,
      ellipse: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      measureText: () => ({ width: 20 }),
      drawImage: (img, sx, sy) => draws.push({ img, sx, sy }),
    };

    // eat_fed with happyTimer > 0 & feedbackType === 'pet' -> uses master sheet Row 5
    draws.length = 0;
    const eating = makeCreature();
    eating.phase = 'eat_fed';
    eating.happyTimer = 1.8;
    eating.feedbackType = 'pet';
    sys._setAnim(eating, 5, 0, 0.1, 6.5);
    sys.renderCreature(mockCtx, eating);
    assert.equal(draws.length, 1);
    assert.equal(draws[0].img, masterImg, 'eat_fed should render master sheet meat-bone row, not petted');
    assert.equal(draws[0].sy, Math.round(5 * (masterImg.naturalHeight / 7)));

    // mini_miracle with happyTimer > 0 & feedbackType === 'pet' -> uses action sheet row 2 (CAST)
    draws.length = 0;
    const casting = makeCreature();
    casting.phase = 'mini_miracle';
    casting.happyTimer = 1.8;
    casting.feedbackType = 'pet';
    sys._setAnim(casting, 2, 0, 0.1, 8.0);
    sys._setActionAnim(casting, 2, 0.1, 6.2);
    sys.renderCreature(mockCtx, casting);
    assert.equal(draws.length, 1);
    assert.equal(draws[0].img, actionImg, 'mini_miracle should render action sheet CAST row');
    assert.equal(draws[0].sy, Math.round(2 * (actionImg.naturalHeight / 5)));

    // wander with happyTimer > 0 & feedbackType === 'pet' -> still renders action sheet row 4 (PETTED)
    draws.length = 0;
    const petted = makeCreature();
    petted.phase = 'wander';
    petted.happyTimer = 1.8;
    petted.feedbackType = 'pet';
    sys.renderCreature(mockCtx, petted);
    assert.equal(draws.length, 1);
    assert.equal(draws[0].img, actionImg);
    assert.equal(draws[0].sy, Math.round(4 * (actionImg.naturalHeight / 5)));
  } finally {
    if (gameStateRef && savedImages !== null) {
      gameStateRef.assets.images = savedImages;
      gameStateRef.time = savedTime;
      gameStateRef.belief.alignment = savedAlign;
    }
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
