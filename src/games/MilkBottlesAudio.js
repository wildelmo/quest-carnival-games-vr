import * as THREE from 'three';

/**
 * MilkBottlesAudio — the heavy CLANK of the milk-bottle stand.
 *
 * Carnival milk bottles are not glass: they are thick painted aluminium
 * shells with lead in the base, made to survive ten thousand baseballs.
 * They sound like it — a dull, short metallic clank with real weight under
 * it, never a glassy tink. Every voice here is built from the same few
 * layers, mixed differently per surface:
 *
 *  1. SHELL — modal synthesis: four inharmonic partials of a thick metal
 *     can (ratios ~1 : 2.3 : 4.3 : 6.6) that die fast, with the high ones
 *     dying fastest. Each bottle has its own persistent pitch (its index
 *     seeds it), so a stack collapsing is a cascade of distinct clanks.
 *     Harder hits are louder AND brighter (more upper partials).
 *  2. WEIGHT — a low sine thump that sags in pitch: the lead base landing.
 *  3. GRIT — the repo's recorded Kenney heavy-glass impacts (glassHeavy,
 *     unused until now) pitched well DOWN, where they lose their glassiness
 *     and read as a dense metal knock; plus wood knocks for the pedestal
 *     and the rockHit thud for the floor.
 *  4. LEATHER — a baseball strike adds the recorded mitt punch on top.
 *
 * The reset hoist is voiced as well: a ratcheting winch (pawl clicks over
 * a filtered motor hum) while it lifts, a clamp tick when it grabs, and a
 * soft set-down clank when each bottle lands back on the stack.
 *
 * Positional output goes through a small pool of PositionalAudio panners
 * (no per-hit allocation of panner nodes — same pattern as BallTossAudio).
 */

const POOL_SIZE = 8;
const REF_DIST = 2.6;
const ROLLOFF = 1.2;
const PARTIALS = [1, 2.31, 4.27, 6.62];
const PARTIAL_DECAY = [1, 0.62, 0.38, 0.24];

export class MilkBottlesAudio {
  /**
   * @param {import('../core/AudioManager.js').AudioManager} audio
   * @param {THREE.Scene} scene panners are parked at scene root
   */
  constructor(audio, scene) {
    this.audio = audio;
    this.ctx = audio.ctx;
    this.scene = scene;
    this._slots = null;
    this._noiseBuf = null;
  }

  /** a bottle's persistent shell pitch (Hz), from its index */
  static bottlePitch(index) {
    // spread over ~a fifth, deterministic: heavy cans sit low
    const r = Math.sin(index * 12.9898) * 43758.5453;
    return 330 + (r - Math.floor(r)) * 170;
  }

  /* ------------------------------------------------------ infrastructure */

