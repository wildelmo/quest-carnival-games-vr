import * as THREE from 'three';
import {
  stripesTexture, canopyTexture, barberPoleTexture, woodFloorMaps,
  floorLightMapTexture, CARNIVAL_PALETTE,
} from '../core/textures.js';
import { shiny, makeGlowPoints, glowTexture } from '../core/environment.js';
import { tentDressingAtlas } from './tentArt.js';
import { MergeBin, swayLambert, place } from './dressingKit.js';
import { TentDressing } from './TentDressing.js';

/**
 * Tent — the funhouse big-top everything lives inside.
 *
 * A 12-sided canvas drum with a striped conical roof, varnished wooden
 * floor, candy-striped centre pole, bunting banners, twinkling string
 * lights with real glow halos, drifting dust motes in the lamplight and an
 * entrance curtain — plus the set dressing in TentDressing.js (banners,
 * centre-pole podium and horn speakers, pendant lamps, popcorn wagon,
 * cotton-candy stand, balloons, crates). Six booth pads ring the wall;
 * games claim pads via `getPad(i)`.
 *
 * Geometry is deliberately low-poly and the material budget is split on
 * purpose: the huge canvas/plush surfaces stay cheap Lambert, while the
 * floor and brass pick up the env map for sheen.
 *
 * DRAW CALLS: every static dressing part (window frames, curtains, the
 * entrance header, banners, props) is merged by material into four meshes
 * — painted/lit, glowing/unlit, brass and glass — all painted from one
 * canvas atlas (tentArt.js). Room light is faked, not lit: a modulate×2
 * floor light map bakes warm pools and contact shadows into the boards,
 * and additive glows/cones do the rest. No lights beyond the original four.
 */

// The drum must be wide enough that booth stalls (front edge at PAD_RADIUS,
// ~3m deep) sit fully inside it — otherwise balls hit the physics boundary
// before they reach the targets.
export const TENT_RADIUS = 8.4;
export const WALL_HEIGHT = 3.2;
const PEAK_HEIGHT = 6.6;
export const PAD_COUNT = 6;
/** distance from centre to a booth front edge */
export const PAD_RADIUS = 4.6;
/** pad-angle of the entrance doorway (slot 3 of 7) — the midway outside is
 *  laid out along this axis so the Ferris wheel lines up with the doorway */
export const ENTRANCE_ANGLE = (3 / 7) * Math.PI * 2;

// laced canvas windows sit at every slot boundary (between the booths and
// flanking the entrance), plus the doorway itself is a real opening now
const WINDOW_SILL = 1.15;
const WINDOW_TOP = 2.15;
const WINDOW_WIDTH = 1.5;   // metres of arc
const DOOR_WIDTH = 1.84;
const DOOR_TOP = 2.5;

