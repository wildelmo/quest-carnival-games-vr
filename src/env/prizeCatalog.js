import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { shiny } from '../core/environment.js';
import { CARNIVAL_PALETTE } from '../core/textures.js';

/**
 * Prize catalogue — what the Prize Counter sells, and how each prize is
 * built.
 *
 * Every prize is procedural and VERTEX-COLOURED, so a prize is one or two
 * draw calls no matter how many parts it has, and the whole display wall
 * of them merges into a couple of meshes (see PrizeCounter). Parts are
 * split by material only:
 *   body  — painted plastic / plush / wood    (shared prizeMaterials().body)
 *   metal — gold and chrome, env-mapped       (shared prizeMaterials().metal)
 *   glass — the snow globe's dome             (shared prizeMaterials().glass)
 *   spin  — a part the owned prize animates on its own (pinwheel blades,
 *           slide-whistle plunger); merged into body on the display wall
 *
 * Geometry is authored in PRIZE SPACE: origin at the centre of the
 * prize's collision sphere (radius `r`, Physics only does spheres), the
 * front facing +Z, and the resting bottom at y = -r for prizes that stand
 * up. `restUp` is the prize-space axis that points at the sky when the
 * prize settles on the floor (null = it just rolls, like the super ball);
 * `displayQuat` is how it sits on a shelf with +Z toward the viewer.
 *
 * Prices are pitched against the ticket formula in registry.js: a decent
 * first round (bronze + new best, 12–15 tickets) buys the duck, a silver
 * round ~23, a gold round ~43 — so the trophy is a dozen gold rounds of
 * real play away, and the whole wall about 35.
 */

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * One coloured part: transform a template geometry, strip it to
 * position/normal/color (non-indexed) so every part merges with every
 * other. `r` is an XYZ Euler, `s` a scale (number or [x,y,z]).
 */
function part(geo, color, { p = [0, 0, 0], r = [0, 0, 0], s = 1 } = {}) {
  let g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  const sc = Array.isArray(s) ? s : [s, s, s];
  _m.compose(_p.set(p[0], p[1], p[2]), _q.setFromEuler(_e.set(r[0], r[1], r[2])), _s.set(sc[0], sc[1], sc[2]));
  g.applyMatrix4(_m);
  paint(g, color);
  return g;
}

