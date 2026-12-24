import { eventBus } from './eventBus.js';

/**
 * Lightweight 8-bit Procedural Audio Engine (Web Audio API).
 * - Uses a SINGLE AudioContext lazily created & resumed on the first user gesture
 *   (required for iOS Safari / Chrome mobile autoplay policy).
 * - Subscribes to eventBus events with full destroy() cleanup.
 * - Zero persistent node leaks (oscillators & gain nodes disconnect cleanly onended).
 */

export class AudioSystem {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this._unsubs = [];
    this._unlock = this._unlock.bind(this);
  }

  init() {
    this.destroy();
    window.addEventListener('pointerdown', this._unlock, { passive: true });
    window.addEventListener('keydown', this._unlock, { passive: true });

    this._unsubs = [
      eventBus.on('godhand:grab', () => this.playGrab()),
      eventBus.on('godhand:throw', (p) => {
        if (p && p.speed > 200) this.playThrow();
      }),
      eventBus.on('world:resourceSplash', () => this.playSplash()),
      eventBus.on('village:resourceDelivered', () => this.playChime(587.33, 880)),
      eventBus.on('village:buildingCompleted', () => this.playFanfare()),
      eventBus.on('villager:pray', () => this.playSoftPing(659.25)),
      eventBus.on('CREATURE_PETTED', () => this.playChime(523.25, 783.99)),
      eventBus.on('CREATURE_SLAPPED', () => this.playSlap()),
      eventBus.on('CREATURE_SCARED_VILLAGER', () => this.playRoar()),
      eventBus.on('MIRACLE_CAST', (p) => {
        if (!p) return;
        if (p.type === 'rain') this.playRain();
        else if (p.type === 'fire') this.playFire();
        else if (p.type === 'food') this.playChime(440, 659.25);
      }),
      eventBus.on('CAMPFIRE_CREATED', () => this.playChime(392, 587.33)),
      eventBus.on('SEASON_CHANGED', () => this.playSoftPing(523.25)),
    ];
  }

  destroy() {
    window.removeEventListener('pointerdown', this._unlock);
    window.removeEventListener('keydown', this._unlock);
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  _unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _canPlay() {
    return Boolean(!this.muted && this.ctx && this.ctx.state === 'running');
  }

  _tone(type, freqStart, freqEnd, duration, volume = 0.08, delay = 0) {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playGrab() {
    this._tone('triangle', 260, 420, 0.08, 0.08);
  }

  playThrow() {
    this._tone('sine', 420, 180, 0.14, 0.07);
  }

  playSplash() {
    this._tone('triangle', 320, 110, 0.16, 0.08);
    this._tone('sine', 520, 240, 0.12, 0.05, 0.04);
  }

  playSlap() {
    this._tone('sawtooth', 190, 75, 0.12, 0.09);
  }

  playRoar() {
    this._tone('sawtooth', 140, 62, 0.28, 0.08);
  }

  playSoftPing(freq) {
    this._tone('sine', freq, freq * 1.12, 0.15, 0.035);
  }

  playChime(f1, f2) {
    this._tone('triangle', f1, f1, 0.11, 0.06, 0);
    this._tone('triangle', f2, f2 * 1.05, 0.18, 0.06, 0.08);
  }

  playRain() {
    this._tone('sine', 587, 440, 0.16, 0.05, 0);
    this._tone('sine', 784, 587, 0.18, 0.05, 0.08);
  }

  playFire() {
    this._tone('sawtooth', 240, 95, 0.22, 0.08, 0);
    this._tone('square', 160, 65, 0.2, 0.05, 0.05);
  }

  playFanfare() {
    this._tone('triangle', 523.25, 523.25, 0.12, 0.07, 0);
    this._tone('triangle', 659.25, 659.25, 0.12, 0.07, 0.1);
    this._tone('triangle', 783.99, 1046.5, 0.24, 0.08, 0.2);
  }
}
