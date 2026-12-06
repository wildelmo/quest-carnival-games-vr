import * as THREE from 'three';

/**
 * TicketDispenserAudio — the mechanical chatter of a redemption-ticket
 * dispenser, synthesized and played from the slot.
 *
 * A real dispenser is a small geared DC motor driving rubber feed rollers,
 * with an optical sensor (or a notch cam) counting perforations: you hear
 * a whirring motor bed with a crisp "chk" as each ticket's perforation
 * passes — the rhythm IS the count — and the faint rustle of card stock
 * sliding through the throat. Layers:
 *
 *   motor   two detuned saws at gear-whine pitch through a lowpass, with a
 *           slight wow from the load; reverse (reeling back in) runs
 *           higher and lighter
 *   tick()  per ticket: a 2–3 kHz noise click plus a tiny resonant pluck
 *           (the cam pawl snapping over the notch)
 *   rip()   tearing at a perforation: a fast crackle of micro-clicks
 *   fwip()  the strip folded into a fist: a paper swoosh
 *
 * Everything goes through one PositionalAudio parented to the dispenser,
 * built lazily on first use (like BoothBell), so idle dispensers cost
 * nothing.
 */
export class TicketDispenserAudio {
  constructor(audio, parent, slotLocal) {
    this.audio = audio;
    this.parent = parent;
    this.slotLocal = slotLocal;
    this._out = null;
    this._noise = null;
    this._motor = null;
  }

  get #live() { const c = this.audio?.ctx; return !!c && c.state === 'running'; }

  #ensure() {
    if (this._out) return this._out;
    const ctx = this.audio.ctx;
    const input = ctx.createGain();
    input.gain.value = 0.8;
    const pa = new THREE.PositionalAudio(this.audio.listener);
    pa.setNodeSource(input);
    pa.setRefDistance(1.3);
    pa.setRolloffFactor(1.4);
    pa.position.copy(this.slotLocal);
    this.parent.add(pa);
    const len = (ctx.sampleRate * 0.5) | 0;
    this._noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this._noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this._out = input;
    return input;
  }

  #burst(t, freq, q, dur, gain, type = 'bandpass', dest = null) {
    const ctx = this.audio.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noise;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.0008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(dest ?? this._out);
    src.start(t, Math.random() * 0.4);
    src.stop(t + dur + 0.02);
  }

  /** spin the feed motor up (reverse = reeling the strip back in) */
  motorOn(reverse = false) {
    if (!this.#live) return;
    const out = this.#ensure();
    const ctx = this.audio.ctx;
    const t = ctx.currentTime;
    if (this._motor) {
      this._motor.retune(reverse);
      return;
    }
    const base = reverse ? 150 : 104;
    const a = ctx.createOscillator(); a.type = 'sawtooth'; a.frequency.value = base;
    const b = ctx.createOscillator(); b.type = 'sawtooth'; b.frequency.value = base * 2.01;
    const wow = ctx.createOscillator(); wow.frequency.value = 7;
    const wowG = ctx.createGain(); wowG.gain.value = base * 0.025;
    wow.connect(wowG); wowG.connect(a.frequency); wowG.connect(b.frequency);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = reverse ? 900 : 650; lp.Q.value = 1.5;
    const bg = ctx.createGain(); bg.gain.value = 0.45;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.06);
    a.connect(lp); b.connect(bg).connect(lp);
    lp.connect(g).connect(out);
    // card stock rustling through the throat
    const src = ctx.createBufferSource(); src.buffer = this._noise; src.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 4200; hp.Q.value = 0.7;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(0.012, t + 0.08);
    src.connect(hp).connect(ng).connect(out);
    for (const n of [a, b, wow, src]) n.start(t);
    this._motor = {
      retune: (rev) => {
        const tt = ctx.currentTime, f = rev ? 150 : 104;
        a.frequency.setTargetAtTime(f, tt, 0.05);
        b.frequency.setTargetAtTime(f * 2.01, tt, 0.05);
        lp.frequency.setTargetAtTime(rev ? 900 : 650, tt, 0.05);
      },
      stop: () => {
        const tt = ctx.currentTime;
        // spin-down: pitch sags as the motor coasts
        a.frequency.setTargetAtTime(base * 0.55, tt, 0.05);
        b.frequency.setTargetAtTime(base * 1.1, tt, 0.05);
        g.gain.setTargetAtTime(0.0001, tt, 0.04);
        ng.gain.setTargetAtTime(0.0001, tt, 0.03);
        for (const n of [a, b, wow, src]) n.stop(tt + 0.3);
      },
    };
  }

  motorOff() {
    if (!this._motor) return;
    this._motor.stop();
    this._motor = null;
  }

  /** one perforation past the counter cam */
  tick() {
    if (!this.#live) return;
    const out = this.#ensure();
    const ctx = this.audio.ctx;
    const t = ctx.currentTime + 0.002;
    this.#burst(t, 2300 + Math.random() * 600, 2.5, 0.007, 0.32);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1750 + Math.random() * 120, t);
    osc.frequency.exponentialRampToValueAtTime(1100, t + 0.02);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.07, t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
    osc.connect(g).connect(out);
    osc.start(t); osc.stop(t + 0.03);
  }

  /** tearing the strip off at the slot */
  rip() {
    if (!this.#live) return;
    this.#ensure();
    const t0 = this.audio.ctx.currentTime + 0.002;
    for (let i = 0; i < 11; i++) {
      this.#burst(t0 + i * 0.006 + Math.random() * 0.003, 2500 + Math.random() * 4000, 1.2, 0.006, 0.18 + Math.random() * 0.15);
    }
    this.#burst(t0, 3000, 0.6, 0.07, 0.08);
  }

  /**
   * Paper swoosh at an arbitrary object (the hand pocketing the strip).
   * Uses a throwaway PositionalAudio so it sounds where the hand is.
   */
  fwip(at) {
    if (!this.#live) return;
    this.#ensure();
    const ctx = this.audio.ctx;
    const pa = new THREE.PositionalAudio(this.audio.listener);
    const input = ctx.createGain();
    pa.setNodeSource(input);
    pa.setRefDistance(1.0);
    pa.position.copy(at);
    this.audio.scene.add(pa);
    const t = ctx.currentTime + 0.002;
    const src = ctx.createBufferSource(); src.buffer = this._noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(3800, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    src.connect(bp).connect(g).connect(input);
    src.start(t); src.stop(t + 0.25);
    src.onended = () => pa.removeFromParent();
  }
}