  #ensure() {
    if (this._slots) return;
    this._slots = [];
    for (let i = 0; i < POOL_SIZE; i++) {
      const input = this.ctx.createGain();
      const pa = new THREE.PositionalAudio(this.audio.listener);
      pa.setNodeSource(input);
      pa.setRefDistance(REF_DIST);
      pa.setRolloffFactor(ROLLOFF);
      this.scene.add(pa);
      this._slots.push({ pa, input, freeAt: 0 });
    }
  }

  #noise() {
    if (!this._noiseBuf) {
      const len = (this.ctx.sampleRate * 0.4) | 0;
      this._noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this._noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return this._noiseBuf;
  }

  #slot(at, holdFor) {
    this.#ensure();
    const now = this.ctx.currentTime;
    let best = this._slots[0];
    for (const s of this._slots) if (s.freeAt < best.freeAt) best = s;
    best.freeAt = now + holdFor;
    best.pa.position.copy(at);
    return best.input;
  }

  get #live() { return this.ctx.state === 'running'; }

  /* ------------------------------------------------- synthesis primitives */

  /** thick metal shell: fast-dying inharmonic partials */
  #shell(ctx, out, t0, f0, amp, decay, bright) {
    if (amp < 0.004) return;
    for (let i = 0; i < PARTIALS.length; i++) {
      const a = amp * (i === 0 ? 1 : bright * (0.9 - i * 0.18));
      if (a < 0.003) continue;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f0 * PARTIALS[i] * (1 + (Math.random() - 0.5) * 0.01);
      const g = ctx.createGain();
      const d = Math.max(0.02, decay * PARTIAL_DECAY[i]);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(a, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      osc.connect(g).connect(out);
      osc.start(t0);
      osc.stop(t0 + d + 0.03);
    }
  }

  /** the lead base: low sine that sags as it decays */
  #thump(ctx, out, t0, f0, amp, decay) {
    if (amp < 0.004) return;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(f0 * (1 + (Math.random() - 0.5) * 0.08), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(35, f0 * 0.5), t0 + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(amp, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
    osc.connect(g).connect(out);
    osc.start(t0);
    osc.stop(t0 + decay + 0.05);
  }

  /** band-limited noise burst (contact click, cloth, pawl) */
  #noiseBurst(ctx, out, t0, fc, q, amp, decay) {
    if (amp < 0.004) return;
    const src = ctx.createBufferSource();
    src.buffer = this.#noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = fc;
    bp.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(amp, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
    src.connect(bp).connect(g).connect(out);
    src.start(t0, Math.random() * 0.3);
    src.stop(t0 + decay + 0.05);
  }

  /* ------------------------------------------------------- bottle voices */

  /** two heavy bottles knocking together */
  bottleClank(at, speed, pitch) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 3.5);
    const input = this.#slot(at, 0.4);
    const t0 = this.ctx.currentTime + 0.002;
    this.#shell(this.ctx, input, t0, pitch, 0.12 + 0.3 * k, 0.16 + 0.12 * k, 0.35 + 0.6 * k);
    this.#thump(this.ctx, input, t0, 160, 0.08 + 0.18 * k, 0.07);
    this.#noiseBurst(this.ctx, input, t0, 2600, 1.2, 0.05 + 0.12 * k, 0.025);
    this.audio.play('glassHeavy', {
      at, volume: Math.min(0.75, 0.12 + speed / 6), rate: 0.5 + pitch / 2400, jitter: 0.05,
      refDistance: REF_DIST, rolloff: ROLLOFF,
    });
  }

  /** a bottle landing on / rapping the wooden pedestal */
  bottleWood(at, speed, pitch) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 3);
    const input = this.#slot(at, 0.3);
    const t0 = this.ctx.currentTime + 0.002;
    this.#thump(this.ctx, input, t0, 135, 0.18 + 0.4 * k, 0.09 + 0.04 * k);
    this.#shell(this.ctx, input, t0, pitch, 0.05 + 0.14 * k, 0.12, 0.25 + 0.35 * k);
    this.audio.play('knock', {
      at, volume: Math.min(0.8, 0.15 + speed / 4.5), rate: 0.62, jitter: 0.1, refDistance: REF_DIST,
    });
  }

  /** a bottle hitting the booth floor: the big dead thud */
  bottleFloor(at, speed, pitch) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 4);
    const input = this.#slot(at, 0.35);
    const t0 = this.ctx.currentTime + 0.002;
    this.#thump(this.ctx, input, t0, 95, 0.3 + 0.5 * k, 0.13 + 0.06 * k);
    this.#noiseBurst(this.ctx, input, t0, 220, 0.8, 0.08 + 0.2 * k, 0.06);
    this.#shell(this.ctx, input, t0 + 0.004, pitch, 0.06 + 0.16 * k, 0.18, 0.3 + 0.4 * k);
    this.audio.play('thud', {
      at, volume: Math.min(0.9, 0.25 + speed / 5), rate: 0.78, jitter: 0.08, refDistance: REF_DIST,
    });
    if (speed > 1.6) {
      this.audio.play('glassHeavy', {
        at, volume: Math.min(0.5, speed / 10), rate: 0.45, jitter: 0.05, refDistance: REF_DIST,
      });
    }
  }

  /** a bottle (or ball) into the quilted backstop: a soft whump */
  padWhump(at, speed) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 4);
    const input = this.#slot(at, 0.2);
    const t0 = this.ctx.currentTime + 0.002;
    this.#noiseBurst(this.ctx, input, t0, 240, 0.7, 0.12 + 0.25 * k, 0.07);
    this.#thump(this.ctx, input, t0, 80, 0.1 + 0.2 * k, 0.08);
  }

  /** the baseball striking a bottle: leather punch over the shell clank */
  ballStrike(at, speed, pitch) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 7);
    const input = this.#slot(at, 0.45);
    const t0 = this.ctx.currentTime + 0.002;
    this.#shell(this.ctx, input, t0, pitch, 0.18 + 0.4 * k, 0.2 + 0.15 * k, 0.5 + 0.5 * k);
    this.#thump(this.ctx, input, t0, 120, 0.15 + 0.35 * k, 0.09);
    this.#noiseBurst(this.ctx, input, t0, 1800, 1, 0.1 + 0.2 * k, 0.03);
    this.audio.play('mittThud', {
      at, volume: Math.min(1, 0.35 + speed / 9), rate: 0.95, jitter: 0.06,
      refDistance: REF_DIST, rolloff: ROLLOFF,
    });
    this.audio.play('glassHeavy', {
      at, volume: Math.min(0.85, 0.2 + speed / 10), rate: 0.58 + pitch / 2600, jitter: 0.05,
      refDistance: REF_DIST, rolloff: ROLLOFF,
    });
  }

  /** a baseball landing on anything that isn't a bottle */
  ballSurface(at, speed, tag) {
    if (!this.#live) return;
    const k = Math.min(1, speed / 5);
    const input = this.#slot(at, 0.2);
    const t0 = this.ctx.currentTime + 0.002;
    this.#thump(this.ctx, input, t0, 110, 0.08 + 0.3 * k, 0.07);
    if (tag === 'wood') {
      this.audio.play('knock', { at, volume: Math.min(0.6, 0.1 + speed / 8), rate: 0.85, jitter: 0.1 });
    } else if (tag === 'canvas') {
      this.#noiseBurst(this.ctx, input, t0, 260, 0.7, 0.1 + 0.2 * k, 0.05);
    } else {
      this.#noiseBurst(this.ctx, input, t0, 300, 0.8, 0.05 + 0.12 * k, 0.04);
      this.audio.play('tick', { at, volume: Math.min(0.3, 0.05 + speed / 14), rate: 0.75, jitter: 0.15 });
    }
  }

  /* ---------------------------------------------------------- the hoist */

  /**
   * Ratchet winch running for `dur` seconds: a filtered motor hum with
   * pawl clicks scheduled on the audio clock (faster as it spins up).
   */
  winch(at, dur) {
    if (!this.#live) return;
    const ctx = this.ctx;
    const input = this.#slot(at, dur + 0.1);
    const t0 = ctx.currentTime + 0.005;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(70, t0);
    osc.frequency.linearRampToValueAtTime(95, t0 + Math.min(0.25, dur * 0.5));
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.06, t0 + 0.05);
    g.gain.setValueAtTime(0.06, t0 + Math.max(0.06, dur - 0.06));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(lp).connect(g).connect(input);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
    // pawl clicks
    let t = t0 + 0.03;
    let gap = 0.075;
    while (t < t0 + dur - 0.02) {
      this.#noiseBurst(ctx, input, t, 3200, 2.5, 0.07, 0.012);
      t += gap;
      gap = Math.max(0.045, gap * 0.9);
    }
  }

  /** the clamp jaws closing on a bottle neck */
  clampGrab(at) {
    if (!this.#live) return;
    const input = this.#slot(at, 0.2);
    const t0 = this.ctx.currentTime + 0.002;
    this.#noiseBurst(this.ctx, input, t0, 2400, 1.5, 0.12, 0.02);
    this.#shell(this.ctx, input, t0, 900, 0.04, 0.08, 0.5);
    this.audio.play('tick', { at, volume: 0.35, rate: 0.7, jitter: 0.1 });
  }

  /** a restacked bottle settling onto its seat */
  setDown(at, pitch) {
    if (!this.#live) return;
    const input = this.#slot(at, 0.3);
    const t0 = this.ctx.currentTime + 0.002;
    this.#shell(this.ctx, input, t0, pitch, 0.1, 0.14, 0.35);
    this.#thump(this.ctx, input, t0, 140, 0.16, 0.07);
    this.audio.play('knock', { at, volume: 0.22, rate: 0.75, jitter: 0.1, refDistance: 2.2 });
  }
}
