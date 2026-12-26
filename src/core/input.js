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
    this._panKeys = new Set();
    this._wheelAnchorActive = false;
    this._wheelWorldX = 0;
    this._wheelWorldY = 0;
    this._wheelSX = 0;
    this._wheelSY = 0;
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
    this._unsubResetCam = eventBus.on('input:resetCamera', () => this.resetOverview());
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
    if (this._unsubResetCam) {
      this._unsubResetCam();
      this._unsubResetCam = null;
    }
  }

  _clampCamera() {
    const cam = gameState.camera;
    const vp = gameState.viewport;
    cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom));
    cam.targetZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.targetZoom));
    const effScale = Math.max(0.01, vp.baseScale * cam.zoom);
    const halfVisW = (vp.width * 0.5) / effScale;
    const halfVisH = (vp.height * 0.5) / effScale;

    // Soft margins ported from Bw2pixel-RPG so dragging feels smooth even when zoomed out
    const panMarginX = 240;
    const panMarginY = 160;
    const minX = halfVisW - panMarginX;
    const maxX = WORLD_WIDTH - halfVisW + panMarginX;
    if (minX >= maxX) {
      const slackX = 180;
      cam.x = Math.max(WORLD_WIDTH * 0.5 - slackX, Math.min(WORLD_WIDTH * 0.5 + slackX, cam.x));
    } else {
      cam.x = Math.max(minX, Math.min(maxX, cam.x));
    }

    const safeTop = cam.safeTop || 0;
    const safeBottom = cam.safeBottom || 0;
    const minY = halfVisH - safeTop / effScale - panMarginY;
    const maxY = WORLD_HEIGHT - halfVisH + safeBottom / effScale + panMarginY;
    if (minY >= maxY) {
      const centerY = WORLD_HEIGHT * 0.5 - (safeTop - safeBottom) / (2 * effScale);
      const slackY = 140;
      cam.y = Math.max(centerY - slackY, Math.min(centerY + slackY, cam.y));
    } else {
      cam.y = Math.max(minY, Math.min(maxY, cam.y));
    }
  }

  resetOverview() {
    const cam = gameState.camera;
    cam.focusTarget = null;
    this._wheelAnchorActive = false;
    cam.targetZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.fitZoom * 1.04));
    cam.x = WORLD_WIDTH * 0.5;
    cam.y = WORLD_HEIGHT * 0.5 - ((cam.safeTop || 0) - (cam.safeBottom || 0)) / Math.max(0.2, cam.targetZoom * 2);
    this._clampCamera();
  }

  focusOn(wx, wy, minZoom = null) {
    const cam = gameState.camera;
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    cam.focusTarget = { x: wx, y: wy };
    this._wheelAnchorActive = false;
    if (Number.isFinite(minZoom) && cam.targetZoom < minZoom) {
      cam.targetZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, minZoom));
    }
  }

  update(dt) {
    const cam = gameState.camera;
    const vp = gameState.viewport;

    // 1. Smooth zoom lerp (cursor-anchored when zooming via mouse wheel)
    if (Math.abs(cam.targetZoom - cam.zoom) > 0.0005) {
      cam.zoom += (cam.targetZoom - cam.zoom) * Math.min(1, dt * 12);
      if (this._wheelAnchorActive) {
        const effScale = Math.max(0.01, vp.baseScale * cam.zoom);
        cam.x = this._wheelWorldX - (this._wheelSX - vp.width * 0.5) / effScale;
        cam.y = this._wheelWorldY - (this._wheelSY - vp.height * 0.5) / effScale;
      }
      this._clampCamera();
    } else if (this._wheelAnchorActive) {
      cam.zoom = cam.targetZoom;
      this._wheelAnchorActive = false;
    }

    // 2. WASD / Arrow keyboard pan on PC
    let dx = 0;
    let dy = 0;
    if (this._panKeys.has('KeyW') || this._panKeys.has('ArrowUp')) dy -= 1;
    if (this._panKeys.has('KeyS') || this._panKeys.has('ArrowDown')) dy += 1;
    if (this._panKeys.has('KeyA') || this._panKeys.has('ArrowLeft')) dx -= 1;
    if (this._panKeys.has('KeyD') || this._panKeys.has('ArrowRight')) dx += 1;

    if (dx !== 0 || dy !== 0) {
      cam.focusTarget = null;
      this._wheelAnchorActive = false;
      const inv = dx !== 0 && dy !== 0 ? 1 / Math.SQRT2 : 1;
      const speed = 460 / Math.max(0.4, cam.zoom);
      cam.x += dx * inv * speed * dt;
      cam.y += dy * inv * speed * dt;
      this._clampCamera();
    } else if (cam.focusTarget && !this._isPanning) {
      const fx = cam.focusTarget.x - cam.x;
      const fy = cam.focusTarget.y - cam.y;
      if (Math.hypot(fx, fy) <= 4) {
        cam.x = cam.focusTarget.x;
        cam.y = cam.focusTarget.y;
        cam.focusTarget = null;
      } else {
        const step = Math.min(1, dt * 8.5);
        cam.x += fx * step;
        cam.y += fy * step;
      }
      this._clampCamera();
    }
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
    if (gameState.screen === 'title') {
      if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
        e.preventDefault();
        eventBus.emit('game:start');
      }
      return;
    }
    if (e.code === 'Escape') {
      if (!e.repeat) eventBus.emit('input:escape');
      return;
    }
    if (e.code === 'KeyP') {
      if (!e.repeat) eventBus.emit('input:togglePause');
      return;
    }
    if (e.code === 'KeyM') {
      if (!e.repeat) eventBus.emit('input:toggleMute');
      return;
    }
    if (e.code === 'KeyH') {
      if (!e.repeat) eventBus.emit('input:toggleGuide');
      return;
    }
    if (e.code === 'KeyR') {
      this.resetOverview();
      return;
    }
    if (gameState.paused) return;

    if (e.code === 'Digit1') {
      if (!e.repeat) eventBus.emit('input:focusShrine');
      return;
    }
    if (e.code === 'Digit2') {
      if (!e.repeat) eventBus.emit('input:focusWolf');
      return;
    }
    if (e.code === 'KeyL') {
      if (!e.repeat) eventBus.emit('input:cycleLeash');
      return;
    }

    if (e.code === 'Space') {
      this._spaceDown = true;
    } else if (
      e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD' ||
      e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight'
    ) {
      this._panKeys.add(e.code);
    }
  }

  _onKeyUp(e) {
    if (e.code === 'Space') {
      this._spaceDown = false;
    } else {
      this._panKeys.delete(e.code);
    }
  }

  _onWheel(e) {
    e.preventDefault();
    if (gameState.screen === 'title' || gameState.paused) return;
    const cam = gameState.camera;
    const vp = gameState.viewport;
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const oldScale = Math.max(0.01, vp.baseScale * cam.zoom);
    this._wheelWorldX = cam.x + (sx - vp.width * 0.5) / oldScale;
    this._wheelWorldY = cam.y + (sy - vp.height * 0.5) / oldScale;
    this._wheelSX = sx;
    this._wheelSY = sy;
    this._wheelAnchorActive = true;
    cam.focusTarget = null;

    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    cam.targetZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.targetZoom * factor));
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

    this._wheelAnchorActive = false;
    cam.focusTarget = null;

    // Pan by midpoint delta
    cam.x -= (newMidX - this._pinchMidX) / oldScale;
    cam.y -= (newMidY - this._pinchMidY) / oldScale;

    // 1:1 immediate pinch-zoom clamped to bounds
    if (this._pinchDist > 10) {
      const ratio = newDist / this._pinchDist;
      const next = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom * ratio));
      cam.zoom = next;
      cam.targetZoom = next;
    }

    this._pinchDist = newDist;
    this._pinchMidX = newMidX;
    this._pinchMidY = newMidY;
    this._clampCamera();
  }

  _onPointerDown(e) {
    if (gameState.screen === 'title') return;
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

    // Check HUD utility buttons ('?' / Mute / Pause / Pause Modal) first
    if ((e.pointerType !== 'mouse' || e.button === 0) && this._hudTapHandler && this._hudTapHandler(sx, sy)) {
      e.preventDefault();
      return;
    }

    if (gameState.paused) {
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
    if (gameState.screen === 'title' || gameState.paused) return;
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
    this._panKeys.clear();
    this._wheelAnchorActive = false;
    this._touches.clear();
    this._cancelActiveInteraction();
  }

  _onVisibilityChange() {
    if (document.hidden) {
      this._spaceDown = false;
      this._panKeys.clear();
      this._wheelAnchorActive = false;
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
