import { eventBus } from '../core/eventBus.js';
import { gameState } from '../core/gameState.js';

/**
 * Minimalist HUD (Milestone 6 — v0.6-world-expansion).
 * Strictly follows GDD.md NON-GOALS:
 * - Clean screen, no skill buttons, no EXP/Level, no HP bars, no gold/shop.
 * - Displays: Mana bar (top-left), Good/Evil Alignment bar (top-center),
 *   compact Season badge + Population (top-right), plus two tiny utility icons
 *   ('?' 3-gesture reference card and audio mute toggle).
 * - Zero allocations per frame.
 */

const TUTORIAL_STORAGE_KEY = 'bw2_pixel_tutorial_done_v1';
const TUTORIAL_FAILSAFE_SEC = 25;
const TUTORIAL_STEPS = [
  '1/4: Kéo tài nguyên thả vào Kho / Công trình',
  '2/4: Xoa đầu hoặc tát Sói Trắng',
  '3/4: Giữ chuột phải / kéo đất trống vẽ phép',
  '4/4: Chạm đúp đất trống để gọi Sói',
];

export class HudUI {
  /**
   * @param {import('../core/audio.js').AudioSystem} [audioSystem]
   */
  constructor(audioSystem) {
    this.audio = audioSystem || null;
    this._displayMana = gameState.belief.mana;
    this._displayAlignment = gameState.belief.alignment;
    this._showGuide = true;
    this._guideAutoDismissed = false;
    this._unsubs = [];

    // Non-blocking 4-step tutorial state
    this._tutStep = -1;
    this._tutTimer = 0;

    // Cached hit rects for the two tiny utility icons (updated in render)
    this._helpRect = { x: 14, y: 52, w: 26, h: 26 };
    this._muteRect = { x: 46, y: 52, w: 26, h: 26 };
    this._resetRect = { x: 14, y: 162, w: 68, h: 20 };
  }

  _loadTutorialDone() {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(TUTORIAL_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  _markTutorialDone() {
    this._tutStep = -1;
    this._tutTimer = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(TUTORIAL_STORAGE_KEY, '1');
      }
    } catch {
      // Ignore
    }
  }

  _advanceTutorialFrom(expectedStep) {
    if (this._tutStep !== expectedStep) return;
    if (expectedStep + 1 >= TUTORIAL_STEPS.length) {
      this._markTutorialDone();
    } else {
      this._tutStep = expectedStep + 1;
      this._tutTimer = TUTORIAL_FAILSAFE_SEC;
    }
  }

  init() {
    this.destroy();
    if (!this._loadTutorialDone()) {
      this._tutStep = 0;
      this._tutTimer = TUTORIAL_FAILSAFE_SEC;
    } else {
      this._tutStep = -1;
    }

    this._unsubs = [
      eventBus.on('village:resourceDelivered', () => this._advanceTutorialFrom(0)),
      eventBus.on('CREATURE_PETTED', () => this._advanceTutorialFrom(1)),
      eventBus.on('CREATURE_SLAPPED', () => this._advanceTutorialFrom(1)),
      eventBus.on('MIRACLE_CAST', () => {
        if (!this._guideAutoDismissed) {
          this._guideAutoDismissed = true;
          this._showGuide = false;
        }
        this._advanceTutorialFrom(2);
      }),
      eventBus.on('CAMPFIRE_CREATED', () => {
        if (!this._guideAutoDismissed) {
          this._guideAutoDismissed = true;
          this._showGuide = false;
        }
        this._advanceTutorialFrom(2);
      }),
      eventBus.on('GODHAND_CALL_WOLF', () => this._advanceTutorialFrom(3)),
    ];
  }

