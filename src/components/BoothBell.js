import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { shiny } from '../core/environment.js';

/**
 * BoothBell — the small brass result bell every booth wears on its
 * front-right post: a boxing-ring style dome with a spring hammer under it.
 * The booth strikes it at round end — once for taking part, more for a
 * medal — so the only "result sound" in the tent is a real object you can
 * see the hammer hit (the audio philosophy is diegetic-only).
 *
 *   bell.strike(count = 1, { interval = 0.34, strength = 1 })
 *       queue `count` strikes; strikes queued while ringing append.
 *   bell.stop()           cancel queued strikes (RESET mid-celebration)
 *   bell.worldPosition(out)
 *
 * The tone is modal synthesis in the RingTossAudio house style: a handful
 * of exponentially decaying inharmonic partials, each doubled with a
 * ~1 Hz detuned twin so the brass beats and shimmers the way a real struck
 * dome does, over a short filtered-noise hammer click. It plays through a
 * PositionalAudio that lives AT the bell, so it comes from the booth.
 *
 * Cost: two draw calls (merged dome+mount, merged hammer).
 */

// partial ratios / relative amps / decay seconds for a small spun-brass
// dome (measured-ish from boxing-ring and counter bells: strong prime,
// a bright cluster near 2.7–3x, quick-dying upper modes)
const MODES = [
  [0.5, 0.12, 2.6],   // hum: barely there, gives weight
  [1.0, 1.0, 2.4],
  [1.52, 0.28, 1.1],
  [2.0, 0.42, 1.5],
  [2.74, 0.5, 0.95],
  [3.83, 0.26, 0.55],
  [5.12, 0.14, 0.32],
];

export class BoothBell {
  /**
   * @param {object} deps { world, audio }
   * @param {object} opts { pitch = 1 (multiplier on the ~1 kHz prime) }
   */
  constructor(deps, opts = {}) {
    this.deps = deps;
    this.pitch = opts.pitch ?? 1;
    this.group = new THREE.Group();
    this.group.name = 'booth-bell';
    this._queue = 0;          // strikes still to play
    this._next = 0;           // time of the next strike
    this._interval = 0.34;
    this._strength = 1;
    this._now = 0;
    this._hammer = 0;         // hammer animation phase (0 = at rest)
    this._ring = 0;           // dome shiver amplitude
    this._out = null;         // lazily built positional output
    this._noise = null;
    this.#build();
    deps.world.onUpdate((dt, t) => this.#update(dt, t));
  }

  strike(count = 1, { interval = 0.34, strength = 1 } = {}) {
    if (count <= 0) return;
    if (this._queue === 0) this._next = Math.max(this._next, this._now + 0.05);
    this._queue += count;
    this._interval = interval;
    this._strength = strength;
  }

  stop() { this._queue = 0; }

  worldPosition(out) { return this.dome.getWorldPosition(out); }

  /* ------------------------------------------------------------ build */

  #build() {
    const brass = shiny({
      color: 0xd8b13f, metalness: 1, roughness: 0.24, envIntensity: 1.35,
      side: THREE.DoubleSide,
    });
    // dome: lathe profile from the rolled rim to the crown, axis along +Z
    // (convex face toward the player, mouth against the post)
    const prof = [];
    const R = 0.085, H = 0.05;
    prof.push(new THREE.Vector2(R + 0.006, -0.004));
    prof.push(new THREE.Vector2(R + 0.004, 0.002));
    for (let i = 0; i <= 8; i++) {
      const k = i / 8;
      prof.push(new THREE.Vector2(R * Math.cos(k * Math.PI / 2) + 0.0001, 0.004 + H * Math.sin(k * Math.PI / 2)));
    }
    const dome = new THREE.LatheGeometry(prof, 20);
    dome.rotateX(Math.PI / 2);
    dome.translate(0, 0, 0.03);
    const knob = new THREE.SphereGeometry(0.012, 10, 8);
    knob.translate(0, 0, 0.087);
    // a short standoff bolt and a round backplate screwed to the post
    const bolt = new THREE.CylinderGeometry(0.008, 0.008, 0.035, 8);
    bolt.rotateX(Math.PI / 2);
    bolt.translate(0, 0, 0.017);
    const plate = new THREE.CylinderGeometry(0.03, 0.03, 0.008, 14);
    plate.rotateX(Math.PI / 2);
    // the hammer's pivot bracket, under the bell
    const bracket = new THREE.BoxGeometry(0.024, 0.024, 0.09);
    bracket.translate(0, -0.15, 0.045);
    this.dome = new THREE.Mesh(mergeGeometries([dome, knob, bolt, plate, bracket]), brass);
    this.dome.name = 'booth-bell-dome';
    this.group.add(this.dome);

    // hammer: varnished lever on a pivot below the bell, iron ball head
    // resting a few centimetres off the dome face
    const lever = new THREE.CylinderGeometry(0.0055, 0.0055, 0.1, 6);
    lever.translate(0, 0.05, 0);
    const head = new THREE.SphereGeometry(0.016, 10, 8);
    head.translate(0, 0.1, 0);
    const hub = new THREE.CylinderGeometry(0.01, 0.01, 0.026, 8);
    hub.rotateZ(Math.PI / 2);
    this.hammer = new THREE.Mesh(
      mergeGeometries([lever, head, hub]),
      shiny({ color: 0x3a2a22, metalness: 0.6, roughness: 0.45 }),
    );
    // pivot so that rotation.x = 0 puts the head ON the dome face
    this.hammer.position.set(0, -0.15, 0.09);
    this.hammer.rotation.x = 0.32;
    this.group.add(this.hammer);
  }

