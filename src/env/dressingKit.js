import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * dressingKit — small geometry toolkit for building lots of static props
 * that all collapse into a handful of merged meshes.
 *
 * Every part is pushed into a `MergeBin` with a placement matrix, an atlas
 * rect (or the atlas's plain-white `solid` texel for colour-only parts) and
 * a vertex colour. At the end each bin becomes ONE BufferGeometry, so a
 * whole popcorn cart, a dozen banners and the pole dressing cost a single
 * draw call per material instead of one per primitive.
 *
 * Bins carry a `sway` attribute (vec4: world-space push direction xz,
 * weight, phase) so cloth parts can ripple in the vertex shader with zero
 * per-frame CPU work — see `swayLambert()`.
 */

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class MergeBin {
  /** @param {{u0,v0,u1,v1}|null} defaultRect UV rect for parts added without one */
  constructor(defaultRect = null) {
    this.parts = [];
    this.defaultRect = defaultRect;
  }

  /**
   * @param {THREE.BufferGeometry} geo   consumed (mutated) by the bin
   * @param {object} o
   * @param {THREE.Matrix4} [o.matrix]   placement
   * @param {{u0,v0,u1,v1}} [o.rect]     atlas rect the geometry's 0..1 UVs map into
   * @param {number|string} [o.color]    vertex colour (multiplies the atlas)
   * @param {(pos: THREE.Vector3) => number[]} [o.sway] per-vertex [dx, dz, w, phase]
   *        evaluated AFTER placement, in world space
   */
  add(geo, { matrix, rect = this.defaultRect, color = 0xffffff, sway } = {}) {
    if (!geo.index) geo = indexify(geo);
    if (matrix) geo.applyMatrix4(matrix);
    const n = geo.attributes.position.count;
    if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const uv = geo.attributes.uv;
    if (rect) {
      for (let i = 0; i < n; i++) {
        uv.setXY(i,
          rect.u0 + uv.getX(i) * (rect.u1 - rect.u0),
          rect.v0 + uv.getY(i) * (rect.v1 - rect.v0));
      }
    }
    _c.set(color);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const sw = new Float32Array(n * 4);
    if (sway) {
      const p = new THREE.Vector3();
      const pos = geo.attributes.position;
      for (let i = 0; i < n; i++) {
        const s = sway(p.fromBufferAttribute(pos, i));
        sw.set(s, i * 4);
      }
    }
    geo.setAttribute('sway', new THREE.BufferAttribute(sw, 4));
    // strip anything else (e.g. uv1 from some primitives) so merges agree
    for (const k of Object.keys(geo.attributes)) {
      if (!['position', 'normal', 'uv', 'color', 'sway'].includes(k)) geo.deleteAttribute(k);
    }
    geo.clearGroups();
    this.parts.push(geo);
    return this;
  }

  /** Merge everything added so far into one geometry (null when empty). */
  build() {
    if (!this.parts.length) return null;
    const g = mergeGeometries(this.parts);
    this.parts.forEach((p) => p.dispose());
    this.parts = [];
    g.computeBoundingSphere();
    return g;
  }
}

function indexify(geo) {
  const n = geo.attributes.position.count;
  const idx = new Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  geo.setIndex(idx);
  return geo;
}

/** Placement matrix from position, Y rotation and optional extra rotations / scale. */
export function place(x, y, z, ry = 0, { rx = 0, rz = 0, s = 1, sx = s, sy = s, sz = s } = {}) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
}

/** Compose a local-space part matrix into a parent frame. */
export function within(parent, local) {
  return new THREE.Matrix4().multiplyMatrices(parent, local);
}

/**
 * A surface of revolution between two rings (r0 at y0 → r1 at y1) whose
 * texture REPEATS `repeats` times around — each repeat gets its own UV
 * span so the pattern tiles even though an atlas region can't wrap.
 * Covers drums (r0 = r1), flat rings (y0 = y1) and cone roofs. `outward`
 * faces show away from the axis (drums) / upward when r0 > r1 (roofs and
 * floor rings — give the OUTER radius as r0 for an upward-facing ring).
 */
export function bandGeometry({ r0, r1, y0, y1, repeats = 8, segsPer = 3, outward = true, a0 = 0, a1 = Math.PI * 2 }) {
  const pos = [], nrm = [], uv = [], idx = [];
  const dr = r1 - r0, dy = y1 - y0;
  // side normal of the profile line (rotated 90° in the r–y plane)
  let nr = dy, ny = -dr;
  const len = Math.hypot(nr, ny) || 1;
  nr /= len; ny /= len;
  if (!outward) { nr = -nr; ny = -ny; }
  for (let r = 0; r < repeats; r++) {
    const base = pos.length / 3;
    for (let s = 0; s <= segsPer; s++) {
      const t = (r + s / segsPer) / repeats;
      const a = a0 + (a1 - a0) * t;
      const ca = Math.cos(a), sa = Math.sin(a);
      pos.push(ca * r0, y0, sa * r0, ca * r1, y1, sa * r1);
      nrm.push(ca * nr, ny, sa * nr, ca * nr, ny, sa * nr);
      const u = s / segsPer;
      uv.push(u, 0, u, 1);
    }
    for (let s = 0; s < segsPer; s++) {
      const k = base + s * 2;
      if (outward) idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      else idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * A cylinder between two arbitrary points (rods, cords with thickness,
 * cart handles). Returns geometry already in place.
 */
export function rodBetween(a, b, radius, radial = 6) {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(radius, radius, len, radial, 1, true);
  const dir = new THREE.Vector3().subVectors(b, a).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyMatrix4(_m.compose(a.clone().lerp(b, 0.5), q, new THREE.Vector3(1, 1, 1)));
  return g;
}

/**
 * Lambert material that ripples any vertex with a non-zero `sway` weight:
 * displacement = dir · weight · (slow sine + faster flutter). One uniform
 * write per frame drives every banner in the tent.
 */
export function swayLambert(params) {
  const mat = new THREE.MeshLambertMaterial(params);
  const uTime = { value: 0 };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwayTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 sway;\nuniform float uSwayTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float swayK = sin(uSwayTime * 0.55 + sway.w) * 0.75
                    + sin(uSwayTime * 1.7 + sway.w * 2.3) * 0.25;
        transformed.xz += sway.xy * (sway.z * swayK);`);
  };
  mat.customProgramCacheKey = () => 'swayLambert';
  mat.userData.swayTime = uTime;
  return mat;
}
