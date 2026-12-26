import { eventBus } from '../core/eventBus.js';
import { gameState, HAND_STATE, MAX_STROKE_POINTS, BALANCE_CONFIG } from '../core/gameState.js';
import { computeDropPreviewAction, getLeashMeta } from '../core/balance.js';
import { MIRACLE_CONFIG } from './miracleSystem.js';

/**
 * God Hand System (Milestone 10 — v1.0).
 * State Machine: Idle -> Grab -> Throw / Pet / Slap / DrawMiracle -> Idle.
 * - Supports drawing Miracles via right-click drag (PC) OR dragging on empty ground (PC & Mobile).
 * - Double-tap/double-click on empty ground inside Influence Ring soft-calls the White Wolf.
 * - Zero allocations in update() and render().
 */

const GRAB_ALTITUDE = 42;
const THROW_SPEED_THRESHOLD = 165;
const MAX_THROW_SPEED = 1150;
const THROW_ANIM_DURATION = 0.22;
const PET_ANIM_DURATION = 0.45;
const SLAP_ANIM_DURATION = 0.28;
const STROKE_MIN_STEP_SQ = 36; // 6px minimum spacing between stroke points

export class GodHandSystem {
  /**
   * @param {import('./world.js').WorldSystem} worldSystem
   * @param {import('../entities/villagerAI.js').VillagerAISystem} villagerSystem
   * @param {import('../entities/creatureAI.js').CreatureAISystem} creatureSystem
   * @param {import('./miracleSystem.js').MiracleSystem} miracleSystem
   */
  constructor(worldSystem, villagerSystem, creatureSystem, miracleSystem) {
    this.world = worldSystem;
    this.villagers = villagerSystem;
    this.creature = creatureSystem;
    this.miracle = miracleSystem;
    this._prevHandX = gameState.godHand.x;
    this._dragVelX = 0;

    // Pet / Slap gesture state
    this._lastMoveX = 0;
    this._lastMoveY = 0;
    this._lastMoveT = 0;
    this._rubDir = 0;
    this._rubReversals = 0;
    this._rubDist = 0;
    this._slapDist = 0;
    this._creatureCooldown = 0;
    this._callWolfCooldown = 0;
    this._slapDir = 1;

    this._downX = 0;
    this._downY = 0;

    // Pre-allocated event payloads (zero GC)
    this._grabPayload = { target: null, resource: null, targetType: null, x: 0, y: 0 };
    this._throwPayload = { target: null, resource: null, targetType: null, vx: 0, vy: 0, vz: 0, speed: 0 };
    this._dropPayload = { target: null, resource: null, targetType: null };
    this._petPayload = { x: 0, y: 0 };
    this._slapPayload = { x: 0, y: 0, vx: 0, vy: 0 };
    this._callPayload = { x: 0, y: 0 };
    this._leashLeadPayload = { x: 0, y: 0 };
    this._dropPreview = {
      active: false,
      kind: null,
      label: '',
      color: '#ffe082',
      targetX: 0,
      targetY: 0,
      radius: 36,
    };
    this._dropQuery = {
      grabbedType: null,
      grabbedKind: null,
      x: 0,
      y: 0,
      buildings: null,
      farms: null,
      resources: null,
      creature: null,
    };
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
    this._unsubs = [
      eventBus.on('input:down', (e) => this._handleDown(e)),
      eventBus.on('input:move', (e) => this._handleMove(e)),
      eventBus.on('input:up', (e) => this._handleUp(e)),
      eventBus.on('input:doubleTap', (e) => this._handleDoubleTap(e)),
      eventBus.on('input:cancel', () => this._handleCancel()),
      eventBus.on('input:escape', () => this._handleEscape()),
      eventBus.on('game:paused', () => this._handleCancel()),
      eventBus.on('input:leave', () => {
        if (gameState.godHand.state === HAND_STATE.IDLE) {
          gameState.godHand.visible = false;
          gameState.godHand.hoveredId = null;
          gameState.godHand.hoveredType = null;
        }
        this._resetCreatureGesture();
      }),
    ];
  }

  _handleEscape() {
    const hand = gameState.godHand;
    if (hand.chargedMiracle && this.miracle) {
      this.miracle.cancelChargedMiracle();
      return;
    }
    eventBus.emit('game:togglePause');
  }

