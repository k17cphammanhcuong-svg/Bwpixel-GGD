import { gameState } from '../core/gameState.js';

/**
 * Minimalist HUD (Milestone 3 — v0.3-creature).
 * Strictly follows GDD.md NON-GOALS:
 * - Clean screen, no skill buttons, no EXP/Level, no HP bars, no gold/shop.
 * - Displays ONLY: Mana bar (top-left), Good/Evil Alignment bar (top-center),
 *   and Population count (top-right).
 * - Zero allocations per frame.
 */

export class HudUI {
  constructor() {
    this._displayMana = gameState.belief.mana;
    this._displayAlignment = gameState.belief.alignment;
  }

  update(dt) {
    const belief = gameState.belief;
    this._displayMana += (belief.mana - this._displayMana) * Math.min(1, dt * 8);
    this._displayAlignment += (belief.alignment - this._displayAlignment) * Math.min(1, dt * 8);
  }

  render(ctx) {
    const { width } = gameState.viewport;
    const belief = gameState.belief;
    const popCount = gameState.village.villagers.length;

    const padX = 14;
    const padY = 12;
    const barW = Math.min(156, Math.max(96, Math.floor(width * 0.22)));
    const barH = 14;

    ctx.save();

    // --- 1. Top-Left: Belief / Mana Bar ---
    const panelW = barW + 38;
    const panelH = 34;

    ctx.fillStyle = 'rgba(13, 27, 42, 0.72)';
    ctx.fillRect(padX, padY, panelW, panelH);
    ctx.strokeStyle = 'rgba(128, 222, 234, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, panelW, panelH);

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

    // Bar track
    const trackX = padX + 28;
    const trackY = padY + 10;
    ctx.fillStyle = '#0c1c2c';
    ctx.fillRect(trackX, trackY, barW, barH);

    const ratio = belief.maxMana > 0 ? Math.max(0, Math.min(1, this._displayMana / belief.maxMana)) : 0;
    const fillW = Math.round((barW - 4) * ratio);
    if (fillW > 0) {
      ctx.fillStyle = belief.pulse > 0.15 ? '#aefaff' : '#4dd0e1';
      ctx.fillRect(trackX + 2, trackY + 2, fillW, barH - 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.fillRect(trackX + 2, trackY + 2, fillW, 3);
    }

    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(
      `${Math.floor(belief.mana)} / ${belief.maxMana}`,
      trackX + barW * 0.5,
      trackY + barH * 0.5 + 1
    );

    // --- 2. Top-Center: Good / Evil Alignment Bar (-100 .. +100) ---
    const alignPanelW = Math.min(164, Math.max(116, Math.floor(width * 0.24)));
    const alignPanelH = 34;
    const alignX = Math.round((width - alignPanelW) * 0.5);
    const alignY = padY;

    // Only draw centered if it doesn't collide with side panels on very narrow screens
    const popW = 64;
    if (alignX > padX + panelW + 6 && alignX + alignPanelW < width - padX - popW - 6) {
      ctx.fillStyle = 'rgba(13, 27, 42, 0.72)';
      ctx.fillRect(alignX, alignY, alignPanelW, alignPanelH);
      ctx.strokeStyle =
        this._displayAlignment >= 15
          ? 'rgba(255, 232, 140, 0.65)'
          : this._displayAlignment <= -15
            ? 'rgba(235, 80, 100, 0.65)'
            : 'rgba(200, 215, 230, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(alignX, alignY, alignPanelW, alignPanelH);

      // Left (Evil crimson dot) & Right (Good golden dot)
      ctx.fillStyle = '#ef5350';
      ctx.fillRect(alignX + 8, alignY + 13, 8, 8);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(alignX + alignPanelW - 16, alignY + 13, 8, 8);

      // Track
      const aTrackX = alignX + 22;
      const aTrackY = alignY + 13;
      const aTrackW = alignPanelW - 44;
      const aTrackH = 8;

      ctx.fillStyle = '#1b1622';
      ctx.fillRect(aTrackX, aTrackY, aTrackW, aTrackH);

      // Left evil half tint & right good half tint
      const halfW = Math.floor(aTrackW * 0.5);
      ctx.fillStyle = 'rgba(211, 47, 47, 0.45)';
      ctx.fillRect(aTrackX + 1, aTrackY + 1, halfW - 1, aTrackH - 2);
      ctx.fillStyle = 'rgba(255, 213, 79, 0.45)';
      ctx.fillRect(aTrackX + halfW, aTrackY + 1, aTrackW - halfW - 1, aTrackH - 2);

      // Center zero tick
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.fillRect(aTrackX + halfW, aTrackY - 2, 1, aTrackH + 4);

      // Alignment marker
      const norm = (this._displayAlignment + 100) / 200; // 0..1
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

    ctx.fillStyle = 'rgba(13, 27, 42, 0.72)';
    ctx.fillRect(popX, popY, popW, popH);
    ctx.strokeStyle = 'rgba(255, 232, 163, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(popX, popY, popW, popH);

    const vx = popX + 12;
    const vy = popY + 8;
    ctx.fillStyle = '#ffd9a8';
    ctx.fillRect(vx + 2, vy, 8, 6);
    ctx.fillStyle = '#4fc3f7';
    ctx.fillRect(vx, vy + 7, 12, 7);
    ctx.fillStyle = '#6d4c41';
    ctx.fillRect(vx + 2, vy + 14, 3, 4);
    ctx.fillRect(vx + 7, vy + 14, 3, 4);

    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff8e1';
    ctx.fillText(`${popCount}`, popX + 34, popY + popH * 0.5 + 1);

    // --- 4. Compact Season Badge (icon + progress ring + year) next to Population ---
    this._renderSeasonBadge(ctx, popX - 8 - 64, popY, 64, popH);

    ctx.restore();
  }

  _renderSeasonBadge(ctx, x, y, w, h) {
    const s = gameState.season;
    if (!s) return;

    const progress = s.duration > 0 ? Math.max(0, Math.min(1, s.timer / s.duration)) : 0;
    let ringColor = '#f48fb1'; // spring
    if (s.name === 'summer') ringColor = '#ffd54f';
    else if (s.name === 'autumn') ringColor = '#ff9800';
    else if (s.name === 'winter') ringColor = '#81d4fa';

    ctx.fillStyle = 'rgba(13, 27, 42, 0.72)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(200, 225, 240, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);

    // Progress ring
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

    // Tiny pixel season icon inside the ring
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    if (s.name === 'spring') {
      // Pink blossom petal
      ctx.fillStyle = '#ffd1dc';
      ctx.fillRect(ix - 3, iy - 1, 6, 2);
      ctx.fillRect(ix - 1, iy - 3, 2, 6);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(ix - 1, iy - 1, 2, 2);
    } else if (s.name === 'summer') {
      // Golden sun
      ctx.fillStyle = '#ffd54f';
      ctx.fillRect(ix - 3, iy - 3, 6, 6);
      ctx.fillStyle = '#fff59d';
      ctx.fillRect(ix - 2, iy - 2, 4, 4);
    } else if (s.name === 'autumn') {
      // Amber leaf
      ctx.fillStyle = '#ff9800';
      ctx.fillRect(ix - 3, iy - 2, 6, 4);
      ctx.fillRect(ix - 1, iy - 4, 2, 8);
    } else {
      // Crisp snowflake
      ctx.fillStyle = '#e1f5fe';
      ctx.fillRect(ix - 1, iy - 4, 2, 8);
      ctx.fillRect(ix - 4, iy - 1, 8, 2);
    }

    // Year label
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff8e1';
    ctx.fillText(`Y${s.year}`, x + 33, cy + 1);
  }
}
