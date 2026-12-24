import { eventBus } from '../core/eventBus.js';
import { gameState } from '../core/gameState.js';

/**
 * Belief & Alignment System (Milestone 3 — v0.3-creature).
 * - Accumulates Belief/Mana from villager prayers, met needs, and resource deliveries.
 * - Tracks Good/Evil Alignment from -100 (Evil) to +100 (Good).
 * - Smoothly expands the Influence Ring radius based on total Belief.
 * - Zero allocations in update().
 */

const BASE_INFLUENCE_RADIUS = 140;
const MAX_INFLUENCE_RADIUS = 360;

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
    ];
  }

  spendMana(cost) {
    if (cost <= 0) return true;
    const belief = gameState.belief;
    if (belief.mana < cost) return false;
    belief.mana = Math.max(0, belief.mana - cost);
    return true;
  }

  _onFearBelief(payload) {
    const amount = payload && payload.amount ? payload.amount : 8;
    this.addBelief(amount);
  }

  addBelief(amount) {
    if (amount <= 0) return;
    const belief = gameState.belief;
    belief.totalBelief += amount;
    belief.mana = Math.min(belief.maxMana, belief.mana + amount);
    if (belief.mana >= belief.maxMana && belief.maxMana < 500) {
      belief.maxMana += 50;
    }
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
    const growth = Math.min(MAX_INFLUENCE_RADIUS - BASE_INFLUENCE_RADIUS, belief.totalBelief * 0.85);
    belief.targetInfluenceRadius = BASE_INFLUENCE_RADIUS + growth;
  }

  _onPray(payload) {
    const baseAmount = payload && payload.amount ? payload.amount : 2;
    const prayMult = gameState.season ? gameState.season.prayMult : 1.0;
    const amount = Math.max(1, Math.round(baseAmount * prayMult));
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
