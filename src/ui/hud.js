import { eventBus } from '../core/eventBus.js';
import { gameState, HAND_STATE } from '../core/gameState.js';
import {
  getWolfPersonalitySummary,
  getWorldBannerInfo,
  getBuildingHoverSummary,
  getVillageMilestoneSummary,
  getVillagerHoverSummary,
  getLeashMeta,
} from '../core/balance.js';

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

const GUIDE_ROWS = [
  ['O', 'Mưa', '(15)', '#80f5ff'],
  ['Z/V', 'Lửa', '(20)', '#ff8a65'],
  ['@/+', 'Ăn', '(18)', '#ffd54f'],
  ['S', 'Lành', '(16)', '#69f0ae'],
  ['△', 'Rừng', '(14)', '#76ff03'],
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

    // Non-blocking atmospheric announcement ribbon (Season / World Event / Wolf Milestone)
    this._banner = {
      active: false,
      text: '',
      color: '#ffe082',
      timer: 0,
      maxTimer: 3.6,
    };

    // Cached hit rects for utility icons & pause card buttons (updated in render)
    this._helpRect = { x: 14, y: 52, w: 26, h: 26 };
    this._muteRect = { x: 46, y: 52, w: 26, h: 26 };
    this._pauseRect = { x: 78, y: 52, w: 26, h: 26 };
    this._leashRect = { x: 110, y: 52, w: 26, h: 26 };
    this._resetRect = { x: 14, y: 178, w: 68, h: 20 };
    this._resumeBtnRect = { x: 0, y: 0, w: 0, h: 0 };
    this._saveBtnRect = { x: 0, y: 0, w: 0, h: 0 };
    this._resetCamBtnRect = { x: 0, y: 0, w: 0, h: 0 };
    this._saveNoticeTimer = 0;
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
      eventBus.on('input:toggleGuide', () => {
        this._showGuide = !this._showGuide;
        this._guideAutoDismissed = true;
      }),
      eventBus.on('input:toggleMute', () => {
        if (this.audio) this.audio.toggleMute();
      }),
      eventBus.on('SEASON_CHANGED', (p) => this._showBannerFrom('season', p)),
      eventBus.on('WORLD_EVENT_PHASE', (p) => {
        if (p && p.type && p.type !== 'none') {
          this._showBannerFrom(`event_${p.type}`, p);
        }
      }),
      eventBus.on('WORLD_WISH_COMPLETED', (p) => this._showBannerFrom('wish_completed', p)),
      eventBus.on('MIRACLE_SYNERGY_STEAM', (p) => this._showBannerFrom('synergy_steam', p)),
      eventBus.on('MIRACLE_SYNERGY_BLOOM', (p) => this._showBannerFrom('synergy_bloom', p)),
      eventBus.on('CREATURE_EVOLVED', (p) => this._showBannerFrom('wolf_evolved', p)),
      eventBus.on('CREATURE_GROWTH_STAGE', (p) => this._showBannerFrom('wolf_evolved', p)),
      eventBus.on('CREATURE_ARCHETYPE_CHANGED', (p) => this._showBannerFrom('wolf_archetype', p)),
      eventBus.on('WORLD_WONDER_COMPLETED', () => this._showBannerFrom('wonder_completed', {})),
      eventBus.on('village:buildingCompleted', (p) => {
        const b = p && p.building;
        if (b && b.type && b.type !== 'wonder') {
          this._showBannerFrom('landmark_completed', { type: b.type });
        }
      }),
    ];
  }

  _showBannerFrom(kind, payload) {
    const info = getWorldBannerInfo(kind, payload);
    if (!info || !info.text) return;
    this._banner.active = true;
    this._banner.text = info.text;
    this._banner.color = info.color || '#ffe082';
    this._banner.timer = this._banner.maxTimer;
  }

  destroy() {
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  _hitTest(rect, sx, sy) {
    return sx >= rect.x && sx <= rect.x + rect.w && sy >= rect.y && sy <= rect.y + rect.h;
  }

  /**
   * Handles screen-space clicks on HUD utility icons, Reset, and Pause modal buttons.
   * Returns true if the click was consumed by the HUD.
   */
  handleScreenTap(sx, sy) {
    if (gameState.paused) {
      if (this._hitTest(this._resumeBtnRect, sx, sy) || this._hitTest(this._pauseRect, sx, sy)) {
        eventBus.emit('game:togglePause');
        return true;
      }
      if (this._hitTest(this._saveBtnRect, sx, sy)) {
        eventBus.emit('game:saveNow');
        this._saveNoticeTimer = 2.2;
        return true;
      }
      if (this._hitTest(this._resetCamBtnRect, sx, sy)) {
        eventBus.emit('input:resetCamera');
        eventBus.emit('game:togglePause');
        return true;
      }
      if (this.audio && this._hitTest(this._muteRect, sx, sy)) {
        this.audio.toggleMute();
        return true;
      }
      if (this._hitTest(this._helpRect, sx, sy)) {
        this._showGuide = !this._showGuide;
        this._guideAutoDismissed = true;
        return true;
      }
      return true;
    }

    if (this._hitTest(this._helpRect, sx, sy)) {
      this._showGuide = !this._showGuide;
      this._guideAutoDismissed = true;
      return true;
    }

    if (this.audio && this._hitTest(this._muteRect, sx, sy)) {
      this.audio.toggleMute();
      return true;
    }

    if (this._hitTest(this._pauseRect, sx, sy)) {
      eventBus.emit('game:togglePause');
      return true;
    }

    if (this._hitTest(this._leashRect, sx, sy)) {
      eventBus.emit('input:cycleLeash');
      return true;
    }

    if (this._showGuide && this._hitTest(this._resetRect, sx, sy)) {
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

    if (this._banner.active) {
      this._banner.timer -= dt;
      if (this._banner.timer <= 0) {
        this._banner.active = false;
        this._banner.timer = 0;
      }
    }

    if (this._saveNoticeTimer > 0) {
      this._saveNoticeTimer = Math.max(0, this._saveNoticeTimer - dt);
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

    // --- 1b. Tiny '?' Gesture Guide, Mute, Pause, and Divine Leash icons below Mana bar ---
    this._helpRect.x = padX;
    this._helpRect.y = padY + panelH + 6;
    this._muteRect.x = padX + 32;
    this._muteRect.y = padY + panelH + 6;
    this._pauseRect.x = padX + 64;
    this._pauseRect.y = padY + panelH + 6;
    this._leashRect.x = padX + 96;
    this._leashRect.y = padY + panelH + 6;

    this._renderTinyIconBtn(ctx, this._helpRect, this._showGuide, '?');
    if (this.audio) {
      this._renderMuteBtn(ctx, this._muteRect, this.audio.muted);
    }
    this._renderPauseBtn(ctx, this._pauseRect, gameState.paused);
    this._renderLeashBtn(ctx, this._leashRect);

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

    // --- 4b. Compact Village Stock Strip (Food / Wood / Stone) tucked below top-right panels ---
    const stockW = popW + seasonW + 8; // 148px aligned flush with Season + Pop
    const stockH = 24;
    const stockX = width - padX - stockW;
    const stockY = popY + popH + 6;
    this._renderStockStrip(ctx, stockX, stockY, stockW, stockH);

    // --- 5. Atmospheric Event/Season Banner OR 4-step Tutorial Toast (never overlapping) ---
    const toastY =
      width < 680
        ? this._showGuide
          ? this._helpRect.y + this._helpRect.h + 160
          : padY + 76
        : padY + 42;
    if (!gameState.paused && this._banner.active) {
      this._renderWorldBanner(ctx, width, toastY);
    } else if (!gameState.paused && this._tutStep >= 0 && this._tutStep < TUTORIAL_STEPS.length) {
      this._renderTutorialToast(ctx, width, toastY);
    }

    // --- 5b. Contextual Non-RPG White Wolf, Villager, OR Building Hover Card ---
    if (
      !gameState.paused &&
      gameState.godHand.state !== HAND_STATE.GRAB &&
      gameState.godHand.state !== HAND_STATE.DRAW_MIRACLE
    ) {
      if (gameState.creature && gameState.godHand.hoveredType === 'creature') {
        this._renderWolfHoverCard(ctx, width, gameState.viewport.height, gameState.creature);
      } else if (gameState.godHand.hoveredType === 'villager' && gameState.godHand.hoveredId) {
        const vils = gameState.village.villagers;
        for (let i = 0; i < vils.length; i++) {
          if (vils[i].id === gameState.godHand.hoveredId) {
            this._renderVillagerHoverCard(ctx, width, gameState.viewport.height, vils[i]);
            break;
          }
        }
      } else if (gameState.godHand.hoveredType === 'building' && gameState.godHand.hoveredId) {
        const blds = gameState.world.buildings;
        for (let i = 0; i < blds.length; i++) {
          if (blds[i].id === gameState.godHand.hoveredId) {
            this._renderBuildingHoverCard(ctx, width, gameState.viewport.height, blds[i]);
            break;
          }
        }
      }
    }

    // --- 6. Focused Pixel Pause Modal (only when paused) ---
    if (gameState.paused) {
      this._renderPauseOverlay(ctx, width, gameState.viewport.height);
    }

    ctx.restore();
  }

  _renderWorldBanner(ctx, viewW, y) {
    const b = this._banner;
    const fadeIn = Math.min(1, (b.maxTimer - b.timer) / 0.25);
    const fadeOut = Math.min(1, b.timer / 0.55);
    const alpha = Math.max(0, Math.min(1, Math.min(fadeIn, fadeOut)));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = 'bold 12px monospace';
    const textW = ctx.measureText ? ctx.measureText(b.text).width : b.text.length * 7;
    const w = Math.min(viewW - 28, Math.max(180, Math.round(textW + 34)));
    const h = 26;
    const x = Math.round((viewW - w) * 0.5);

    this._drawBevelPanel(ctx, x, y, w, h, b.color, 'rgba(13, 27, 42, 0.92)', true);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, b.text, x + w * 0.5, y + h * 0.5 + 1, b.color);
    ctx.restore();
  }

  _renderWolfHoverCard(ctx, viewW, viewH, creature) {
    const info = getWolfPersonalitySummary(creature);
    const headerLeft = `${info.stageLabel} • ${info.archetypeLabel}`;
    const leashTag = `[${info.leashLabel}]`;
    const line2 = `${info.intentionLabel} • ${info.driveSummary}`;
    const line3 = info.lastMemoryLabel
      ? `Nhớ: ${info.lastMemoryLabel} • Xoa/Tát dạy`
      : '[L] Dây xích • Xoa đầu / Tát răn đe';

    ctx.font = 'bold 11px monospace';
    const w1 = (ctx.measureText ? ctx.measureText(headerLeft).width : headerLeft.length * 6.6)
      + (ctx.measureText ? ctx.measureText(leashTag).width : leashTag.length * 6.6)
      + 18;
    ctx.font = '10px monospace';
    const w2 = ctx.measureText ? ctx.measureText(line2).width : line2.length * 6;
    ctx.font = '9px monospace';
    const w3 = ctx.measureText ? ctx.measureText(line3).width : line3.length * 5.6;

    const w = Math.min(viewW - 28, Math.max(268, Math.round(Math.max(w1, w2, w3) + 22)));
    const h = 66;
    const x = viewW < 600 ? Math.round((viewW - w) * 0.5) : 14;
    const y = viewW < 600 ? viewH - h - 46 : viewH - h - 14;

    this._drawBevelPanel(ctx, x, y, w, h, info.accentColor, 'rgba(13, 27, 42, 0.92)', true);

    ctx.textBaseline = 'middle';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'left';
    this._drawShadowText(ctx, headerLeft, x + 10, y + 15, info.accentColor);
    ctx.textAlign = 'right';
    this._drawShadowText(ctx, leashTag, x + w - 10, y + 15, info.leashColor);

    ctx.textAlign = 'left';
    ctx.font = '10px monospace';
    this._drawShadowText(ctx, line2, x + 10, y + 35, '#fff8e1');

    ctx.font = '9px monospace';
    this._drawShadowText(ctx, line3, x + 10, y + 53, '#b0bec5');
  }

  _renderVillagerHoverCard(ctx, viewW, viewH, villager) {
    const info = getVillagerHoverSummary(villager);
    if (!info) return;

    ctx.font = 'bold 11px monospace';
    const titleW = (ctx.measureText ? ctx.measureText(info.roleLabel).width : info.roleLabel.length * 6.6)
      + (ctx.measureText ? ctx.measureText(info.emotionLabel).width : info.emotionLabel.length * 6.6)
      + 22;
    ctx.font = '10px monospace';
    const taskW = ctx.measureText ? ctx.measureText(info.taskLabel).width : info.taskLabel.length * 6;

    const w = Math.min(viewW - 28, Math.max(216, Math.round(Math.max(titleW, taskW) + 24)));
    const h = 48;
    const x = viewW < 600 ? Math.round((viewW - w) * 0.5) : 14;
    const y = viewW < 600 ? viewH - h - 46 : viewH - h - 14;

    this._drawBevelPanel(ctx, x, y, w, h, info.accentColor, 'rgba(13, 27, 42, 0.92)', true);

    ctx.textBaseline = 'middle';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'left';
    this._drawShadowText(ctx, info.roleLabel, x + 10, y + 15, info.accentColor);
    ctx.textAlign = 'right';
    this._drawShadowText(ctx, info.emotionLabel, x + w - 10, y + 15, info.emotionColor);

    ctx.textAlign = 'left';
    ctx.font = '10px monospace';
    this._drawShadowText(ctx, info.taskLabel, x + 10, y + 34, '#fff8e1');
  }

  _renderBuildingHoverCard(ctx, viewW, viewH, building) {
    const info = getBuildingHoverSummary(building, gameState.village.food);
    if (!info) return;
    ctx.font = '10px monospace';
    const detailW = ctx.measureText ? ctx.measureText(info.detail).width : info.detail.length * 6;
    const w = Math.min(viewW - 28, Math.max(226, Math.round(detailW + 24)));
    const h = 46;
    const x = viewW < 600 ? Math.round((viewW - w) * 0.5) : 14;
    const y = viewW < 600 ? viewH - h - 46 : viewH - h - 14;

    this._drawBevelPanel(ctx, x, y, w, h, info.accentColor, 'rgba(13, 27, 42, 0.9)', true);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 11px monospace';
    this._drawShadowText(ctx, info.title, x + 10, y + 15, info.accentColor);

    ctx.font = '10px monospace';
    this._drawShadowText(ctx, info.detail, x + 10, y + 32, '#fff8e1');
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

  _renderPauseBtn(ctx, rect, paused) {
    this._drawBevelPanel(
      ctx,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      paused ? 'rgba(255, 213, 79, 0.85)' : 'rgba(180, 210, 230, 0.55)',
      paused ? 'rgba(62, 52, 24, 0.9)' : 'rgba(13, 27, 42, 0.8)',
      false
    );

    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + rect.h * 0.5;
    ctx.fillStyle = paused ? '#ffe082' : '#fff8e1';
    if (paused) {
      ctx.beginPath();
      ctx.moveTo(cx - 3, cy - 5);
      ctx.lineTo(cx + 5, cy);
      ctx.lineTo(cx - 3, cy + 5);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(cx - 4, cy - 5, 3, 10);
      ctx.fillRect(cx + 1, cy - 5, 3, 10);
    }
  }

  _renderLeashBtn(ctx, rect) {
    const mode = (gameState.creature && gameState.creature.leash && gameState.creature.leash.mode) || 'none';
    const active = mode !== 'none';
    const meta = getLeashMeta(mode);
    const iconW = 26;
    const iconH = 26;

    this._drawBevelPanel(
      ctx,
      rect.x,
      rect.y,
      iconW,
      iconH,
      active ? meta.color : 'rgba(180, 210, 230, 0.55)',
      active ? 'rgba(20, 42, 58, 0.92)' : 'rgba(13, 27, 42, 0.8)',
      false
    );

    // Crisp pixel collar loop + diagonal chain links
    const ox = rect.x + 6;
    const oy = rect.y + 6;
    const col = active ? meta.color : '#cfd8dc';
    ctx.fillStyle = col;
    // Collar ring (bottom-left)
    ctx.fillRect(ox + 1, oy + 7, 5, 2);
    ctx.fillRect(ox, oy + 9, 2, 4);
    ctx.fillRect(ox + 5, oy + 9, 2, 4);
    ctx.fillRect(ox + 1, oy + 12, 5, 2);
    // Diagonal chain links leading up-right
    ctx.fillRect(ox + 6, oy + 6, 3, 2);
    ctx.fillRect(ox + 8, oy + 4, 3, 2);
    ctx.fillRect(ox + 10, oy + 1, 3, 3);
    if (active) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(ox + 11, oy + 2, 1, 1);
    }

    // Compact active role tag beside the Leash icon (hides when unleashed)
    if (active) {
      ctx.font = 'bold 10px monospace';
      const label = meta.shortLabel;
      const tw = ctx.measureText ? ctx.measureText(label).width : label.length * 6;
      const tagW = Math.min(64, Math.max(38, Math.round(tw + 14)));
      const tagX = rect.x + iconW + 4;
      const tagY = rect.y + 2;
      const tagH = 22;
      this._drawBevelPanel(ctx, tagX, tagY, tagW, tagH, meta.color, 'rgba(13, 27, 42, 0.9)', false);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      this._drawShadowText(ctx, label, tagX + tagW * 0.5, tagY + tagH * 0.5 + 1, meta.color);
      rect.w = iconW + 4 + tagW;
    } else {
      rect.w = iconW;
    }
  }

  _renderStockStrip(ctx, x, y, w, h) {
    const v = gameState.village;
    const food = Math.floor(v.food || 0);
    const wood = Math.floor(v.wood || 0);
    const stone = Math.floor(v.stone || 0);

    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(200, 220, 235, 0.5)', 'rgba(13, 27, 42, 0.82)', false);

    const cy = y + h * 0.5;
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    // Food icon (wheat grain)
    const fx = x + 8;
    ctx.fillStyle = '#ffd54f';
    ctx.fillRect(fx, cy - 4, 3, 8);
    ctx.fillStyle = '#ffb300';
    ctx.fillRect(fx + 3, cy - 2, 2, 6);
    this._drawShadowText(ctx, `${food}`, fx + 9, cy + 1, food < 15 ? '#ff8a80' : '#ffe082');

    // Wood icon (log)
    const wx = x + 57;
    ctx.fillStyle = '#8d6e63';
    ctx.fillRect(wx, cy - 3, 7, 6);
    ctx.fillStyle = '#d7ccc8';
    ctx.fillRect(wx + 5, cy - 2, 2, 4);
    this._drawShadowText(ctx, `${wood}`, wx + 11, cy + 1, wood < 2 ? '#ffab91' : '#d7ccc8');

    // Stone icon (rock)
    const sx = x + 104;
    ctx.fillStyle = '#b0bec5';
    ctx.fillRect(sx, cy - 3, 6, 6);
    ctx.fillStyle = '#eceff1';
    ctx.fillRect(sx + 1, cy - 3, 3, 2);
    this._drawShadowText(ctx, `${stone}`, sx + 10, cy + 1, '#cfd8dc');
  }

  _renderPauseOverlay(ctx, viewW, viewH) {
    ctx.fillStyle = 'rgba(7, 16, 25, 0.58)';
    ctx.fillRect(0, 0, viewW, viewH);

    const w = Math.min(312, viewW - 28);
    const h = 234;
    const x = Math.round((viewW - w) * 0.5);
    const y = Math.round((viewH - h) * 0.5);

    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(255, 232, 163, 0.8)', 'rgba(13, 27, 42, 0.95)', true);

    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._drawShadowText(ctx, 'TẠM DỪNG', x + w * 0.5, y + 24, '#ffe082');

    const v = gameState.village;
    const milestone = getVillageMilestoneSummary({
      buildings: gameState.world.buildings,
      alignment: gameState.belief.alignment,
      creature: gameState.creature,
      season: gameState.season,
      villagersCount: v.villagers.length,
      housingCap: v.housingCap || 8,
      wishesFulfilled: v.wishesFulfilled || 0,
    });

    ctx.font = 'bold 11px monospace';
    this._drawShadowText(
      ctx,
      `${milestone.deityLabel}  •  Năm ${milestone.year}  •  Dân ${milestone.popText}`,
      x + w * 0.5,
      y + 49,
      milestone.deityColor
    );

    ctx.font = '11px monospace';
    const wonderMark = milestone.wonderBuilt ? '  ★ Kỳ Quan' : '';
    this._drawShadowText(
      ctx,
      `Công trình: ${milestone.landmarksBuilt}/${milestone.landmarksTotal}  •  Thỉnh cầu: ${milestone.wishesFulfilled}${wonderMark}`,
      x + w * 0.5,
      y + 70,
      '#fff8e1'
    );

    this._drawShadowText(
      ctx,
      `Thần Thú: ${milestone.wolfTitle}`,
      x + w * 0.5,
      y + 89,
      milestone.wolfColor
    );

    this._drawShadowText(
      ctx,
      `Lương: ${Math.floor(v.food)}  •  Gỗ: ${Math.floor(v.wood)}  •  Đá: ${Math.floor(v.stone)}`,
      x + w * 0.5,
      y + 109,
      '#cfd8dc'
    );

    // Row 1 buttons: Tiếp tục [P] | Lưu ngay
    const btnW = Math.floor((w - 36) * 0.5);
    const btnH = 29;
    const btnY1 = y + 131;

    this._resumeBtnRect.x = x + 14;
    this._resumeBtnRect.y = btnY1;
    this._resumeBtnRect.w = btnW;
    this._resumeBtnRect.h = btnH;
    this._drawBevelPanel(
      ctx,
      this._resumeBtnRect.x,
      this._resumeBtnRect.y,
      this._resumeBtnRect.w,
      this._resumeBtnRect.h,
      'rgba(128, 245, 255, 0.82)',
      'rgba(24, 72, 92, 0.92)',
      false
    );
    ctx.font = 'bold 11px monospace';
    this._drawShadowText(
      ctx,
      'Tiếp tục [P]',
      this._resumeBtnRect.x + btnW * 0.5,
      btnY1 + btnH * 0.5 + 1,
      '#ffffff'
    );

    this._saveBtnRect.x = x + 22 + btnW;
    this._saveBtnRect.y = btnY1;
    this._saveBtnRect.w = btnW;
    this._saveBtnRect.h = btnH;
    const savedFlash = this._saveNoticeTimer > 0;
    this._drawBevelPanel(
      ctx,
      this._saveBtnRect.x,
      this._saveBtnRect.y,
      this._saveBtnRect.w,
      this._saveBtnRect.h,
      savedFlash ? 'rgba(105, 240, 174, 0.9)' : 'rgba(255, 232, 163, 0.72)',
      savedFlash ? 'rgba(22, 72, 52, 0.92)' : 'rgba(32, 46, 64, 0.9)',
      false
    );
    this._drawShadowText(
      ctx,
      savedFlash ? 'Đã lưu!' : 'Lưu ngay',
      this._saveBtnRect.x + btnW * 0.5,
      btnY1 + btnH * 0.5 + 1,
      savedFlash ? '#b9f6ca' : '#fff8e1'
    );

    // Row 2 full-width button: Góc nhìn toàn cảnh [R]
    const btnY2 = btnY1 + btnH + 8;
    this._resetCamBtnRect.x = x + 14;
    this._resetCamBtnRect.y = btnY2;
    this._resetCamBtnRect.w = w - 28;
    this._resetCamBtnRect.h = 26;
    this._drawBevelPanel(
      ctx,
      this._resetCamBtnRect.x,
      this._resetCamBtnRect.y,
      this._resetCamBtnRect.w,
      this._resetCamBtnRect.h,
      'rgba(180, 215, 235, 0.6)',
      'rgba(24, 38, 54, 0.88)',
      false
    );
    ctx.font = 'bold 11px monospace';
    this._drawShadowText(
      ctx,
      'Góc nhìn toàn cảnh [R]',
      x + w * 0.5,
      btnY2 + 14,
      '#e1f5fe'
    );

    ctx.font = '10px monospace';
    this._drawShadowText(
      ctx,
      '[1] Đền  [2] Sói  [L] Xích  [H] Phép  [M] Âm',
      x + w * 0.5,
      y + 214,
      '#90a4ae'
    );
  }

  _renderGestureGuideCard(ctx, x, y) {
    const w = 160;
    const h = 148;
    this._drawBevelPanel(ctx, x, y, w, h, 'rgba(255, 232, 163, 0.58)', 'rgba(13, 27, 42, 0.88)', true);

    ctx.font = 'bold 11px monospace';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < GUIDE_ROWS.length; i++) {
      const ry = y + 15 + i * 18;
      const row = GUIDE_ROWS[i];
      ctx.textAlign = 'left';
      this._drawShadowText(ctx, row[0], x + 10, ry, row[3]);
      this._drawShadowText(ctx, row[1], x + 44, ry, row[3]);
      ctx.textAlign = 'right';
      this._drawShadowText(ctx, row[2], x + w - 10, ry, row[3]);
    }

    ctx.textAlign = 'left';
    ctx.font = '10px monospace';
    this._drawShadowText(ctx, 'Chuột phải/Esc: Hủy', x + 10, y + 105, '#b0bec5');

    // Tiny Reset save button inside '?' card (keeps main HUD completely clean)
    const r = this._resetRect;
    r.x = x + 10;
    r.y = y + 119;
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
