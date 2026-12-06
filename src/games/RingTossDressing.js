import * as THREE from 'three';
import { shiny, glowTexture, makeGlowPoints } from '../core/environment.js';
import { sparkleTexture, ringTossBackdropTexture } from '../core/textures.js';

/**
 * RingTossDressing — everything that makes the ring toss LOOK like a
 * glittering field of glass, kept out of the (tuned) physics file.
 *
 * Budget: the 324 bottles stay ONE instanced draw call. All the glass
 * character comes from the material, not geometry:
 *   - per-instance glass tint with baked variation (coke green, emerald,
 *     sea-foam, a few cobalt and pale "clear" bottles), lighter through
 *     the thin neck and darker at the thick heel;
 *   - a crisp vertical window-light streak (and a faint kicker) fixed in
 *     view space, the cue that says "glass" at any distance — the env map
 *     alone only gives soft cream reflections off the tent canopy;
 *     (painted labels were tried: the crate walls hide that band)
 *   - a fresnel rim so silhouettes catch light the way glass edges do,
 *     and a "light through the glass" term so necks glow their colour;
 *   - the ten GOLD bottles go metallic gold with a slow warm pulse, so
 *     they read across the booth instead of hiding among the greens.
 * On top: one additive Points cloud of star glints that flare on random
 * crowns (twinkle computed in the vertex shader from a time uniform —
 * no buffer uploads), one small halo cloud marking ringed bottles, and
 * the painted back drop with a frame of real chase bulbs that join in
 * when something happens on the field.
 *
 * Draw calls: back drop 1, bulbs 1, bulb halos 1, glints 1, gold/ringer
 * halos 1.
 */

const BULB_STEP = 0.16;

const _c1 = new THREE.Color();
const _c2 = new THREE.Color();
const _m = new THREE.Matrix4();

/** the GLSL snippets the bottle material splices into MeshStandardMaterial */
const BOTTLE_VERT_HEAD = /* glsl */`
attribute vec2 aBottle;     // x: gold (0/1), y: per-bottle random phase
varying vec2 vBottle;
varying float vH;           // height up the bottle, 0 base .. 1 lip
`;
const BOTTLE_FRAG_HEAD = /* glsl */`
uniform float uTime;
varying vec2 vBottle;
varying float vH;
`;

export class RingTossDressing {
  /**
   * @param {THREE.Group} group booth group (everything is booth-local)
   * @param {object} o { bottleH, tableY, neckTop, boothW, boothD,
   *                     payouts: { ringer, gold, bridge, leaner } }
   */
  constructor(group, o) {
    this.group = group;
    this.o = o;
    this.uniforms = { uTime: { value: 0 } };
    this._mood = 'idle';
    this._moodUntil = 0;
    this._flash = 0;
    this._t = 0;
    this._bulbAcc = 1;
    this.#buildBackdrop();
  }

  /* --------------------------------------------------------- bottles ---- */

