import { eventBus } from './eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from './gameState.js';

/**
 * Unified Pointer & Camera Input Controller (PC Mouse + Mobile Touch).
 * - PC: Left-click grab/draw, Right-click DrawMiracle, Wheel zoom, Middle-drag or Space+drag pan.
 * - Mobile: 1-finger grab/draw/pet/slap, 2-finger pinch-zoom & pan.
 * - Supports HUD screen-space tap interception (for '?' guide and mute icon).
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
    this.samples = [];
    this._hudTapHandler = null;

    // Camera Pan & Pinch-Zoom state
    this._spaceDown = false;
    this._isPanning = false;
    this._panPointerId = null;
    this._panLastSX = 0;
    this._panLastSY = 0;
    /** @type {Map<number, {sx: number, sy: number}>} */
    this._touches = new Map();
    this._pinchDist = 0;
    this._pinchMidX = 0;
    this._pinchMidY = 0;

    // Double-tap / double-click detection for Soft Call Wolf
    this._lastTapTime = 0;
    this._lastTapSX = 0;
    this._lastTapSY = 0;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onWindowBlur = this._onWindowBlur.bind(this);
    this._onVisibilityChange = this._onVisibilityChange.bind(this);
    this._onContextMenu = (e) => e.preventDefault();
    this._onTouchMove = (e) => e.preventDefault();

    this.attach();
  }

  setHudTapHandler(handler) {
    this._hudTapHandler = handler;
  }

  attach() {
    const c = this.canvas;
    c.addEventListener('pointerdown', this._onPointerDown, { passive: false });
    window.addEventListener('pointermove', this._onPointerMove, { passive: false });
    window.addEventListener('pointerup', this._onPointerUp, { passive: false });
    window.addEventListener('pointercancel', this._onPointerCancel, { passive: false });
    c.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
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
    c.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onWindowBlur);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    c.removeEventListener('pointerleave', this._onPointerLeave);
    c.removeEventListener('contextmenu', this._onContextMenu);
    c.removeEventListener('touchmove', this._onTouchMove);
  }

  _clampCamera() {
    const cam = gameState.camera;
    const vp = gameState.viewport;
    cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom));
    const effScale = Math.max(0.01, vp.baseScale * cam.zoom);
    const halfVisW = (vp.width * 0.5) / effScale;
    const halfVisH = (vp.height * 0.5) / effScale;

    const minX = Math.min(WORLD_WIDTH * 0.5, halfVisW * 0.65);
    const maxX = Math.max(WORLD_WIDTH * 0.5, WORLD_WIDTH - halfVisW * 0.65);
    const minY = Math.min(WORLD_HEIGHT * 0.5, halfVisH * 0.65);
    const maxY = Math.max(WORLD_HEIGHT * 0.5, WORLD_HEIGHT - halfVisH * 0.65);

    cam.x = Math.max(minX, Math.min(maxX, cam.x));
    cam.y = Math.max(minY, Math.min(maxY, cam.y));
  }

  screenToWorld(clientX, clientY, pointerType) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const vp = gameState.viewport;
    const cam = gameState.camera;
    const effScale = Math.max(0.01, vp.baseScale * cam.zoom);

    const wx = cam.x + (sx - vp.width * 0.5) / effScale;
    let wy = cam.y + (sy - vp.height * 0.5) / effScale;

    if (pointerType === 'touch') {
      wy -= TOUCH_LIFT_OFFSET_Y / Math.max(0.8, cam.zoom);
    }

    return { x: wx, y: wy, sx, sy };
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

  _onKeyDown(e) {
    if (e.code === 'Space') {
      this._spaceDown = true;
    }
  }

  _onKeyUp(e) {
    if (e.code === 'Space') {
      this._spaceDown = false;
    }
  }

  _onWheel(e) {
    e.preventDefault();
    const cam = gameState.camera;
    const vp = gameState.viewport;
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const oldScale = Math.max(0.01, vp.baseScale * cam.zoom);
    const worldBeforeX = cam.x + (sx - vp.width * 0.5) / oldScale;
    const worldBeforeY = cam.y + (sy - vp.height * 0.5) / oldScale;

    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom * factor));

    const newScale = Math.max(0.01, vp.baseScale * cam.zoom);
    cam.x = worldBeforeX - (sx - vp.width * 0.5) / newScale;
    cam.y = worldBeforeY - (sy - vp.height * 0.5) / newScale;
    this._clampCamera();
  }

  _initPinch() {
    const it = this._touches.values();
    const a = it.next().value;
    const b = it.next().value;
    if (!a || !b) return;
    this._pinchDist = Math.max(10, Math.hypot(b.sx - a.sx, b.sy - a.sy));
    this._pinchMidX = (a.sx + b.sx) * 0.5;
    this._pinchMidY = (a.sy + b.sy) * 0.5;
  }

  _updatePinch() {
    const it = this._touches.values();
    const a = it.next().value;
    const b = it.next().value;
    if (!a || !b) return;

    const newDist = Math.max(10, Math.hypot(b.sx - a.sx, b.sy - a.sy));
    const newMidX = (a.sx + b.sx) * 0.5;
    const newMidY = (a.sy + b.sy) * 0.5;

    const cam = gameState.camera;
    const vp = gameState.viewport;
    const oldScale = Math.max(0.01, vp.baseScale * cam.zoom);

    // Pan by midpoint delta
    cam.x -= (newMidX - this._pinchMidX) / oldScale;
    cam.y -= (newMidY - this._pinchMidY) / oldScale;

    // Zoom by pinch ratio
    if (this._pinchDist > 10) {
      const ratio = newDist / this._pinchDist;
      cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom * ratio));
    }

    this._pinchDist = newDist;
    this._pinchMidX = newMidX;
    this._pinchMidY = newMidY;
    this._clampCamera();
  }

  _onPointerDown(e) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Track multi-touch for mobile 2-finger pinch & pan
    if (e.pointerType === 'touch') {
      this._touches.set(e.pointerId, { sx, sy });
      if (this._touches.size === 2) {
        e.preventDefault();
        this._cancelActiveInteraction();
        this._initPinch();
        return;
      }
      if (this._touches.size > 2) return;
    }

    // Check tiny HUD utility buttons ('?' / Mute) first
    if ((e.pointerType !== 'mouse' || e.button === 0) && this._hudTapHandler && this._hudTapHandler(sx, sy)) {
      e.preventDefault();
      return;
    }

    // PC Camera Pan: Middle mouse button OR Space + Left mouse button
    if (e.pointerType === 'mouse' && (e.button === 1 || (e.button === 0 && this._spaceDown))) {
      e.preventDefault();
      this._isPanning = true;
      this._panPointerId = e.pointerId;
      this._panLastSX = sx;
      this._panLastSY = sy;
      return;
    }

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
        // Ignore
      }
    }

    const now = performance.now();
    const pos = this.screenToWorld(e.clientX, e.clientY, this.pointerType);
    this.samples = [];
    this._recordSample(pos.x, pos.y, now);

    if (
      this.activeButton === 0 &&
      now - this._lastTapTime < 300 &&
      Math.hypot(sx - this._lastTapSX, sy - this._lastTapSY) < 26
    ) {
      this._lastTapTime = 0;
      eventBus.emit('input:doubleTap', {
        x: pos.x,
        y: pos.y,
        sx,
        sy,
        pointerType: this.pointerType,
        time: now,
      });
    } else if (this.activeButton === 0) {
      this._lastTapTime = now;
      this._lastTapSX = sx;
      this._lastTapSY = sy;
    }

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
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // 2-finger pinch-zoom & pan on Mobile
    if (e.pointerType === 'touch' && this._touches.has(e.pointerId)) {
      this._touches.set(e.pointerId, { sx, sy });
      if (this._touches.size >= 2) {
        e.preventDefault();
        this._updatePinch();
        return;
      }
    }

    // PC Camera Pan
    if (this._isPanning && e.pointerId === this._panPointerId) {
      e.preventDefault();
      const effScale = Math.max(0.01, gameState.viewport.baseScale * gameState.camera.zoom);
      gameState.camera.x -= (sx - this._panLastSX) / effScale;
      gameState.camera.y -= (sy - this._panLastSY) / effScale;
      this._panLastSX = sx;
      this._panLastSY = sy;
      this._clampCamera();
      return;
    }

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
    if (e.pointerType === 'touch') {
      this._touches.delete(e.pointerId);
      if (this._touches.size < 2) {
        this._pinchDist = 0;
      }
    }

    if (this._isPanning && e.pointerId === this._panPointerId) {
      this._isPanning = false;
      this._panPointerId = null;
      return;
    }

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
    this._isPanning = false;
    this._panPointerId = null;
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
    if (e.pointerType === 'touch') {
      this._touches.delete(e.pointerId);
      this._pinchDist = 0;
    }
    if (!this.isDown || e.pointerId !== this.activePointerId) return;
    this._cancelActiveInteraction(e.pointerId);
  }

  _onWindowBlur() {
    this._spaceDown = false;
    this._touches.clear();
    this._cancelActiveInteraction();
  }

  _onVisibilityChange() {
    if (document.hidden) {
      this._spaceDown = false;
      this._touches.clear();
      this._cancelActiveInteraction();
    }
  }

  _onPointerLeave(e) {
    if (!this.isDown && e.pointerType === 'mouse') {
      eventBus.emit('input:leave', { pointerType: e.pointerType });
    }
  }
}
