import { eventBus } from './eventBus.js';
import { gameState } from './gameState.js';

/**
 * Lightweight 8-bit Procedural Audio Engine (Web Audio API).
 * - Uses a SINGLE AudioContext lazily created & resumed on the first user gesture
 *   (required for iOS Safari / Chrome mobile autoplay policy).
 * - Uses ONE reusable white-noise AudioBuffer with BiquadFilterNode sweeps for
 *   authentic rain, fire, splash, roar, thunder, and gentle coastal wave textures.
 * - Melodic SFX are tuned to C Major (C4/E4/G4/C5/E5/G5/A5/C6) so chimes harmonize.
 * - Subscribes to eventBus events with full destroy() cleanup and node disconnects.
 */

// C Major tonic palette (Hz)
const NOTE = Object.freeze({
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  D5: 587.33,
  E5: 659.25,
  G5: 783.99,
  A5: 880.0,
  C6: 1046.5,
});

export class AudioSystem {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this._noiseBuffer = null;
    this._ambientSource = null;
    this._ambientFilter = null;
    this._ambientGain = null;
    this._ambientPhase = 0;
    this._ambientModTimer = 0;
    this._chimeTimer = 14;
    this._lastHarvestAt = 0;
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
      eventBus.on('village:resourceDelivered', () => this.playChime(NOTE.G5, NOTE.C6)),
      eventBus.on('village:buildingCompleted', () => this.playFanfare()),
      eventBus.on('villager:pray', () => this.playSoftPing(NOTE.E5)),
      eventBus.on('villager:needMet', () => this.playHarvest()),
      eventBus.on('CREATURE_PETTED', () => this.playChime(NOTE.C5, NOTE.G5)),
      eventBus.on('CREATURE_SLAPPED', () => this.playSlap()),
      eventBus.on('CREATURE_SCARED_VILLAGER', () => this.playRoar()),
      eventBus.on('CREATURE_EXTINGUISHED', () => this.playHeal()),
      eventBus.on('CREATURE_EVOLVED', () => this.playFanfare()),
      eventBus.on('CREATURE_GROWTH_STAGE', () => this.playFanfare()),
      eventBus.on('CREATURE_ARCHETYPE_CHANGED', (p) => {
        if (p && p.archetype === 'tyrant') this.playRoar();
        else this.playChime(NOTE.E5, NOTE.C6);
      }),
      eventBus.on('CREATURE_MINI_MIRACLE', (p) => {
        if (!p) return;
        const kind = p.outcome || p.type;
        if (kind === 'rain') this.playRain();
        else if (kind === 'fire') this.playFire();
        else if (kind === 'campfire') this.playChime(NOTE.G4, NOTE.D5);
        else if (kind === 'food') this.playChime(NOTE.E5, NOTE.G5);
        else if (kind === 'heal') this.playHeal();
        else if (kind === 'forest') this.playForest();
      }),
      eventBus.on('CREATURE_FETCH_RETURN', () => this.playChime(NOTE.G5, NOTE.C6)),
      eventBus.on('CREATURE_CONFUSED', () => this.playConfused()),
      eventBus.on('CREATURE_LEASH_CHANGED', (p) => {
        if (p && p.mode === 'none') this.playSoftPing(NOTE.D4);
        else if (p && p.mode === 'aggression') this.playChime(NOTE.D4, NOTE.A4);
        else this.playChime(NOTE.E5, NOTE.A5);
      }),
      eventBus.on('CREATURE_OBSERVED', () => this.playSoftPing(NOTE.G5)),
      eventBus.on('VILLAGE_WORSHIP_DANCE', () => this.playChime(NOTE.C5, NOTE.E5)),
      eventBus.on('CREATURE_LEARNED', (p) => {
        if (p && p.delta > 0) this.playSoftPing(NOTE.A5);
        else this.playSoftPing(NOTE.D4);
      }),
      eventBus.on('MIRACLE_CAST', (p) => {
        if (!p) return;
        if (p.type === 'rain') this.playRain();
        else if (p.type === 'fire') this.playFire();
        else if (p.type === 'food') this.playChime(NOTE.E5, NOTE.G5);
        else if (p.type === 'heal') this.playHeal();
        else if (p.type === 'forest') this.playForest();
      }),
      eventBus.on('MIRACLE_SYNERGY_STEAM', () => this.playFanfare()),
      eventBus.on('MIRACLE_SYNERGY_BLOOM', () => this.playFanfare()),
      eventBus.on('village:offering', () => this.playOffering()),
      eventBus.on('WORLD_WISH_COMPLETED', () => this.playWonderFanfare()),
      eventBus.on('GODHAND_CALL_WOLF', () => this.playCallWolf()),
      eventBus.on('WORLD_THUNDER', () => this.playThunder()),
      eventBus.on('WORLD_BOAT_BELL', () => this.playBoatBell()),
      eventBus.on('CAMPFIRE_CREATED', () => this.playChime(NOTE.G4, NOTE.D5)),
      eventBus.on('SEASON_CHANGED', () => this.playSoftPing(NOTE.C5)),
      eventBus.on('WORLD_WONDER_COMPLETED', () => this.playWonderFanfare()),
      eventBus.on('game:paused', () => this._syncAmbientGain(true)),
      eventBus.on('game:resumed', () => this._syncAmbientGain(false)),
    ];
  }

  destroy() {
    window.removeEventListener('pointerdown', this._unlock);
    window.removeEventListener('keydown', this._unlock);
    this._stopAmbient();
    for (let i = 0; i < this._unsubs.length; i++) {
      this._unsubs[i]();
    }
    this._unsubs.length = 0;
  }

  toggleMute() {
    this.muted = !this.muted;
    this._syncAmbientGain(this.muted || gameState.paused);
    return this.muted;
  }

  unlockAndStartAmbient() {
    this._unlock();
    this._ensureAmbient();
    this._syncAmbientGain(this.muted || gameState.paused);
  }

  _stopAmbient() {
    if (this._ambientSource) {
      try {
        this._ambientSource.stop();
        this._ambientSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this._ambientSource = null;
    }
    if (this._ambientFilter) {
      try {
        this._ambientFilter.disconnect();
      } catch {
        // Ignore
      }
      this._ambientFilter = null;
    }
    if (this._ambientGain) {
      try {
        this._ambientGain.disconnect();
      } catch {
        // Ignore
      }
      this._ambientGain = null;
    }
  }

  _ensureAmbient() {
    if (!this.ctx || this._ambientSource) return;
    this._ensureNoiseBuffer();
    if (!this._noiseBuffer) return;

    try {
      const src = this.ctx.createBufferSource();
      src.buffer = this._noiseBuffer;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(300, this.ctx.currentTime);
      filter.Q.setValueAtTime(0.7, this.ctx.currentTime);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, this.ctx.currentTime);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();

      this._ambientSource = src;
      this._ambientFilter = filter;
      this._ambientGain = gain;
    } catch {
      // Ignore if AudioContext cannot start yet
    }
  }

  _syncAmbientGain(silent) {
    if (!this.ctx || !this._ambientGain) return;
    const now = this.ctx.currentTime;
    const target = silent ? 0.0001 : 0.014;
    this._ambientGain.gain.cancelScheduledValues(now);
    this._ambientGain.gain.setTargetAtTime(target, now, 0.25);
  }

  update(dt) {
    if (!this._canPlay() || gameState.screen !== 'playing' || gameState.paused) return;
    if (!this._ambientSource) {
      this._ensureAmbient();
    }
    if (this._ambientFilter && this._ambientGain) {
      this._ambientPhase += dt * 0.95;
      this._ambientModTimer -= dt;
      if (this._ambientModTimer <= 0) {
        this._ambientModTimer = 0.3;
        const swell = 0.5 + 0.5 * Math.sin(this._ambientPhase);
        const isStorm =
          gameState.world.event &&
          gameState.world.event.type === 'storm' &&
          gameState.world.event.phase !== 'calm';
        const baseFreq = isStorm ? 360 : 210;
        const spanFreq = isStorm ? 320 : 170;
        const baseVol = isStorm ? 0.022 : 0.011;
        const now = this.ctx.currentTime;
        this._ambientFilter.frequency.cancelScheduledValues(now);
        this._ambientFilter.frequency.setTargetAtTime(baseFreq + swell * spanFreq, now, 0.32);
        this._ambientGain.gain.cancelScheduledValues(now);
        this._ambientGain.gain.setTargetAtTime(baseVol + swell * 0.007, now, 0.32);
      }
    }

    // Rare peaceful pentatonic wind-chime sparkle on calm sunny island moments
    this._chimeTimer -= dt;
    if (this._chimeTimer <= 0) {
      this._chimeTimer = 18 + Math.random() * 14;
      const isStorm = gameState.world.event && gameState.world.event.type === 'storm' && gameState.world.event.phase !== 'calm';
      if (!isStorm && gameState.belief.alignment >= -25) {
        const notes = [NOTE.C5, NOTE.D5, NOTE.E5, NOTE.G5, NOTE.A5];
        const f1 = notes[Math.floor(Math.random() * notes.length)];
        const f2 = notes[Math.floor(Math.random() * notes.length)];
        this._tone('sine', f1, f1 * 1.01, 0.28, 0.015, 0);
        this._tone('sine', f2, f2 * 1.01, 0.34, 0.013, 0.18);
      }
    }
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
    this._ensureNoiseBuffer();
    if (gameState.screen === 'playing') {
      this._ensureAmbient();
      this._syncAmbientGain(this.muted || gameState.paused);
    }
  }

  _ensureNoiseBuffer() {
    if (!this.ctx || this._noiseBuffer) return;
    const len = Math.floor(this.ctx.sampleRate * 0.6);
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this._noiseBuffer = buffer;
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

  _noise(duration, filterType, freqStart, freqEnd, volume = 0.05, delay = 0, q = 1.2) {
    if (!this._canPlay()) return;
    this._ensureNoiseBuffer();
    if (!this._noiseBuffer) return;

    const now = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, now);
    filter.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + duration);
    }

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.016);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + Math.min(duration + 0.03, 0.58));
  }

  playGrab() {
    this._tone('triangle', NOTE.C4, NOTE.G4, 0.08, 0.075);
  }

  playThrow() {
    this._tone('sine', NOTE.A4, NOTE.C4 * 0.72, 0.14, 0.065);
    this._noise(0.1, 'bandpass', 900, 320, 0.03, 0, 1.5);
  }

  playSplash() {
    this._noise(0.2, 'bandpass', 1400, 380, 0.065, 0, 1.0);
    this._tone('triangle', NOTE.E4, NOTE.C4 * 0.45, 0.16, 0.06, 0.01);
    this._tone('sine', NOTE.C5, NOTE.E4, 0.12, 0.04, 0.04);
  }

  playSlap() {
    this._noise(0.08, 'highpass', 1200, 500, 0.08, 0, 0.9);
    this._tone('sawtooth', 190, 75, 0.12, 0.085);
  }

  playRoar() {
    this._noise(0.28, 'lowpass', 520, 140, 0.07, 0, 1.8);
    this._tone('sawtooth', 140, 62, 0.28, 0.075);
  }

  playConfused() {
    this._tone('triangle', NOTE.E4, NOTE.G4, 0.11, 0.045, 0);
    this._tone('triangle', NOTE.G4, NOTE.A4, 0.14, 0.045, 0.1);
  }

  playSoftPing(freq) {
    this._tone('sine', freq, freq * 1.06, 0.15, 0.032);
  }

  playHarvest() {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime;
    if (now - this._lastHarvestAt < 1.2) return;
    this._lastHarvestAt = now;
    this._tone('triangle', NOTE.C5, NOTE.E5, 0.09, 0.028, 0);
  }

  playChime(f1, f2) {
    this._tone('triangle', f1, f1, 0.11, 0.055, 0);
    this._tone('triangle', f2, f2 * 1.02, 0.18, 0.055, 0.08);
  }

  playRain() {
    this._noise(0.42, 'bandpass', 1800, 900, 0.05, 0, 0.8);
    this._tone('sine', NOTE.G5, NOTE.E5, 0.15, 0.04, 0);
    this._tone('sine', NOTE.E5, NOTE.C5, 0.17, 0.04, 0.09);
  }

  playFire() {
    this._noise(0.32, 'lowpass', 950, 160, 0.085, 0, 1.0);
    this._tone('sawtooth', 240, 95, 0.22, 0.07, 0);
    this._tone('square', 160, 65, 0.18, 0.04, 0.05);
  }

  playHeal() {
    // Shimmering C-major triad arpeggio (C5 -> E5 -> G5 -> C6)
    this._tone('triangle', NOTE.C5, NOTE.C5, 0.16, 0.055, 0);
    this._tone('triangle', NOTE.E5, NOTE.E5, 0.16, 0.055, 0.07);
    this._tone('triangle', NOTE.G5, NOTE.G5, 0.18, 0.06, 0.14);
    this._tone('sine', NOTE.C6, NOTE.C6 * 1.02, 0.26, 0.055, 0.21);
  }

  playForest() {
    // Organic blooming pentatonic rustle + rising leafy chime (D4 -> G4 -> A4 -> D5 -> G5)
    this._noise(0.24, 'bandpass', 1400, 2200, 0.032, 0, 1.4);
    this._tone('triangle', NOTE.D4, NOTE.G4, 0.14, 0.05, 0);
    this._tone('triangle', NOTE.G4, NOTE.A4, 0.14, 0.052, 0.07);
    this._tone('sine', NOTE.D5, NOTE.G5, 0.22, 0.055, 0.15);
  }

  playOffering() {
    // Sacred golden altar harmonic chord (C5 -> G5 -> C6)
    this._tone('sine', NOTE.C5, NOTE.C5, 0.2, 0.055, 0);
    this._tone('triangle', NOTE.G5, NOTE.G5, 0.22, 0.055, 0.06);
    this._tone('sine', NOTE.C6, NOTE.C6 * 1.01, 0.3, 0.06, 0.13);
  }

  playCallWolf() {
    // Gentle 2-note whistle glide (G5 -> C6)
    this._tone('sine', NOTE.G5, NOTE.A5, 0.12, 0.055, 0);
    this._tone('sine', NOTE.A5, NOTE.C6, 0.19, 0.06, 0.12);
  }

  playThunder() {
    // Distant filtered noise rumble + soft sub thump
    this._noise(0.5, 'lowpass', 220, 60, 0.14, 0, 1.5);
    this._tone('sawtooth', 78, 38, 0.36, 0.065, 0);
  }

  playBoatBell() {
    // Warm dual-harmonic brass bell (G5 + C6 shimmer)
    this._tone('sine', NOTE.G5, NOTE.G5, 0.34, 0.065, 0);
    this._tone('triangle', NOTE.C6, NOTE.C6, 0.24, 0.035, 0);
    this._tone('sine', NOTE.G5, NOTE.G5, 0.38, 0.055, 0.28);
  }

  playFanfare() {
    this._tone('triangle', NOTE.C5, NOTE.C5, 0.12, 0.065, 0);
    this._tone('triangle', NOTE.E5, NOTE.E5, 0.12, 0.065, 0.1);
    this._tone('triangle', NOTE.G5, NOTE.C6, 0.26, 0.075, 0.2);
  }

  playWonderFanfare() {
    this._tone('triangle', NOTE.C5, NOTE.C5, 0.16, 0.07, 0);
    this._tone('triangle', NOTE.E5, NOTE.E5, 0.16, 0.07, 0.12);
    this._tone('triangle', NOTE.G5, NOTE.G5, 0.18, 0.075, 0.24);
    this._tone('triangle', NOTE.A5, NOTE.A5, 0.18, 0.07, 0.38);
    this._tone('sine', NOTE.C6, NOTE.C6 * 1.02, 0.42, 0.08, 0.52);
  }
}
