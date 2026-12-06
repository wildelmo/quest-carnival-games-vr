import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MiniGame } from './registry.js';
import { BoothBase } from '../components/BoothBase.js';
import { BoxCollider, ForceZone, SphereBody } from '../core/Physics.js';
import { shiny } from '../core/environment.js';
import { MilkBottlesAudio } from './MilkBottlesAudio.js';
import { milkBackdropTexture, baseballTexture } from './milkBottleTextures.js';
import { BottleWorld, BOTTLE_H, BOTTLE_R, COM_Y } from './milkBottlePhysics.js';

/**
 * MILK BOTTLES — the old midway strength-and-aim game: three pyramids of
 * heavy milk bottles (3-2-1, six to a stand) on small wooden stands, and a
 * tray of baseballs. Knock the bottles CLEAN OFF the stands — a bottle that
 * topples but stays lying on top of its stand hasn't counted yet.
 *
 * The bottles are what make the booth. Real carnival milk bottles are
 * lead-weighted painted aluminium, and these behave like it (see
 * milkBottlePhysics): they rest rock-still until something actually
 * disturbs them, a hard ball at the base of a stack punches the bottom row
 * apart and the pyramid collapses off the stand in a clanking cascade, and
 * a soft or glancing throw just rocks a bottle, shuffles the stack a
 * centimetre, and leaves it standing there daring you to try again.
 *
 * Scoring: 10 per bottle off a stand, +30 for clearing a whole stand, and
 * +100 for clearing all three, which also ends the round early. The round
 * starts on the first real throw; it runs 45 seconds. Balls that land in
 * the stall get swept by the sloped floor to a grate at the back, ride a
 * return pipe and drop back into the counter tray, so you never run dry.
 *
 * RESET is done by the overhead HOIST: a gantry beam over the stands with
 * a trolley, cable and neck clamp for each stand. It first lifts any
 * clutter off the stand tops and lays it on the floor behind, then picks
 * each knocked bottle up by the neck — wherever it rolled — swings it
 * upright and lowers it back onto the pyramid, bottom row first, ratchet
 * clicking and clanking as each one seats. Stacks that were never really
 * disturbed are left exactly as they stand.
 *
 * Cost: all 18 bottles are one InstancedMesh, the three stands one merged
 * mesh, the hoist four draw calls (beam, trolleys, cables, clamps).
 */

const ROUND_SECONDS = 45;
const TRAY_X = -0.62;             // ball tray centre along the counter
const BALL_COUNT = 6;
const BALL_RADIUS = 0.042;        // a soft-core baseball, a touch oversized
const BALL_MASS = 0.35;           // solver mass: the ball's heft against the bottles
const BOTTLE_MASS = 0.9;          // lead-weighted aluminium

// stands (booth-local)
const PED_X = [-1.0, 0, 1.0];
const PED_Z = -0.45;
const PED_TOP = 0.82;
const PED_W = 0.40, PED_D = 0.22, PED_T = 0.05;

// pyramid: 3-2-1, bottom bottles a finger's width apart (see physics tuning
// notes in the report: tighter and the upper pair props itself up)
const SPACING = 0.118;
const JITTER = 0.004;             // the attendant isn't a robot
const SLOTS = [
  { row: 0, x: -SPACING, sup: [] },
  { row: 0, x: 0, sup: [] },
  { row: 0, x: SPACING, sup: [] },
  { row: 1, x: -SPACING / 2, sup: [0, 1] },
  { row: 1, x: SPACING / 2, sup: [1, 2] },
  { row: 2, x: 0, sup: [3, 4] },
];
const OFF_Y = PED_TOP - 0.07;      // centre of mass below this = off the stand
const BOTTLE_POINTS = 10, STAND_BONUS = 30, CLEAR_BONUS = 100;

// hoist
const BEAM_Y = 2.16;
const TROLLEY_Y = BEAM_Y - 0.07;   // where the cable leaves the trolley
const CARRY_Y = PED_TOP + 3 * BOTTLE_H + 0.1;  // base height while carried
const IDLE_DROP = 0.24;            // idle cable length
const TROLLEY_REACH = 0.75;        // trolley travel either side of its stand

// region (booth-local) inside which balls are handed to the bottle solver
const REGION_MIN = new THREE.Vector3(-1.9, -0.2, -1.5);
const REGION_MAX = new THREE.Vector3(1.9, 2.2, 0.35);

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _s1 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
// parked bottles lie on their side, neck toward the back wall
const _lying = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

const ease = (t) => t * t * (3 - 2 * t);

