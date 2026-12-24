import { eventBus } from './eventBus.js';
import { gameState } from './gameState.js';

/**
 * Unified Pointer Input Controller (PC Mouse + Mobile Touch).
 * - Converts screen coordinates into World coordinates.
 * - Tracks a short rolling sample buffer to compute accurate throw inertia
 *   (flick velocity in world px/sec) on release.
 * - Emits normalized events through eventBus:
 *   - 'input:down'
 *   - 'input:move'
 *   - 'input:up'
 *   - 'input:cancel'
 */

const VELOCITY_WINDOW_MS = 95;
const MAX_SAMPLES = 10;
const TOUCH_LIFT_OFFSET_Y = 26;

export class InputController {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.activePointerId = null;
    this.isDown = false;
    this.pointerType = 'mouse';
    /** @type {Array<{x: number, y: number, t: number}>} */
    this.samples = [];

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);
    this._onContextMenu = (e) => e.preventDefault();
    this._onTouchMove = (e) => e.preventDefault();

    this.attach();
  }

  attach() {
    const c = this.canvas;
    c.addEventListener('pointerdown', this._onPointerDown, { passive: false });
    window.addEventListener('pointermove', this._onPointerMove, { passive: false });
    window.addEventListener('pointerup', this._onPointerUp, { passive: false });
    window.addEventListener('pointercancel', this._onPointerCancel, { passive: false });
    c.addEventListener('pointerleave', this._onPointerLeave);
    c.addEventListener('contextmenu', this._onContextMenu);
    c.addEventListener('touchmove', this._onTouchMove, { passive: false });
  }

  destroy() {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerCancel);
    c.removeEventListener('pointerleave', this._onPointerLeave);
    c.removeEventListener('contextmenu', this._onContextMenu);
    c.removeEventListener('touchmove', this._onTouchMove);
  }

  /**
   * Convert client coordinates to World coordinates using current viewport transform.
   * Applies a slight upward offset for touch pointers so the user's finger doesn't
   * occlude the resource they are grabbing.
   */
  screenToWorld(clientX, clientY, pointerType) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { scale, offsetX, offsetY } = gameState.viewport;

    const wx = (sx - offsetX) / scale;
    let wy = (sy - offsetY) / scale;

    if (pointerType === 'touch') {
      wy -= TOUCH_LIFT_OFFSET_Y;
    }

    return { x: wx, y: wy };
  }

  _recordSample(x, y, t) {
    this.samples.push({ x, y, t });
    const cutoff = t - VELOCITY_WINDOW_MS;
    while (this.samples.length > MAX_SAMPLES || (this.samples.length > 2 && this.samples[0].t < cutoff)) {
      this.samples.shift();
    }
  }

  /**
   * Computes smoothed release velocity in world pixels per second.
   */
  _computeVelocity(now) {
    const cutoff = now - VELOCITY_WINDOW_MS;
    const recent = this.samples.filter((s) => s.t >= cutoff);
    if (recent.length < 2) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    const first = recent[0];
    const last = recent[recent.length - 1];
    const dtSec = (last.t - first.t) / 1000;
    if (dtSec <= 0.004) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    const vx = (last.x - first.x) / dtSec;
    const vy = (last.y - first.y) / dtSec;
    const speed = Math.hypot(vx, vy);
    return { vx, vy, speed };
  }

  _onPointerDown(e) {
    // Only handle primary button for mouse; ignore secondary clicks.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Ignore additional fingers while an interaction is already active.
    if (this.isDown && this.activePointerId !== null) return;

    e.preventDefault();
    this.isDown = true;
    this.activePointerId = e.pointerId;
    this.pointerType = e.pointerType || 'mouse';

    if (this.canvas.setPointerCapture) {
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported or already released.
      }
    }

    const now = performance.now();
    const pos = this.screenToWorld(e.clientX, e.clientY, this.pointerType);
    this.samples = [];
    this._recordSample(pos.x, pos.y, now);

    eventBus.emit('input:down', {
      x: pos.x,
      y: pos.y,
      pointerType: this.pointerType,
      pointerId: e.pointerId,
      time: now,
    });
  }

  _onPointerMove(e) {
    // If dragging, only track the active pointer.
    if (this.isDown && e.pointerId !== this.activePointerId) return;

    const pointerType = e.pointerType || 'mouse';
    const now = performance.now();
    const pos = this.screenToWorld(e.clientX, e.clientY, pointerType);

    if (this.isDown) {
      e.preventDefault();
      this._recordSample(pos.x, pos.y, now);
    }

    eventBus.emit('input:move', {
      x: pos.x,
      y: pos.y,
      isDown: this.isDown,
      pointerType,
      pointerId: e.pointerId,
      time: now,
    });
  }

  _onPointerUp(e) {
    if (!this.isDown || e.pointerId !== this.activePointerId) return;

    e.preventDefault();
    const now = performance.now();
    const pos = this.screenToWorld(e.clientX, e.clientY, this.pointerType);
    this._recordSample(pos.x, pos.y, now);
    const velocity = this._computeVelocity(now);

    this.isDown = false;
    this.activePointerId = null;

    if (this.canvas.releasePointerCapture) {
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured.
      }
    }

    eventBus.emit('input:up', {
      x: pos.x,
      y: pos.y,
      vx: velocity.vx,
      vy: velocity.vy,
      speed: velocity.speed,
      pointerType: this.pointerType,
      pointerId: e.pointerId,
      time: now,
    });

    this.samples = [];
  }

  _onPointerCancel(e) {
    if (!this.isDown || e.pointerId !== this.activePointerId) return;

    this.isDown = false;
    this.activePointerId = null;
    this.samples = [];

    eventBus.emit('input:cancel', {
      pointerType: this.pointerType,
      pointerId: e.pointerId,
    });
  }

  _onPointerLeave(e) {
    if (!this.isDown && e.pointerType === 'mouse') {
      eventBus.emit('input:leave', { pointerType: e.pointerType });
    }
  }
}