  destroy() {
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  /**
   * Handles screen-space clicks on the tiny '?' or Mute utility icons (and Reset inside '?').
   * Returns true if the click was consumed by the HUD.
   */
  handleScreenTap(sx, sy) {
    const h = this._helpRect;
    if (sx >= h.x && sx <= h.x + h.w && sy >= h.y && sy <= h.y + h.h) {
      this._showGuide = !this._showGuide;
      this._guideAutoDismissed = true;
      return true;
    }

    const m = this._muteRect;
    if (this.audio && sx >= m.x && sx <= m.x + m.w && sy >= m.y && sy <= m.y + m.h) {
      this.audio.toggleMute();
      return true;
    }

    if (this._showGuide) {
      const r = this._resetRect;
      if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.removeItem('bw2_pixel_village_save_v1');
            localStorage.removeItem('bw2_pixel_season_v1');
            localStorage.removeItem('bw2_pixel_creature_weights_v1');
            localStorage.removeItem('bw2_pixel_creature_meta_v1');
            localStorage.removeItem(TUTORIAL_STORAGE_KEY);
          }
          if (typeof window !== 'undefined' && window.location) {
            window.location.reload();
          }
        } catch {
          // Ignore
        }
        return true;
      }
    }

    return false;
  }

  update(dt) {
    const belief = gameState.belief;
    this._displayMana += (belief.mana - this._displayMana) * Math.min(1, dt * 8);
    this._displayAlignment += (belief.alignment - this._displayAlignment) * Math.min(1, dt * 8);

    // Fail-safe auto-advance so players never get stuck on a tutorial tip
    if (this._tutStep >= 0) {
      this._tutTimer -= dt;
      if (this._tutTimer <= 0) {
        this._advanceTutorialFrom(this._tutStep);
      }
    }
  }

  _drawBevelPanel(ctx, x, y, w, h, borderColor, bgColor = 'rgba(14, 26, 42, 0.84)', showRivets = true) {
    // 1. Deep outer pixel rim
    ctx.fillStyle = '#071019';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);

    // 2. Panel body
    ctx.fillStyle = bgColor;
    ctx.fillRect(x, y, w, h);

    // 3. Accent outer border
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    // 4. Inner classic pixel bevel (top/left light, bottom/right dark)
    ctx.fillStyle = 'rgba(255, 248, 224, 0.22)';
    ctx.fillRect(x + 2, y + 2, w - 4, 1);
    ctx.fillRect(x + 2, y + 2, 1, h - 4);

    ctx.fillStyle = 'rgba(4, 10, 18, 0.48)';
    ctx.fillRect(x + 2, y + h - 3, w - 4, 1);
    ctx.fillRect(x + w - 3, y + 2, 1, h - 4);

    // 5. Brass corner rivets (classic RPG/God-Game frame touch)
    if (showRivets) {
      ctx.fillStyle = '#d4a857';
      ctx.fillRect(x + 2, y + 2, 2, 2);
      ctx.fillRect(x + w - 4, y + 2, 2, 2);
      ctx.fillRect(x + 2, y + h - 4, 2, 2);
      ctx.fillRect(x + w - 4, y + h - 4, 2, 2);
    }
  }

  _drawShadowText(ctx, text, x, y, color) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  render(ctx) {
    const { width } = gameState.viewport;
    const belief = gameState.belief;
    const popCount = gameState.village.villagers.length;
    const popCap = gameState.village.housingCap || 8;

    const padX = 14;
    const padY = 12;
    const barW = Math.min(156, Math.max(96, Math.floor(width * 0.22)));
    const barH = 14;

    ctx.save();

    // --- 1. Top-Left: Belief / Mana Bar ---
    const panelW = barW + 38;
    const panelH = 34;

    this._drawBevelPanel(ctx, padX, padY, panelW, panelH, 'rgba(128, 222, 234, 0.65)');

    // Tiny pixel crystal icon
    const iconX = padX + 10;
    const iconY = padY + 9;
    ctx.fillStyle = '#4dd0e1';
    ctx.fillRect(iconX + 3, iconY, 6, 4);
    ctx.fillStyle = '#80f5ff';
    ctx.fillRect(iconX + 1, iconY + 4, 10, 8);
    ctx.fillStyle = '#e0ffff';
    ctx.fillRect(iconX + 3, iconY + 4, 4, 6);
    ctx.fillStyle = '#26a69a';
    ctx.fillRect(iconX + 3, iconY + 12, 6, 4);

    // Bar track (recessed pixel slot)
    const trackX = padX + 28;
    const trackY = padY + 10;
    ctx.fillStyle = '#091522';
    ctx.fillRect(trackX, trackY, barW, barH);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(trackX, trackY, barW, 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(trackX, trackY + barH - 1, barW, 1);

    const ratio = belief.maxMana > 0 ? Math.max(0, Math.min(1, this._displayMana / belief.maxMana)) : 0;
    const fillW = Math.round((barW - 4) * ratio);
    if (fillW > 0) {
      ctx.fillStyle = belief.pulse > 0.15 ? '#aefaff' : '#4dd0e1';
      ctx.fillRect(trackX + 2, trackY + 2, fillW, barH - 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.fillRect(trackX + 2, trackY + 2, fillW, 3);
      ctx.fillStyle = 'rgba(10, 80, 95, 0.35)';
      ctx.fillRect(trackX + 2, trackY + barH - 4, fillW, 2);
    }

    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._drawShadowText(
      ctx,
      `${Math.floor(belief.mana)} / ${belief.maxMana}`,
      trackX + barW * 0.5,
      trackY + barH * 0.5 + 1,
      '#ffffff'
    );

    // --- 1b. Tiny '?' Gesture Guide & Mute icons below Mana bar ---
    this._helpRect.x = padX;
    this._helpRect.y = padY + panelH + 6;
    this._muteRect.x = padX + 32;
    this._muteRect.y = padY + panelH + 6;

    this._renderTinyIconBtn(ctx, this._helpRect, this._showGuide, '?');
    if (this.audio) {
      this._renderMuteBtn(ctx, this._muteRect, this.audio.muted);
    }

    if (this._showGuide) {
      this._renderGestureGuideCard(ctx, padX, this._helpRect.y + this._helpRect.h + 6);
    }

    // --- 2. Top-Center: Good / Evil Alignment Bar (-100 .. +100) ---
    const alignPanelW = Math.min(164, Math.max(116, Math.floor(width * 0.24)));
    const alignPanelH = 34;
    const alignX = Math.round((width - alignPanelW) * 0.5);
    const alignY = padY;

    const popW = 76;
    const seasonW = 64;
    if (alignX > padX + panelW + 6 && alignX + alignPanelW < width - padX - popW - seasonW - 14) {
      const alignBorder =
        this._displayAlignment >= 15
          ? 'rgba(255, 232, 140, 0.72)'
          : this._displayAlignment <= -15
            ? 'rgba(235, 80, 100, 0.72)'
            : 'rgba(200, 215, 230, 0.55)';
      this._drawBevelPanel(ctx, alignX, alignY, alignPanelW, alignPanelH, alignBorder);

      ctx.fillStyle = '#ef5350';
      ctx.fillRect(alignX + 8, alignY + 13, 8, 8);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(alignX + alignPanelW - 16, alignY + 13, 8, 8);

      const aTrackX = alignX + 22;
      const aTrackY = alignY + 13;
      const aTrackW = alignPanelW - 44;
      const aTrackH = 8;

      ctx.fillStyle = '#15101b';
      ctx.fillRect(aTrackX, aTrackY, aTrackW, aTrackH);

      const halfW = Math.floor(aTrackW * 0.5);
      ctx.fillStyle = 'rgba(211, 47, 47, 0.5)';
      ctx.fillRect(aTrackX + 1, aTrackY + 1, halfW - 1, aTrackH - 2);
      ctx.fillStyle = 'rgba(255, 213, 79, 0.5)';
      ctx.fillRect(aTrackX + halfW, aTrackY + 1, aTrackW - halfW - 1, aTrackH - 2);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillRect(aTrackX + halfW, aTrackY - 2, 1, aTrackH + 4);

      const norm = (this._displayAlignment + 100) / 200;
      const markerX = Math.round(aTrackX + 2 + norm * (aTrackW - 4));
      ctx.fillStyle =
        this._displayAlignment >= 15
          ? '#fff59d'
          : this._displayAlignment <= -15
            ? '#ff6e6e'
            : '#ffffff';
      ctx.fillRect(markerX - 3, aTrackY - 3, 6, aTrackH + 6);
      ctx.strokeStyle = '#0c1c2c';
      ctx.lineWidth = 1;
      ctx.strokeRect(markerX - 3, aTrackY - 3, 6, aTrackH + 6);
    }

    // --- 3. Top-Right: Population Count ---
    const popH = 34;
    const popX = width - padX - popW;
    const popY = padY;

    this._drawBevelPanel(ctx, popX, popY, popW, popH, 'rgba(255, 232, 163, 0.65)');

    const vx = popX + 10;
    const vy = popY + 8;
    ctx.fillStyle = '#ffd9a8';
    ctx.fillRect(vx + 2, vy, 8, 6);
    ctx.fillStyle = '#4fc3f7';
    ctx.fillRect(vx, vy + 7, 12, 7);
    ctx.fillStyle = '#6d4c41';
    ctx.fillRect(vx + 2, vy + 14, 3, 4);
    ctx.fillRect(vx + 7, vy + 14, 3, 4);

    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, `${popCount}/${popCap}`, popX + 28, popY + popH * 0.5 + 1, '#fff8e1');

    // --- 4. Compact Season Badge (icon + progress ring + year) next to Population ---
    this._renderSeasonBadge(ctx, popX - 8 - seasonW, popY, seasonW, popH);

    // --- 5. Non-blocking 4-step Tutorial Toast (only shown until completed) ---
    if (this._tutStep >= 0 && this._tutStep < TUTORIAL_STEPS.length) {
      this._renderTutorialToast(ctx, width, padY + 42);
    }

    ctx.restore();
  }

  _renderTutorialToast(ctx, viewW, y) {
    const text = TUTORIAL_STEPS[this._tutStep];
    ctx.font = 'bold 11px monospace';
    const textW = ctx.measureText ? ctx.measureText(text).width : text.length * 6.5;
    const w = Math.min(viewW - 32, Math.max(190, Math.round(textW + 28)));
    const h = 24;
    const x = Math.round((viewW - w) * 0.5);

    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(255, 232, 130, 0.72)', 'rgba(13, 27, 42, 0.88)', true);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, text, x + w * 0.5, y + h * 0.5 + 1, '#fff8e1');
  }

  _renderTinyIconBtn(ctx, rect, active, label) {
    this._drawBevelPanel(
      ctx,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      active ? 'rgba(128, 245, 255, 0.85)' : 'rgba(180, 210, 230, 0.55)',
      active ? 'rgba(26, 62, 88, 0.9)' : 'rgba(13, 27, 42, 0.8)',
      false
    );

    ctx.font = 'bold 13px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, label, rect.x + rect.w * 0.5, rect.y + rect.h * 0.5 + 1, '#fff8e1');
  }

  _renderMuteBtn(ctx, rect, muted) {
    this._drawBevelPanel(
      ctx,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      muted ? 'rgba(239, 83, 80, 0.75)' : 'rgba(180, 210, 230, 0.55)',
      'rgba(13, 27, 42, 0.8)',
      false
    );

    const cx = rect.x + 8;
    const cy = rect.y + 9;
    ctx.fillStyle = muted ? '#ef5350' : '#fff8e1';
    ctx.fillRect(cx, cy + 2, 4, 4);
    ctx.fillRect(cx + 4, cy, 3, 8);
    if (muted) {
      ctx.fillRect(cx + 9, cy + 1, 2, 2);
      ctx.fillRect(cx + 11, cy + 3, 2, 2);
      ctx.fillRect(cx + 9, cy + 5, 2, 2);
    } else {
      ctx.fillRect(cx + 9, cy + 2, 2, 4);
      ctx.fillRect(cx + 12, cy + 1, 2, 6);
    }
  }

  _renderGestureGuideCard(ctx, x, y) {
    const w = 152;
    const h = 112;
    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(255, 232, 163, 0.58)', 'rgba(13, 27, 42, 0.88)', true);

    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    this._drawShadowText(ctx, 'O   Mua  (15)', x + 10, y + 14, '#80f5ff');
    this._drawShadowText(ctx, 'Z/V Lua  (20)', x + 10, y + 32, '#ff8a65');
    this._drawShadowText(ctx, '@/+ An   (18)', x + 10, y + 50, '#ffd54f');
    this._drawShadowText(ctx, 'S   Lanh (16)', x + 10, y + 68, '#69f0ae');

    // Tiny Reset save button inside '?' card (keeps main HUD completely clean)
    const r = this._resetRect;
    r.x = x + 10;
    r.y = y + 84;
    r.w = 64;
    r.h = 19;
    this._drawBevelPanel(
      ctx,
      r.x,
      r.y,
      r.w,
      r.h,
      'rgba(239, 154, 154, 0.72)',
      'rgba(183, 28, 28, 0.55)',
      false
    );
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    this._drawShadowText(ctx, 'Reset', r.x + r.w * 0.5, r.y + r.h * 0.5 + 1, '#ffebee');
  }

  _renderSeasonBadge(ctx, x, y, w, h) {
    const s = gameState.season;
    if (!s) return;

    const progress = s.duration > 0 ? Math.max(0, Math.min(1, s.timer / s.duration)) : 0;
    let ringColor = '#f48fb1';
    if (s.name === 'summer') ringColor = '#ffd54f';
    else if (s.name === 'autumn') ringColor = '#ff9800';
    else if (s.name === 'winter') ringColor = '#81d4fa';

    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(200, 225, 240, 0.58)');

    const cx = x + 17;
    const cy = y + h * 0.5;
    const r = 10;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI * 0.5, -Math.PI * 0.5 + progress * Math.PI * 2);
    ctx.stroke();

    const ix = Math.round(cx);
    const iy = Math.round(cy);
    if (s.name === 'spring') {
      ctx.fillStyle = '#ffd1dc';
      ctx.fillRect(ix - 3, iy - 1, 6, 2);
      ctx.fillRect(ix - 1, iy - 3, 2, 6);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(ix - 1, iy - 1, 2, 2);
    } else if (s.name === 'summer') {
      ctx.fillStyle = '#ffd54f';
      ctx.fillRect(ix - 3, iy - 3, 6, 6);
      ctx.fillStyle = '#fff59d';
      ctx.fillRect(ix - 2, iy - 2, 4, 4);
    } else if (s.name === 'autumn') {
      ctx.fillStyle = '#ff9800';
      ctx.fillRect(ix - 3, iy - 2, 6, 4);
      ctx.fillRect(ix - 1, iy - 4, 2, 8);
    } else {
      ctx.fillStyle = '#e1f5fe';
      ctx.fillRect(ix - 1, iy - 4, 2, 8);
      ctx.fillRect(ix - 4, iy - 1, 8, 2);
    }

    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, `Y${s.year}`, x + 33, cy + 1, '#fff8e1');
  }
}
