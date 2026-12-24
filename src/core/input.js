import { eventBus } from './eventBus.js';
import { gameState } from './gameState.js';

/**
 * Unified Pointer Input Controller (PC Mouse + Mobile Touch).
 * - Supports primary button (left click / touch) AND secondary button (right click on PC)
 *   for effortless DrawMiracle gesture drawing.
 * - Converts screen coordinates into World coordinates.
 * - Tracks a short rolling sample buffer for throw inertia.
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
    this.activeButton = 0;
    this.isDown = false;
    this.pointerType = 'mouse';
    /** @type {Array<{x: number, y: number, t: number}>} */
    this.samples = [];

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);
    this._onWindowBlur = this._onWindowBlur.bind(this);
    this._onVisibilityChange = this._onVisibilityChange.bind(this);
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
    window.addEventListener('blur', this._onWindowBlur);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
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
    window.removeEventListener('blur', this._onWindowBlur);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    c.removeEventListener('pointerleave', this._onPointerLeave);
    c.removeEventListener('contextmenu', this._onContextMenu);
    c.removeEventListener('touchmove', this._onTouchMove);
  }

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

  _computeVelocity(now) {
    const cutoff = now - VELOCITY_WINDOW_MS;
    const samples = this.samples;
    let first = null;
    let last = null;
    let count = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.t >= cutoff) {
        if (!first) first = s;
        last = s;
        count++;
      }
    }

    if (count < 2 || !first || !last) {
      return { vx: 0, vy: 0, speed: 0 };
    }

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
    // Allow left click (0) and right click (2) on mouse; ignore middle/aux buttons.
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    if (this.isDown && this.activePointerId !== null) return;

    e.preventDefault();
    this.isDown = true;
    this.activePointerId = e.pointerId;
    this.activeButton = e.pointerType === 'mouse' ? e.button : 0;
    this.pointerType = e.pointerType || 'mouse';

    if (this.canvas.setPointerCapture) {
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if unsupported
      }
    }

    const now = performance.now();
    const pos = this.screenToWorld(e.clientX, e.clientY, this.pointerType);
    this.samples = [];
    this._recordSample(pos.x, pos.y, now);

    eventBus.emit('input:down', {
      x: pos.x,
      y: pos.y,
      button: this.activeButton,
      pointerType: this.pointerType,
      pointerId: e.pointerId,
      time: now,
    });
  }

  _onPointerMove(e) {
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
      button: this.activeButton,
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

    const releasedButton = this.activeButton;
    this.isDown = false;
    this.activePointerId = null;
    this.activeButton = 0;

    if (this.canvas.releasePointerCapture) {
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }

    eventBus.emit('input:up', {
      x: pos.x,
      y: pos.y,
      vx: velocity.vx,
      vy: velocity.vy,
      speed: velocity.speed,
      button: releasedButton,
      pointerType: this.pointerType,
      pointerId: e.pointerId,
      time: now,
    });

    this.samples = [];
  }

  _cancelActiveInteraction(pointerId) {
    if (!this.isDown) return;

    const id = pointerId !== undefined ? pointerId : this.activePointerId;
    if (this.canvas.releasePointerCapture && id !== null) {
      try {
        this.canvas.releasePointerCapture(id);
      } catch {
        // Ignore if not captured
      }
    }

    this.isDown = false;
    this.activePointerId = null;
    this.activeButton = 0;
    this.samples = [];

    eventBus.emit('input:cancel', {
      pointerType: this.pointerType,
      pointerId: id,
    });
  }

  _onPointerCancel(e) {
    if (!this.isDown || e.pointerId !== this.activePointerId) return;
    this._cancelActiveInteraction(e.pointerId);
  }

  _onWindowBlur() {
    this._cancelActiveInteraction();
  }

  _onVisibilityChange() {
    if (document.hidden) {
      this._cancelActiveInteraction();
    }
  }

  _onPointerLeave(e) {
    if (!this.isDown && e.pointerType === 'mouse') {
      eventBus.emit('input:leave', { pointerType: e.pointerType });
    }
  }
}
