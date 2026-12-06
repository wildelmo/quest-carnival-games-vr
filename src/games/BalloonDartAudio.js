import * as THREE from 'three';

/**
 * BalloonDartAudio — the booth machinery the balloon darts' new targets
 * add, all of it physical things on the board:
 *
 *  - the PRIZE STAR: a stamped-tin star on a spring that snaps out from
 *    behind a popped gold balloon (spring twang + clack), and rings like a
 *    struck tin plate when a dart's needle finds it — a few inharmonic
 *    partials over the recorded wood knock of the needle biting the cork;
 *  - the COMPRESSOR: the attendant's air hose hissing across the nozzle
 *    manifold while a fresh wave of balloons inflates (one long swell of
 *    band-passed noise for the whole board — not 35 blips);
 *  - the FIRECRACKER: a dry crackle of the striped balloon's chain going
 *    off, laid under the recorded pops themselves.
 *
 * Synthesized with WebAudio and positioned through a small pool of
 * PositionalAudio panners, the same no-allocation-per-hit pattern as
 * BallTossAudio.
 */

const POOL_SIZE = 5;
const REF_DIST = 3.2;
const ROLLOFF = 1.0;

export class BalloonDartAudio {
  constructor(audio, scene) {
    this.audio = audio;
    this.ctx = audio.ctx;
    this.scene = scene;
    this._slots = null;
    this._noiseBuf = null;
  }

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
      const len = (this.ctx.sampleRate * 1.0) | 0;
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

  #partial(out, t0, f, amp, decay, type = 'sine') {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f, t0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(amp, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
    osc.connect(g).connect(out);
    osc.start(t0);
    osc.stop(t0 + decay + 0.05);
  }

  #burst(out, t0, fc, q, amp, decay, offset = 0) {
    const ctx = this.ctx;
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
    src.start(t0, offset || Math.random() * 0.5);
    src.stop(t0 + decay + 0.05);
  }

  /** a dart's needle bites the tin prize star: bright, ringing, short */
  starPing(at) {
    if (this.ctx.state !== 'running') return;
    const out = this.#slot(at, 0.9);
    const t0 = this.ctx.currentTime + 0.002;
    // stamped tin plate: inharmonic modes, the higher ones dying first
    this.#partial(out, t0, 1480, 0.16, 0.75);
    this.#partial(out, t0, 2310, 0.1, 0.5);
    this.#partial(out, t0, 3570, 0.07, 0.32);
    this.#partial(out, t0, 5240, 0.04, 0.18);
    this.#burst(out, t0, 6000, 1.2, 0.12, 0.02);
    this.audio.play('knock', { at, volume: 0.6, rate: 1.5, jitter: 0.08, refDistance: REF_DIST, rolloff: ROLLOFF });
  }

  /** the star snapping out on its spring (or folding away, `out` false) */
  starSpring(at, out = true) {
    if (this.ctx.state !== 'running') return;
    const o = this.#slot(at, 0.35);
    const t0 = this.ctx.currentTime + 0.002;
    const f = out ? 520 : 380;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, t0);
    osc.frequency.exponentialRampToValueAtTime(f * 0.8, t0 + 0.25);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 28;
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(f * 0.07, t0);
    lg.gain.exponentialRampToValueAtTime(1, t0 + 0.22);
    lfo.connect(lg).connect(osc.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(out ? 0.09 : 0.05, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);
    osc.connect(g).connect(o);
    osc.start(t0); lfo.start(t0);
    osc.stop(t0 + 0.3); lfo.stop(t0 + 0.3);
    this.audio.play('tick', { at, volume: out ? 0.4 : 0.25, rate: 1.1, jitter: 0.1, refDistance: 2.6 });
  }

  /** the striped balloon's chain going off: a dry crackle under the pops */
  crackle(at) {
    if (this.ctx.state !== 'running') return;
    const out = this.#slot(at, 0.5);
    const t0 = this.ctx.currentTime + 0.004;
    for (let i = 0; i < 9; i++) {
      const t = t0 + Math.random() * 0.32;
      this.#burst(out, t, 1800 + Math.random() * 2600, 2.5, 0.05 + Math.random() * 0.08, 0.012);
    }
  }

  /**
   * The air hose working across the nozzle manifold while a wave inflates:
   * band-passed noise that swells in, sweeps up a little as the balloons
   * fill (back-pressure), and cuts off with a valve thunk.
   */
  compressor(at, seconds) {
    if (this.ctx.state !== 'running') return;
    const out = this.#slot(at, seconds + 0.3);
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.01;
    const src = ctx.createBufferSource();
    src.buffer = this.#noise();
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(1500, t0);
    bp.frequency.linearRampToValueAtTime(2600, t0 + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.07, t0 + 0.15);
    g.gain.setValueAtTime(0.07, t0 + seconds - 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + seconds);
    src.connect(bp).connect(g).connect(out);
    src.start(t0);
    src.stop(t0 + seconds + 0.05);
    // the valve closing: a low brass thunk as the hiss cuts
    this.#partial(out, t0 + seconds - 0.02, 140, 0.14, 0.09);
    this.#burst(out, t0 + seconds - 0.02, 900, 1.5, 0.06, 0.03);
  }
}
