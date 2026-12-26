import { eventBus } from '../core/eventBus.js';
import { gameState } from '../core/gameState.js';
import {
  computeTargetInfluenceRadius,
  applyBeliefGain,
  computeLandmarkBonuses,
} from '../core/balance.js';

/**
 * Belief & Alignment System (Milestone 3 — v0.3-creature).
 * - Accumulates Belief/Mana from villager prayers, met needs, and resource deliveries.
 * - Tracks Good/Evil Alignment from -100 (Evil) to +100 (Good).
 * - Smoothly expands the Influence Ring radius based on total Belief.
 * - Zero allocations in update().
 */

export class BeliefSystem {
  constructor() {
    this._onPray = this._onPray.bind(this);
    this._onNeedMet = this._onNeedMet.bind(this);
    this._onResourceDelivered = this._onResourceDelivered.bind(this);
    this._onBuildingCompleted = this._onBuildingCompleted.bind(this);
    this._onDiscipleAssigned = this._onDiscipleAssigned.bind(this);
    this._onAlignmentChanged = this._onAlignmentChanged.bind(this);
    this._onGodHandThrow = this._onGodHandThrow.bind(this);
    this._onFearBelief = this._onFearBelief.bind(this);
    this._onOffering = this._onOffering.bind(this);
    this._onWishCompleted = this._onWishCompleted.bind(this);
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
    this._recomputeTargetRadius();
    gameState.belief.influenceRadius = gameState.belief.targetInfluenceRadius;

    this._unsubs = [
      eventBus.on('villager:pray', this._onPray),
      eventBus.on('villager:needMet', this._onNeedMet),
      eventBus.on('village:resourceDelivered', this._onResourceDelivered),
      eventBus.on('village:buildingCompleted', this._onBuildingCompleted),
      eventBus.on('villager:discipleAssigned', this._onDiscipleAssigned),
      eventBus.on('ALIGNMENT_CHANGED', this._onAlignmentChanged),
      eventBus.on('godhand:throw', this._onGodHandThrow),
      eventBus.on('MIRACLE_FEAR_BELIEF', this._onFearBelief),
      eventBus.on('village:offering', this._onOffering),
      eventBus.on('WORLD_WISH_COMPLETED', this._onWishCompleted),
    ];
  }

  spendMana(cost) {
    if (cost <= 0) return true;
    const belief = gameState.belief;
    if (belief.mana < cost) return false;
    belief.mana = Math.max(0, belief.mana - cost);
    return true;
  }

  refundMana(amount) {
    if (amount <= 0) return;
    const belief = gameState.belief;
    belief.mana = Math.min(belief.maxMana, belief.mana + amount);
    belief.pulse = 0.5;
  }

  _onFearBelief(payload) {
    const amount = payload && payload.amount ? payload.amount : 8;
    this.addBelief(amount);
  }

  _onOffering(payload) {
    if (!payload) return;
    if (payload.mana > 0) this.addBelief(payload.mana);
    if (payload.alignmentDelta) this.shiftAlignment(payload.alignmentDelta);
  }

  _onWishCompleted(payload) {
    const amount = payload && payload.belief ? payload.belief : 26;
    this.addBelief(amount);
    this.shiftAlignment(4);
  }

  addBelief(amount) {
    if (amount <= 0) return;
    const belief = gameState.belief;
    const next = applyBeliefGain(belief, amount);
    belief.totalBelief = next.totalBelief;
    belief.maxMana = next.maxMana;
    belief.mana = next.mana;
    belief.pulse = 1;
    this._recomputeTargetRadius();
  }

  shiftAlignment(delta) {
    if (!delta) return;
    const belief = gameState.belief;
    belief.alignment = Math.max(-100, Math.min(100, belief.alignment + delta));
  }

  _recomputeTargetRadius() {
    const belief = gameState.belief;
    belief.targetInfluenceRadius = computeTargetInfluenceRadius(belief.totalBelief);
  }

  _onPray(payload) {
    const baseAmount = payload && payload.amount ? payload.amount : 2;
    const prayMult = gameState.season ? gameState.season.prayMult : 1.0;
    const marketMult = computeLandmarkBonuses(gameState.world.buildings).prayMultBonus;
    const amount = Math.max(1, Math.round(baseAmount * prayMult * marketMult));
    this.addBelief(amount);
  }

  _onNeedMet(payload) {
    const amount = payload && payload.amount ? payload.amount : 4;
    this.addBelief(amount);
  }

  _onResourceDelivered(payload) {
    const amount = payload && payload.amount ? payload.amount : 12;
    this.addBelief(amount);
    this.shiftAlignment(4);
  }

  _onBuildingCompleted() {
    this.addBelief(20);
    this.shiftAlignment(6);
  }

  _onDiscipleAssigned() {
    this.addBelief(3);
  }

  _onAlignmentChanged(payload) {
    if (!payload || !payload.delta) return;
    this.shiftAlignment(payload.delta);
  }

  _onGodHandThrow(payload) {
    // Throwing a villager shifts alignment toward Evil
    if (payload && payload.targetType === 'villager') {
      this.shiftAlignment(-12);
    }
  }

  update(dt) {
    const belief = gameState.belief;
    const diff = belief.targetInfluenceRadius - belief.influenceRadius;
    if (Math.abs(diff) > 0.05) {
      belief.influenceRadius += diff * Math.min(1, dt * 3.5);
    }
    if (belief.pulse > 0) {
      belief.pulse = Math.max(0, belief.pulse - dt * 1.8);
    }
  }
}