  _handleDoubleTap(e) {
    const hand = gameState.godHand;
    if (hand.chargedMiracle || hand.state === HAND_STATE.GRAB) return;
    if (gameState.creature && gameState.creature.leash && gameState.creature.leash.mode !== 'none') return;
    if (this._callWolfCooldown > 0) return;
    if (!this.world.isPointInInfluence(e.x, e.y)) return;
    if (this.creature && this.creature.isPointOnCreature(e.x, e.y)) return;
    if (this._findGrabbableAt(e.x, e.y)) return;

    this._callWolfCooldown = BALANCE_CONFIG.WOLF_CALL_COOLDOWN;
    if (this.world.triggerCallRing) {
      this.world.triggerCallRing(e.x, e.y);
    }
    this._callPayload.x = e.x;
    this._callPayload.y = e.y;
    eventBus.emit('GODHAND_CALL_WOLF', this._callPayload);
  }

  _resetCreatureGesture() {
    this._rubDir = 0;
    this._rubReversals = 0;
    this._rubDist = 0;
    this._slapDist = 0;
  }

  _beginDrawMiracle(x, y) {
    const hand = gameState.godHand;
    hand.state = HAND_STATE.DRAW_MIRACLE;
    hand.hoveredId = null;
    hand.hoveredType = null;
    const m = gameState.miracle;
    m.stroke[0].x = x;
    m.stroke[0].y = y;
    m.strokeLen = 1;
  }

  _appendStrokePoint(x, y) {
    const m = gameState.miracle;
    if (m.strokeLen <= 0 || m.strokeLen >= MAX_STROKE_POINTS) return;
    const prev = m.stroke[m.strokeLen - 1];
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (dx * dx + dy * dy >= STROKE_MIN_STEP_SQ) {
      const pt = m.stroke[m.strokeLen];
      pt.x = x;
      pt.y = y;
      m.strokeLen++;
    }
  }

  _findGrabbableAt(x, y) {
    if (this.villagers) {
      const villager = this.villagers.findVillagerAt(x, y);
      if (villager) return villager;
    }
    return this.world.findResourceAt(x, y);
  }

