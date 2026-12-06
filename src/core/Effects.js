import * as THREE from 'three';

/**
 * Effects — pooled world-space feedback (deps.fx).
 *
 *   fx.popup(at, text, opts?)
 *       Floating text that rises from world point `at`, turns to face the
 *       player's head and fades. `at` is copied, so scratch vectors are fine.
 *       text: up to 16 chars of A–Z 0–9 space + - x × ! ? . , ' : / # %
 *             (lower-case letters are upper-cased, except a lone 'x' which
 *             is kept as the multiplier sign; anything else draws a space).
 *       opts: { color = 0xffffff, suffix = '', suffixColor = 0x6ff6ff,
 *               size = 1 (cap-height multiplier), life = 1.15 s,
 *               rise = 0.38 m }
 *   fx.scorePopup(at, points, multiplier = 1)
 *       The house score popup: "+40", with " x2" in cyan when a combo
 *       multiplier applied. Bigger and golder as the payout grows.
 *   fx.confetti(at, opts?)
 *       Paper confetti bursting up from `at` and fluttering down.
 *       opts: { count = 70, spread = 1, speed = 1 }
 *   fx.sparks(at, opts?)
 *       A quick radiating star burst for a hit.
 *       opts: { count = 12, color = 0xffe27a, speed = 1 }
 *   fx.clear()   kill everything in flight (e.g. leaving the experience)
 *
 * COST: one draw call per effect type while any of that type is alive and
 * ZERO when idle (the meshes hide themselves). All storage is preallocated;
 * nothing allocates per frame or per spawn. When a pool is full the oldest
 * item is recycled.
 *
 * LEGIBILITY: popups are world-space text, never glued to the face. White
 * fill tinted per popup, inside a thick near-black outline with a soft dark
 * halo, so they read against bright bulbs and dark canvas alike. Cap height
 * grows gently with distance (≈0.10 m at 2 m, ≈0.16 m at 5 m — 2–3° of
 * view, comfortably legible on Quest's ~20 px/degree) while still living
 * at the point they came from.
 */

const UP = new THREE.Vector3(0, 1, 0);
const _head = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _right = new THREE.Vector3();
const _upv = new THREE.Vector3();
const _rot = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _s2 = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _col = new THREE.Color();
const _col2 = new THREE.Color();

/* ================================================================ glyphs */

const CHARS = " 0123456789+-x×!?.,':/#%ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const CELL_W = 88, CELL_H = 104, COLS = 11;
const ATLAS_W = 1024, ATLAS_H = 512;
const FONT_PX = 66;
const OUTLINE_PX = 14;
const BASELINE = 78;               // within the cell
const CAP_PX = 48;                 // ≈ cap height of the font at FONT_PX