/** fill (or overwrite) a geometry's color attribute with one colour */
function paint(g, color) {
  _c.set(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** both windings of a flat triangle list, so thin paper reads from either side */
function doubleSided(positions, colorFront, colorBack) {
  const a = new THREE.BufferGeometry();
  a.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  a.computeVertexNormals();
  const flipped = [];
  for (let i = 0; i < positions.length; i += 9) {
    flipped.push(positions[i], positions[i + 1], positions[i + 2],
      positions[i + 6], positions[i + 7], positions[i + 8],
      positions[i + 3], positions[i + 4], positions[i + 5]);
  }
  const b = new THREE.BufferGeometry();
  b.setAttribute('position', new THREE.Float32BufferAttribute(flipped, 3));
  b.computeVertexNormals();
  return [paint(a, colorFront), paint(b, colorBack)];
}

const S = (r, w = 12, h = 9) => new THREE.SphereGeometry(r, w, h);
const CYL = (rt, rb, h, seg = 10) => new THREE.CylinderGeometry(rt, rb, h, seg);
const CONE = (r, h, seg = 10) => new THREE.ConeGeometry(r, h, seg);

/* ================================================================ builders */

function buildDuck() {
  const Y = 0xffd23f, Y2 = 0xf0b81c, O = 0xff8a1a, K = 0x1a1410;
  return {
    body: [
      part(S(0.06, 12, 8), Y, { p: [0, -0.012, 0], s: [1, 0.85, 1.25] }),
      part(CONE(0.026, 0.05, 8), Y, { p: [0, 0.012, -0.07], r: [-0.9, 0, 0] }),
      part(S(0.038, 12, 10), Y, { p: [0, 0.046, 0.034] }),
      part(CONE(0.017, 0.034, 8), O, { p: [0, 0.04, 0.077], r: [Math.PI / 2, 0, 0], s: [1.25, 1, 0.55] }),
      part(S(0.007, 6, 5), K, { p: [0.02, 0.058, 0.062] }),
      part(S(0.007, 6, 5), K, { p: [-0.02, 0.058, 0.062] }),
      part(S(0.03, 8, 6), Y2, { p: [0.054, -0.004, -0.006], s: [0.4, 0.6, 1.2] }),
      part(S(0.03, 8, 6), Y2, { p: [-0.054, -0.004, -0.006], s: [0.4, 0.6, 1.2] }),
    ],
  };
}

function buildBall() {
  // glittery swirl super ball: rainbow bands twisting round the sphere
  const g = new THREE.IcosahedronGeometry(0.035, 2);   // already non-indexed
  g.deleteAttribute('uv');
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const band = (Math.atan2(z, x) / (Math.PI * 2)) * 3 + y * 30;
    _c.setHSL(((band % 1) + 1) % 1, 0.95, 0.55);
    col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return { body: [g] };
}

function buildMaraca() {
  const R = 0xe02249, Yl = 0xffd23f, G = 0x2bb673, W = 0xd9a066;
  return {
    body: [
      part(S(0.05, 12, 8), R, { p: [0, 0.03, 0], s: [1, 1.15, 1] }),
      part(new THREE.TorusGeometry(0.047, 0.006, 6, 18), Yl, { p: [0, 0.045, 0], r: [Math.PI / 2, 0, 0] }),
      part(new THREE.TorusGeometry(0.046, 0.006, 6, 18), G, { p: [0, 0.012, 0], r: [Math.PI / 2, 0, 0] }),
      part(S(0.012, 8, 6), Yl, { p: [0, 0.088, 0] }),
      part(CYL(0.011, 0.013, 0.11, 8), W, { p: [0, -0.06, 0] }),
      part(S(0.016, 8, 6), W, { p: [0, -0.115, 0] }),
    ],
  };
}

function buildPinwheel() {
  const blades = [];
  const R = 0.085, hub = [0, 0.12, 0.012];
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    const tip = [Math.cos(a) * R, Math.sin(a) * R, 0.02];
    const mid = [Math.cos(a + 0.8) * R * 0.55, Math.sin(a + 0.8) * R * 0.55, -0.004];
    const tri = [0, 0, 0, ...tip, ...mid];
    const front = CARNIVAL_PALETTE[(k * 2) % CARNIVAL_PALETTE.length];
    const back = CARNIVAL_PALETTE[(k * 2 + 1) % CARNIVAL_PALETTE.length];
    for (const g of doubleSided(tri, front, back)) blades.push(g);
  }
  blades.push(part(S(0.012, 8, 6), 0xffd23f, { p: [0, 0, 0.02] }));
  // blades are built around the axle; the owned prize spins them about
  // prize-space Z through `hub`
  for (const g of blades) g.translate(hub[0], hub[1], hub[2]);
  return {
    body: [
      part(CYL(0.006, 0.006, 0.3, 6), 0x3aa0ff, { p: [0, -0.03, 0] }),
      part(CYL(0.008, 0.008, 0.02, 6), 0xf6ead7, { p: [0, 0.12, 0.004], r: [Math.PI / 2, 0, 0] }),
    ],
    spin: blades,
    spinPivot: new THREE.Vector3(...hub),
    spinAxis: new THREE.Vector3(0, 0, 1),
  };
}

function buildGlobe() {
  const WD = 0x5a3418, SN = 0xf4f8ff, RD = 0xd0203c, CR = 0xf6ead7;
  // the little big-top inside: alternating wedges painted as two cones
  return {
    body: [
      part(CYL(0.058, 0.07, 0.04, 16), WD, { p: [0, -0.055, 0] }),
      part(CYL(0.05, 0.05, 0.006, 16), SN, { p: [0, -0.03, 0] }),
      part(CYL(0.024, 0.024, 0.022, 10), CR, { p: [0, -0.016, 0] }),
      part(CONE(0.029, 0.03, 10), RD, { p: [0, 0.01, 0] }),
      part(CONE(0.0295, 0.012, 10), CR, { p: [0, 0.0005, 0] }),
      part(CYL(0.0015, 0.0015, 0.022, 4), 0x333333, { p: [0, 0.033, 0] }),
      part(new THREE.PlaneGeometry(0.012, 0.007), 0xffd23f, { p: [0.006, 0.04, 0] }),
      part(S(0.006, 6, 4), SN, { p: [0.03, -0.024, 0.01] }),
      part(S(0.005, 6, 4), SN, { p: [-0.028, -0.025, -0.012] }),
    ],
    metal: [part(new THREE.TorusGeometry(0.063, 0.005, 6, 24), 0xffd04a, { p: [0, -0.036, 0], r: [Math.PI / 2, 0, 0] })],
    glass: [part(S(0.056, 16, 10), 0xdff2ff, { p: [0, 0.02, 0] })],
    snowCenter: new THREE.Vector3(0, 0.02, 0),
  };
}

function starShape(outer, inner) {
  const s = new THREE.Shape();
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI / 2 + (i / 10) * Math.PI * 2;
    const rr = i % 2 ? inner : outer;
    const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  return s;
}

function buildWand() {
  const star = new THREE.ExtrudeGeometry(starShape(0.055, 0.024), {
    depth: 0.014, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1,
  });
  star.translate(0, 0, -0.007);
  const handle = [];
  // candy-striped handle: alternating short cylinders
  for (let i = 0; i < 7; i++) {
    handle.push(part(CYL(0.0085, 0.0085, 0.04, 8), i % 2 ? 0xffffff : 0xb14fc9,
      { p: [0, -0.15 + i * 0.04, 0] }));
  }
  const ribbons = [];
  const rc = [0x2ee6d0, 0xff5d73, 0xffd23f];
  for (let i = 0; i < 3; i++) {
    ribbons.push(part(new THREE.BoxGeometry(0.008, 0.11, 0.002), rc[i],
      { p: [-0.014 + i * 0.014, 0.075, 0.004], r: [0, 0, (i - 1) * 0.18] }));
  }
  return {
    body: [...handle, ...ribbons],
    // the star is its own owned-prize material (it glows when waved)
    star: [part(star, 0xffd04a, { p: [0, 0.15, 0] })],
    metal: [
      part(S(0.008, 8, 6), 0xffd04a, { p: [-0.024, 0.02, 0.004] }),
      part(S(0.008, 8, 6), 0xffd04a, { p: [0.022, 0.025, 0.004] }),
    ],
    starPoint: new THREE.Vector3(0, 0.15, 0),
  };
}

function buildWhistle() {
  const CH = 0xd8dde6, RD = 0xe02249;
  return {
    metal: [
      part(CYL(0.016, 0.016, 0.24, 14), CH, { p: [0, 0.02, 0] }),
      part(new THREE.TorusGeometry(0.0165, 0.003, 6, 14), 0xffd04a, { p: [0, -0.098, 0], r: [Math.PI / 2, 0, 0] }),
    ],
    body: [
      part(CYL(0.012, 0.018, 0.05, 12), RD, { p: [0, 0.165, 0] }),
      part(new THREE.BoxGeometry(0.014, 0.012, 0.006), 0x1a1410, { p: [0, 0.13, 0.016] }),
    ],
    // plunger rod + ring: slides along -Y while it plays
    spin: [
      part(CYL(0.004, 0.004, 0.12, 6), CH, { p: [0, -0.14, 0] }),
      part(new THREE.TorusGeometry(0.018, 0.005, 6, 14), RD, { p: [0, -0.21, 0], r: [0, Math.PI / 2, 0] }),
    ],
  };
}

function buildTeddy() {
  const B = 0xa86a3d, T = 0xe8c39a, K = 0x241510, R = 0xe02249;
  return {
    body: [
      part(S(0.13, 12, 9), B, { p: [0, -0.05, 0], s: [1, 1.1, 0.9] }),
      part(S(0.07, 12, 8), T, { p: [0, -0.06, 0.085], s: [1, 1.1, 0.5] }),
      part(S(0.095, 12, 9), B, { p: [0, 0.125, 0.01] }),
      part(S(0.036, 10, 8), B, { p: [0.07, 0.2, 0] }),
      part(S(0.036, 10, 8), B, { p: [-0.07, 0.2, 0] }),
      part(S(0.02, 8, 6), T, { p: [0.07, 0.2, 0.022], s: [1, 1, 0.5] }),
      part(S(0.02, 8, 6), T, { p: [-0.07, 0.2, 0.022], s: [1, 1, 0.5] }),
      part(S(0.042, 12, 8), T, { p: [0, 0.103, 0.082], s: [1, 0.8, 0.9] }),
      part(S(0.015, 8, 6), K, { p: [0, 0.12, 0.118], s: [1.3, 1, 1] }),
      part(S(0.012, 8, 6), K, { p: [0.036, 0.152, 0.084] }),
      part(S(0.012, 8, 6), K, { p: [-0.036, 0.152, 0.084] }),
      part(S(0.05, 10, 8), B, { p: [0.125, -0.025, 0.04], r: [0, 0, 0.5], s: [0.8, 1.4, 0.8] }),
      part(S(0.05, 10, 8), B, { p: [-0.125, -0.025, 0.04], r: [0, 0, -0.5], s: [0.8, 1.4, 0.8] }),
      part(S(0.06, 10, 8), B, { p: [0.07, -0.145, 0.07], s: [0.9, 0.8, 1.3] }),
      part(S(0.06, 10, 8), B, { p: [-0.07, -0.145, 0.07], s: [0.9, 0.8, 1.3] }),
      part(S(0.032, 8, 6), T, { p: [0.07, -0.145, 0.142], s: [1, 1, 0.35] }),
      part(S(0.032, 8, 6), T, { p: [-0.07, -0.145, 0.142], s: [1, 1, 0.35] }),
      part(CONE(0.022, 0.04, 6), R, { p: [0.022, 0.045, 0.09], r: [0, 0, -Math.PI / 2] }),
      part(CONE(0.022, 0.04, 6), R, { p: [-0.022, 0.045, 0.09], r: [0, 0, Math.PI / 2] }),
      part(S(0.012, 6, 5), R, { p: [0, 0.045, 0.094] }),
    ],
  };
}

function buildTrophy() {
  const G = 0xffcf3f, WD = 0x3b2414;
  const prof = [];
  for (let i = 0; i <= 10; i++) {
    const k = i / 10;
    prof.push(new THREE.Vector2(0.016 + 0.05 * Math.sin(k * Math.PI / 2) ** 0.8 + 0.006 * k, 0.012 + 0.1 * k));
  }
  const handle = new THREE.TorusGeometry(0.03, 0.0065, 6, 14, Math.PI * 1.1);
  return {
    body: [
      part(new THREE.BoxGeometry(0.13, 0.04, 0.13), WD, { p: [0, -0.09, 0] }),
      part(new THREE.BoxGeometry(0.06, 0.018, 0.002), 0x1a1410, { p: [0, -0.09, 0.0655] }),
    ],
    metal: [
      part(new THREE.BoxGeometry(0.095, 0.022, 0.095), G, { p: [0, -0.059, 0] }),
      part(CYL(0.012, 0.022, 0.05, 10), G, { p: [0, -0.024, 0] }),
      part(S(0.019, 10, 8), G, { p: [0, 0.004, 0] }),
      part(new THREE.LatheGeometry(prof, 18), G),
      part(CYL(0.071, 0.071, 0.006, 18), 0xe8b52a, { p: [0, 0.11, 0] }),
      part(handle, G, { p: [0.064, 0.07, 0], r: [0, 0, -Math.PI * 0.55] }),
      part(handle, G, { p: [-0.064, 0.07, 0], r: [0, Math.PI, -Math.PI * 0.55] }),
      part(new THREE.ExtrudeGeometry(starShape(0.03, 0.013), { depth: 0.008, bevelEnabled: false }), G,
        { p: [0, 0.145, -0.004] }),
      part(new THREE.BoxGeometry(0.05, 0.01, 0.003), G, { p: [0, -0.09, 0.067] }),
    ],
  };
}

/* ================================================================ catalogue */

const UP = [0, 1, 0];
const qEuler = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));

