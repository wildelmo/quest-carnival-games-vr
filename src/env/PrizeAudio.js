import * as THREE from 'three';

/**
 * PrizeAudio — the voices of the prizes you win.
 *
 * Diegetic only, like the rest of the tent: every sound is the toy itself
 * — the duck's rubber squeaker, the maraca's seeds, the super ball's boing,
 * the snow globe's wind-up music box, the trophy's ring when you knock it.
 * All WebAudio synthesis in the house style (see RingTossAudio / BoothBell):
 * a few oscillators or a noise burst per event, built per call and left to
 * the GC, played through a PositionalAudio that rides on the prize, so a
 * squeak thrown across the tent squeaks from where it landed.
 *
 *   const out = prizeAudio.outputFor(object3D)     // lazily built per prize
 *   prizeAudio.squeak(out, { pitch, strength })
 *   prizeAudio.boing(out, speed)   rattle(out, k)   jingle(out, k)
 *   prizeAudio.ting(out, k)        flutter(out, rate) (continuous)
 *   prizeAudio.musicBox(out)       whistle(out).set(freq, gain) / .stop()
 */

// a little carnival waltz for the music box (MIDI note numbers, beats)
const WALTZ = [
  [72, 1], [76, 0.5], [79, 0.5], [84, 1], [83, 0.5], [79, 0.5],
  [81, 1], [77, 0.5], [74, 0.5], [79, 1.5], [0, 0.5],
  [71, 1], [74, 0.5], [77, 0.5], [83, 1], [81, 0.5], [77, 0.5],
  [79, 1], [76, 0.5], [72, 0.5], [72, 1.5],
];
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

export class PrizeAudio {
  /** @param {import('../core/AudioManager.js').AudioManager} audio */
  constructor(audio) {
    this.audio = audio;
    this._noise = null;
  }

  get ctx() { return this.audio?.ctx ?? null; }

  /** true when sound can actually play right now */
  get live() { return !!this.ctx && this.ctx.state === 'running'; }

  /** a gain node feeding a PositionalAudio parented to `object` */
  outputFor(object, { refDistance = 1.4, volume = 0.7 } = {}) {
    if (object.userData.prizeOut) return object.userData.prizeOut;
    const ctx = this.ctx;
    if (!ctx) return null;
    const input = ctx.createGain();
    input.gain.value = volume;
    const pa = new THREE.PositionalAudio(this.audio.listener);
    pa.setNodeSource(input);
    pa.setRefDistance(refDistance);
    pa.setRolloffFactor(1.3);
    object.add(pa);
    object.userData.prizeOut = input;
    return input;
  }

