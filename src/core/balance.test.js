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


