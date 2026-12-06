import * as THREE from 'three';
import { shiny } from '../core/environment.js';
import { CARNIVAL_PALETTE } from '../core/textures.js';
import { bandGeometry, rodBetween, place, within } from './dressingKit.js';

/**
 * TentDressing — the set dressing that turns the tent from a room with
 * booths in it into a big-top: painted sideshow banners and posters on the
 * bare wall panels, a circus podium + horn-speaker crown + bulb hoop that
 * make the centre pole a centrepiece, warm pendant lamps over the gaps
 * between booths, a popcorn wagon, a cotton-candy stand, balloon bunches,
 * and a stack of prize crates and barrels.
 *
 * Nothing here owns a draw call of its own. Static parts go into the
 * tent's shared MergeBins (lit / unlit / brass / glass), bulbs join the
 * string-light instancing, glows join one glow cloud and the floor light
 * pools are baked into the tent's floor light map. Only the balloons (an
 * instanced mesh + their strings) and the lamp light cones are separate,
 * because they move or blend differently.
 *
 * LAYOUT RULES (see Tent.js for the angle convention, a point at pad-angle
 * a sits at (sin a · d, −cos a · d)):
 *  - nothing in front of a booth counter or throw mat, in the walkway ring
 *    inside PAD_RADIUS, or across the doorway / window sightlines;
 *  - props live deep in the alcoves between booths and against the wall;
 *  - the wall + floor between the doorway and the MILK BOTTLES pad
 *    (pad-angles ~160°–205°) is left EMPTY for the prize kiosk.
 */

const DEG = Math.PI / 180;
const WALL_R = 8.4;

/** world point at pad-angle a (radians), distance d, height y */
export function radial(a, d, y = 0) {
  return new THREE.Vector3(Math.sin(a) * d, y, -Math.cos(a) * d);
}
/** placement frame on the floor at (a, d) whose local +Z faces the tent centre */
function frameAt(a, d, y = 0, extraYaw = 0) {
  const p = radial(a, d, y);
  return place(p.x, p.y, p.z, -a + extraYaw);
}

// ---- where things go (pad-angles in degrees) ----------------------------
export const DRESSING_LAYOUT = {
  banners: [
    { a: 307.5, art: 'bannerStrong' },       // alcove between gallery and ball toss
    { a: 317.5, art: 'bannerZora' },
    { a: 245.5, art: 'bannerFire' },         // alcove between milk pad and gallery
    { a: 255.5, art: 'bannerCannon' },
  ],
  posters: [
    { a: 137.0, y: 2.6, art: 'posterElephant' },   // above the popcorn wagon
    { a: 143.2, y: 2.6, art: 'posterLemon' },
    { a: 17.6, y: 1.75, art: 'posterTrapeze' },    // narrow panels between booths
    { a: 68.6, y: 1.75, art: 'posterElephant' },
  ],
  popcorn: { a: 140.0, d: 7.25 },
  candy: { a: 324.0, d: 6.45, yaw: 0 },
  crates: { a: 246.5, d: 7.45 },
  lamps: [30, 77.1, 128.6, 231.4, 330].map((a) => ({ a, d: 3.8, y: 3.35 })),
};

export class TentDressing {
  /**
   * @param {object} bins  { lit, unlit, brass, glass } MergeBins from the Tent
   * @param {object} atlas tentDressingAtlas()
   */
  constructor(bins, atlas) {
    this.bins = bins;
    this.atlas = atlas;
    /** small chase/steady bulbs for the tent's instanced string lights:
     *  { p, color, chase: number|null } */
    this.bulbs = [];
    /** big soft glows: { p, color, size } */
    this.glows = [];
    /** extra static cord segments (pairs of points) */
    this.cords = [];
    /** locomotion no-go rectangles: [cx, cz, hx, hz, yaw] */
    this.blockers = [];
    /** floor light-map blobs, in world metres (see floorLightMapTexture) */
    this.floorBlobs = [];
    /** balloon tie points + palette, consumed by #buildBalloons */
    this._bunches = [];
    this.group = new THREE.Group();
    this.group.name = 'tentDressing';

    this.#buildBanners();
    this.#buildPosters();
    this.#buildPolePiece();
    this.#buildLamps();
    this.#buildPopcornWagon();
    this.#buildCandyStand();
    this.#buildCrates();
    this.#buildBalloons();
  }

  /* ------------------------------------------------------- wall art ---- */