export class Tent {
  /**
   * @param {import('../core/World.js').World} world
   * @param {import('../core/Locomotion.js').Locomotion} [locomotion] — for
   *        the floor props' no-go zones
   */
  constructor(world, locomotion = null) {
    this.world = world;
    this.group = new THREE.Group();
    this.group.name = 'tent';
    world.scene.add(this.group);

    // shared merge bins: everything static and dressing-like lands in one
    // of these and leaves as a single mesh per material (#commitBins)
    this.atlas = tentDressingAtlas();
    this.bins = {
      lit: new MergeBin(this.atlas.solid),
      unlit: new MergeBin(this.atlas.solid),
      brass: new MergeBin(),
      glass: new MergeBin(),
    };
    this.dressing = new TentDressing(this.bins, this.atlas);
    this.group.add(this.dressing.group);
    this.group.add(this.dressing.buildLampCones());
    /** attach the looping music PositionalAudio here (centre-pole horns) */
    this.musicAnchor = this.dressing.musicAnchor;

    this.#buildShell();
    this.#buildLighting();
    this.#buildStringLights();
    this.#buildBunting();
    this.#buildEntrance();
    this.#buildDustMotes();
    this.#commitBins();
    if (locomotion) {
      for (const b of this.dressing.blockers) locomotion.addBlocker(...b);
    }
    world.onUpdate((dt, t) => this.#update(dt, t));
  }

  /**
   * A booth pad: position + facing for game booths, spaced around the tent.
   * @returns {{position: THREE.Vector3, angle: number}}
   */
  getPad(i) {
    // 7 slots around the circle; slot 3 (directly behind the spawn point)
    // is reserved for the entrance archway.
    const slots = [0, 1, 2, 4, 5, 6];
    const angle = (slots[i] / 7) * Math.PI * 2;
    return {
      position: new THREE.Vector3(
        Math.sin(angle) * PAD_RADIUS, 0, -Math.cos(angle) * PAD_RADIUS),
      // rotation.y that points the booth's local +Z (its front) back at the
      // tent centre from this position
      angle: -angle,
    };
  }

  #buildShell() {
    // varnished wooden floor: colour + roughness maps from the same plank
    // layout, env-map sheen breaking along the boards
    const { map, roughnessMap } = woodFloorMaps('#7d5029', 5);
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(TENT_RADIUS + 0.5, 32),
      shiny({ map, roughnessMap, roughness: 1, metalness: 0, envIntensity: 0.5 }),
    );
    floor.rotation.x = -Math.PI / 2;
    this.group.add(floor);
    // baked floor light: warm pools under the peak lamp, the pendant lamps
    // and in front of every counter, contact shadows under props, cool
    // moonlight spilling in at the doorway, falloff toward the wall. Drawn
    // with modulate×2 blending over the boards (see floorLightMapTexture).
    const lightMap = new THREE.Mesh(
      new THREE.CircleGeometry(TENT_RADIUS + 0.5, 48),
      new THREE.MeshBasicMaterial({
        map: floorLightMapTexture(TENT_RADIUS + 0.5, this.#floorLightBlobs()),
        transparent: true, depthWrite: false, toneMapped: false, fog: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.DstColorFactor,
        blendDst: THREE.SrcColorFactor,
      }),
    );
    lightMap.rotation.x = -Math.PI / 2;
    lightMap.position.y = 0.008;
    lightMap.renderOrder = -1;     // before the additive glows
    this.group.add(lightMap);

    // canvas drum wall (striped) — built as arcs with REAL openings punched
    // through it: a window between each pair of booths and a doorway at the
    // entrance slot, so the night midway outside shows through
    const openings = this.#wallOpenings();
    this.group.add(this.#buildWall(openings));
    this.#buildWindowFrames(openings);

    // conical roof
    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(TENT_RADIUS + 0.15, PEAK_HEIGHT - WALL_HEIGHT, 24, 1, true),
      new THREE.MeshLambertMaterial({ map: canopyTexture('#a3173a', '#efe2c8', 16), side: THREE.BackSide }),
    );
    roof.position.y = WALL_HEIGHT + (PEAK_HEIGHT - WALL_HEIGHT) / 2;
    this.group.add(roof);

    // candy-striped centre pole with a brass finial where it meets the peak
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.09, PEAK_HEIGHT, 12),
      new THREE.MeshLambertMaterial({ map: barberPoleTexture('#b01030', '#efe2c8') }),
    );
    pole.position.y = PEAK_HEIGHT / 2;
    this.group.add(pole);
    this.bins.brass.add(new THREE.SphereGeometry(0.14, 14, 10), { matrix: place(0, PEAK_HEIGHT - 0.5, 0) });
    // (the foot of the pole stands in the circus podium — TentDressing)
  }

  /** Light pools and shadows baked into the floor light map. */
  #floorLightBlobs() {
    const blobs = [...this.dressing.floorBlobs];
    const radial = (a, d) => ({ x: Math.sin(a) * d, z: -Math.cos(a) * d });
    // marquee spill in front of every counter + a contact shadow at its foot
    // ([slot, counter width] — the gallery is the double-wide on 5.5)
    const fronts = [[0, 4], [1, 3.6], [2, 4], [4, 4], [5.5, 5.4]];
    for (const [slot, w] of fronts) {
      const a = (slot / 7) * Math.PI * 2;
      const p = radial(a, 3.85);
      blobs.push({ x: p.x, z: p.z, rx: w * 0.5, rz: 1.0, rot: a, color: [255, 200, 140], a: 0.38 });
      const q = radial(a, PAD_RADIUS + 0.12);
      blobs.push({ x: q.x, z: q.z, rx: w * 0.55, rz: 0.22, rot: a, color: [20, 8, 10], a: 0.38 });
    }
    // the alcoves between booths sit back in the shade; their windows let a
    // little cool moonlight onto the boards
    for (let b = 0.5; b < 7; b++) {
      const a = (b / 7) * Math.PI * 2;
      const p = radial(a, 7.0);
      blobs.push({ x: p.x, z: p.z, r: 1.8, color: [24, 12, 16], a: 0.38 });
      const m = radial(a, 7.7);
      blobs.push({ x: m.x, z: m.z, rx: 0.7, rz: 0.45, rot: a, color: [150, 175, 225], a: 0.3 });
    }
    // moonlight pouring in through the doorway, fading into the room
    const d = radial(ENTRANCE_ANGLE, 7.3);
    blobs.push({ x: d.x, z: d.z, rx: 0.9, rz: 1.9, rot: ENTRANCE_ANGLE, color: [150, 178, 235], a: 0.6 });
    return blobs;
  }

  /** Turn the shared bins into their (at most four) merged meshes. */
  #commitBins() {
    const { lit, unlit, brass, glass } = this.bins;
    const add = (geo, mat, order = 0) => {
      if (!geo) return null;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = order;
      this.group.add(mesh);
      return mesh;
    };
    this.litMaterial = swayLambert({ map: this.atlas.texture, vertexColors: true });
    add(lit.build(), this.litMaterial);
    add(unlit.build(), new THREE.MeshBasicMaterial({
      map: this.atlas.texture, vertexColors: true, toneMapped: false,
    }));
    add(brass.build(), shiny({
      color: 0xd4af37, metalness: 1, roughness: 0.32, envIntensity: 1.2, vertexColors: true,
    }));
    add(glass.build(), shiny({
      color: 0xffffff, roughness: 0.04, metalness: 0, envIntensity: 1.8,
      transparent: true, opacity: 0.14, depthWrite: false,
    }), 2);
  }

  /**
   * Openings in the drum wall, in pad-angle space (position on the wall at
   * angle a is (sin a · R, -cos a · R)): the doorway at the entrance slot
   * plus a laced canvas window at every slot boundary.
   */
  #wallOpenings() {
    const list = [{
      angle: ENTRANCE_ANGLE,
      halfArc: (DOOR_WIDTH / 2) / TENT_RADIUS,
      y0: 0, y1: DOOR_TOP, door: true,
    }];
    for (let b = 0.5; b < 7; b++) {
      list.push({
        angle: (b / 7) * Math.PI * 2,
        halfArc: (WINDOW_WIDTH / 2) / TENT_RADIUS,
        y0: WINDOW_SILL, y1: WINDOW_TOP, door: false,
      });
    }
    return list.sort((p, q) => p.angle - q.angle);
  }

  /**
   * The striped canvas drum as one merged geometry of wall arcs: full-height
   * runs between openings, sill/header strips around them. Stripe UVs are
   * baked from the absolute angle so the pattern stays continuous across
   * every cut (6 texture repeats = 24 stripes, same as the old cylinder).
   */
  #buildWall(openings) {
    const R = TENT_RADIUS;
    const pos = [], nrm = [], uv = [], idx = [];
    const addArc = (a0, a1, y0, y1) => {
      if (a1 - a0 < 1e-4 || y1 - y0 < 1e-3) return;
      const segs = Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 24)));
      const base = pos.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = a0 + ((a1 - a0) / segs) * i;
        const sx = Math.sin(a), cz = -Math.cos(a);
        pos.push(sx * R, y0, cz * R, sx * R, y1, cz * R);
        nrm.push(-sx, 0, -cz, -sx, 0, -cz);      // inward
        const u = (a / (Math.PI * 2)) * 6;
        uv.push(u, y0 / WALL_HEIGHT, u, y1 / WALL_HEIGHT);
      }
      for (let i = 0; i < segs; i++) {
        const k = base + i * 2;
        idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    };
    for (let i = 0; i < openings.length; i++) {
      const o = openings[i];
      const next = openings[(i + 1) % openings.length];
      if (o.y0 > 0.01) addArc(o.angle - o.halfArc, o.angle + o.halfArc, 0, o.y0);
      addArc(o.angle - o.halfArc, o.angle + o.halfArc, o.y1, WALL_HEIGHT);
      const endA = next.angle - next.halfArc + (i === openings.length - 1 ? Math.PI * 2 : 0);
      addArc(o.angle + o.halfArc, endA, 0, WALL_HEIGHT);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
      map: stripesTexture('#a3173a', '#efe2c8', 4), side: THREE.DoubleSide,
    }));
  }

  /**
   * Wooden frames + rolled-up canvas flaps around the window openings —
   * into the shared lit bin (no draw calls of their own).
   */
  #buildWindowFrames(openings) {
    const { lit } = this.bins;
    const wood = this.atlas.rect('wood');
    const _m = new THREE.Matrix4();
    for (const o of openings) {
      if (o.door) continue;
      const w = o.halfArc * 2 * TENT_RADIUS;
      const h = o.y1 - o.y0;
      // local frame at the wall point: +Z toward the tent centre
      const frameM = new THREE.Matrix4()
        .makeTranslation(Math.sin(o.angle) * (TENT_RADIUS - 0.04), 0,
          -Math.cos(o.angle) * (TENT_RADIUS - 0.04))
        .multiply(new THREE.Matrix4().makeRotationY(-o.angle));
      const part = (geo, x, y, z, rz, opts) => {
        geo.applyMatrix4(_m.makeRotationZ(rz));
        geo.applyMatrix4(_m.makeTranslation(x, y, z));
        lit.add(geo, { matrix: frameM, ...opts });
      };
      const cy = (o.y0 + o.y1) / 2;
      // the atlas wood runs along u, so the jambs are built lying down and
      // turned upright to keep the grain running along each board
      const frame = { rect: wood, color: 0xb08868 };
      part(new THREE.BoxGeometry(w + 0.26, 0.12, 0.14), 0, o.y1 + 0.05, 0, 0, frame);
      part(new THREE.BoxGeometry(w + 0.26, 0.1, 0.22), 0, o.y0 - 0.05, 0.03, 0, frame);
      part(new THREE.BoxGeometry(h + 0.2, 0.12, 0.14), -(w / 2 + 0.06), cy, 0, Math.PI / 2, frame);
      part(new THREE.BoxGeometry(h + 0.2, 0.12, 0.14), w / 2 + 0.06, cy, 0, Math.PI / 2, frame);
      // the rolled-up window flap resting on the lintel
      part(new THREE.CylinderGeometry(0.09, 0.09, w + 0.1, 10), 0, o.y1 + 0.19, 0.01, Math.PI / 2, { color: 0x77203a });
    }
  }

  #buildLighting() {
    // warm hemisphere base so nothing is pitch black
    this.group.add(new THREE.HemisphereLight(0xffe1b8, 0x3a1a22, 0.82));
    // key light from the peak — the big specular source
    const top = new THREE.PointLight(0xffd9a0, 56, 24, 1.8);
    top.position.set(0, PEAK_HEIGHT - 1.2, 0);
    this.group.add(top);
    // two warm fills so booths on all sides read well
    for (const [x, z] of [[3.5, 3.5], [-3.5, -3.5]]) {
      const fill = new THREE.PointLight(0xffb28a, 16, 14, 1.9);
      fill.position.set(x, 2.6, z);
      this.group.add(fill);
    }

    // faint volumetric shaft under the peak lamp (additive gradient cone)
    const c = document.createElement('canvas');
    c.width = 8; c.height = 128;
    const g2 = c.getContext('2d');
    const grad = g2.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, 'rgba(255,214,150,0.55)');
    grad.addColorStop(1, 'rgba(255,214,150,0)');
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 8, 128);
    const beamTex = new THREE.CanvasTexture(c);
    beamTex.colorSpace = THREE.SRGBColorSpace;
    const beam = new THREE.Mesh(
      new THREE.ConeGeometry(1.9, 4.4, 20, 1, true),
      new THREE.MeshBasicMaterial({
        map: beamTex, transparent: true, opacity: 0.16,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide, toneMapped: false,
      }),
    );
    beam.position.set(0, PEAK_HEIGHT - 3.4, 0);
    beam.renderOrder = 5;
    this.group.add(beam);
  }

  /** Strings of glowing bulbs from the peak to the eaves, with halo points
   *  and visible cords — twinkling per-bulb every frame. The dressing's
   *  chase bulbs (podium, bulb hoop, popcorn canopy) ride along in the same
   *  instanced mesh and halo cloud, so they cost no extra draw calls. */
  #buildStringLights() {
    const bulbGeo = new THREE.SphereGeometry(0.035, 6, 4);   // 3.5cm: nobody counts facets
    const strands = 8, perStrand = 14;
    const extra = this.dressing.bulbs;
    this._stringCount = strands * perStrand;
    const count = this._stringCount + extra.length;
    const mesh = new THREE.InstancedMesh(
      bulbGeo,
      new THREE.MeshBasicMaterial({ toneMapped: false }),
      count,
    );
    const color = new THREE.Color();
    const m = new THREE.Matrix4();
    const positions = [];
    const cordPts = [];
    this._bulbBase = new Array(count);   // base colours
    this._bulbPhase = new Float32Array(count);
    let idx = 0;
    for (let s = 0; s < strands; s++) {
      const angle = (s / strands) * Math.PI * 2 + 0.2;
      const ex = Math.sin(angle) * (TENT_RADIUS - 0.3);
      const ez = -Math.cos(angle) * (TENT_RADIUS - 0.3);
      // nodes 0..perStrand+1 span peak → eave; bulbs hang at 1..perStrand
      let prev = null;
      for (let i = 0; i <= perStrand + 1; i++) {
        const t = i / (perStrand + 1);
        const sag = Math.sin(t * Math.PI) * 0.45;
        const p = new THREE.Vector3(
          ex * t,
          PEAK_HEIGHT - 0.9 + (WALL_HEIGHT - (PEAK_HEIGHT - 0.9)) * t - sag,
          ez * t,
        );
        // cord segments trace the same catenary the bulbs hang from
        if (prev) cordPts.push(prev, p);
        prev = p;
        if (i === 0 || i > perStrand) continue;
        m.setPosition(p);
        mesh.setMatrixAt(idx, m);
        color.setHex(CARNIVAL_PALETTE[(s + i - 1) % CARNIVAL_PALETTE.length]);
        mesh.setColorAt(idx, color);
        this._bulbBase[idx] = color.clone();
        this._bulbPhase[idx] = Math.random() * Math.PI * 2;
        positions.push(p);
        idx++;
      }
    }
    this._bulbChase = new Int16Array(count).fill(-1);
    for (const b of extra) {
      m.setPosition(b.p);
      mesh.setMatrixAt(idx, m);
      color.setHex(b.color);
      mesh.setColorAt(idx, color);
      this._bulbBase[idx] = color.clone();
      this._bulbPhase[idx] = Math.random() * Math.PI * 2;
      this._bulbChase[idx] = b.chase ?? -1;
      positions.push(b.p);
      idx++;
    }
    mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
    this.bulbMesh = mesh;

    // dark cords (one draw call) — banner hangers and lamp drops included
    cordPts.push(...this.dressing.cords);
    const cordGeo = new THREE.BufferGeometry().setFromPoints(cordPts);
    const cords = new THREE.LineSegments(
      cordGeo, new THREE.LineBasicMaterial({ color: 0x1c0f12 }));
    this.group.add(cords);

    // additive halo points make the bulbs read as actual light sources
    this.bulbGlow = makeGlowPoints(positions, { size: 0.22, opacity: 0.42 });
    positions.forEach((_, i) => this.bulbGlow.setColor(i, this._bulbBase[i]));
    this.bulbGlow.commit();
    this.group.add(this.bulbGlow.points);

    // big soft glows: pendant lamps and the popcorn warmer (one draw call)
    const glows = this.dressing.glows;
    this.lampGlow = makeGlowPoints(glows.map((g) => g.p), { size: 0.9, opacity: 0.5 });
    glows.forEach((g, i) => this.lampGlow.setColor(i, color.setHex(g.color).multiplyScalar(g.size)));
    this.lampGlow.commit();
    this.group.add(this.lampGlow.points);
  }

  /** Triangle pennant banners strung across the tent interior. */
  #buildBunting() {
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute(
      [-0.09, 0, 0, 0.09, 0, 0, 0, -0.22, 0], 3));
    tri.computeVertexNormals();
    const flagCount = 3 * 16;
    const mesh = new THREE.InstancedMesh(
      tri, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), flagCount);
    const color = new THREE.Color();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    let idx = 0;
    // three swags criss-crossing below the roof
    const lines = [
      [new THREE.Vector3(-5.5, 2.9, -2.5), new THREE.Vector3(5.5, 2.9, 2.0)],
      [new THREE.Vector3(-5.0, 3.1, 3.5), new THREE.Vector3(5.0, 3.1, -3.5)],
      [new THREE.Vector3(0, 3.3, -5.8), new THREE.Vector3(0, 3.3, 5.8)],
    ];
    for (const [a, b] of lines) {
      for (let i = 0; i < 16; i++) {
        const t = (i + 0.5) / 16;
        p.lerpVectors(a, b, t);
        p.y -= Math.sin(t * Math.PI) * 0.5; // sag
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0),
          Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2);
        m.compose(p, q, new THREE.Vector3(1.6, 1.6, 1.6));
        mesh.setMatrixAt(idx, m);
        color.setHex(CARNIVAL_PALETTE[idx % CARNIVAL_PALETTE.length]);
        mesh.setColorAt(idx, color);
        idx++;
      }
    }
    mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  /** Entrance archway with parted curtains at the reserved slot — all of
   *  it merged into the shared bins (it used to cost ten draw calls). */
  #buildEntrance() {
    const angle = ENTRANCE_ANGLE;
    const { lit, unlit, brass } = this.bins;
    const F = place(Math.sin(angle) * (TENT_RADIUS - 0.2), 0, -Math.cos(angle) * (TENT_RADIUS - 0.2), -angle);
    const at = (x, y, z, o) => new THREE.Matrix4().multiplyMatrices(F, place(x, y, z, 0, o));
    for (const side of [-1, 1]) {
      // gathered curtain = squashed cylinder
      lit.add(new THREE.CylinderGeometry(0.28, 0.42, 2.6, 10), { matrix: at(side * 0.85, 1.3, 0, { sz: 0.6 }), color: 0x5c1030 });
      // golden rope tieback where the curtain is gathered
      brass.add(new THREE.TorusGeometry(0.3, 0.028, 6, 14), {
        matrix: at(side * 0.85, 1.15, 0, { rx: Math.PI / 2, sz: 1.4 }), color: 0xd8c8a0,
      });
    }
    // arch header: dark edged board, the painted WELCOME! face unlit
    lit.add(new THREE.BoxGeometry(2.6, 0.5, 0.2), { matrix: at(0, 2.75, 0), color: 0x5c1030 });
    unlit.add(new THREE.PlaneGeometry(2.6, 0.5), { matrix: at(0, 2.75, 0.101), rect: this.atlas.rect('header', 1) });
  }

  /** Dust motes drifting in the lamplight — depth + atmosphere for ~free. */
  #buildDustMotes() {
    const N = 140;
    this._moteBase = new Float32Array(N * 3);
    this._motePhase = new Float32Array(N);
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const r = Math.sqrt(Math.random()) * (TENT_RADIUS - 1.2);
      const a = Math.random() * Math.PI * 2;
      this._moteBase[i * 3] = Math.cos(a) * r;
      this._moteBase[i * 3 + 1] = 0.4 + Math.random() * 4.6;
      this._moteBase[i * 3 + 2] = Math.sin(a) * r;
      this._motePhase[i] = Math.random() * Math.PI * 2;
    }
    pos.set(this._moteBase);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.motes = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.022,
      map: glowTexture(),
      color: 0xffe2b0,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    }));
    this.motes.frustumCulled = false;
    this.group.add(this.motes);
  }

  #update(dt, t) {
    // gentle per-bulb twinkle, mirrored into the glow halos (~112 colour
    // writes per frame — negligible)
    this.litMaterial.userData.swayTime.value = t;
    this.dressing.update(dt, t);
    if (this.bulbMesh) {
      const c = _col;
      const step = Math.floor(t * 4);
      for (let i = 0; i < this.bulbMesh.count; i++) {
        const k = this._bulbChase[i];
        // string lights twinkle; the dressing's marquee bulbs chase in threes
        const tw = k < 0
          ? 0.72 + 0.28 * Math.sin(t * 2.4 + this._bulbPhase[i])
          : ((k + step) % 3 === 0 ? 1.3 : 0.55);
        c.copy(this._bulbBase[i]).multiplyScalar(tw);
        this.bulbMesh.setColorAt(i, c);
        this.bulbGlow.setColor(i, c);
      }
      this.bulbMesh.instanceColor.needsUpdate = true;
      this.bulbGlow.commit();
    }

    // dust motes: slow figure-eight drift + rise
    if (this.motes) {
      const p = this.motes.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const ph = this._motePhase[i];
        p.array[i * 3] = this._moteBase[i * 3] + Math.sin(t * 0.14 + ph) * 0.35;
        p.array[i * 3 + 1] = this._moteBase[i * 3 + 1] + Math.sin(t * 0.09 + ph * 2) * 0.5;
        p.array[i * 3 + 2] = this._moteBase[i * 3 + 2] + Math.cos(t * 0.11 + ph) * 0.35;
      }
      p.needsUpdate = true;
    }
  }
}

const _col = new THREE.Color();