/**
 * The prize list, cheapest first. `slot` is [column, row] on the display
 * wall (row 0 at the bottom: the wall reads "aim higher"); `bench` is the
 * collection-bench slot ('front'/'back' tier, index). `behaviour` keys the
 * owned-prize logic in PrizeCollection.
 */
export const PRIZES = [
  { id: 'duck', name: 'RUBBER DUCK', price: 12, r: 0.065, build: buildDuck,
    slot: [0, 0], bench: ['front', 1], behaviour: 'squeak',
    restUp: UP, displayQuat: qEuler(0, 0.35, 0),
    physics: { restitution: 0.5, friction: 0.4, rollFriction: 1.6 } },
  { id: 'ball', name: 'SUPER BALL', price: 25, r: 0.035, build: buildBall,
    slot: [1, 0], bench: ['front', 2], behaviour: 'bounce',
    restUp: null, displayQuat: qEuler(0, 0, 0),
    physics: { restitution: 0.93, friction: 0.08, rollFriction: 0.12, linearDamping: 0.01 } },
  { id: 'maraca', name: 'MARACA', price: 45, r: 0.06, build: buildMaraca,
    slot: [2, 0], bench: ['front', 3], behaviour: 'rattle',
    restUp: [0, 0, 1], displayQuat: qEuler(0, 0, -1.15),
    physics: { restitution: 0.35, friction: 0.5, rollFriction: 2.2 } },
  { id: 'pinwheel', name: 'PINWHEEL', price: 70, r: 0.05, build: buildPinwheel,
    slot: [0, 1], bench: ['front', 4], behaviour: 'pinwheel',
    restUp: [1, 0, 0], displayQuat: qEuler(-0.15, 0, 0.62),
    physics: { restitution: 0.3, friction: 0.6, rollFriction: 2.5 } },
  { id: 'globe', name: 'SNOW GLOBE', price: 110, r: 0.075, build: buildGlobe,
    slot: [1, 1], bench: ['back', 1], behaviour: 'globe',
    restUp: UP, displayQuat: qEuler(0, 0, 0),
    physics: { restitution: 0.3, friction: 0.5, rollFriction: 2.5 } },
  { id: 'wand', name: 'STAR WAND', price: 160, r: 0.05, build: buildWand,
    slot: [2, 1], bench: ['back', 3], behaviour: 'wand',
    restUp: [0, 0, 1], displayQuat: qEuler(0, 0, -1.05),
    physics: { restitution: 0.3, friction: 0.6, rollFriction: 2.5 } },
  { id: 'whistle', name: 'SLIDE WHISTLE', price: 240, r: 0.045, build: buildWhistle,
    slot: [0, 2], bench: ['back', 0], behaviour: 'whistle',
    restUp: [0, 0, 1], displayQuat: qEuler(0, 0, -1.25),
    physics: { restitution: 0.4, friction: 0.5, rollFriction: 2.0 } },
  { id: 'trophy', name: 'GOLD TROPHY', price: 500, r: 0.11, build: buildTrophy,
    slot: [1, 2], bench: ['back', 2], behaviour: 'trophy',
    restUp: UP, displayQuat: qEuler(0, 0, 0),
    physics: { restitution: 0.25, friction: 0.5, rollFriction: 3 } },
  { id: 'teddy', name: 'GIANT TEDDY', price: 360, r: 0.19, build: buildTeddy,
    slot: [2, 2], bench: ['front', 0], behaviour: 'teddy',
    restUp: UP, displayQuat: qEuler(0, -0.3, 0),
    physics: { restitution: 0.12, friction: 0.7, rollFriction: 3.5 } },
];