  #noiseBuffer() {
    if (this._noise) return this._noise;
    const ctx = this.ctx;
    const len = (ctx.sampleRate * 0.5) | 0;
    this._noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this._noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return this._noise;
  }

  /** short filtered noise burst — the building block of rattles and clicks */
  #burst(out, t, { freq = 3000, q = 2, dur = 0.004, gain = 0.3, type = 'bandpass' }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.#noiseBuffer();
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.0007);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 0.4);
    src.stop(t + dur + 0.02);
  }

  /**
   * Rubber squeaker: air forced through a reed — a buzzy pulse wave whose
   * pitch swoops up and settles as the rubber flexes, through the narrow
   * formant of the squeaker cavity, with a breath of noise. `pitch` 1 is a
   * bath duck; ~0.45 is the honk inside a big plush.
   */
  squeak(out, { pitch = 1, strength = 1, len = 0.2 } = {}) {
    if (!this.live || !out) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const f0 = 1250 * pitch * (0.95 + Math.random() * 0.1);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0 * 0.8, t0);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.45, t0 + len * 0.3);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.1, t0 + len);
    // the wobble of a flexing squeaker
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 28;
    const lfoG = ctx.createGain();
    lfoG.gain.value = f0 * 0.04;
    lfo.connect(lfoG).connect(osc.frequency);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 2400 * pitch; bp.Q.value = 2.2;
    const g = ctx.createGain();
    const peak = 0.22 * Math.min(1.3, strength);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.02);
    g.gain.setValueAtTime(peak * 0.85, t0 + len * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len + 0.04);
    osc.connect(bp).connect(g).connect(out);
    osc.start(t0); lfo.start(t0);
    osc.stop(t0 + len + 0.06); lfo.stop(t0 + len + 0.06);
    this.#burst(out, t0, { freq: 3500 * pitch, q: 0.8, dur: len * 0.8, gain: 0.05 * strength });
  }

  /** Super ball: a quick falling "boing" plus the slap of rubber on the boards. */
  boing(out, speed = 2) {
    if (!this.live || !out) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.003;
    const k = Math.min(1, speed / 6);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f = 520 + 380 * Math.random() * 0.3;
    osc.frequency.setValueAtTime(f, t0);
    osc.frequency.exponentialRampToValueAtTime(f * 0.45, t0 + 0.13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.06 + 0.2 * k, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
    osc.connect(g).connect(out);
    osc.start(t0); osc.stop(t0 + 0.2);
    this.#burst(out, t0, { freq: 1800, q: 0.9, dur: 0.012, gain: 0.15 + 0.35 * k });
  }

  /** A handful of dried seeds hitting the gourd wall, spread over ~60 ms. */
  rattle(out, k = 1) {
    if (!this.live || !out) return;
    const t0 = this.ctx.currentTime + 0.003;
    const n = 7 + Math.floor(Math.random() * 6 * Math.min(1, k));
    const span = 0.04 + 0.04 * Math.min(1, k);
    for (let i = 0; i < n; i++) {
      const t = t0 + Math.pow(Math.random(), 1.6) * span;
      this.#burst(out, t, {
        freq: 2600 + Math.random() * 3200, q: 3.5, dur: 0.003 + Math.random() * 0.004,
        gain: (0.08 + Math.random() * 0.14) * Math.min(1.2, k),
      });
    }
    // the hollow body of the gourd under the seeds
    this.#burst(out, t0, { freq: 700, q: 5, dur: 0.03, gain: 0.06 * Math.min(1, k) });
  }

  /** The tiny jingle bells on the star wand's ribbons. */
  jingle(out, k = 1) {
    if (!this.live || !out) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.003;
    const bells = 2 + Math.floor(Math.random() * 2);
    for (let b = 0; b < bells; b++) {
      const t = t0 + Math.random() * 0.05;
      const f = 3900 + Math.random() * 900;
      for (const [ratio, amp] of [[1, 1], [1.51, 0.5], [2.37, 0.3]]) {
        const osc = ctx.createOscillator();
        osc.frequency.value = f * ratio;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.05 * amp * Math.min(1.2, k), t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        osc.connect(g).connect(out);
        osc.start(t); osc.stop(t + 0.2);
      }
      this.#burst(out, t, { freq: 6000, q: 2, dur: 0.006, gain: 0.05 * k });
    }
  }

  /**
   * Spun-brass trophy cup: modal partials like the booth bell's but higher
   * and drier — a cup, not a bell — with a detuned twin for shimmer.
   */
  ting(out, k = 1) {
    if (!this.live || !out) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.003;
    const f0 = 1680 * (0.98 + Math.random() * 0.04);
    for (const [ratio, amp, decay] of [[1, 1, 1.3], [2.32, 0.5, 0.8], [4.25, 0.3, 0.45], [6.63, 0.15, 0.25]]) {
      for (const det of [0, 1.3]) {
        const osc = ctx.createOscillator();
        osc.frequency.value = f0 * ratio + det;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.06 * amp * Math.min(1.3, k), t0 + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay * (0.6 + 0.4 * Math.min(1, k)));
        osc.connect(g).connect(out);
        osc.start(t0); osc.stop(t0 + decay + 0.05);
      }
    }
  }

  /**
   * Wind-up music box in the globe's base: plucked steel tines (a fast
   * attack, a strong fundamental and an inharmonic upper partial that dies
   * first). Returns the tune length in seconds.
   */
  musicBox(out, tempo = 2.6) {
    if (!this.live || !out) return 0;
    const ctx = this.ctx;
    let t = ctx.currentTime + 0.05;
    const beat = 1 / tempo;
    for (const [note, beats] of WALTZ) {
      if (note) {
        const f = midi(note);
        for (const [ratio, amp, decay] of [[1, 1, 1.4], [3.9, 0.25, 0.25], [2, 0.18, 0.6]]) {
          const osc = ctx.createOscillator();
          osc.frequency.value = f * ratio;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.09 * amp, t + 0.003);
          g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
          osc.connect(g).connect(out);
          osc.start(t); osc.stop(t + decay + 0.05);
        }
        // the comb's pin plucking the tine
        this.#burst(out, t, { freq: 5000, q: 1.5, dur: 0.004, gain: 0.03 });
      }
      t += beats * beat;
    }
    return t - ctx.currentTime;
  }

  /**
   * Slide whistle: a breathy near-sine whose pitch follows the plunger.
   * Returns a handle { set(freq, gain), stop() } — continuous while held.
   */
  whistle(out) {
    if (!this.live || !out) return null;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 700;
    const sine = ctx.createOscillator();
    sine.frequency.value = 700;
    const vib = ctx.createOscillator();
    vib.frequency.value = 5.2;
    const vibG = ctx.createGain();
    vibG.gain.value = 9;
    vib.connect(vibG);
    vibG.connect(osc.frequency);
    vibG.connect(sine.frequency);
    const mix = ctx.createGain();
    mix.gain.value = 0.0001;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 3200;
    const tri = ctx.createGain(); tri.gain.value = 0.25;
    osc.connect(tri).connect(lp);
    sine.connect(lp);
    lp.connect(mix).connect(out);
    // breath noise through a band that tracks the pitch
    const src = ctx.createBufferSource();
    src.buffer = this.#noiseBuffer(); src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 3; bp.frequency.value = 1400;
    const ng = ctx.createGain(); ng.gain.value = 0.0001;
    src.connect(bp).connect(ng).connect(out);
    const t0 = ctx.currentTime;
    osc.start(t0); sine.start(t0); vib.start(t0); src.start(t0);
    let stopped = false;
    return {
      set(freq, gain = 1) {
        if (stopped) return;
        const t = ctx.currentTime;
        osc.frequency.setTargetAtTime(freq, t, 0.03);
        sine.frequency.setTargetAtTime(freq, t, 0.03);
        bp.frequency.setTargetAtTime(freq * 2, t, 0.03);
        mix.gain.setTargetAtTime(0.16 * gain, t, 0.02);
        ng.gain.setTargetAtTime(0.03 * gain, t, 0.02);
      },
      stop() {
        if (stopped) return;
        stopped = true;
        const t = ctx.currentTime;
        mix.gain.setTargetAtTime(0.0001, t, 0.03);
        ng.gain.setTargetAtTime(0.0001, t, 0.03);
        for (const n of [osc, sine, vib, src]) n.stop(t + 0.2);
      },
    };
  }

  /**
   * Pinwheel paper flutter: a looped noise band whose level and pitch the
   * caller drives from the spin rate. Returns { set(rate), stop() }.
   */
  flutter(out) {
    if (!this.live || !out) return null;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.#noiseBuffer(); src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.2; bp.frequency.value = 900;
    const am = ctx.createGain(); am.gain.value = 0.5;
    // blade-pass amplitude modulation: the flap-flap of four paper vanes
    const lfo = ctx.createOscillator(); lfo.frequency.value = 10;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.5;
    lfo.connect(lfoG).connect(am.gain);
    const g = ctx.createGain(); g.gain.value = 0.0001;
    src.connect(bp).connect(am).connect(g).connect(out);
    src.start(); lfo.start();
    return {
      set(rate) {
        const t = ctx.currentTime;
        const k = Math.min(1, rate / 40);
        g.gain.setTargetAtTime(k > 0.05 ? 0.09 * k : 0.0001, t, 0.08);
        bp.frequency.setTargetAtTime(600 + 1800 * k, t, 0.08);
        lfo.frequency.setTargetAtTime(Math.max(1, rate * 4 / (Math.PI * 2)), t, 0.08);
      },
      stop() { try { src.stop(); lfo.stop(); } catch { /* already stopped */ } },
    };
  }
}
