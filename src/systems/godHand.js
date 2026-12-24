import { eventBus } from '../core/eventBus.js';
import { gameState, HAND_STATE } from '../core/gameState.js';

/**
 * God Hand System (Milestone 1 — v0.1-godhand).
 * State Machine: Idle -> Grab -> Throw -> Idle.
 * Handles grabbing resources, dragging them smoothly in 2.5D space,
 * and throwing them with physics inertia on fast release.
 */

const GRAB_ALTITUDE = 42;
const THROW_SPEED_THRESHOLD = 165;
const MAX_THROW_SPEED = 1150;
const THROW_ANIM_DURATION = 0.22;

export class GodHandSystem {
  /**
   * @param {import('./world.js').WorldSystem} worldSystem
   */
  constructor(worldSystem) {
    this.world = worldSystem;
    this._prevHandX = gameState.godHand.x;
    this._dragVelX = 0;
  }

  init() {
    eventBus.on('input:down', (e) => this._handleDown(e));
    eventBus.on('input:move', (e) => this._handleMove(e));
    eventBus.on('input:up', (e) => this._handleUp(e));
    eventBus.on('input:cancel', () => this._handleCancel());
    eventBus.on('input:leave', () => {
      if (gameState.godHand.state === HAND_STATE.IDLE) {
        gameState.godHand.visible = false;
        gameState.godHand.hoveredId = null;
      }
    });
  }

  _getGrabbedResource() {
    const id = gameState.godHand.grabbedId;
    if (!id) return null;
    return gameState.world.resources.find((r) => r.id === id) || null;
  }

  _handleDown(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;
    hand.visible = true;
    this._prevHandX = e.x;
    this._dragVelX = 0;

    const target = this.world.findResourceAt(e.x, e.y);
    if (!target) {
      hand.hoveredId = null;
      return;
    }

    hand.state = HAND_STATE.GRAB;
    hand.grabbedId = target.id;
    hand.hoveredId = null;
    hand.grabOffsetX = target.x - e.x;
    hand.grabOffsetY = target.y - e.y;

    target.grabbed = true;
    target.inWater = false;
    target.vx = 0;
    target.vy = 0;
    target.vz = 0;
    target.angularVel = 0;
    target.scaleX = 0.88;
    target.scaleY = 1.14;

    eventBus.emit('godhand:grab', { resource: target, x: e.x, y: e.y });
  }

  _handleMove(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;
    hand.visible = true;

    if (hand.state === HAND_STATE.IDLE) {
      const hovered = this.world.findResourceAt(e.x, e.y);
      hand.hoveredId = hovered ? hovered.id : null;
    }
  }

  _handleUp(e) {
    const hand = gameState.godHand;
    hand.x = e.x;
    hand.y = e.y;
    hand.pointerType = e.pointerType;

    if (hand.state !== HAND_STATE.GRAB) {
      if (e.pointerType === 'touch') {
        hand.visible = false;
      }
      return;
    }

    const resource = this._getGrabbedResource();
    hand.grabbedId = null;

    if (!resource) {
      hand.state = HAND_STATE.IDLE;
      return;
    }

    resource.grabbed = false;

    // Scale throw velocity inversely with sqrt(mass) so stone feels slightly heavier
    const massFactor = 1 / Math.sqrt(resource.mass);
    const rawSpeed = e.speed || 0;
    const clampedSpeed = Math.min(rawSpeed, MAX_THROW_SPEED);
    const dirX = rawSpeed > 0.001 ? e.vx / rawSpeed : 0;
    const dirY = rawSpeed > 0.001 ? e.vy / rawSpeed : 0;

    if (clampedSpeed >= THROW_SPEED_THRESHOLD) {
      const launchSpeed = clampedSpeed * massFactor;
      resource.vx = dirX * launchSpeed;
      resource.vy = dirY * launchSpeed;
      resource.vz = Math.min(540, 165 + launchSpeed * 0.34);
      resource.angularVel = Math.max(-6, Math.min(6, (resource.vx / 260)));

      hand.state = HAND_STATE.THROW;
      hand.throwAnimTimer = THROW_ANIM_DURATION;
      hand.releaseSpeed = launchSpeed;

      eventBus.emit('godhand:throw', {
        resource,
        vx: resource.vx,
        vy: resource.vy,
        vz: resource.vz,
        speed: launchSpeed,
      });
    } else {
      // Gentle drop
      resource.vx = e.vx * 0.3 * massFactor;
      resource.vy = e.vy * 0.3 * massFactor;
      resource.vz = 40;
      resource.angularVel = 0;

      hand.state = HAND_STATE.IDLE;
      if (e.pointerType === 'touch') {
        hand.visible = false;
      }

      eventBus.emit('godhand:drop', { resource });
    }
  }

  _handleCancel() {
    const hand = gameState.godHand;
    if (hand.state === HAND_STATE.GRAB) {
      const resource = this._getGrabbedResource();
      if (resource) {
        resource.grabbed = false;
        resource.vx = 0;
        resource.vy = 0;
        resource.vz = 0;
      }
      hand.grabbedId = null;
    }
    hand.state = HAND_STATE.IDLE;
    if (hand.pointerType === 'touch') {
      hand.visible = false;
    }
  }