export class MilkBottlesGame extends MiniGame {
  constructor(deps, pad) {
    super(deps, ROUND_SECONDS);
    this.gameId = 'milkbottles';
    this.medals = [90, 180, 300];
    this.readyStatus = 'THROW A BALL TO START';
    const { world, audio, grabbables } = deps;

    this.sfx = new MilkBottlesAudio(audio, world.scene);

    this.booth = new BoothBase(deps, {
      name: 'MILK BOTTLES',
      scoreboardTitle: 'MILK BOTTLES',
      width: 4, depth: 3, pad,
      // dairy-wagon blue and milk white — distinct from the red/cream ball
      // toss, navy/yellow darts, green ring toss and red/yellow gallery
      colorA: '#2a6fdb', colorB: '#f7f3ea',
      signColors: { bg: '#123a6b', fg: '#fff6e0', accent: '#e8343a', sub: '3 STANDS · KNOCK EM ALL OFF!' },
      shelfY: 2.5,
      resetButtonLocal: new THREE.Vector3(0.95, 0.98, 1.62),
      onReset: () => this.requestReset(),
    });
    const g = this.booth.group;
    g.updateWorldMatrix(true, true);
    this._mw = g.matrixWorld.clone();
    this._mwInv = this._mw.clone().invert();
    this._quat = g.getWorldQuaternion(new THREE.Quaternion());
    this._invQuat = this._quat.clone().invert();

    this.bw = new BottleWorld();
    this.bottles = [];
    this.balls = [];
    this.hoists = [];
    this._pendingReturns = [];
    this._dispenseQueue = [];
    this._now = 0;
    this._acc = 0;
    this._simTime = 0;
    this._standCleared = [false, false, false];
    this._dirty = true;
    this._reset = null;   // reset sequence state while resetting

    // chain (don't clobber) the physics lost-body hook other booths use
    const prevLost = world.physics.onBodyLost;
    world.physics.onBodyLost = (body) => {
      const ball = this.balls.find(b => b.body === body);
      if (ball) { body.velocity.set(0, 0, 0); this.#dispense(ball); }
      else if (prevLost) prevLost(body);
    };

    this.#buildBackdrop();
    this.#buildStands();
    this.#buildBottles();
    this.#buildHoist();
    this.#buildTrayAndChute();
    this.#buildGutter();
    this.#spawnBalls(grabbables, audio, world);

    this.booth.scoreboard.setStatus(this.readyStatus);
  }

  /* ---------------------------------------------------------- helpers ---- */

  #toWorld(local, out) { return out.copy(local).applyMatrix4(this._mw); }
  #toLocal(world, out) { return out.copy(world).applyMatrix4(this._mwInv); }
  #localToWorldNew(x, y, z) { return new THREE.Vector3(x, y, z).applyMatrix4(this._mw); }
  #localDir(x, y, z) { return new THREE.Vector3(x, y, z).applyQuaternion(this._quat); }

  /** a static box in BOTH worlds: the bottle solver and the ball physics */
  #addBox(cx, cy, cz, sx, sy, sz, { mu = 0.5, e = 0.15, tag = 'wood', ballRestitution = 0.3, balls = true } = {}) {
    this.bw.addStatic(
      _v1.set(cx - sx / 2, cy - sy / 2, cz - sz / 2),
      _v2.set(cx + sx / 2, cy + sy / 2, cz + sz / 2),
      { mu, e, tag });
    if (balls) {
      this.deps.world.physics.addCollider(new BoxCollider(
        this.#localToWorldNew(cx, cy, cz), new THREE.Vector3(sx / 2, sy / 2, sz / 2), this._quat,
        { restitution: ballRestitution, tag }));
    }
  }

  /* ------------------------------------------------------------ build ---- */