  #buildBanners() {
    const { lit, brass } = this.bins;
    const BW = 1.1, BH = 1.72, TOP = 2.78;
    for (const [i, b] of DRESSING_LAYOUT.banners.entries()) {
      const a = b.a * DEG;
      const f = frameAt(a, WALL_R - 0.07);
      const inward = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      const phase = i * 1.9;
      // canvas: subdivided so it can billow and ripple; the hem bows out a
      // little from the wall so it reads as hanging cloth, not a decal
      const g = new THREE.PlaneGeometry(BW, BH, 4, 8);
      const p = g.attributes.position;
      for (let k = 0; k < p.count; k++) {
        const v = (BH / 2 - p.getY(k)) / BH;           // 0 at the rod, 1 at the hem
        p.setZ(k, v * v * 0.07 + Math.sin((p.getX(k) / BW) * Math.PI * 3) * 0.006 * v);
      }
      g.translate(0, TOP - BH / 2, 0);
      lit.add(g, {
        matrix: f, rect: this.atlas.rect(b.art),
        sway: (w) => {
          const v = THREE.MathUtils.clamp((TOP - w.y) / BH, 0, 1);
          return [inward.x, inward.z, v * v * 0.05, phase + w.y * 0.6];
        },
      });
      // wooden hanging rod with brass end knobs, and a cord V to a wall hook
      lit.add(new THREE.CylinderGeometry(0.022, 0.022, BW + 0.16, 8), {
        matrix: within(f, place(0, TOP + 0.02, 0.02, 0, { rz: Math.PI / 2 })),
        rect: this.atlas.solid, color: 0x4a2c16,
      });
      for (const s of [-1, 1]) {
        brass.add(new THREE.SphereGeometry(0.034, 8, 5), {
          matrix: within(f, place(s * (BW / 2 + 0.1), TOP + 0.02, 0.02)),
        });
        const lo = new THREE.Vector3(s * (BW / 2 - 0.05), TOP + 0.03, 0.02).applyMatrix4(f);
        const hi = new THREE.Vector3(0, TOP + 0.34, -0.03).applyMatrix4(f);
        this.cords.push(lo, hi);
      }
      brass.add(new THREE.SphereGeometry(0.02, 5, 3), { matrix: within(f, place(0, TOP + 0.34, -0.02)) });
    }
  }

  #buildPosters() {
    const { lit } = this.bins;
    const PW = 0.56, PH = 0.84;
    for (const pst of DRESSING_LAYOUT.posters) {
      const a = pst.a * DEG;
      const f = frameAt(a, WALL_R - 0.03);
      // pasted flat to the canvas, with a dark backing board edge
      lit.add(new THREE.PlaneGeometry(PW, PH), {
        matrix: within(f, place(0, pst.y, 0.012, 0, { rz: (Math.random() - 0.5) * 0.05 })),
        rect: this.atlas.rect(pst.art),
      });
      lit.add(new THREE.BoxGeometry(PW + 0.05, PH + 0.05, 0.015), {
        matrix: within(f, place(0, pst.y, 0.002)),
        rect: this.atlas.solid, color: 0x2a1810,
      });
    }
  }

  /* --------------------------------------------------- centre pole ---- */

  #buildPolePiece() {
    const { lit, unlit, brass } = this.bins;
    const A = this.atlas;
    // circus podium the pole stands in: star-banded drum, wooden top,
    // brass piping, and a ring of chase bulbs round its rim
    const R = 0.46, Hh = 0.34;
    lit.add(bandGeometry({ r0: R, r1: R, y0: 0, y1: Hh, repeats: 4, segsPer: 6 }), { rect: A.rect('podium') });
    lit.add(new THREE.CylinderGeometry(R - 0.01, R - 0.01, 0.03, 28), {
      matrix: place(0, Hh + 0.005, 0), rect: A.rect('wood'),
    });
    for (const y of [0.02, Hh]) {
      brass.add(new THREE.TorusGeometry(R + 0.006, 0.018, 5, 32), { matrix: place(0, y, 0, 0, { rx: Math.PI / 2 }) });
    }
    brass.add(new THREE.CylinderGeometry(0.1, 0.13, 0.08, 16), { matrix: place(0, Hh + 0.05, 0) });
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.bulbs.push({ p: new THREE.Vector3(Math.cos(a) * (R - 0.05), Hh + 0.04, Math.sin(a) * (R - 0.05)),
        color: i % 2 ? 0xffd23f : 0xfff1d6, chase: i });
    }
    this.blockers.push([0, 0, 0.56, 0.56, 0]);

    // painted ring on the boards round the podium — the "circus ring"
    lit.add(bandGeometry({ r0: 1.9, r1: 1.68, y0: 0.004, y1: 0.004, repeats: 14, segsPer: 3 }), {
      rect: A.rect('floorRing'), color: 0xc4aca2,
    });

    // speaker crown: a brass collar with three gramophone horns facing out
    // and down over the crowd (the music source hangs here)
    const CY = 2.95;
    brass.add(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 16), { matrix: place(0, CY, 0) });
    brass.add(new THREE.TorusGeometry(0.115, 0.02, 5, 16), { matrix: place(0, CY + 0.08, 0, 0, { rx: Math.PI / 2 }) });
    brass.add(new THREE.TorusGeometry(0.115, 0.02, 5, 16), { matrix: place(0, CY - 0.08, 0, 0, { rx: Math.PI / 2 }) });
    const outer = [], inner = [];
    const N = 8, L = 0.36;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const r = 0.02 + 0.125 * Math.pow(t, 2.6);   // exponential flare
      outer.push(new THREE.Vector2(r, t * L));
      inner.unshift(new THREE.Vector2(Math.max(0.005, r - 0.008), t * L));
    }
    for (let k = 0; k < 3; k++) {
      const yaw = (k / 3) * Math.PI * 2 + 2.19;   // spawn sits between two horns
      const dir = new THREE.Vector3(Math.cos(yaw), -0.42, Math.sin(yaw)).normalize();
      const start = new THREE.Vector3(Math.cos(yaw) * 0.17, CY + 0.02, Math.sin(yaw) * 0.17);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const m = new THREE.Matrix4().compose(start, q, new THREE.Vector3(1, 1, 1));
      brass.add(new THREE.LatheGeometry(outer, 14), { matrix: m });
      brass.add(new THREE.LatheGeometry(inner, 14), { matrix: m, color: 0x6a5226 });
      // the driver housing behind each horn + a bracket back to the collar
      lit.add(new THREE.CylinderGeometry(0.042, 0.035, 0.09, 12), {
        matrix: new THREE.Matrix4().compose(
          start.clone().addScaledVector(dir, -0.04), q, new THREE.Vector3(1, 1, 1)),
        rect: A.solid, color: 0x7a1f33,
      });
      brass.add(rodBetween(new THREE.Vector3(Math.cos(yaw) * 0.1, CY, Math.sin(yaw) * 0.1),
        start.clone().addScaledVector(dir, -0.08), 0.014));
    }
    /** where the music PositionalAudio attaches */
    this.musicAnchor = new THREE.Object3D();
    this.musicAnchor.position.set(0, CY, 0);
    this.group.add(this.musicAnchor);

    // bulb hoop: a brass ring hung off the pole above the horns, ringed
    // with chasing bulbs — reads as the bandstand's chandelier
    const HY = 3.8, HR = 0.72;
    brass.add(new THREE.TorusGeometry(HR, 0.02, 5, 32), { matrix: place(0, HY, 0, 0, { rx: Math.PI / 2 }) });
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      brass.add(rodBetween(new THREE.Vector3(Math.cos(a) * HR, HY, Math.sin(a) * HR),
        new THREE.Vector3(Math.cos(a) * 0.08, HY + 0.55, Math.sin(a) * 0.08), 0.008, 4));
    }
    brass.add(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 14), { matrix: place(0, HY + 0.56, 0) });
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      this.bulbs.push({ p: new THREE.Vector3(Math.cos(a) * HR, HY - 0.05, Math.sin(a) * HR),
        color: CARNIVAL_PALETTE[i % CARNIVAL_PALETTE.length], chase: i });
    }
    unlit.add(new THREE.SphereGeometry(0.05, 10, 8), { matrix: place(0, HY + 0.5, 0), rect: A.solid, color: 0xfff1d0 });

    this.floorBlobs.push({ x: 0, z: 0, r: 2.8, color: [255, 214, 160], a: 0.42 });
    this.floorBlobs.push({ x: 0, z: 0, r: 0.75, color: [24, 10, 8], a: 0.5 });   // podium contact shadow
  }

  /* ---------------------------------------------------------- lamps ---- */

  #buildLamps() {
    const { lit, unlit, brass } = this.bins;
    const A = this.atlas;
    // enamel "railroad" shade profile: narrow neck → wide rim
    const prof = [], profIn = [];
    const pts = [[0.23, 0.0], [0.16, 0.04], [0.09, 0.1], [0.05, 0.16], [0.04, 0.2]];
    for (const [r, y] of pts) prof.push(new THREE.Vector2(r, y));
    for (const [r, y] of [...pts].reverse()) profIn.push(new THREE.Vector2(Math.max(0.01, r - 0.008), y - 0.004));
    this._lampSpots = [];
    for (const L of DRESSING_LAYOUT.lamps) {
      const a = L.a * DEG;
      const p = radial(a, L.d, L.y);
      const m = place(p.x, p.y, p.z);
      lit.add(new THREE.LatheGeometry(prof, 18), { matrix: m, rect: A.solid, color: 0x1f5a46 });
      unlit.add(new THREE.LatheGeometry(profIn, 18), { matrix: m, rect: A.solid, color: 0xffe7b8 });
      unlit.add(new THREE.SphereGeometry(0.05, 10, 8), { matrix: place(p.x, p.y + 0.02, p.z), rect: A.solid, color: 0xfff6e0 });
      brass.add(new THREE.CylinderGeometry(0.03, 0.04, 0.06, 10), { matrix: place(p.x, p.y + 0.23, p.z) });
      // cord up to the canopy (the roof is ~5.3m up at this radius)
      this.cords.push(new THREE.Vector3(p.x, p.y + 0.26, p.z), new THREE.Vector3(p.x, 5.15, p.z));
      this.glows.push({ p: new THREE.Vector3(p.x, p.y - 0.02, p.z), color: 0xffcf8a, size: 1 });
      this._lampSpots.push(p);
      this.floorBlobs.push({ x: p.x, z: p.z, r: 1.3, color: [255, 206, 140], a: 0.42 });
    }
  }

  /** Soft additive light cones under the pendant lamps (one merged mesh). */
  buildLampCones() {
    const c = document.createElement('canvas');
    c.width = 4; c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, 'rgba(255,214,150,0.9)');
    grad.addColorStop(0.35, 'rgba(255,200,130,0.35)');
    grad.addColorStop(1, 'rgba(255,190,120,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 4, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geos = this._lampSpots.map((p) => {
      // short and faint: a hint of lit haze under each shade, not a beam
      const cone = new THREE.CylinderGeometry(0.2, 0.62, 1.3, 16, 1, true);
      cone.translate(p.x, p.y - 0.65, p.z);
      return cone;
    });
    const merged = new THREE.Mesh(
      mergeAll(geos),
      new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0.11,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide, toneMapped: false, fog: false,
      }),
    );
    merged.renderOrder = 5;
    return merged;
  }

  /* -------------------------------------------------- popcorn wagon ---- */

  #buildPopcornWagon() {
    const { lit, unlit, brass, glass } = this.bins;
    const A = this.atlas;
    const { a: aDeg, d } = DRESSING_LAYOUT.popcorn;
    const a = aDeg * DEG;
    const F = frameAt(a, d);
    const at = (x, y, z, ry = 0, o) => within(F, place(x, y, z, ry, o));
    const RED = 0xb3122e;

    // body + trim + sign
    lit.add(new THREE.BoxGeometry(1.1, 0.62, 0.6), { matrix: at(0, 0.71, 0), rect: A.solid, color: RED });
    for (const y of [0.42, 1.0]) {
      brass.add(new THREE.BoxGeometry(1.13, 0.03, 0.025), { matrix: at(0, y, 0.302) });
      brass.add(new THREE.BoxGeometry(1.13, 0.03, 0.025), { matrix: at(0, y, -0.302) });
    }
    lit.add(new THREE.PlaneGeometry(0.94, 0.235), { matrix: at(0, 0.72, 0.302), rect: A.rect('popcornSign') });
    lit.add(new THREE.PlaneGeometry(0.94, 0.235), { matrix: at(0, 0.72, -0.302, Math.PI), rect: A.rect('popcornSign') });
    lit.add(new THREE.BoxGeometry(1.18, 0.04, 0.68), { matrix: at(0, 1.04, 0), rect: A.rect('wood') });

    // big yellow-spoked wagon wheels at the back, turned legs at the front
    for (const s of [-1, 1]) {
      const wx = s * 0.6, wy = 0.34, wz = -0.08;
      lit.add(new THREE.TorusGeometry(0.31, 0.028, 6, 24), { matrix: at(wx, wy, wz, Math.PI / 2), rect: A.solid, color: 0x3a0a12 });
      for (let k = 0; k < 6; k++) {
        lit.add(new THREE.BoxGeometry(0.018, 0.6, 0.026), {
          matrix: at(wx, wy, wz, Math.PI / 2, { rz: (k / 6) * Math.PI }), rect: A.solid, color: 0xd9a520,
        });
      }
      brass.add(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 12), { matrix: at(wx, wy, wz, 0, { rz: Math.PI / 2 }) });
      lit.add(new THREE.CylinderGeometry(0.025, 0.02, 0.42, 8), { matrix: at(s * 0.46, 0.21, 0.22), rect: A.solid, color: 0x3a0a12 });
      // push handle off the back
      brass.add(rodBetween(new THREE.Vector3(s * 0.4, 0.95, -0.3).applyMatrix4(F),
        new THREE.Vector3(s * 0.4, 1.0, -0.62).applyMatrix4(F), 0.014));
    }
    brass.add(rodBetween(new THREE.Vector3(-0.42, 1.0, -0.62).applyMatrix4(F),
      new THREE.Vector3(0.42, 1.0, -0.62).applyMatrix4(F), 0.016));

    // glass case with brass corner posts
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      brass.add(new THREE.CylinderGeometry(0.017, 0.017, 0.68, 8), { matrix: at(sx * 0.52, 1.39, sz * 0.27) });
    }
    glass.add(new THREE.BoxGeometry(1.02, 0.56, 0.52), { matrix: at(0, 1.34, 0) });
    lit.add(new THREE.BoxGeometry(1.12, 0.035, 0.62), { matrix: at(0, 1.64, 0), rect: A.solid, color: RED });

    // the popcorn: a lumpy heaped mound glowing under the warming lamp
    const mound = fluff(0.5, 2, 0.16);
    lit.add(mound, { matrix: at(0, 1.05, 0, 0, { sx: 0.98, sy: 0.42, sz: 0.48 }), color: 0xffe2a0 });
    for (let i = 0; i < 46; i++) {
      const x = (Math.random() - 0.5) * 0.9, z = (Math.random() - 0.5) * 0.42;
      const h = 1 - (x / 0.49) ** 2 - (z / 0.24) ** 2;
      if (h <= 0.05) continue;
      lit.add(fluff(0.024, 0, 0.6), {
        matrix: at(x, 1.05 + 0.2 * Math.sqrt(h), z, Math.random() * 6), color: i % 5 ? 0xfff0c8 : 0xf2c66a,
      });
    }
    // a few loose kernels spilled on the counter-top
    for (let i = 0; i < 9; i++) {
      lit.add(fluff(0.02, 0, 0.6), {
        matrix: at(-0.5 + Math.random(), 1.075, 0.29 + Math.random() * 0.04), color: 0xfff0c8,
      });
    }
    // brass kettle hanging in the case
    const kettle = [[0.01, -0.08], [0.06, -0.075], [0.09, -0.04], [0.095, 0.0], [0.085, 0.035], [0.07, 0.045],
      [0.07, 0.05], [0.04, 0.07], [0.012, 0.075], [0.012, 0.095]].map(([r, y]) => new THREE.Vector2(r, y));
    brass.add(new THREE.LatheGeometry(kettle, 12), { matrix: at(0.2, 1.47, 0, 0, { rz: 0.12 }) });
    brass.add(rodBetween(new THREE.Vector3(0.2, 1.56, 0).applyMatrix4(F), new THREE.Vector3(0.2, 1.63, 0).applyMatrix4(F), 0.008));
    unlit.add(new THREE.SphereGeometry(0.035, 8, 6), { matrix: at(-0.3, 1.58, 0), rect: A.solid, color: 0xfff1d0 });
    this.glows.push({ p: new THREE.Vector3(0, 1.3, 0.05).applyMatrix4(F), color: 0xffb35c, size: 1.25 });

    // striped peaked canopy with chase bulbs round its eave
    const canopyFrame = within(F, place(0, 0, 0, 0, { sx: 0.82, sz: 0.62 }));
    for (const outward of [true, false]) {
      lit.add(bandGeometry({ r0: 0.86, r1: 0.02, y0: 1.7, y1: 2.04, repeats: 4, segsPer: 1, outward, a0: Math.PI / 4, a1: Math.PI / 4 + Math.PI * 2 }), {
        matrix: canopyFrame, rect: A.rect('canopyRed'),
      });
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      brass.add(new THREE.CylinderGeometry(0.012, 0.012, 0.08, 6), { matrix: at(sx * 0.5, 1.68, sz * 0.27) });
    }
    brass.add(new THREE.SphereGeometry(0.045, 10, 8), { matrix: at(0, 2.07, 0) });
    let k = 0;
    const corners = [[-0.5, 0.38], [0.5, 0.38], [0.5, -0.38], [-0.5, -0.38]];
    for (let e = 0; e < 4; e++) {
      const [x0, z0] = corners[e], [x1, z1] = corners[(e + 1) % 4];
      for (let i = 0; i < 4; i++) {
        const t = (i + 0.5) / 4;
        this.bulbs.push({
          p: new THREE.Vector3(x0 + (x1 - x0) * t, 1.69, z0 + (z1 - z0) * t).applyMatrix4(F),
          color: k % 2 ? 0xffd23f : 0xff5d73, chase: k,
        });
        k++;
      }
    }

    const c = radial(a, d);
    this.blockers.push([c.x, c.z, 0.72, 0.52, -a]);
    this.floorBlobs.push({ x: c.x, z: c.z, rx: 0.8, rz: 0.5, rot: a, color: [20, 8, 8], a: 0.55 });
    this.floorBlobs.push({ x: c.x - Math.sin(a) * 0.7, z: c.z + Math.cos(a) * 0.7, r: 1.1, color: [255, 190, 110], a: 0.25 });
    this._bunches.push({
      tie: new THREE.Vector3(0.42, 1.0, -0.62).applyMatrix4(F),
      colors: [0xe02249, 0xffd23f, 0x3aa0ff, 0x7ac74f, 0xff8c1a, 0xb14fc9, 0xff5d73],
      lean: dirIn(F, 0.18, 0, -0.1),
    });
  }

  /* ------------------------------------------------ cotton candy -------- */

  #buildCandyStand() {
    const { lit, brass } = this.bins;
    const A = this.atlas;
    const { a: aDeg, d, yaw } = DRESSING_LAYOUT.candy;
    const a = aDeg * DEG;
    const F = frameAt(a, d, 0, yaw);
    const at = (x, y, z, ry = 0, o) => within(F, place(x, y, z, ry, o));

    lit.add(bandGeometry({ r0: 0.42, r1: 0.42, y0: 0.04, y1: 0.9, repeats: 6, segsPer: 3 }), { matrix: F, rect: A.rect('canopyPink') });
    lit.add(new THREE.CylinderGeometry(0.44, 0.46, 0.05, 24), { matrix: at(0, 0.025, 0), rect: A.solid, color: 0x3a1a22 });
    lit.add(new THREE.CylinderGeometry(0.47, 0.47, 0.05, 28), { matrix: at(0, 0.925, 0), rect: A.solid, color: 0xf4efe6 });
    brass.add(new THREE.TorusGeometry(0.47, 0.016, 6, 36), { matrix: at(0, 0.95, 0, 0, { rx: Math.PI / 2 }) });
    brass.add(new THREE.TorusGeometry(0.425, 0.014, 6, 36), { matrix: at(0, 0.88, 0, 0, { rx: Math.PI / 2 }) });
    // curved sign band on the front of the drum (u mirrored so the
    // lettering reads left-to-right from outside)
    const r = A.rect('candySign');
    lit.add(bandGeometry({ r0: 0.43, r1: 0.43, y0: 0.5, y1: 0.68, repeats: 1, segsPer: 8,
      a0: Math.PI / 2 - 0.8, a1: Math.PI / 2 + 0.8 }), {
      matrix: F, rect: { u0: r.u1, u1: r.u0, v0: r.v0, v1: r.v1 },
    });
    // spinner bowl with a cloud of floss building in it
    const bowl = [[0.04, 0], [0.16, 0.02], [0.22, 0.1], [0.23, 0.15]].map(([x, y]) => new THREE.Vector2(x, y));
    brass.add(new THREE.LatheGeometry(bowl, 20), { matrix: at(0, 0.95, 0) });
    brass.add(new THREE.LatheGeometry([...bowl].reverse().map((p) => new THREE.Vector2(p.x - 0.006, p.y + 0.003)), 20), {
      matrix: at(0, 0.95, 0), color: 0x8a7040,
    });
    lit.add(fluff(0.15, 2, 0.35), { matrix: at(0, 1.07, 0, 0, { sy: 0.6 }), rect: A.solid, color: 0xf7b6d2 });
    // finished cones standing in the rim rack
    for (let i = 0; i < 7; i++) {
      const t = (i / 7) * Math.PI * 2 + 0.3;
      const x = Math.cos(t) * 0.36, z = Math.sin(t) * 0.36;
      lit.add(new THREE.ConeGeometry(0.028, 0.17, 8), { matrix: at(x, 1.02, z, 0, { rx: Math.PI }), rect: A.solid, color: 0xf4efe6 });
      lit.add(fluff(0.085, 1, 0.3), { matrix: at(x, 1.17, z, t), rect: A.solid, color: i % 3 === 2 ? 0x9fd0ff : 0xf7a6c9 });
    }
    // striped umbrella on a brass pole
    brass.add(new THREE.CylinderGeometry(0.016, 0.016, 1.2, 8), { matrix: at(0, 1.55, -0.3) });
    for (const outward of [true, false]) {
      lit.add(bandGeometry({ r0: 0.78, r1: 0.02, y0: 1.86, y1: 2.12, repeats: 8, segsPer: 2, outward }), {
        matrix: at(0, 0, -0.3), rect: A.rect('canopyPink'),
      });
    }
    brass.add(new THREE.SphereGeometry(0.035, 10, 8), { matrix: at(0, 2.15, -0.3) });

    const c = new THREE.Vector3().setFromMatrixPosition(F);
    this.blockers.push([c.x, c.z, 0.56, 0.56, -a + yaw]);
    this.floorBlobs.push({ x: c.x, z: c.z, r: 0.62, color: [20, 8, 10], a: 0.55 });
    this._bunches.push({
      tie: new THREE.Vector3(0, 1.3, -0.3).applyMatrix4(F),
      colors: [0xff5d73, 0x9fd0ff, 0xffd23f, 0xf7a6c9, 0x7ac74f, 0xffffff],
      lean: dirIn(F, -0.15, 0, -0.12),
    });
  }

  /* ---------------------------------------------- crates & barrels ---- */

  #buildCrates() {
    const { lit } = this.bins;
    const A = this.atlas;
    const { a: aDeg, d } = DRESSING_LAYOUT.crates;
    const a = aDeg * DEG;
    const F = frameAt(a, d);
    const at = (x, y, z, ry = 0, o) => within(F, place(x, y, z, ry, o));
    const crate = (x, y, z, s, ry) => lit.add(new THREE.BoxGeometry(s, s, s), { matrix: at(x, y + s / 2, z, ry), rect: A.rect('crate') });
    crate(-0.55, 0, 0.02, 0.6, 0.12);
    crate(0.08, 0, -0.04, 0.58, -0.18);
    crate(-0.26, 0.6, 0.0, 0.46, 0.4);
    // barrels: lathed belly, painted staves + hoops, wooden lid
    const barrel = (x, z, h, rr) => {
      const prof = [];
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        prof.push(new THREE.Vector2(rr * (0.86 + 0.14 * Math.sin(t * Math.PI)), t * h));
      }
      lit.add(new THREE.LatheGeometry(prof, 16), { matrix: at(x, 0, z), rect: A.rect('barrel') });
      lit.add(new THREE.CircleGeometry(rr * 0.86, 16), { matrix: at(x, h, z, 0, { rx: -Math.PI / 2 }), rect: A.rect('wood') });
    };
    barrel(0.82, 0.12, 0.82, 0.27);
    barrel(1.36, -0.12, 0.7, 0.24);

    const c = radial(a, d);
    const off = dirIn(F, 0.4, 0, 0);
    this.blockers.push([c.x + off.x, c.z + off.z, 1.25, 0.48, -a]);
    this.floorBlobs.push({ x: c.x + off.x, z: c.z + off.z, rx: 1.3, rz: 0.45, rot: a, color: [18, 8, 8], a: 0.5 });
  }

  /* ------------------------------------------------------ balloons ---- */

  #buildBalloons() {
    const balloonGeo = new THREE.SphereGeometry(0.15, 12, 8);
    balloonGeo.scale(1, 1.18, 1);
    const knot = new THREE.ConeGeometry(0.02, 0.04, 6);
    knot.translate(0, -0.19, 0);
    const geo = mergeAll([balloonGeo, knot]);
    const total = this._bunches.reduce((n, b) => n + b.colors.length, 0);
    this.balloons = new THREE.InstancedMesh(
      geo,
      shiny({ roughness: 0.22, metalness: 0, envIntensity: 0.9 }),
      total,
    );
    this.balloons.name = 'balloons';
    this._balloon = [];
    const col = new THREE.Color();
    let i = 0;
    for (const b of this._bunches) {
      const n = b.colors.length;
      for (let k = 0; k < n; k++) {
        const ang = (k / n) * Math.PI * 2 + Math.random() * 0.4;
        const ring = k === 0 ? 0 : 0.17 + Math.random() * 0.06;
        const rest = b.tie.clone().add(new THREE.Vector3(
          Math.cos(ang) * ring + b.lean.x, 0.95 + Math.random() * 0.35 - ring * 0.6, Math.sin(ang) * ring + b.lean.z));
        this._balloon.push({ tie: b.tie, rest, phase: Math.random() * Math.PI * 2, tilt: (Math.random() - 0.5) * 0.3 });
        this.balloons.setColorAt(i, col.setHex(b.colors[k]));
        i++;
      }
    }
    this.balloons.instanceColor.needsUpdate = true;
    // strings: two segments each (tie → bowed midpoint → knot), rewritten
    // per frame alongside the bob — 13 balloons, trivially cheap
    this._stringPos = new Float32Array(total * 4 * 3);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this._stringPos, 3));
    this.strings = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0xe8e0d0, transparent: true, opacity: 0.7 }));
    this.strings.frustumCulled = false;
    this.balloons.frustumCulled = false;
    this.group.add(this.balloons, this.strings);
    this.#updateBalloons(0);
  }

  #updateBalloons(t) {
    const m = _m1, q = _q1;
    const sp = this._stringPos;
    for (let i = 0; i < this._balloon.length; i++) {
      const b = this._balloon[i];
      // slow bob and drift — like balloons nudged by the tent's draughts
      _v1.copy(b.rest);
      _v1.x += Math.sin(t * 0.5 + b.phase) * 0.035;
      _v1.z += Math.cos(t * 0.43 + b.phase * 1.3) * 0.035;
      _v1.y += Math.sin(t * 0.8 + b.phase * 0.7) * 0.025;
      _v2.subVectors(_v1, b.tie).normalize();
      q.setFromUnitVectors(_up, _v2);
      _e1.set(0, b.tilt + Math.sin(t * 0.6 + b.phase) * 0.15, 0);
      _q2.setFromEuler(_e1);
      q.multiply(_q2);
      m.compose(_v1, q, _one);
      this.balloons.setMatrixAt(i, m);
      // knot sits 0.19 below the balloon centre along its axis
      _v3.copy(_v2).multiplyScalar(-0.21).add(_v1);
      _v4.lerpVectors(b.tie, _v3, 0.5);
      _v4.x += Math.sin(t * 0.7 + b.phase) * 0.02;
      _v4.z += Math.cos(t * 0.6 + b.phase) * 0.02;
      const o = i * 12;
      sp[o] = b.tie.x; sp[o + 1] = b.tie.y; sp[o + 2] = b.tie.z;
      sp[o + 3] = _v4.x; sp[o + 4] = _v4.y; sp[o + 5] = _v4.z;
      sp[o + 6] = _v4.x; sp[o + 7] = _v4.y; sp[o + 8] = _v4.z;
      sp[o + 9] = _v3.x; sp[o + 10] = _v3.y; sp[o + 11] = _v3.z;
    }
    this.balloons.instanceMatrix.needsUpdate = true;
    this.strings.geometry.attributes.position.needsUpdate = true;
  }

  update(dt, t) {
    this.#updateBalloons(t);
  }
}