  _getGrabbedTarget() {
    const hand = gameState.godHand;
    if (!hand.grabbedId) return null;

    if (hand.grabbedType === 'villager') {
      const list = gameState.village.villagers;
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === hand.grabbedId) return list[i];
      }
      return null;
    }

    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      if (resources[i].id === hand.grabbedId) return resources[i];
    }
    return null;
  }

  _handleDown(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;
    hand.visible = true;
    this._prevHandX = e.x;
    this._downX = e.x;
    this._downY = e.y;
    this._dragVelX = 0;
    this._lastMoveX = e.x;
    this._lastMoveY = e.y;
    this._lastMoveT = e.time;
    this._resetCreatureGesture();

    // 1. Right-click on PC: cancels charged miracle (with 100% Mana refund) or starts DrawMiracle
    if (e.button === 2 && this.miracle) {
      if (hand.chargedMiracle) {
        this.miracle.cancelChargedMiracle();
        return;
      }
      this._beginDrawMiracle(e.x, e.y);
      return;
    }

    // 2. If a miracle is already charged in the God Hand palm, click/tap casts it inside Influence Ring!
    if (hand.chargedMiracle && this.miracle) {
      if (!this.world.isPointInInfluence(e.x, e.y)) {
        gameState.miracle.feedbackTimer = 0.45;
        gameState.miracle.feedbackColor = '#ef5350';
        this.world.triggerInfluenceFlash();
        this.world.spawnFloatingText('Ngoài vùng!', e.x, e.y - 24, '#ff8a80');
        this.world.spawnDust(e.x, e.y, 4, '#ef5350');
        return;
      }
      const type = hand.chargedMiracle;
      hand.chargedMiracle = null;
      this.miracle.castMiracle(type, e.x, e.y);
      hand.state = HAND_STATE.THROW;
      hand.throwAnimTimer = THROW_ANIM_DURATION;
      return;
    }

    // 3. Pressing on the White Wolf -> Pet / Slap interaction (works anywhere)
    if (this.creature && this.creature.isPointOnCreature(e.x, e.y)) {
      hand.hoveredId = gameState.creature ? gameState.creature.id : null;
      hand.hoveredType = 'creature';
      return;
    }

    // 4. Pressing on a villager or resource -> Grab (only inside Influence Ring)
    const target = this._findGrabbableAt(e.x, e.y);
    if (target) {
      if (!this.world.isPointInInfluence(target.x, target.y)) {
        gameState.miracle.feedbackTimer = 0.4;
        gameState.miracle.feedbackColor = '#ef5350';
        this.world.triggerInfluenceFlash();
        this.world.spawnFloatingText('Ngoài vùng!', target.x, target.y - 28, '#ff8a80');
        return;
      }
      const targetType = target.entityType === 'villager' ? 'villager' : 'resource';
      hand.state = HAND_STATE.GRAB;
      hand.grabbedId = target.id;
      hand.grabbedType = targetType;
      hand.hoveredId = null;
      hand.hoveredType = null;
      hand.grabOffsetX = target.x - e.x;
      hand.grabOffsetY = target.y - e.y;

      target.grabbed = true;
      target.inWater = false;
      target.vx = 0;
      target.vy = 0;
      target.vz = 0;
      if (target.angularVel !== undefined) target.angularVel = 0;
      target.scaleX = 0.88;
      target.scaleY = 1.14;

      this._grabPayload.target = target;
      this._grabPayload.resource = targetType === 'resource' ? target : null;
      this._grabPayload.targetType = targetType;
      this._grabPayload.x = e.x;
      this._grabPayload.y = e.y;
      eventBus.emit('godhand:grab', this._grabPayload);
      return;
    }

    // 5. Pressing on empty ground (Mobile touch or PC left-click) -> DrawMiracle directly!
    if (this.miracle) {
      this._beginDrawMiracle(e.x, e.y);
    }
  }

  _handleMove(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;
    hand.visible = true;

    const dtMove = Math.max(0.008, (e.time - (this._lastMoveT || e.time)) / 1000);
    const dx = e.x - (this._lastMoveT ? this._lastMoveX : e.x);
    const dy = e.y - (this._lastMoveT ? this._lastMoveY : e.y);
    const stepDist = Math.hypot(dx, dy);
    const instSpeed = stepDist / dtMove;

    this._lastMoveX = e.x;
    this._lastMoveY = e.y;
    this._lastMoveT = e.time;

    // Active DrawMiracle trail recording
    if (hand.state === HAND_STATE.DRAW_MIRACLE) {
      if (e.isDown) {
        this._appendStrokePoint(e.x, e.y);
      }
      return;
    }

    // Creature Pet / Slap detection
    if (hand.state !== HAND_STATE.GRAB && !hand.chargedMiracle && this.creature) {
      const onWolf = this.creature.isPointOnCreature(e.x, e.y);

      if (onWolf) {
        hand.hoveredId = gameState.creature ? gameState.creature.id : null;
        hand.hoveredType = 'creature';

        if (e.isDown && instSpeed >= 500 && stepDist > 4) {
          this._slapDist += stepDist;
          this._rubDist = 0;
          this._rubReversals = 0;
          if (this._slapDist >= 28 && this._creatureCooldown <= 0) {
            this._slapDir = dx >= 0 ? 1 : -1;
            hand.state = HAND_STATE.SLAP;
            hand.slapAnimTimer = SLAP_ANIM_DURATION;
            this._creatureCooldown = 0.75;
            this._resetCreatureGesture();

            this._slapPayload.x = e.x;
            this._slapPayload.y = e.y;
            this._slapPayload.vx = dx / dtMove;
            this._slapPayload.vy = dy / dtMove;
            eventBus.emit('CREATURE_SLAPPED', this._slapPayload);
            return;
          }
        } else if (e.isDown && instSpeed > 15 && instSpeed < 460 && stepDist > 1.5) {
          this._slapDist = 0;
          const dir = dx > 2 ? 1 : dx < -2 ? -1 : 0;
          if (dir !== 0) {
            if (this._rubDir !== 0 && dir !== this._rubDir) {
              this._rubReversals++;
            }
            this._rubDir = dir;
          }
          this._rubDist += stepDist;

          if (this._rubReversals >= 1 && this._rubDist >= 38 && this._creatureCooldown <= 0) {
            hand.state = HAND_STATE.PET;
            hand.petAnimTimer = PET_ANIM_DURATION;
            this._creatureCooldown = 0.85;
            this._resetCreatureGesture();

            this._petPayload.x = e.x;
            this._petPayload.y = e.y;
            eventBus.emit('CREATURE_PETTED', this._petPayload);
            return;
          }
        }
        return;
      } else {
        this._resetCreatureGesture();
      }
    }

    if (hand.state === HAND_STATE.IDLE && !hand.chargedMiracle) {
      const hovered = this._findGrabbableAt(e.x, e.y);
      if (hovered) {
        hand.hoveredId = hovered.id;
        hand.hoveredType = hovered.entityType === 'villager' ? 'villager' : 'resource';
      } else {
        const bld = this.world.findBuildingAt ? this.world.findBuildingAt(e.x, e.y) : null;
        if (bld) {
          hand.hoveredId = bld.id;
          hand.hoveredType = 'building';
        } else {
          hand.hoveredId = null;
          hand.hoveredType = null;
        }
      }
    }
  }

  _handleUp(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;
    this._resetCreatureGesture();

    // Finish DrawMiracle gesture, OR quick click/tap to lead a leashed White Wolf
    if (hand.state === HAND_STATE.DRAW_MIRACLE) {
      const leash = gameState.creature && gameState.creature.leash;
      const clickDist = Math.hypot(e.x - this._downX, e.y - this._downY);
      if (leash && leash.mode !== 'none' && clickDist < 18 && gameState.miracle.strokeLen <= 4) {
        gameState.miracle.strokeLen = 0;
        if (this.world.isPointOnIsland(e.x, e.y)) {
          const meta = getLeashMeta(leash.mode);
          this._leashLeadPayload.x = e.x;
          this._leashLeadPayload.y = e.y;
          eventBus.emit('GODHAND_LEASH_LEAD', this._leashLeadPayload);
          if (this.world.triggerCallRing) {
            this.world.triggerCallRing(e.x, e.y);
          }
          this.world.spawnSpark(e.x, e.y - 6, meta.color);
          this.world.spawnSpark(e.x + 6, e.y - 2, '#ffffff');
        }
        hand.state = HAND_STATE.IDLE;
        if (e.pointerType === 'touch' && !hand.chargedMiracle) {
          hand.visible = false;
        }
        return;
      }

      this._appendStrokePoint(e.x, e.y);
      if (this.miracle) {
        this.miracle.tryChargeFromStroke();
      } else {
        gameState.miracle.strokeLen = 0;
      }
      hand.state = HAND_STATE.IDLE;
      if (e.pointerType === 'touch' && !hand.chargedMiracle) {
        hand.visible = false;
      }
      return;
    }

    if (hand.state !== HAND_STATE.GRAB) {
      if (e.pointerType === 'touch' && hand.state === HAND_STATE.IDLE && !hand.chargedMiracle) {
        hand.visible = false;
      }
      return;
    }

    const targetType = hand.grabbedType;
    const target = this._getGrabbedTarget();
    hand.grabbedId = null;
    hand.grabbedType = null;

    if (!target) {
      hand.state = HAND_STATE.IDLE;
      return;
    }

    target.grabbed = false;

    const massFactor = 1 / Math.sqrt(target.mass || 1);
    const rawSpeed = e.speed || 0;
    const clampedSpeed = Math.min(rawSpeed, MAX_THROW_SPEED);
    const dirX = rawSpeed > 0.001 ? e.vx / rawSpeed : 0;
    const dirY = rawSpeed > 0.001 ? e.vy / rawSpeed : 0;

    if (clampedSpeed >= THROW_SPEED_THRESHOLD) {
      const launchSpeed = clampedSpeed * massFactor;
      target.vx = dirX * launchSpeed;
      target.vy = dirY * launchSpeed;
      target.vz = Math.min(520, 155 + launchSpeed * 0.32);
      if (target.angularVel !== undefined) {
        target.angularVel = Math.max(-6, Math.min(6, target.vx / 260));
      }

      hand.state = HAND_STATE.THROW;
      hand.throwAnimTimer = THROW_ANIM_DURATION;
      hand.releaseSpeed = launchSpeed;

      this._throwPayload.target = target;
      this._throwPayload.resource = targetType === 'resource' ? target : null;
      this._throwPayload.targetType = targetType;
      this._throwPayload.vx = target.vx;
      this._throwPayload.vy = target.vy;
      this._throwPayload.vz = target.vz;
      this._throwPayload.speed = launchSpeed;
      eventBus.emit('godhand:throw', this._throwPayload);
    } else {
      target.vx = e.vx * 0.28 * massFactor;
      target.vy = e.vy * 0.28 * massFactor;
      target.vz = 36;
      if (target.angularVel !== undefined) target.angularVel = 0;

      hand.state = HAND_STATE.IDLE;
      if (e.pointerType === 'touch') {
        hand.visible = false;
      }

      this._dropPayload.target = target;
      this._dropPayload.resource = targetType === 'resource' ? target : null;
      this._dropPayload.targetType = targetType;
      eventBus.emit('godhand:drop', this._dropPayload);
    }
  }

  _handleCancel() {
    const hand = gameState.godHand;
    this._resetCreatureGesture();
    gameState.miracle.strokeLen = 0;
    if (hand.state === HAND_STATE.GRAB) {
      const target = this._getGrabbedTarget();
      if (target) {
        target.grabbed = false;
        target.vx = 0;
        target.vy = 0;
        target.vz = 0;
      }
      hand.grabbedId = null;
      hand.grabbedType = null;
    }
    hand.state = HAND_STATE.IDLE;
    if (hand.pointerType === 'touch' && !hand.chargedMiracle) {
      hand.visible = false;
    }
  }

  update(dt) {
    const hand = gameState.godHand;
    const followRate = Math.min(1, dt * 22);

    this._dragVelX = (hand.x - this._prevHandX) / Math.max(dt, 0.001);
    this._prevHandX = hand.x;

    if (this._creatureCooldown > 0) {
      this._creatureCooldown = Math.max(0, this._creatureCooldown - dt);
    }
    if (this._callWolfCooldown > 0) {
      this._callWolfCooldown = Math.max(0, this._callWolfCooldown - dt);
    }

    if (hand.state === HAND_STATE.GRAB) {
      const target = this._getGrabbedTarget();
      if (!target) {
        hand.state = HAND_STATE.IDLE;
        hand.grabbedId = null;
        hand.grabbedType = null;
        return;
      }

      hand.grabOffsetX *= Math.exp(-10 * dt);
      hand.grabOffsetY *= Math.exp(-10 * dt);

      const targetX = hand.x + hand.grabOffsetX;
      const targetY = hand.y + hand.grabOffsetY;

      target.x += (targetX - target.x) * followRate;
      target.y += (targetY - target.y) * followRate;
      target.z += (GRAB_ALTITUDE - target.z) * Math.min(1, dt * 16);

      const targetAngle = Math.max(-0.24, Math.min(0.24, this._dragVelX * 0.00038));
      target.angle += (targetAngle - target.angle) * Math.min(1, dt * 14);
    } else if (hand.state === HAND_STATE.THROW) {
      hand.throwAnimTimer -= dt;
      if (hand.throwAnimTimer <= 0) {
        hand.throwAnimTimer = 0;
        hand.state = HAND_STATE.IDLE;
        if (hand.pointerType === 'touch' && !hand.chargedMiracle) hand.visible = false;
      }
    } else if (hand.state === HAND_STATE.PET) {
      hand.petAnimTimer -= dt;
      if (hand.petAnimTimer <= 0) {
        hand.petAnimTimer = 0;
        hand.state = HAND_STATE.IDLE;
        if (hand.pointerType === 'touch' && !hand.chargedMiracle) hand.visible = false;
      }
    } else if (hand.state === HAND_STATE.SLAP) {
      hand.slapAnimTimer -= dt;
      if (hand.slapAnimTimer <= 0) {
        hand.slapAnimTimer = 0;
        hand.state = HAND_STATE.IDLE;
        if (hand.pointerType === 'touch' && !hand.chargedMiracle) hand.visible = false;
      }
    }

    // Subtle Good/Evil ambient motes trailing the visible God Hand
    if (hand.visible && Math.random() < dt * 8) {
      const alignment = gameState.belief.alignment;
      if (alignment >= 35) {
        this.world.spawnSpark(
          hand.x + (Math.random() - 0.5) * 18,
          hand.y + (Math.random() - 0.5) * 14,
          '#fff59d'
        );
      } else if (alignment <= -35) {
        this.world.spawnDust(
          hand.x + (Math.random() - 0.5) * 18,
          hand.y + (Math.random() - 0.5) * 14,
          1,
          'rgba(90, 20, 35, 0.7)'
        );
      }
    }
  }

  render(ctx) {
    const hand = gameState.godHand;
    this._renderLeashTether(ctx, hand);
    if (!hand.visible && !hand.chargedMiracle) return;

    const hx = Math.round(hand.x);
    const hy = Math.round(hand.y);
    const isGrabbing = hand.state === HAND_STATE.GRAB;
    const isThrowing = hand.state === HAND_STATE.THROW;
    const isPetting = hand.state === HAND_STATE.PET;
    const isSlapping = hand.state === HAND_STATE.SLAP;
    const isDrawing = hand.state === HAND_STATE.DRAW_MIRACLE;
    const isHovering = hand.hoveredId !== null && hand.state === HAND_STATE.IDLE;

    const drawY = isGrabbing ? hy - GRAB_ALTITUDE - 10 : hy - 6;
    const alignment = gameState.belief.alignment;
    const chargedCfg = hand.chargedMiracle ? MIRACLE_CONFIG[hand.chargedMiracle] : null;
    const outOfReach =
      !isGrabbing &&
      !isDrawing &&
      hand.hoveredType !== 'creature' &&
      !this.world.isPointInInfluence(hand.x, hand.y);

    // Draw live drop-target ring & crisp action preview when holding a resource or villager
    if (isGrabbing) {
      const target = this._getGrabbedTarget();
      if (target) {
        const q = this._dropQuery;
        q.grabbedType = hand.grabbedType;
        q.grabbedKind = target.kind || null;
        q.x = target.x;
        q.y = target.y;
        q.buildings = gameState.world.buildings;
        q.farms = gameState.world.farms;
        q.resources = gameState.world.resources;
        q.creature = gameState.creature;
        const preview = computeDropPreviewAction(q, this._dropPreview);

        ctx.save();
        // Ground landing reticle under the lifted target
        ctx.strokeStyle = preview.active ? preview.color : 'rgba(255, 248, 220, 0.52)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.ellipse(Math.round(target.x), Math.round(target.y) + 2, 16, 8, 0, 0, Math.PI * 2);
        ctx.stroke();

        if (preview.active) {
          const pulse = 0.68 + Math.sin(gameState.time * 7.5) * 0.2;
          ctx.globalAlpha = pulse;
          ctx.strokeStyle = preview.color;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([7, 5]);
          ctx.lineDashOffset = -gameState.time * 22;
          ctx.beginPath();
          ctx.ellipse(
            Math.round(preview.targetX),
            Math.round(preview.targetY) + 3,
            preview.radius,
            preview.radius * 0.5,
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();

          // Compact pixel tag right above ground reticle
          ctx.globalAlpha = 0.94;
          ctx.setLineDash([]);
          ctx.font = 'bold 11px monospace';
          const tagW = Math.max(66, preview.label.length * 7 + 14);
          const tagX = Math.round(target.x - tagW * 0.5);
          const tagY = Math.round(target.y + 12);
          ctx.fillStyle = 'rgba(10, 22, 36, 0.88)';
          ctx.fillRect(tagX, tagY, tagW, 18);
          ctx.strokeStyle = preview.color;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(tagX + 0.5, tagY + 0.5, tagW - 1, 17);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = preview.color;
          ctx.fillText(preview.label, Math.round(target.x), tagY + 9);
        }
        ctx.restore();
      }
    }

    // Draw Miracle targeting rune circle on the ground so player sees exact radius before casting
    if (chargedCfg) {
      const inReach = this.world.isPointInInfluence(hand.x, hand.y);
      ctx.save();
      ctx.strokeStyle = inReach ? chargedCfg.color : '#ef5350';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.58 + Math.sin(gameState.time * 6) * 0.14;
      ctx.setLineDash([7, 6]);
      ctx.lineDashOffset = -gameState.time * 18;
      ctx.beginPath();
      ctx.ellipse(hx, hy, chargedCfg.radius * 0.85, chargedCfg.radius * 0.52, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Crisp 2.5D ground shadow beneath the floating God Hand for depth perception
    ctx.save();
    const shadowScale = isGrabbing ? 0.78 : 1.0;
    ctx.fillStyle = outOfReach ? 'rgba(10, 20, 30, 0.16)' : 'rgba(10, 24, 18, 0.28)';
    ctx.beginPath();
    ctx.ellipse(hx, hy + 8, 13 * shadowScale, 5.5 * shadowScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    if (outOfReach) {
      ctx.globalAlpha = 0.52;
    }
    ctx.translate(hx, drawY);

    if (isSlapping) {
      ctx.rotate(this._slapDir * 0.42);
    } else if (isPetting) {
      ctx.rotate(Math.sin(gameState.time * 18) * 0.14);
    }

    // Aura glow behind hand (zero gradient allocation)
    let glowColor = 'rgba(230, 248, 255, 0.16)';
    let glowRadius = 17;

    if (chargedCfg) {
      glowColor = chargedCfg.glow;
      glowRadius = 24 + Math.sin(gameState.time * 8) * 3;
    } else if (isDrawing) {
      glowColor = 'rgba(128, 245, 255, 0.34)';
      glowRadius = 22;
    } else if (isSlapping) {
      glowColor = 'rgba(255, 70, 90, 0.38)';
      glowRadius = 24;
    } else if (isPetting) {
      glowColor = 'rgba(255, 190, 210, 0.36)';
      glowRadius = 24;
    } else if (alignment >= 15) {
      glowColor = isHovering || isGrabbing ? 'rgba(255, 248, 170, 0.34)' : 'rgba(255, 245, 180, 0.24)';
      glowRadius = isHovering || isGrabbing ? 22 : 19;
    } else if (alignment <= -15) {
      glowColor = isHovering || isGrabbing ? 'rgba(225, 45, 75, 0.34)' : 'rgba(200, 35, 65, 0.24)';
      glowRadius = isHovering || isGrabbing ? 22 : 19;
    } else if (isThrowing || isHovering || isGrabbing) {
      glowColor = 'rgba(255, 244, 179, 0.24)';
      glowRadius = 20;
    }

    ctx.fillStyle = glowColor;
    ctx.beginPath();
    ctx.arc(0, 0, glowRadius, 0, Math.PI * 2);
    ctx.fill();

    // Alignment Halo: orbiting golden beads (Good >= 35) or smoldering rising embers (Evil <= -35)
    if (!outOfReach && alignment >= 35) {
      const t = gameState.time;
      for (let i = 0; i < 3; i++) {
        const a = t * 2.4 + (i * Math.PI * 2) / 3;
        const bx = Math.round(Math.cos(a) * 18);
        const by = Math.round(Math.sin(a) * 11 - 3);
        ctx.fillStyle = i === 0 ? '#fffde7' : '#ffe082';
        ctx.fillRect(bx - 1, by - 1, 3, 3);
      }
    } else if (!outOfReach && alignment <= -35) {
      const t = gameState.time;
      for (let i = 0; i < 3; i++) {
        const phase = (t * 1.1 + i * 0.33) % 1;
        const ex = Math.round(Math.sin(t * 4 + i * 2.1) * 14);
        const ey = Math.round(10 - phase * 28);
        ctx.fillStyle = i === 0 ? '#ffab40' : '#ff5252';
        ctx.fillRect(ex - 1, ey - 1, 3, 3);
      }
    }

    // Brief feedback ring when a miracle gesture charges or lacks Mana
    const m = gameState.miracle;
    if (m && m.feedbackTimer > 0) {
      const pulse = 1 - Math.min(1, m.feedbackTimer / 0.85);
      ctx.strokeStyle = m.feedbackColor || '#80f5ff';
      ctx.lineWidth = 2;
      ctx.globalAlpha = Math.max(0, 1 - pulse);
      ctx.beginPath();
      ctx.arc(0, 0, 18 + pulse * 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const p = 3;
    const outline = alignment <= -25 ? '#2b1218' : '#2c231c';
    const skin = alignment >= 25 ? '#fffdf2' : alignment <= -25 ? '#dfd0d6' : '#fff6e0';
    const shade = alignment >= 25 ? '#f0dfa8' : alignment <= -25 ? '#b395a0' : '#e4cfa6';
    const cuff = alignment >= 20 ? '#ffd54f' : alignment <= -20 ? '#d32f2f' : '#e6b84c';

    if (isGrabbing) {
      this._px(ctx, -4, -3, 8, 7, p, outline);
      this._px(ctx, -3, -2, 6, 5, p, skin);
      this._px(ctx, -3, 1, 6, 2, p, shade);
      this._px(ctx, -1, -2, 1, 2, p, shade);
      this._px(ctx, 1, -2, 1, 2, p, shade);
      this._px(ctx, -3, 4, 6, 2, p, outline);
      this._px(ctx, -2, 4, 4, 1, p, cuff);
    } else if (isThrowing || isSlapping) {
      this._px(ctx, -5, -5, 2, 4, p, outline);
      this._px(ctx, -2, -6, 2, 5, p, outline);
      this._px(ctx, 1, -6, 2, 5, p, outline);
      this._px(ctx, 3, -4, 2, 4, p, outline);
      this._px(ctx, -4, -2, 8, 6, p, outline);

      this._px(ctx, -4, -4, 1, 3, p, skin);
      this._px(ctx, -1, -5, 1, 4, p, skin);
      this._px(ctx, 1, -5, 1, 4, p, skin);
      this._px(ctx, 3, -3, 1, 3, p, skin);
      this._px(ctx, -3, -1, 6, 4, p, skin);
      this._px(ctx, -3, 2, 6, 1, p, shade);
      this._px(ctx, -2, 4, 4, 1, p, cuff);
    } else {
      this._px(ctx, -4, -5, 8, 9, p, outline);
      this._px(ctx, -3, -4, 1, 4, p, skin);
      this._px(ctx, -1, -5, 1, 5, p, skin);
      this._px(ctx, 1, -5, 1, 5, p, skin);
      this._px(ctx, 3, -3, 1, 3, p, skin);
      this._px(ctx, -3, -1, 6, 4, p, skin);
      this._px(ctx, -3, 2, 6, 1, p, shade);
      this._px(ctx, -5, -1, 2, 3, p, outline);
      this._px(ctx, -4, 0, 1, 2, p, skin);
      this._px(ctx, -3, 4, 6, 2, p, outline);
      this._px(ctx, -2, 4, 4, 1, p, cuff);
    }

    // Glowing charged Miracle orb hovering in the palm
    if (chargedCfg) {
      const bob = Math.sin(gameState.time * 7) * 2;
      ctx.fillStyle = chargedCfg.color;
      ctx.fillRect(-5, -24 + bob, 10, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-2, -22 + bob, 4, 4);
    }

    ctx.restore();
  }

  _renderLeashTether(ctx, hand) {
    const c = gameState.creature;
    if (!c || !c.leash || c.leash.mode === 'none') return;

    const meta = getLeashMeta(c.leash.mode);
    const sx = Math.round(c.x + (c.facing || 1) * 6);
    const sy = Math.round(c.y - (c.renderH || 60) * 0.42);
    const t = gameState.time;

    ctx.save();

    // Glowing collar halo on the Wolf's neck so active leash is always unmistakable
    ctx.strokeStyle = meta.color;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 10, 4.5, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Optional waypoint ring when leading Wolf to a clicked target
    if (c.leash.hasTarget) {
      const pulse = 0.55 + Math.sin(t * 7) * 0.2;
      ctx.globalAlpha = pulse;
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.lineDashOffset = -t * 20;
      ctx.beginPath();
      ctx.ellipse(
        Math.round(c.leash.targetX),
        Math.round(c.leash.targetY) + 2,
        18,
        9,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Tether endpoint: God Hand when visible, otherwise active lead target
    let hasEnd = false;
    let ex = sx;
    let ey = sy;
    if (hand.visible) {
      hasEnd = true;
      ex = Math.round(hand.x);
      ey = Math.round(hand.state === HAND_STATE.GRAB ? hand.y - GRAB_ALTITUDE - 4 : hand.y + 4);
    } else if (c.leash.hasTarget) {
      hasEnd = true;
      ex = Math.round(c.leash.targetX);
      ey = Math.round(c.leash.targetY - 4);
    }

    if (hasEnd) {
      const dist = Math.hypot(ex - sx, ey - sy);
      if (dist > 10) {
        const tension = c.leash.tension || 0;
        const sag = Math.max(6, Math.min(54, dist * 0.22 * (1 - tension * 0.72)));
        const mx = (sx + ex) * 0.5;
        const my = (sy + ey) * 0.5 + sag;

        // Soft luminous outer aura along the curved leash
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = meta.glow;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, ex, ey);
        ctx.stroke();

        // Crisp inner dashed divine cord
        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = meta.color;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.lineDashOffset = -t * 26;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        // 4 animated energy beads sliding along the quadratic Bezier tether
        for (let i = 0; i < 4; i++) {
          const u = (t * 0.55 + i * 0.25) % 1;
          const inv = 1 - u;
          const bx = inv * inv * sx + 2 * inv * u * mx + u * u * ex;
          const by = inv * inv * sy + 2 * inv * u * my + u * u * ey;
          ctx.fillStyle = i % 2 === 0 ? '#ffffff' : meta.color;
          ctx.fillRect(Math.round(bx) - 1, Math.round(by) - 1, 3, 3);
        }
      }
    }

    ctx.restore();
  }

  _px(ctx, x, y, w, h, scale, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x * scale, y * scale, w * scale, h * scale);
  }
}