  /** the one material every bottle instance shares */
  bottleMaterial() {
    const mat = shiny({ color: 0xffffff, roughness: 0.07, envIntensity: 0.95 });
    const H = this.o.bottleH.toFixed(4);
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.vertexShader = BOTTLE_VERT_HEAD + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBottle = aBottle;
        vH = position.y / ${H};`);
      shader.fragmentShader = BOTTLE_FRAG_HEAD + shader.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // thick heel reads dark, thin neck pale — glass thickness
          diffuseColor.rgb *= mix(0.48, 1.08, smoothstep(0.08, 0.92, vH));
        }`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.24, vBottle.x);`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 1.0, vBottle.x);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float gold = vBottle.x;
          float glassAmt = 1.0 - gold;
          float ndv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
          float fres = pow(1.0 - ndv, 3.0);
          // light passing THROUGH the glass: the tint glows, most in the
          // thin neck and shoulder, least looking straight at the heel
          totalEmissiveRadiance += diffuseColor.rgb * glassAmt *
            (0.05 + 0.26 * smoothstep(0.5, 0.95, vH)) * (0.5 + 0.5 * ndv);
          // bright rim where the glass turns away — the edge glint
          totalEmissiveRadiance += fres * glassAmt * vec3(0.24, 0.34, 0.3);
          // the classic glass tell: a crisp vertical window-light streak
          // down one side of every bottle and a fainter kicker opposite,
          // fixed in view space so the whole field flashes as you move
          // (horizontal part of the normal only, so it runs straight down)
          vec3 nh = normalize(vec3(normal.x, 0.0, normal.z) + 1e-4);
          float streak = smoothstep(0.982, 0.998, dot(nh, normalize(vec3(-0.5, 0.0, 0.86))));
          float kick = smoothstep(0.985, 0.999, dot(nh, normalize(vec3(0.8, 0.0, 0.6))));
          totalEmissiveRadiance += streak * mix(vec3(0.9, 1.0, 0.92), vec3(1.0, 0.88, 0.5), gold) +
            kick * vec3(0.3, 0.38, 0.34);
          // gold: a warm self-glow that breathes, per-bottle phase
          totalEmissiveRadiance += gold * vec3(0.5, 0.33, 0.05) *
            (0.75 + 0.35 * sin(uTime * 2.2 + vBottle.y * 6.2832) + 0.6 * fres);
        }`);
    };
    // the onBeforeCompile hook is a closure — key the program so three
    // doesn't share it with any other standard material
    mat.customProgramCacheKey = () => 'ringtoss-bottle-v1';
    return mat;
  }

  /**
   * Bake each instance's glass colour and gold flag. `bottles[i]` matches
   * instance i; returns nothing — writes instanceColor + the aBottle
   * attribute on the mesh.
   */
  paintBottles(mesh, bottles) {
    const n = bottles.length;
    const attr = new Float32Array(n * 2);
    const tints = [
      [0.50, '#2f8457'], // coke-bottle green
      [0.18, '#1d6a43'], // deeper emerald
      [0.12, '#3f9a7a'], // sea-foam
      [0.13, '#356f9f'], // cobalt-ish blue glass
      [0.07, '#8dbfb2'], // pale "clear" soda glass
    ];
    const gold = new THREE.Color('#ffc93a');
    for (let i = 0; i < n; i++) {
      const b = bottles[i];
      if (b.gold) {
        _c1.copy(gold);
      } else {
        let r = Math.random(), pick = tints[0][1];
        for (const [p, hex] of tints) { if ((r -= p) < 0) { pick = hex; break; } }
        _c1.set(pick);
        // baked per-bottle variation: no two bottles quite alike
        _c1.offsetHSL((Math.random() - 0.5) * 0.03, (Math.random() - 0.5) * 0.12,
          (Math.random() - 0.5) * 0.08);
      }
      mesh.setColorAt(i, _c1);
      attr[i * 2] = b.gold ? 1 : 0;
      attr[i * 2 + 1] = Math.random();
    }
    mesh.geometry.setAttribute('aBottle', new THREE.InstancedBufferAttribute(attr, 2));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /**
   * Star glints flaring on crowns and shoulders across the field. Gold
   * bottles get their own, bigger and more often. Twinkle runs entirely
   * in the vertex shader (size -> 0 between flares: no fragments, no
   * uploads).
   */
  buildGlints(bottles) {
    const pts = [], phase = [], size = [], col = [];
    const { tableY, bottleH } = this.o;
    const add = (b, gold, k) => {
      // a glint must sit just OUTSIDE the glass, on the side facing the
      // counter, or the bottle's own depth swallows the whole sprite
      const shoulder = Math.random() < 0.45 && !gold;
      const a = Math.PI / 2 + (Math.random() - 0.5) * 1.6; // toward +Z (the player)
      const r = shoulder ? 0.036 : 0.016;
      pts.push(b.x + Math.cos(a) * r, tableY + (shoulder ? 0.118 : bottleH + 0.004), b.z + Math.sin(a) * r);
      phase.push(Math.random() + k * 0.37);
      size.push(gold ? 1.5 : 0.8 + Math.random() * 0.5);
      if (gold) col.push(1.0, 0.85, 0.45);
      else col.push(0.8, 1.0, 0.92);
    };
    const golds = bottles.filter(b => b.gold);
    for (let k = 0; k < 2; k++) for (const b of golds) add(b, true, k);
    for (let i = 0; i < 70; i++) add(bottles[(Math.random() * bottles.length) | 0], false, i);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
    geo.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.085, map: sparkleTexture(), vertexColors: true,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      toneMapped: false, sizeAttenuation: true,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.vertexShader = `uniform float uTime;
        attribute float aPhase;
        attribute float aSize;
        ` + shader.vertexShader.replace('gl_PointSize = size;', `
        // a flare lasts ~0.25 s once every few seconds per glint
        float cyc = fract(uTime * (0.21 + 0.13 * fract(aPhase * 7.31)) + aPhase);
        float flare = smoothstep(0.0, 0.03, cyc) * (1.0 - smoothstep(0.03, 0.11, cyc));
        gl_PointSize = size * aSize * flare;`);
    };
    mat.customProgramCacheKey = () => 'ringtoss-glint-v1';
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 2;
    this.group.add(points);
    this.glints = points;

    // halos: a permanent warm aura over each gold crown (so the prize
    // bottles can be picked out from the counter), then one slot per
    // ring, parked out of sight until a ringer claims it
    const hp = golds.map(b => new THREE.Vector3(b.x, tableY + bottleH + 0.012, b.z));
    this._haloBase = hp.length;
    for (let i = 0; i < 20; i++) hp.push(new THREE.Vector3(0, -50, 0));
    this.halos = makeGlowPoints(hp, { size: 0.12, opacity: 0.85 });
    for (let i = 0; i < this._haloBase; i++) this.halos.setColor(i, _c1.setRGB(0.75, 0.5, 0.12));
    this.halos.commit();
    this.halos.points.renderOrder = 2;
    this.group.add(this.halos.points);
    this._haloPos = this.halos.points.geometry.getAttribute('position');
    this._haloN = this._haloBase;
  }

  /** leave a soft halo on a ringed bottle until RESET */
  markRinger(x, z, gold, restY) {
    if (this._haloN >= this._haloPos.count) return;
    const i = this._haloN++;
    this._haloPos.setXYZ(i, x, restY + 0.01, z);
    this._haloPos.needsUpdate = true;
    this.halos.setColor(i, _c1.setHex(gold ? 0xffc94a : 0x8dffc8));
    this.halos.commit();
  }

  clearMarks() {
    for (let i = this._haloBase; i < this._haloN; i++) this._haloPos.setXYZ(i, 0, -50, 0);
    this._haloPos.needsUpdate = true;
    this._haloN = this._haloBase;
  }

  /* -------------------------------------------------------- back drop ---- */

  #buildBackdrop() {
    const { boothW, boothD, payouts } = this.o;
    const w = boothW - 0.12, h = 2.2;
    const tex = ringTossBackdropTexture(w, h, payouts);
    // lit by its own bulbs: emissive carries the paint so it reads as a
    // lamp-lit cloth in the booth's shade, with Lambert on top for the
    // tent lights' warmth
    const mat = new THREE.MeshLambertMaterial({
      map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.42,
    });
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    const z = -boothD / 2 + 0.045;
    panel.position.set(0, h / 2, z);
    this.group.add(panel);
    this.backdrop = panel;

    // chase bulbs framing the cloth: along the valance and down both sides
    const pts = [];
    const top = h - 0.17;
    const nx = Math.round((w - 0.2) / BULB_STEP);
    for (let i = 0; i <= nx; i++) pts.push(new THREE.Vector3(-(w - 0.2) / 2 + i * (w - 0.2) / nx, top, z + 0.03));
    for (let y = top - BULB_STEP; y > 0.85; y -= BULB_STEP) {
      pts.push(new THREE.Vector3(-(w - 0.2) / 2, y, z + 0.03));
      pts.push(new THREE.Vector3((w - 0.2) / 2, y, z + 0.03));
    }
    const bulbs = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.03, 6, 5),
      new THREE.MeshBasicMaterial({ toneMapped: false }), pts.length);
    pts.forEach((p, i) => {
      _m.makeTranslation(p.x, p.y, p.z);
      bulbs.setMatrixAt(i, _m);
      bulbs.setColorAt(i, _c1.setHex(0xffe9b0));
    });
    bulbs.instanceMatrix.needsUpdate = true;
    this.group.add(bulbs);
    this.bulbs = bulbs;
    this._bulbPts = pts;
    this.bulbGlow = makeGlowPoints(pts, { size: 0.17, opacity: 0.6 });
    this.group.add(this.bulbGlow.points);
    // where the top row starts, so the chase can run outward from centre
    this._bulbTopN = nx + 1;
  }

  /**
   * React to the field: 'near' (a quick white-gold flash), 'ringer'
   * (green-gold racing chase), 'gold' (rainbow sparkle), 'idle'.
   */
  cheer(mood, hold = 0) {
    if (mood === 'near') { this._flash = Math.max(this._flash, 0.8); return; }
    this._mood = mood;
    this._moodUntil = hold > 0 ? this._t + hold : 0;
    this._flash = 1;
    this._bulbAcc = 1; // repaint now
  }

  get mood() { return this._mood; }

  /* ----------------------------------------------------------- update ---- */

  update(dt, t) {
    this._t = t;
    this.uniforms.uTime.value = t;
    if (this._moodUntil && t >= this._moodUntil) {
      this._moodUntil = 0;
      this._mood = 'idle';
    }
    // idle chase repaints ~15x a second — buffer writes, but no need for
    // 90; celebrations and flashes run every frame
    this._bulbAcc += dt;
    const hot = this._mood !== 'idle' || this._flash > 0;
    if (!hot && this._bulbAcc < 1 / 15) return;
    this._bulbAcc = 0;
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt * 2.4);

    const n = this._bulbPts.length;
    const mood = this._mood;
    for (let i = 0; i < n; i++) {
      // distance from the top centre, so chases run outward symmetrically
      const p = this._bulbPts[i];
      const d = Math.abs(p.x) + (this.o.boothD + 2.2 - p.y);
      if (mood === 'gold') {
        const hue = (d * 0.35 - t * 0.8) % 1;
        const k = 0.5 + 0.5 * Math.sin((d * 9 - t * 16));
        _c1.setHSL(hue < 0 ? hue + 1 : hue, 1, 0.32 + 0.38 * k);
      } else if (mood === 'ringer') {
        const k = 0.5 + 0.5 * Math.sin(d * 12 - t * 18);
        _c1.setRGB(0.35 + 0.65 * k, 1, 0.45 + 0.35 * k * k);
      } else {
        // warm three-phase chase like the marquee, a little lazier
        const k = 0.5 + 0.5 * Math.sin((i % 3) / 3 * Math.PI * 2 - t * 2.2);
        const v = 0.35 + 0.65 * k * k;
        _c1.setRGB(v, v * 0.86, v * 0.58);
      }
      if (this._flash > 0) _c1.lerp(_c2.setRGB(1, 0.96, 0.8), this._flash);
      this.bulbs.setColorAt(i, _c1);
      this.bulbGlow.setColor(i, _c1);
    }
    this.bulbs.instanceColor.needsUpdate = true;
    this.bulbGlow.commit();
  }
}