  /* ----------------------------------------------------------- update */

  #update(dt, t) {
    this._now = t;
    if (this._queue > 0 && t >= this._next) {
      this._queue--;
      this._next = t + this._interval;
      this._hammer = 1e-4;
      this._hit = false;
    }
    // hammer: a quick wind-up, a snap onto the dome, a springy return
    if (this._hammer > 0) {
      this._hammer += dt;
      const h = this._hammer;
      let a;
      if (h < 0.07) a = 0.32 + 0.25 * (h / 0.07);               // cock back
      else if (h < 0.11) a = 0.57 - 0.6 * ((h - 0.07) / 0.04);  // snap in
      else {
        if (!this._hit) { this._hit = true; this.#ding(this._strength); }
        const k = (h - 0.11) / 0.22;
        a = -0.03 + 0.35 * Math.min(1, k) + Math.exp(-k * 3) * Math.sin(k * 14) * 0.05;
        if (k >= 1.6) { a = 0.32; this._hammer = 0; }
      }
      this.hammer.rotation.x = a;
    }
    // the struck dome shivers for a moment (tiny — it's bolted on)
    if (this._ring > 0.001) {
      this._ring *= Math.exp(-dt * 7);
      const s = 1 + Math.sin(t * 95) * 0.02 * this._ring;
      this.dome.scale.set(s, 2 - s, 1);
    } else if (this._ring !== 0) {
      this._ring = 0;
      this.dome.scale.set(1, 1, 1);
    }
  }

  /* ------------------------------------------------------------ sound */

  #ensureOut() {
    if (this._out) return this._out;
    const audio = this.deps.audio;
    const ctx = audio.ctx;
    const input = ctx.createGain();
    input.gain.value = 0.5;
    const pa = new THREE.PositionalAudio(audio.listener);
    pa.setNodeSource(input);
    pa.setRefDistance(2.5);
    pa.setRolloffFactor(1.2);
    pa.position.set(0, 0, 0.06);
    this.group.add(pa);
    const len = (ctx.sampleRate * 0.1) | 0;
    this._noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this._noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this._out = input;
    return input;
  }

  #ding(strength) {
    this._ring = Math.min(1.5, this._ring + strength);
    const audio = this.deps.audio;
    if (!audio || !audio.ctx || audio.ctx.state !== 'running') return;
    const ctx = audio.ctx;
    const out = this.#ensureOut();
    const t0 = ctx.currentTime + 0.003;
    const f0 = 1020 * this.pitch;
    const g = Math.min(1.2, 0.55 + 0.45 * strength);
    for (const [ratio, amp, decay] of MODES) {
      // each mode and a slightly detuned twin: the beating is the shimmer
      for (const [det, a] of [[0, 1], [0.9 + ratio * 0.4, 0.55]]) {
        const freq = f0 * ratio + det;
        if (freq > ctx.sampleRate * 0.45) continue;
        const osc = ctx.createOscillator();
        osc.frequency.value = freq;
        const env = ctx.createGain();
        const peak = amp * a * g * 0.25;
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.exponentialRampToValueAtTime(peak, t0 + 0.002);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + decay * (0.85 + 0.3 * strength));
        osc.connect(env).connect(out);
        osc.start(t0);
        osc.stop(t0 + decay * 1.2 + 0.05);
      }
    }
    // the hammer's iron-on-brass click
    const src = ctx.createBufferSource();
    src.buffer = this._noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3600;
    bp.Q.value = 1.1;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, t0);
    cg.gain.exponentialRampToValueAtTime(0.5 * g, t0 + 0.0008);
    cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.012);
    src.connect(bp).connect(cg).connect(out);
    src.start(t0);
    src.stop(t0 + 0.03);
  }
}