/** Lumpy noise-displaced sphere — candy floss, the popcorn heap. The
 *  icosahedron's split faces are welded first so the lumps don't crack. */
function fluff(r, detail, rough) {
  const src = new THREE.IcosahedronGeometry(r, detail);
  const pos = src.attributes.position;
  const map = new Map();
  const verts = [];
  const idx = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    let j = map.get(key);
    if (j === undefined) {
      j = verts.length / 3;
      map.set(key, j);
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const s = r * 1.0;
      const k = 1 + rough * 0.6 * Math.sin(x / s * 6 + 1) * Math.sin(y / s * 5.5) * Math.sin(z / s * 5 + 2)
        + (Math.random() - 0.5) * rough * 0.4;
      verts.push(x * k, y * k, z * k);
    }
    idx.push(j);
  }
  src.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  out.setIndex(idx);
  out.computeVertexNormals();
  out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((verts.length / 3) * 2), 2));
  return out;
}

/** rotate a local direction into a placement frame (keeps its length) */
function dirIn(F, x, y, z) {
  return new THREE.Vector3(x, y, z).applyMatrix3(new THREE.Matrix3().setFromMatrix4(F));
}

function mergeAll(geos) {
  // tiny local merge for same-attribute primitives (cones, balloon parts)
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of parts) for (const k of Object.keys(g.attributes)) {
    if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  }
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const [k, size] of [['position', 3], ['normal', 3], ['uv', 2]]) {
    const arr = new Float32Array(n * size);
    let o = 0;
    for (const g of parts) { arr.set(g.attributes[k].array, o); o += g.attributes[k].array.length; }
    out.setAttribute(k, new THREE.BufferAttribute(arr, size));
  }
  out.computeBoundingSphere();
  return out;
}

const _m1 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _one = new THREE.Vector3(1, 1, 1);