/** Paint every glyph once into a canvas atlas: white fill, dark outline. */
function buildAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext('2d');
  // heavy grotesque: Roboto Black on Quest's browser, Arial Black/Impact on
  // desktops. Chunky strokes survive headset minification far better than
  // the decorative sign face.
  ctx.font = `900 ${FONT_PX}px "Arial Black", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  const glyphs = new Map();
  for (let i = 0; i < CHARS.length; i++) {
    const ch = CHARS[i];
    const cx = (i % COLS) * CELL_W, cy = Math.floor(i / COLS) * CELL_H;
    const mx = cx + CELL_W / 2, my = cy + BASELINE;
    if (ch !== ' ') {
      // soft dark halo first — lifts the glyph off busy backgrounds
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 7;
      ctx.strokeStyle = '#120804';
      ctx.lineWidth = OUTLINE_PX;
      ctx.strokeText(ch, mx, my);
      ctx.shadowBlur = 0;
      // faint top-to-bottom sheen so tinted fills read as embossed, not flat
      const g = ctx.createLinearGradient(0, my - CAP_PX, 0, my);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#d9d9d9');
      ctx.fillStyle = g;
      ctx.fillText(ch, mx, my);
    }
    const adv = (ch === ' ' ? FONT_PX * 0.3 : ctx.measureText(ch).width) + OUTLINE_PX * 0.55;
    glyphs.set(ch, {
      adv: adv / CAP_PX,                         // in cap-height units
      u0: cx / ATLAS_W, u1: (cx + CELL_W) / ATLAS_W,
      v0: 1 - (cy + CELL_H) / ATLAS_H, v1: 1 - cy / ATLAS_H,
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { tex, glyphs };
}

const POPUP_MAX = 18;
const POPUP_CHARS = 16;
const GLYPH_MAX = POPUP_MAX * POPUP_CHARS;

/* ============================================================== confetti */

const CONFETTI_MAX = 320;
const CONFETTI_COLORS = [0xff2f52, 0xffd23f, 0x2ee6d0, 0x4d7dff, 0xff7ad9, 0x7dff6a, 0xffffff, 0xff9a2e];

/* ================================================================ sparks */

const SPARK_MAX = 160;

function starTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.8)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  // four-point twinkle rays
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  for (const [w, h] of [[3, 30], [30, 3]]) {
    ctx.beginPath();
    ctx.ellipse(32, 32, w, h, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ================================================================ class */

export class Effects {
  /** @param {import('./World.js').World} world */
  constructor(world) {
    this.world = world;
    this.#buildPopups();
    this.#buildConfetti();
    this.#buildSparks();
    world.onUpdate((dt) => this.#update(dt));
  }

  /* ------------------------------------------------------------ public */

  popup(at, text, opts = {}) {
    if (!at) return;
    const p = this.#claim(this._popups);
    p.pos.copy(at);
    p.age = 0;
    p.life = opts.life ?? 1.15;
    p.rise = opts.rise ?? 0.38;
    p.size = opts.size ?? 1;
    p.n = 0;
    p.width = 0;
    _col.set(opts.color ?? 0xffffff);
    this.#layout(p, String(text), _col);
    if (opts.suffix) {
      _col.set(opts.suffixColor ?? 0x6ff6ff);
      this.#layout(p, ' ' + opts.suffix, _col);
    }
  }

  scorePopup(at, points, multiplier = 1) {
    const big = points >= 100;
    const color = points >= 150 ? 0xffd23f : points >= 50 ? 0xffe9a0 : 0xffffff;
    this.popup(at, (points >= 0 ? '+' : '') + points, {
      color,
      size: big ? 1.3 : 1,
      suffix: multiplier > 1 ? 'x' + multiplier : '',
      life: big ? 1.4 : 1.15,
    });
  }

  confetti(at, opts = {}) {
    if (!at) return;
    const count = Math.min(CONFETTI_MAX, opts.count ?? 70);
    const spread = opts.spread ?? 1, speed = opts.speed ?? 1;
    const c = this._conf;
    for (let n = 0; n < count; n++) {
      const i = c.cursor;
      c.cursor = (c.cursor + 1) % CONFETTI_MAX;
      if (!c.alive[i]) { c.alive[i] = 1; c.active++; }
      const o = i * 3;
      c.pos[o] = at.x + (Math.random() - 0.5) * 0.25 * spread;
      c.pos[o + 1] = at.y + (Math.random() - 0.5) * 0.1;
      c.pos[o + 2] = at.z + (Math.random() - 0.5) * 0.25 * spread;
      // a fountain: mostly up, flared outward
      const a = Math.random() * Math.PI * 2;
      const out = (0.6 + Math.random() * 1.6) * spread * speed;
      c.vel[o] = Math.cos(a) * out;
      c.vel[o + 1] = (2.6 + Math.random() * 2.2) * speed;
      c.vel[o + 2] = Math.sin(a) * out;
      // random tumble axis (unit), spin rate, sway phase
      _axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      c.axis[o] = _axis.x; c.axis[o + 1] = _axis.y; c.axis[o + 2] = _axis.z;
      c.angle[i] = Math.random() * Math.PI * 2;
      c.spin[i] = (6 + Math.random() * 10) * (Math.random() < 0.5 ? -1 : 1);
      c.sway[i] = Math.random() * Math.PI * 2;
      c.age[i] = 0;
      c.life[i] = 2.6 + Math.random() * 1.4;
      _col.setHex(CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0]);
      c.base[o] = _col.r; c.base[o + 1] = _col.g; c.base[o + 2] = _col.b;
    }
  }

  sparks(at, opts = {}) {
    if (!at) return;
    const count = Math.min(SPARK_MAX, opts.count ?? 12);
    const speed = opts.speed ?? 1;
    _col.set(opts.color ?? 0xffe27a);
    const s = this._spark;
    for (let n = 0; n < count; n++) {
      const i = s.cursor;
      s.cursor = (s.cursor + 1) % SPARK_MAX;
      if (!s.alive[i]) { s.alive[i] = 1; s.active++; }
      const o = i * 3;
      s.pos[o] = at.x; s.pos[o + 1] = at.y; s.pos[o + 2] = at.z;
      // uniform-ish direction on the sphere
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const v = (1.6 + Math.random() * 1.8) * speed;
      s.vel[o] = r * Math.cos(a) * v;
      s.vel[o + 1] = u * v + 0.6;
      s.vel[o + 2] = r * Math.sin(a) * v;
      s.age[i] = 0;
      s.life[i] = 0.28 + Math.random() * 0.22;
      // a little warmth variation so a burst isn't one flat colour
      const w = 0.85 + Math.random() * 0.15;
      s.base[o] = _col.r; s.base[o + 1] = _col.g * w; s.base[o + 2] = _col.b * w * w;
    }
  }

  clear() {
    for (const p of this._popups) p.alive = false;
    this._conf.alive.fill(0); this._conf.active = 0;
    this._spark.alive.fill(0); this._spark.active = 0;
  }

  /* ----------------------------------------------------------- popups */

  #buildPopups() {
    const { tex, glyphs } = buildAtlas();
    this._glyphs = glyphs;
    this._popups = [];
    for (let i = 0; i < POPUP_MAX; i++) {
      this._popups.push({
        alive: false, age: 0, life: 1, rise: 0, size: 1, n: 0, width: 0,
        pos: new THREE.Vector3(),
        // per glyph: x offset (cap units), uv rect, rgb
        x: new Float32Array(POPUP_CHARS),
        uv: new Float32Array(POPUP_CHARS * 4),
        rgb: new Float32Array(POPUP_CHARS * 3),
        stamp: 0,
      });
    }
    this._stamp = 0;

    const geo = new THREE.PlaneGeometry(CELL_W / CAP_PX, CELL_H / CAP_PX);
    // shift so the quad's origin sits on the glyph's baseline centre
    geo.translate(0, (BASELINE - CAP_PX / 2 - CELL_H / 2) / CAP_PX, 0);
    this._aUv = new THREE.InstancedBufferAttribute(new Float32Array(GLYPH_MAX * 4), 4);
    this._aTint = new THREE.InstancedBufferAttribute(new Float32Array(GLYPH_MAX * 4), 4);
    this._aUv.setUsage(THREE.DynamicDrawUsage);
    this._aTint.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aUv', this._aUv);
    geo.setAttribute('aTint', this._aTint);

    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex } },
      vertexShader: /* glsl */`
        attribute vec4 aUv;
        attribute vec4 aTint;
        varying vec2 vUv;
        varying vec4 vTint;
        void main() {
          vUv = mix(aUv.xy, aUv.zw, uv);
          vTint = aTint;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map;
        varying vec2 vUv;
        varying vec4 vTint;
        void main() {
          vec4 t = texture2D(map, vUv);
          float a = t.a * vTint.a;
          if (a < 0.02) discard;
          gl_FragColor = vec4(t.rgb * vTint.rgb, a);
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, GLYPH_MAX);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;       // over the other transparents
    mesh.count = 0;
    mesh.visible = false;
    mesh.name = 'fx:popups';
    this.world.scene.add(mesh);
    this._popupMesh = mesh;
  }

  /** append `text` to a popup's glyph run in colour `col` */
  #layout(p, text, col) {
    for (let k = 0; k < text.length && p.n < POPUP_CHARS; k++) {
      let ch = text[k];
      if (ch !== 'x') ch = ch.toUpperCase();
      const g = this._glyphs.get(ch) ?? this._glyphs.get(' ');
      const i = p.n++;
      p.x[i] = p.width + g.adv / 2;
      p.width += g.adv;
      p.uv[i * 4] = g.u0; p.uv[i * 4 + 1] = g.v0; p.uv[i * 4 + 2] = g.u1; p.uv[i * 4 + 3] = g.v1;
      p.rgb[i * 3] = col.r; p.rgb[i * 3 + 1] = col.g; p.rgb[i * 3 + 2] = col.b;
    }
  }

  /** a free popup slot, else the oldest live one */
  #claim(pool) {
    let pick = null;
    for (const p of pool) {
      if (!p.alive) { pick = p; break; }
      if (!pick || p.stamp < pick.stamp) pick = p;
    }
    pick.alive = true;
    pick.stamp = ++this._stamp;
    return pick;
  }

  #updatePopups(dt) {
    const mesh = this._popupMesh;
    this.world.getHeadPosition(_head);
    let g = 0;
    const uv = this._aUv.array, tint = this._aTint.array;
    for (const p of this._popups) {
      if (!p.alive) continue;
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) { p.alive = false; continue; }
      // ease-out rise; pop in with a little overshoot, fade over the last third
      const rise = 1 - (1 - k) * (1 - k);
      _pos.copy(p.pos);
      _pos.y += p.rise * rise;
      const pk = Math.min(1, p.age / 0.16);
      const pop = pk < 1 ? 0.55 + 0.7 * Math.sin(pk * Math.PI * 0.5) * (1 + 0.25 * (1 - pk)) : 1;
      const alpha = Math.min(1, p.age / 0.05) * (k > 0.62 ? 1 - (k - 0.62) / 0.38 : 1);
      const dist = Math.max(0.5, _pos.distanceTo(_head));
      const cap = (0.06 + 0.02 * dist) * p.size * pop;
      // nudge toward the viewer so the text clears the surface it came from
      _right.subVectors(_head, _pos).normalize();
      _pos.addScaledVector(_right, 0.12);
      // yaw+pitch billboard, no roll: +Z faces the head, +Y stays upright
      _rot.lookAt(_head, _pos, UP);
      _right.setFromMatrixColumn(_rot, 0);
      _upv.setFromMatrixColumn(_rot, 1);
      const x0 = -p.width / 2;
      for (let i = 0; i < p.n && g < GLYPH_MAX; i++, g++) {
        _m.copy(_rot);
        _s.copy(_pos).addScaledVector(_right, (x0 + p.x[i]) * cap);
        _m.scale(_s2.set(cap, cap, cap));
        _m.setPosition(_s);
        mesh.setMatrixAt(g, _m);
        uv[g * 4] = p.uv[i * 4]; uv[g * 4 + 1] = p.uv[i * 4 + 1];
        uv[g * 4 + 2] = p.uv[i * 4 + 2]; uv[g * 4 + 3] = p.uv[i * 4 + 3];
        tint[g * 4] = p.rgb[i * 3]; tint[g * 4 + 1] = p.rgb[i * 3 + 1];
        tint[g * 4 + 2] = p.rgb[i * 3 + 2]; tint[g * 4 + 3] = alpha;
      }
    }
    mesh.count = g;
    mesh.visible = g > 0;
    if (g > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      this._aUv.needsUpdate = true;
      this._aTint.needsUpdate = true;
    }
  }

  /* --------------------------------------------------------- confetti */

  #buildConfetti() {
    const geo = new THREE.PlaneGeometry(0.042, 0.026);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    // opaque paper: no blending, no overdraw cost, depth-sorted for free
    const mesh = new THREE.InstancedMesh(geo, mat, CONFETTI_MAX);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, _col.setRGB(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    mesh.name = 'fx:confetti';
    this.world.scene.add(mesh);
    this._confMesh = mesh;
    const N = CONFETTI_MAX;
    this._conf = {
      cursor: 0, active: 0,
      alive: new Uint8Array(N),
      pos: new Float32Array(N * 3), vel: new Float32Array(N * 3),
      axis: new Float32Array(N * 3), base: new Float32Array(N * 3),
      angle: new Float32Array(N), spin: new Float32Array(N), sway: new Float32Array(N),
      age: new Float32Array(N), life: new Float32Array(N),
    };
  }

  #updateConfetti(dt) {
    const c = this._conf, mesh = this._confMesh;
    if (c.active === 0) { mesh.visible = false; return; }
    let n = 0;
    const drag = Math.exp(-2.4 * dt);
    for (let i = 0; i < CONFETTI_MAX; i++) {
      if (!c.alive[i]) continue;
      c.age[i] += dt;
      if (c.age[i] >= c.life[i]) { c.alive[i] = 0; c.active--; continue; }
      const o = i * 3;
      let grounded = c.pos[o + 1] <= 0.012;
      if (!grounded) {
        // paper: heavy air drag, gravity, and a terminal flutter speed —
        // once falling it drifts down at well under a metre a second
        c.vel[o] *= drag; c.vel[o + 2] *= drag;
        c.vel[o + 1] = c.vel[o + 1] * drag - 9.8 * dt;
        if (c.vel[o + 1] < -0.75) c.vel[o + 1] += (-0.75 - c.vel[o + 1]) * Math.min(1, 8 * dt);
        c.sway[i] += dt * 5.5;
        const sway = c.vel[o + 1] < 0 ? Math.sin(c.sway[i]) * 0.45 : 0;
        c.pos[o] += (c.vel[o] + sway * c.axis[o + 2]) * dt;
        c.pos[o + 1] += c.vel[o + 1] * dt;
        c.pos[o + 2] += (c.vel[o + 2] - sway * c.axis[o]) * dt;
        c.angle[i] += c.spin[i] * dt;
        if (c.pos[o + 1] <= 0.012) { c.pos[o + 1] = 0.012; grounded = true; }
      }
      const age = c.age[i], rem = c.life[i] - age;
      const sc = Math.min(1, age / 0.08) * Math.min(1, rem / 0.35);
      if (grounded) {
        _q.setFromAxisAngle(_axis.set(1, 0, 0), -Math.PI / 2); // lies flat
      } else {
        _q.setFromAxisAngle(_axis.set(c.axis[o], c.axis[o + 1], c.axis[o + 2]), c.angle[i]);
      }
      _m.compose(_pos.set(c.pos[o], c.pos[o + 1], c.pos[o + 2]), _q, _s.set(sc, sc, sc));
      mesh.setMatrixAt(n, _m);
      // shimmer: the face catches the light as it tumbles
      const shine = grounded ? 0.6 : 0.5 + 0.5 * Math.abs(Math.cos(c.angle[i]));
      _col2.setRGB(c.base[o] * shine, c.base[o + 1] * shine, c.base[o + 2] * shine);
      mesh.setColorAt(n, _col2);
      n++;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
  }

  /* ----------------------------------------------------------- sparks */

  #buildSparks() {
    const N = SPARK_MAX;
    const geo = new THREE.BufferGeometry();
    this._sparkPos = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
    this._sparkCol = new THREE.BufferAttribute(new Float32Array(N * 4), 4);
    this._sparkPos.setUsage(THREE.DynamicDrawUsage);
    this._sparkCol.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this._sparkPos);
    geo.setAttribute('color', this._sparkCol); // itemSize 4 -> per-point alpha
    geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({
      size: 0.11,
      map: starTexture(),
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.visible = false;
    pts.renderOrder = 15;
    pts.name = 'fx:sparks';
    this.world.scene.add(pts);
    this._sparkPts = pts;
    this._spark = {
      cursor: 0, active: 0,
      alive: new Uint8Array(N),
      pos: new Float32Array(N * 3), vel: new Float32Array(N * 3), base: new Float32Array(N * 3),
      age: new Float32Array(N), life: new Float32Array(N),
    };
  }

  #updateSparks(dt) {
    const s = this._spark, pts = this._sparkPts;
    if (s.active === 0) { pts.visible = false; return; }
    const P = this._sparkPos.array, C = this._sparkCol.array;
    const drag = Math.exp(-5 * dt);
    let n = 0;
    for (let i = 0; i < SPARK_MAX; i++) {
      if (!s.alive[i]) continue;
      s.age[i] += dt;
      const k = s.age[i] / s.life[i];
      if (k >= 1) { s.alive[i] = 0; s.active--; continue; }
      const o = i * 3;
      s.vel[o] *= drag; s.vel[o + 1] = s.vel[o + 1] * drag - 3 * dt; s.vel[o + 2] *= drag;
      s.pos[o] += s.vel[o] * dt; s.pos[o + 1] += s.vel[o + 1] * dt; s.pos[o + 2] += s.vel[o + 2] * dt;
      P[n * 3] = s.pos[o]; P[n * 3 + 1] = s.pos[o + 1]; P[n * 3 + 2] = s.pos[o + 2];
      // white-hot core cooling to the burst colour, then out
      const hot = Math.max(0, 1 - k * 3);
      C[n * 4] = s.base[o] + (1 - s.base[o]) * hot;
      C[n * 4 + 1] = s.base[o + 1] + (1 - s.base[o + 1]) * hot;
      C[n * 4 + 2] = s.base[o + 2] + (1 - s.base[o + 2]) * hot;
      C[n * 4 + 3] = (1 - k) * (1 - k);
      n++;
    }
    pts.geometry.setDrawRange(0, n);
    pts.visible = n > 0;
    if (n > 0) {
      this._sparkPos.needsUpdate = true;
      this._sparkCol.needsUpdate = true;
    }
  }

  /* ----------------------------------------------------------- update */

  #update(dt) {
    // skip the head lookup entirely when nothing is in flight
    let any = false;
    for (const p of this._popups) if (p.alive) { any = true; break; }
    if (any || this._popupMesh.visible) this.#updatePopups(dt);
    this.#updateConfetti(dt);
    this.#updateSparks(dt);
  }
}