export const PRIZE_BY_ID = new Map(PRIZES.map(p => [p.id, p]));
export const CHEAPEST_PRICE = Math.min(...PRIZES.map(p => p.price));

/* ================================================================ materials */

let _mats = null;

/** Shared materials for every prize (built after initEnvironment so the
 *  metal picks up the env map). */
export function prizeMaterials() {
  if (_mats) return _mats;
  _mats = {
    body: shiny({ vertexColors: true, roughness: 0.55, envIntensity: 0.45 }),
    metal: shiny({ vertexColors: true, metalness: 1, roughness: 0.22, envIntensity: 1.35 }),
    glass: new THREE.MeshStandardMaterial({
      vertexColors: true, transparent: true, opacity: 0.28, roughness: 0.05,
      metalness: 0, depthWrite: false,
    }),
  };
  const env = _mats.metal.envMap;
  if (env) { _mats.glass.envMap = env; _mats.glass.envMapIntensity = 1.6; }
  return _mats;
}

/* ================================================================ geometry */

const _geoCache = new Map();

/**
 * Merged geometry for one prize, by material bucket:
 *   { body, metal, glass, star, spin }  (each BufferGeometry or null) plus
 *   the builder's extra anchors (spinPivot, snowCenter, starPoint…).
 * `forDisplay` folds the animated parts (spin, star) into body/metal so a
 * shelf copy costs nothing extra.
 */