  update(dt) {
    const hand = gameState.godHand;
    const followRate = Math.min(1, dt * 22);

    this._dragVelX = (hand.x - this._prevHandX) / Math.max(dt, 0.001);
    this._prevHandX = hand.x;

    if (hand.state === HAND_STATE.GRAB) {
      const resource = this._getGrabbedResource();
      if (!resource) {
        hand.state = HAND_STATE.IDLE;
        hand.grabbedId = null;
        return;
      }

      // Gently decay grab offset so object centers smoothly under the hand
      hand.grabOffsetX *= Math.exp(-10 * dt);
      hand.grabOffsetY *= Math.exp(-10 * dt);

      const targetX = hand.x + hand.grabOffsetX;
      const targetY = hand.y + hand.grabOffsetY;

      resource.x += (targetX - resource.x) * followRate;
      resource.y += (targetY - resource.y) * followRate;
      resource.z += (GRAB_ALTITUDE - resource.z) * Math.min(1, dt * 16);

      // Subtle tilt based on horizontal drag velocity for tactile weight
      const targetAngle = Math.max(-0.24, Math.min(0.24, this._dragVelX * 0.00038));
      resource.angle += (targetAngle - resource.angle) * Math.min(1, dt * 14);
    } else if (hand.state === HAND_STATE.THROW) {
      hand.throwAnimTimer -= dt;
      if (hand.throwAnimTimer <= 0) {
        hand.throwAnimTimer = 0;
        hand.state = HAND_STATE.IDLE;
        if (hand.pointerType === 'touch') {
          hand.visible = false;
        }
      }
    }
  }

  /**
   * Renders a crisp pixel-art God Hand cursor on the Canvas.
   */
  render(ctx) {
    const hand = gameState.godHand;
    if (!hand.visible) return;

    const hx = Math.round(hand.x);
    const hy = Math.round(hand.y);
    const isGrabbing = hand.state === HAND_STATE.GRAB;
    const isThrowing = hand.state === HAND_STATE.THROW;
    const isHovering = hand.hoveredId !== null && hand.state === HAND_STATE.IDLE;

    // Visual Y lift when holding a lifted resource
    const drawY = isGrabbing ? hy - GRAB_ALTITUDE - 10 : hy - 6;

    ctx.save();
    ctx.translate(hx, drawY);

    // Soft divine glow behind the God Hand
    const glowRadius = isGrabbing ? 24 : isHovering ? 22 : 17;
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, glowRadius);
    if (isThrowing) {
      grad.addColorStop(0, 'rgba(255, 245, 196, 0.72)');
      grad.addColorStop(1, 'rgba(255, 230, 140, 0)');
    } else if (isHovering || isGrabbing) {
      grad.addColorStop(0, 'rgba(255, 244, 179, 0.58)');
      grad.addColorStop(1, 'rgba(255, 224, 128, 0)');
    } else {
      grad.addColorStop(0, 'rgba(230, 248, 255, 0.36)');
      grad.addColorStop(1, 'rgba(200, 236, 255, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, glowRadius, 0, Math.PI * 2);
    ctx.fill();

    // Draw 3x3 pixel-scaled divine hand silhouette
    const p = 3;
    const outline = '#2c231c';
    const skin = '#fff6e0';
    const shade = '#e4cfa6';
    const cuff = '#e6b84c';

    if (isGrabbing) {
      // Closed gripping hand
      this._px(ctx, -4, -3, 8, 7, p, outline);
      this._px(ctx, -3, -2, 6, 5, p, skin);
      this._px(ctx, -3, 1, 6, 2, p, shade);
      // Knuckle lines
      this._px(ctx, -1, -2, 1, 2, p, shade);
      this._px(ctx, 1, -2, 1, 2, p, shade);
      // Golden divine wrist cuff
      this._px(ctx, -3, 4, 6, 2, p, outline);
      this._px(ctx, -2, 4, 4, 1, p, cuff);
    } else if (isThrowing) {
      // Splayed release pose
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
      // Open idle/pointing God Hand
      this._px(ctx, -4, -5, 8, 9, p, outline);
      // Fingers
      this._px(ctx, -3, -4, 1, 4, p, skin);
      this._px(ctx, -1, -5, 1, 5, p, skin);
      this._px(ctx, 1, -5, 1, 5, p, skin);
      this._px(ctx, 3, -3, 1, 3, p, skin);
      // Palm
      this._px(ctx, -3, -1, 6, 4, p, skin);
      this._px(ctx, -3, 2, 6, 1, p, shade);
      // Thumb
      this._px(ctx, -5, -1, 2, 3, p, outline);
      this._px(ctx, -4, 0, 1, 2, p, skin);
      // Golden divine wrist cuff
      this._px(ctx, -3, 4, 6, 2, p, outline);
      this._px(ctx, -2, 4, 4, 1, p, cuff);
    }

    ctx.restore();
  }

  _px(ctx, x, y, w, h, scale, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x * scale, y * scale, w * scale, h * scale);
  }
}