  /** quilted backstop + the stall's walls as colliders for balls & bottles */
  #buildBackdrop() {
    const b = this.booth;
    const { physics } = this.deps.world;
    const pad = new THREE.Mesh(
      new THREE.PlaneGeometry(3.8, 2.0),
      new THREE.MeshLambertMaterial({ map: milkBackdropTexture() }),
    );
    pad.position.set(0, 1.07, -1.4);
    b.group.add(pad);
    // the pad soaks up balls and bottles alike
    this.#addBox(0, 1.3, -1.46, 3.9, 2.6, 0.12, { mu: 0.6, e: 0.05, tag: 'canvas', ballRestitution: 0.12 });
    // side walls (canvas) and the counter's back face, for bottles; the ball
    // physics gets the side walls from the meshes, like the ball toss
    for (const sx of [-1, 1]) {
      this.bw.addStatic(new THREE.Vector3(sx * 1.96 - (sx < 0 ? 0.3 : 0), 0, -1.6),
        new THREE.Vector3(sx * 1.96 + (sx > 0 ? 0.3 : 0), 3, 1.8), { mu: 0.5, e: 0.1, tag: 'canvas' });
    }
    for (const mesh of b.group.children.filter(c => c.geometry?.parameters?.depth === b.depth)) {
      physics.colliderFromMesh(mesh, new THREE.Vector3(0.08, 2.6, b.depth), { restitution: 0.15, friction: 0.6, tag: 'canvas' });
    }
    this.bw.addStatic(new THREE.Vector3(-2, 0, 1.25), new THREE.Vector3(2, 3, 1.9), { mu: 0.5, e: 0.1, tag: 'wood' });
  }

  /** three turned-wood stands with red-and-white painted tops, one mesh */
  #buildStands() {
    const paint = (geo, hex) => {
      const c = new THREE.Color(hex).convertSRGBToLinear();
      const n = geo.attributes.position.count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.deleteAttribute('uv');
      return geo;
    };
    const parts = [];
    // turned post profile (radius, height)
    const prof = [
      [0.0, 0.03], [0.07, 0.03], [0.07, 0.05], [0.045, 0.08], [0.04, 0.2], [0.052, 0.26],
      [0.036, 0.32], [0.034, 0.6], [0.05, 0.66], [0.04, 0.72], [0.06, PED_TOP - PED_T],
      [0.0, PED_TOP - PED_T],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    for (const px of PED_X) {
      parts.push(paint(new THREE.BoxGeometry(0.3, 0.03, 0.3), '#4a2f1a').translate(px, 0.015, PED_Z));
      parts.push(paint(new THREE.LatheGeometry(prof, 12), '#a9763f').translate(px, 0, PED_Z));
      // top board: red with a cream edge band, like a painted show stand
      parts.push(paint(new THREE.BoxGeometry(PED_W, PED_T - 0.012, PED_D), '#c4282f')
        .translate(px, PED_TOP - PED_T / 2 - 0.006, PED_Z));
      parts.push(paint(new THREE.BoxGeometry(PED_W + 0.01, 0.012, PED_D + 0.01), '#f3ead5')
        .translate(px, PED_TOP - 0.006, PED_Z));
      // stand colliders: top board, post, base plate
      this.#addBox(px, PED_TOP - PED_T / 2, PED_Z, PED_W, PED_T, PED_D, { mu: 0.5, e: 0.15, tag: 'wood' });
      this.#addBox(px, (PED_TOP - PED_T) / 2, PED_Z, 0.1, PED_TOP - PED_T, 0.1, { mu: 0.5, e: 0.15, tag: 'wood' });
      this.#addBox(px, 0.015, PED_Z, 0.3, 0.03, 0.3, { mu: 0.5, e: 0.1, tag: 'wood', balls: false });
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts),
      new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.booth.group.add(mesh);
  }

  /**
   * One vertex-coloured lathe bottle shared by all 18 instances: a squat
   * painted milk bottle — white body, red belly band, rolled lip with a red
   * cap, a dark rubber foot. Origin at the base centre, axis +Y.
   */
  static #bottleGeometry() {
    const pts = [
      [0.0, 0.0], [0.044, 0.0], [0.05, 0.007], [0.05, 0.14], [0.048, 0.155],
      [0.043, 0.17], [0.037, 0.185], [0.033, 0.198], [0.033, 0.212], [0.037, 0.215],
      [0.037, 0.231], [0.034, 0.235], [0.0, 0.235],
    ].map(([r, y]) => new THREE.Vector2(r, y * (BOTTLE_H / 0.235)));
    const geo = new THREE.LatheGeometry(pts, 18);
    geo.deleteAttribute('uv');
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const white = new THREE.Color('#fbf8f0').convertSRGBToLinear();
    const red = new THREE.Color('#d0262c').convertSRGBToLinear();
    const foot = new THREE.Color('#2a2a30').convertSRGBToLinear();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / BOTTLE_H;
      let c = white;
      if (y < 0.03) c = foot;
      else if ((y > 0.46 && y < 0.58) || y > 0.905) c = red;
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    return geo;
  }

  #buildBottles() {
    const mesh = new THREE.InstancedMesh(
      MilkBottlesGame.#bottleGeometry(),
      // satin enamel over metal: catches the env map without looking glassy
      // (a faint emissive lift keeps the white enamel reading white in the
      // dim back of the stall, where no tent light reaches)
      shiny({ vertexColors: true, roughness: 0.3, metalness: 0.15, envIntensity: 0.9, emissive: 0x262422 }),
      PED_X.length * SLOTS.length,
    );
    mesh.frustumCulled = false;   // instances roam the whole stall
    this.booth.group.add(mesh);
    this.bottleMesh = mesh;
    for (let s = 0; s < PED_X.length; s++) {
      for (let k = 0; k < SLOTS.length; k++) {
        const body = this.bw.addBottle(BOTTLE_MASS);
        const bottle = {
          body, stand: s, slot: k, index: this.bottles.length,
          pitch: MilkBottlesAudio.bottlePitch(this.bottles.length),
          home: new THREE.Vector3(),   // base position of its seat this round
          off: false, lastSnd: -1, job: null, parkPending: false,
        };
        this.bottles.push(bottle);
      }
    }
    for (const b of this.bottles) this.#seat(b, true);
  }

  /** world-local base position for a bottle's seat (fresh jitter) */
  #seatPos(b, out) {
    const slot = SLOTS[b.slot];
    // jitter stays inside what the row below can carry
    return out.set(
      PED_X[b.stand] + slot.x + (Math.random() - 0.5) * JITTER,
      PED_TOP + slot.row * BOTTLE_H,
      PED_Z + (Math.random() - 0.5) * JITTER,
    );
  }

  /** place a bottle at rest on its seat; supporters from the slot graph */
  #seat(b, fresh) {
    if (fresh) this.#seatPos(b, b.home);
    else b.home.y = PED_TOP + SLOTS[b.slot].row * BOTTLE_H;
    b.body.placeAt(b.home);
    for (const j of SLOTS[b.slot].sup) b.body.addSupporter(this.bottles[b.stand * SLOTS.length + j].body);
    b.off = false;
    this._dirty = true;
  }

  /** gantry beam with a trolley, cable and neck clamp per stand */
  #buildHoist() {
    const g = this.booth.group;
    const steel = shiny({ color: 0x3b4150, metalness: 0.6, roughness: 0.45 });
    const beamParts = [
      new THREE.BoxGeometry(3.86, 0.07, 0.1).translate(0, BEAM_Y + 0.035, PED_Z),
      new THREE.BoxGeometry(3.86, 0.012, 0.16).translate(0, BEAM_Y + 0.006, PED_Z),
      new THREE.BoxGeometry(3.86, 0.012, 0.16).translate(0, BEAM_Y + 0.064, PED_Z),
    ];
    for (const sx of [-1, 1]) {
      // brackets bolting the beam to the side walls
      beamParts.push(new THREE.BoxGeometry(0.06, 0.3, 0.18).translate(sx * 1.92, BEAM_Y - 0.05, PED_Z));
    }
    const beam = new THREE.Mesh(mergeGeometries(beamParts), steel);
    g.add(beam);
    this.#addBox(0, BEAM_Y + 0.035, PED_Z, 3.86, 0.07, 0.16, { tag: 'metal', ballRestitution: 0.35 });

    const n = PED_X.length;
    // trolley: a small yellow carriage with its winch drum
    const trolleyGeo = mergeGeometries([
      new THREE.BoxGeometry(0.16, 0.05, 0.2).translate(0, -0.02, 0),
      new THREE.CylinderGeometry(0.03, 0.03, 0.12, 10).rotateZ(Math.PI / 2).translate(0, -0.06, 0),
    ]);
    this.trolleys = new THREE.InstancedMesh(trolleyGeo,
      shiny({ color: 0xf2b630, metalness: 0.3, roughness: 0.4 }), n);
    // cable: unit length hanging down -Y from its origin
    this.cables = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.004, 0.004, 1, 5).translate(0, -0.5, 0),
      new THREE.MeshLambertMaterial({ color: 0x23252b }), n);
    // clamp: a collar ring with two jaws that close round a bottle lip
    const clampGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.018, 0.022, 0.03, 10).translate(0, 0.015, 0),
      new THREE.TorusGeometry(0.043, 0.007, 6, 16).rotateX(Math.PI / 2).translate(0, -0.012, 0),
      new THREE.BoxGeometry(0.012, 0.04, 0.02).translate(0.045, -0.03, 0),
      new THREE.BoxGeometry(0.012, 0.04, 0.02).translate(-0.045, -0.03, 0),
    ].map(geo => { geo.deleteAttribute('uv'); return geo; }));
    this.clamps = new THREE.InstancedMesh(clampGeo, steel, n);
    for (const m of [this.trolleys, this.cables, this.clamps]) {
      m.frustumCulled = false;
      g.add(m);
    }
    for (let i = 0; i < n; i++) {
      const hoist = {
        index: i, homeX: PED_X[i], x: PED_X[i],
        end: new THREE.Vector3(PED_X[i], TROLLEY_Y - IDLE_DROP, PED_Z),
        queue: [], job: null,
      };
      this.hoists.push(hoist);
      this.#syncHoist(hoist);
    }
  }

  /**
   * Counter tray the balls live in + the return spout beside it. Both sit
   * left of centre: the middle stand is dead ahead of the throw line, and
   * the spout must never stand between the player and a stack.
   */
  #buildTrayAndChute() {
    const g = this.booth.group;
    const h = this.booth.counterHeight;
    const { physics } = this.deps.world;
    const tx = TRAY_X, tz = 1.5;
    const wallSpecs = [[0, -0.21, 0.86, 0.04], [0, 0.21, 0.86, 0.04], [-0.41, 0, 0.04, 0.46], [0.41, 0, 0.04, 0.46]];
    const trayGeo = mergeGeometries(wallSpecs.map(([x, z, sx, sz]) =>
      new THREE.BoxGeometry(sx, 0.12, sz).translate(tx + x, h + 0.06, tz + z)));
    g.add(new THREE.Mesh(trayGeo, new THREE.MeshLambertMaterial({ color: 0x2b4a7a })));
    for (const [x, z, sx, sz] of wallSpecs) {
      physics.addCollider(new BoxCollider(
        this.#localToWorldNew(tx + x, h + 0.06, tz + z),
        new THREE.Vector3(sx / 2, 0.06, sz / 2), this._quat, { restitution: 0.2, tag: 'wood' }));
    }
    this.trayCenter = this.#localToWorldNew(tx, h + 0.1, tz);

    // return spout: housing + angled pipe whose mouth pours into the tray
    const mouthLocal = new THREE.Vector3(tx - 0.33, h + 0.22, 1.5);
    const spoutGeo = mergeGeometries([
      new THREE.BoxGeometry(0.14, 0.34, 0.16).translate(tx - 0.49, h + 0.17, 1.44),
      new THREE.CylinderGeometry(0.06, 0.07, 0.3, 12).rotateZ(0.85).translate(tx - 0.41, h + 0.28, 1.48),
      new THREE.TorusGeometry(0.06, 0.012, 8, 16).rotateX(Math.PI / 2 - 0.85)
        .translate(mouthLocal.x, mouthLocal.y, mouthLocal.z),
    ].map(geo => { geo.deleteAttribute('uv'); return geo; }));
    g.add(new THREE.Mesh(spoutGeo, shiny({ color: 0xaab0c2, metalness: 0.75, roughness: 0.42 })));
    this.chuteMouthLocal = mouthLocal;
  }

  /** sloped-floor sweep + grate that swallows balls and feeds the spout */
  #buildGutter() {
    const { physics } = this.deps.world;
    const grate = new THREE.Mesh(
      new THREE.BoxGeometry(3.85, 0.04, 0.3),
      new THREE.MeshLambertMaterial({ color: 0x1d1d26 }),
    );
    grate.position.set(0, 0.021, -1.18);
    this.booth.group.add(grate);
    physics.addZone(new ForceZone(
      this.#localToWorldNew(0, 0.15, 0.1),
      new THREE.Vector3(1.95, 0.18, 1.2),
      this._quat,
      this.#localDir(0, 0, -2.2),
      { maxSpeed: 1.4 },
    ));
    physics.addZone(new ForceZone(
      this.#localToWorldNew(0, 0.09, -1.2),
      new THREE.Vector3(1.95, 0.14, 0.2),
      this._quat,
      new THREE.Vector3(0, 0, 0),
      { onEnter: (body) => this.#swallowBall(body) },
    ));
  }

  #spawnBalls(grabbables, audio, world) {
    const geo = new THREE.SphereGeometry(BALL_RADIUS, 16, 12);
    const mat = shiny({ map: baseballTexture(), roughness: 0.55 });
    for (let i = 0; i < BALL_COUNT; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, 0);
      world.scene.add(mesh);
      this.deps.shadows?.track(mesh, { radius: BALL_RADIUS * 1.5, strength: 0.85 });
      const body = new SphereBody(mesh, BALL_RADIUS, {
        // a hard-core ball: a little more life than the clown booth's
        // sandbags, still dead enough to land with a thump
        restitution: 0.38, friction: 0.45, rollFriction: 1.0,
        linearDamping: 0.04, tag: 'ball', gravityScale: 0.95,
      });
      world.physics.addBody(body);
      let lastSound = 0;
      body.onImpact = (speed, tag) => {
        if (this._now - lastSound < 0.09 || tag === 'ball') return;
        lastSound = this._now;
        mesh.getWorldPosition(_v3);
        if (tag === 'canvas') this.sfx.padWhump(_v3, speed);
        else this.sfx.ballSurface(_v3, speed, tag);
      };
      const ball = {
        mesh, body,
        proxy: this.bw.addBall(BALL_RADIUS, BALL_MASS),
        prev: new THREE.Vector3(), hasPrev: false,
        roll: audio.createRollLoop(mesh),
        stuckTime: 0,
        grab: grabbables.add(mesh, {
          radius: BALL_RADIUS + 0.03, body,
          throwBoost: 1.8,
          holdOffset: { palm: BALL_RADIUS + 0.015, fingers: 0.015 },
          holdCurl: 0.66,
          onThrow: (vel) => { if (vel.length() > 1) this.tryStart(); },
        }),
      };
      this.balls.push(ball);
      body.warp(this.trayCenter.clone().add(this.#localDir((i % 3 - 1) * 0.14, 0.05, i > 2 ? 0.09 : -0.09)));
    }
  }

  /* --------------------------------------------------------- gameplay ---- */

  onRoundStart() {
    this.booth.scoreboard.setStatus('KNOCK EM CLEAN OFF!');
    // bottles knocked before the round (a stray drop) stay knocked but
    // can't pay out; stands already clear can't earn their bonus either
    for (let s = 0; s < PED_X.length; s++) this._standCleared[s] = this.#standClear(s);
  }

  onRoundEnd(reason) {
    this.booth.scoreboard.setStatus(
      reason === 'cleared' ? 'ALL CLEAR! PRESS RESET' : 'TIME UP! PRESS RESET');
  }

  /** RESET: recall the balls, then the hoist restacks every knocked bottle */
  onResetRound() {
    this.booth.scoreboard.setStatus('RESTACKING…');
    this._pendingReturns.length = 0;
    this._dispenseQueue.length = 0;
    let slot = 0;
    for (const ball of this.balls) {
      if (ball.grab.heldBy) continue;
      ball.body.enabled = false;
      ball.mesh.visible = false;
      ball.grab.enabled = false;
      ball.hasPrev = false;
      this._dispenseQueue.push({ ball, at: this._now + 0.4 + slot * 0.35 });
      slot++;
    }
    // a reset pressed mid-restack starts over from wherever things are
    for (const h of this.hoists) {
      if (h.job) this.#dropJob(h);
      h.queue.length = 0;
    }
    for (const b of this.bottles) b.parkPending = false;
    this._reset = { phase: 'settle', t: 0 };
  }

  #standClear(s) {
    for (let k = 0; k < SLOTS.length; k++) if (!this.bottles[s * SLOTS.length + k].off) return false;
    return true;
  }

  onUpdate(dt, t) {
    this._now = t;
    this.#runQueue(this._dispenseQueue, t);
    this.#runQueue(this._pendingReturns, t);

    // advance the bottles by exactly the time the ball physics advanced
    // this frame, so a ball's path and the bottles it meets share one clock
    const simDt = this.#physicsTime(dt);
    if (simDt > 0) {
      this.#feedBalls();
      this.bw.step(simDt);
      this.#readBackBalls();
      this._simTime += simDt;
    }

    if (this._reset) this.#updateReset(dt);
    for (const h of this.hoists) this.#updateHoist(h, dt);

    this.#bottleSounds();
    this.#syncBottles();
    if (!this._reset) this.#checkOff();
    this.#updateBallAudio();
    this.#sweepStuckBalls(dt);
  }

  /** pop balls whose time in the return pipe is up */
  #runQueue(q, t) {
    for (let i = q.length - 1; i >= 0; i--) {
      if (t >= q[i].at) { this.#dispense(q[i].ball); q.splice(i, 1); }
    }
  }

  /**
   * Mirror of World's fixed-step accumulator (same dt in, same arithmetic,
   * so the same number of 90 Hz steps out): how much simulated time the
   * main physics covered this frame — 0 on a frame where it took no step,
   * and capped when the frame rate sags, exactly as the balls are.
   */
  #physicsTime(dt) {
    const step = this.deps.world.PHYS_DT;
    this._acc += dt;
    let n = 0;
    while (this._acc >= step && n < 4) { this._acc -= step; n++; }
    if (this._acc > step) this._acc = 0;
    return n * step;
  }

  /** hand every free ball's path this frame to the bottle solver */
  #feedBalls() {
    for (const ball of this.balls) {
      const p = ball.proxy;
      const b = ball.body;
      if (!b.enabled || ball.grab.heldBy) { p.active = false; ball.hasPrev = false; continue; }
      this.#toLocal(b.position, p.to);
      if (!ball.hasPrev) ball.prev.copy(p.to);
      p.from.copy(ball.prev);
      p.active = this.#inRegion(p.from) || this.#inRegion(p.to);
      if (p.active) {
        p.vel.copy(b.velocity).applyQuaternion(this._invQuat);
        p.pos.copy(p.from);
      } else {
        ball.prev.copy(p.to);
        ball.hasPrev = true;
      }
    }
  }

  #inRegion(v) {
    return v.x > REGION_MIN.x && v.x < REGION_MAX.x && v.y > REGION_MIN.y &&
      v.y < REGION_MAX.y && v.z > REGION_MIN.z && v.z < REGION_MAX.z;
  }

  /** balls the bottles deflected get their new course written back */
  #readBackBalls() {
    for (const ball of this.balls) {
      const p = ball.proxy;
      if (!p.active) continue;
      if (p.diverged) {
        const b = ball.body;
        this.#toWorld(p.pos, b.position);
        b.velocity.copy(p.vel).applyQuaternion(this._quat);
        b.object.position.copy(b.position);
        b.wake();
      }
      if (p.impSpeed > 0.4) {
        this.#toWorld(p.impPoint, _v3);
        const bottle = p.impBottle ? this.bottles[p.impBottle.index] : null;
        this.sfx.ballStrike(_v3, p.impSpeed, bottle ? bottle.pitch : 420);
        if (bottle) bottle.lastSnd = this._now; // the strike voices that bottle too
      }
      p.impSpeed = 0;
      ball.prev.copy(p.diverged ? p.pos : p.to);
      ball.hasPrev = true;
    }
  }

  /** each bottle's strongest contact this frame becomes one sound */
  #bottleSounds() {
    let budget = 5;
    for (const b of this.bottles) {
      const body = b.body;
      const s = body.impSpeed;
      if (s <= 0) continue;
      body.impSpeed = 0;
      if (budget <= 0 || this._now - b.lastSnd < 0.07) continue;
      if (body.impKind === 'ball') continue; // voiced by the ball strike
      b.lastSnd = this._now;
      budget--;
      this.#toWorld(body.impPoint, _v3);
      switch (body.impKind) {
        case 'bottle': this.sfx.bottleClank(_v3, s, b.pitch); break;
        case 'wood': this.sfx.bottleWood(_v3, s, b.pitch); break;
        case 'floor': this.sfx.bottleFloor(_v3, s, b.pitch); break;
        default: this.sfx.padWhump(_v3, s); break;
      }
    }
  }

  /** instance matrices for bottles that moved */
  #syncBottles() {
    let any = this._dirty;
    for (let i = 0; i < this.bottles.length; i++) {
      const body = this.bottles[i].body;
      if (body.state === 'asleep' && !this._dirty) continue;
      body.getBase(_v1);
      _m1.compose(_v1, body.quat, _s1.set(1, 1, 1));
      this.bottleMesh.setMatrixAt(i, _m1);
      any = true;
    }
    if (any) this.bottleMesh.instanceMatrix.needsUpdate = true;
    this._dirty = false;
  }

  /** bottles clean off their stand score; whole stands and all-clear bonus */
  #checkOff() {
    for (const b of this.bottles) {
      if (b.off || b.body.pos.y >= OFF_Y) continue;
      b.off = true;
      if (this.state !== 'running') continue;
      this.addScore(BOTTLE_POINTS, this.#toWorld(b.body.pos, new THREE.Vector3()));
      const s = b.stand;
      if (!this._standCleared[s] && this.#standClear(s)) {
        this._standCleared[s] = true;
        this.addScore(STAND_BONUS, this.#localToWorldNew(PED_X[s], PED_TOP + 0.35, PED_Z));
        if (this._standCleared.every(Boolean)) {
          this.addScore(CLEAR_BONUS, this.#localToWorldNew(0, PED_TOP + 0.6, PED_Z));
          this.endRound('cleared');
        }
      }
    }
  }

  /* ------------------------------------------------------------ reset ---- */

  #updateReset(dt) {
    const r = this._reset;
    r.t += dt;
    if (r.phase === 'settle') {
      // let whatever is still tumbling come to rest (briefly), then plan
      const moving = this.bottles.some(b => b.body.state === 'awake');
      if (moving && r.t < 2) return;
      for (const b of this.bottles) if (b.body.state === 'awake') b.body.sleep();
      this.#planRestack();
      r.phase = 'work';
      return;
    }
    // fail-safe: a restack that somehow can't finish snaps into place
    if (r.t > 25 && !r.snapped) {
      r.snapped = true;
      for (const h of this.hoists) { if (h.job) this.#dropJob(h); h.queue.length = 0; }
      for (const b of this.bottles) this.#seat(b, true);
    }
    const busy = this.hoists.some(h => h.job || h.queue.length);
    if (busy) return;
    if (this._dispenseQueue.length || this._pendingReturns.length) return;
    for (const b of this.bottles) {
      b.body.noWake = false;
      b.parkPending = false;
      b.off = false;
    }
    this._standCleared.fill(false);
    this._reset = null;
    this.finishReset();
  }

  /**
   * Work out what the hoist has to move. A bottle is "disturbed" if it has
   * left its seat by more than a centimetre or tipped at all; anything
   * whose seat rests on a disturbed seat is disturbed too. Undisturbed
   * bottles are pinned where they stand. Disturbed bottles still up at
   * stand-top level (lying on a stand, perched in the wreckage) are first
   * lifted off and laid on the floor behind; then each stand is rebuilt
   * bottom row first.
   */
  #planRestack() {
    const per = SLOTS.length;
    const disturbed = new Array(this.bottles.length).fill(false);
    for (const b of this.bottles) {
      const body = b.body;
      body.getBase(_v1);
      _v2.set(0, 1, 0).applyQuaternion(body.quat);
      const dx = _v1.x - b.home.x, dz = _v1.z - b.home.z;
      const dy = _v1.y - (PED_TOP + SLOTS[b.slot].row * BOTTLE_H);
      if (dx * dx + dz * dz > 0.012 * 0.012 || Math.abs(dy) > 0.006 || _v2.y < 0.995) {
        disturbed[b.index] = true;
      }
    }
    for (let s = 0; s < PED_X.length; s++) {
      for (let k = 0; k < per; k++) {
        if (SLOTS[k].sup.some(j => disturbed[s * per + j])) disturbed[s * per + k] = true;
      }
    }
    const park = [];
    for (const b of this.bottles) {
      b.body.noWake = !disturbed[b.index];
      if (!disturbed[b.index]) continue;
      const body = b.body;
      body.getBase(_v1);
      _v2.set(0, 1, 0).applyQuaternion(body.quat);
      if (body.pos.y < OFF_Y) continue;      // already down in the stall
      // a bottom-row bottle still standing on its own stand only needs
      // squaring up — no trip to the floor
      const standingOwn = SLOTS[b.slot].row === 0 && _v2.y > 0.98 &&
        Math.abs(_v1.y - PED_TOP) < 0.01 && Math.abs(_v1.x - PED_X[b.stand]) < PED_W / 2;
      if (standingOwn) continue;
      park.push(b);
    }
    // top of the heap first, each handled by the hoist over it
    park.sort((a, b) => b.body.pos.y - a.body.pos.y);
    const spotsUsed = [0, 0, 0];
    for (const b of park) {
      const h = this.#nearestHoist(b.body.pos.x);
      const spot = spotsUsed[h.index]++;
      b.parkPending = true;
      h.queue.push({
        bottle: b, kind: 'park',
        // laid on its side on the floor behind the stand, side by side
        target: new THREE.Vector3(PED_X[h.index] - 0.3 + (spot % 6) * 0.12, BOTTLE_R, PED_Z - 0.2),
        quat: _lying,
      });
    }
    for (let s = 0; s < PED_X.length; s++) {
      for (let k = 0; k < per; k++) {
        const b = this.bottles[s * per + k];
        if (!disturbed[b.index]) continue;
        this.hoists[s].queue.push({ bottle: b, kind: 'place', target: null, quat: null });
      }
    }
  }

  #nearestHoist(x) {
    let best = this.hoists[0];
    for (const h of this.hoists) if (Math.abs(h.homeX - x) < Math.abs(best.homeX - x)) best = h;
    return best;
  }

  /* ------------------------------------------------------------ hoist ---- */

  /**
   * A hoist job runs through reach (cable down to the neck) → lift (up to
   * carry height, swinging toward its final attitude) → carry (trolley
   * runs along the beam) → lower → release. The bottle is a kinematic body
   * while it hangs, so loose bottles it brushes get shoved aside.
   */
  #updateHoist(h, dt) {
    if (!h.job && h.queue.length) this.#startNextJob(h);
    const job = h.job;
    if (!job) {
      // idle: trolley drifts home, cable reels in
      h.x += (h.homeX - h.x) * Math.min(1, dt * 3);
      _v1.set(h.x, TROLLEY_Y - IDLE_DROP, PED_Z);
      h.end.lerp(_v1, Math.min(1, dt * 6));
      this.#syncHoist(h);
      return;
    }
    const b = job.bottle;
    const body = b.body;
    job.t += dt;
    const durs = job.durs;
    if (job.phase === 0) {          // reach down to the neck
      const k = ease(Math.min(1, job.t / durs[0]));
      h.x = THREE.MathUtils.lerp(job.trolleyFrom, this.#trolleyFor(h, job.start.x), k);
      this.#attachPoint(job.start, job.startQuat, _v1);
      h.end.lerpVectors(job.endFrom, _v1, k);
      if (job.t >= durs[0]) {
        job.phase = 1; job.t = 0;
        body.state = 'kinematic';
        body.vel.set(0, 0, 0); body.w.set(0, 0, 0);
        this.#toWorld(_v1, _v2);
        this.sfx.clampGrab(_v2);
        this.sfx.winch(_v2, durs[1] + durs[2] + durs[3]);
      }
    } else if (job.phase <= 3) {
      const k = ease(Math.min(1, job.t / durs[job.phase]));
      if (job.phase === 1) {        // lift (dragged clear of a stand top first)
        const kd = Math.min(1, k / 0.3), ku = Math.max(0, (k - 0.3) / 0.7);
        _v1.lerpVectors(job.start, job.liftFrom, kd);
        _v1.y = THREE.MathUtils.lerp(_v1.y, CARRY_Y, ku);
        _q1.slerpQuaternions(job.startQuat, job.quat, ku);
      } else if (job.phase === 2) { // carry
        _v1.set(THREE.MathUtils.lerp(job.liftFrom.x, job.target.x, k), CARRY_Y,
          THREE.MathUtils.lerp(job.liftFrom.z, job.target.z, k));
        _q1.copy(job.quat);
      } else {                      // lower onto the seat
        _v1.set(job.target.x, THREE.MathUtils.lerp(CARRY_Y, job.target.y, k), job.target.z);
        _q1.copy(job.quat);
      }
      this.#poseKinematic(body, _v1, _q1, dt);
      h.x = this.#trolleyFor(h, _v1.x);
      this.#attachPoint(_v1, _q1, h.end);
      if (job.t >= durs[job.phase]) { job.phase++; job.t = 0; }
    } else {                        // release
      this.#finishJob(h);
    }
    this.#syncHoist(h);
  }

  #startNextJob(h) {
    // jobs run in order, but a bottle another hoist is still parking, or
    // one still rolling, has to wait its turn
    const job = h.queue[0];
    const b = job.bottle;
    if (b.job || (job.kind === 'place' && b.parkPending) || b.body.state === 'awake') return;
    h.queue.shift();
    if (job.kind === 'place') {
      this.#seatPos(b, b.home);
      job.target = b.home.clone();
      job.quat = new THREE.Quaternion();
    }
    job.start = b.body.getBase(new THREE.Vector3());
    job.startQuat = b.body.quat.clone();
    // a bottle that rolled in under a stand's top board is slid out
    // backwards along the floor before it goes up, never through the board
    job.liftFrom = job.start.clone();
    for (const px of PED_X) {
      if (job.start.y < PED_TOP && Math.abs(job.start.x - px) < PED_W / 2 + 0.08 &&
          Math.abs(job.start.z - PED_Z) < PED_D / 2 + 0.08) {
        job.liftFrom.z = PED_Z - PED_D / 2 - 0.12;
      }
    }
    job.trolleyFrom = h.x;
    job.endFrom = h.end.clone();
    job.phase = 0;
    job.t = 0;
    const reach = h.end.distanceTo(this.#attachPoint(job.start, job.startQuat, _v1));
    const travel = Math.hypot(job.target.x - job.liftFrom.x, job.target.z - job.liftFrom.z);
    job.durs = [
      0.18 + reach * 0.22,                         // reach
      0.16 + (CARRY_Y - job.start.y) * 0.22,       // lift
      0.12 + travel * 0.28,                        // carry
      0.12 + (CARRY_Y - job.target.y) * 0.2,       // lower
    ];
    b.job = job;
    h.job = job;
  }

  #finishJob(h) {
    const job = h.job;
    const b = job.bottle;
    b.job = null;
    h.job = null;
    const body = b.body;
    if (job.kind === 'place') {
      this.#seat(b, false);
      body.noWake = true;   // pinned until the whole restack is done
      this.#toWorld(job.target, _v2);
      this.sfx.setDown(_v2, b.pitch);
    } else {
      // laid down awake, so it shoulders aside anything already lying there
      body.placeAt(job.target, job.quat);
      body.state = 'awake';
      b.parkPending = false;
      this.#toWorld(job.target, _v2);
      this.sfx.bottleFloor(_v2, 0.6, b.pitch);
    }
    this._dirty = true;
  }

  /** abandon a job mid-flight: the bottle simply drops from the clamp */
  #dropJob(h) {
    const b = h.job.bottle;
    b.job = null;
    b.parkPending = false;
    if (b.body.state === 'kinematic') {
      b.body.state = 'awake';
      b.body.vel.set(0, 0, 0);
    }
    h.job = null;
  }

  #trolleyFor(h, x) {
    return THREE.MathUtils.clamp(x, Math.max(-1.82, h.homeX - TROLLEY_REACH), Math.min(1.82, h.homeX + TROLLEY_REACH));
  }

  /** the clamp grips the bottle at its lip */
  #attachPoint(base, quat, out) {
    _v3.set(0, BOTTLE_H, 0).applyQuaternion(quat);
    return out.copy(base).add(_v3);
  }

  /** drive a carried bottle: pose from its base + velocity for contacts */
  #poseKinematic(body, base, quat, dt) {
    _v2.set(0, 1, 0).applyQuaternion(quat);
    _v3.copy(base).addScaledVector(_v2, COM_Y);
    if (dt > 0) body.vel.subVectors(_v3, body.pos).divideScalar(dt);
    body.pos.copy(_v3);
    body.quat.copy(quat);
  }

  #syncHoist(h) {
    const i = h.index;
    _v1.set(h.x, BEAM_Y, PED_Z);
    _m1.makeTranslation(_v1.x, _v1.y, _v1.z);
    this.trolleys.setMatrixAt(i, _m1);
    _v2.set(h.x, TROLLEY_Y, PED_Z);
    _v3.subVectors(h.end, _v2);
    const len = Math.max(0.02, _v3.length());
    _q1.setFromUnitVectors(DOWN, _v3.divideScalar(len));
    _m1.compose(_v2, _q1, _s1.set(1, len, 1));
    this.cables.setMatrixAt(i, _m1);
    _m1.compose(h.end, _q1, _s1.set(1, 1, 1));
    this.clamps.setMatrixAt(i, _m1);
    this.trolleys.instanceMatrix.needsUpdate = true;
    this.cables.instanceMatrix.needsUpdate = true;
    this.clamps.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------------ balls ---- */

  #swallowBall(body) {
    const ball = this.balls.find(b => b.body === body);
    if (!ball || !body.enabled) return;
    body.enabled = false;
    ball.mesh.visible = false;
    ball.grab.enabled = false;
    ball.hasPrev = false;
    this.deps.audio.play('thud', { at: ball.mesh.getWorldPosition(_v1), volume: 0.4, rate: 1.05 });
    this._pendingReturns.push({ ball, at: this._now + 1.6 });
  }

  #dispense(ball) {
    const mouth = this.#toWorld(this.chuteMouthLocal, _v1);
    ball.mesh.visible = true;
    ball.grab.enabled = true;
    ball.body.enabled = true;
    ball.body.warp(mouth);
    ball.hasPrev = false;
    ball.body.velocity.copy(this.#localDir(0.6, 0.15, 0));
    this.deps.audio.play('tick', { at: mouth, volume: 0.35, rate: 0.85, jitter: 0.15 });
  }

  /** watchdog: a ball at rest anywhere in the stall goes back down the pipe */
  #sweepStuckBalls(dt) {
    for (const ball of this.balls) {
      const b = ball.body;
      if (!b.enabled || ball.grab.heldBy) { ball.stuckTime = 0; continue; }
      const still = b.asleep || b.velocity.lengthSq() < 0.01;
      const local = this.#toLocal(b.position, _v1);
      if (still && local.z < 0.5) {
        ball.stuckTime += dt;
        if (ball.stuckTime > 3) { ball.stuckTime = 0; this.#swallowBall(b); }
      } else {
        ball.stuckTime = 0;
      }
    }
  }

  #updateBallAudio() {
    for (const ball of this.balls) {
      const b = ball.body;
      const speed = Math.hypot(b.velocity.x, b.velocity.z);
      const rolling = b.enabled && b.grounded && !b.asleep && speed > 0.15;
      ball.roll.set(rolling ? Math.min(1, speed / 2.5) : 0, speed);
    }
  }
}