export function prizeGeometry(def, forDisplay = false) {
  const key = def.id + (forDisplay ? ':d' : '');
  if (_geoCache.has(key)) return _geoCache.get(key);
  const b = def.build();
  const body = [...(b.body ?? [])];
  const metal = [...(b.metal ?? [])];
  if (forDisplay) {
    body.push(...(b.spin ?? []));
    metal.push(...(b.star ?? []));
  }
  const out = {
    body: body.length ? mergeGeometries(body) : null,
    metal: metal.length ? mergeGeometries(metal) : null,
    glass: b.glass ? mergeGeometries(b.glass) : null,
    star: !forDisplay && b.star ? mergeGeometries(b.star) : null,
    spin: !forDisplay && b.spin ? mergeGeometries(b.spin) : null,
    spinPivot: b.spinPivot ?? null,
    spinAxis: b.spinAxis ?? null,
    snowCenter: b.snowCenter ?? null,
    starPoint: b.starPoint ?? null,
  };
  _geoCache.set(key, out);
  return out;
}

/**
 * Append a prize's display parts to merge buckets, transformed by `matrix`
 * (prize space → wherever). Used to bake the whole display wall into a
 * couple of meshes.
 */
export function appendPrizeParts(def, matrix, buckets) {
  const g = prizeGeometry(def, true);
  for (const k of ['body', 'metal', 'glass']) {
    if (g[k]) buckets[k].push(g[k].clone().applyMatrix4(matrix));
  }
}
