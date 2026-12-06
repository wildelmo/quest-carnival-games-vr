import * as THREE from 'three';

/**
 * milkBottlePhysics — the small rigid-body solver behind the MILK BOTTLES
 * booth.
 *
 * The house Physics only does spheres against static boxes, and a milk
 * bottle has to do things a sphere cannot: stand on a flat base, bridge two
 * bottle mouths in a pyramid, tip over an edge, roll on its side. So, like
 * the ring toss's rigid ring, the bottles get their own tiny solver, run in
 * booth-local space (every static surface is axis-aligned there).
 *
 * SHAPE. A bottle is a stack of four spheres along its axis (the body and
 * neck — cheap side contacts, and lying bottles roll on them) plus two
 * rings of probe points: twelve round the base edge and eight round the
 * mouth. The rings are what make the flat faces flat: a probe against a
 * plane, or against another bottle's base/mouth disc, gives the face
 * contacts that let a bottle stand, rock back onto its base when tipped a
 * little, and let a bottle in the row above sit across two mouths. Each
 * bottle carries its weight low (a lead-weighted base, like the real
 * carnival props) so a light tap rocks it and it settles.
 *
 * SOLVER. Sequential impulses with Coulomb friction over contacts gathered
 * fresh each substep; speculative contacts keep resting contact quiet, and
 * penetration is fixed with split impulses (pseudo-velocities that move
 * bodies apart without adding bounce energy).
 *
 * SLEEP IS THE STABILITY. Stacking is where homemade rigid bodies fall
 * apart — iterative solvers creep and jitter in tall piles. So bottles
 * REST KINEMATICALLY: an asleep bottle is not integrated at all and acts
 * as an immovable body to anything touching it. It only wakes when
 * something actually disturbs it:
 *   - a ball or moving bottle strikes it faster than a few cm/s, or digs in
 *   - a bottle it was resting on (its recorded supporters) moves away
 * and it goes back to sleep once it has been still for a moment, recording
 * whatever it now rests on. An untouched pyramid is therefore bit-for-bit
 * frozen however long it stands, and a disturbed one only simulates the
 * bottles that are actually involved.
 *
 * BALLS stay SphereBodies in the main physics (walls, floor, the return
 * gutter all keep working). Each frame the game hands the solver every
 * nearby ball's path for the frame; the solver sweeps it through its
 * substeps as a mass-carrying proxy, so a fast ball cannot tunnel through a
 * bottle, and a ball the bottles deflected is written back to its body.
 *
 * Everything is preallocated; step() allocates nothing.
 */

// ---- bottle geometry (metres, measured up the axis from the base) --------
export const BOTTLE_H = 0.235;
export const BOTTLE_R = 0.05;
export const COM_Y = 0.082;           // weighted base: the mass sits low
const TOP_FACE_R = 0.036;             // the rolled lip's outer radius
const BASE_FACE_R = 0.05;
const SPHERES = [                     // [height above base, radius]
  [0.050, 0.050],
  [0.100, 0.050],
  [0.145, 0.047],
  [0.195, 0.034],
];
const NS = SPHERES.length;
const BASE_RIM_N = 12, BASE_RIM_R = 0.047;
const TOP_RIM_N = 8, TOP_RIM_R = 0.033;
const NR = BASE_RIM_N + TOP_RIM_N;
const PROBE_R = 0.003;
const FACE_DEPTH = 0.03;              // how far under a face still counts as on it
const BOUND_R = Math.hypot(BOTTLE_H / 2, BOTTLE_R) + 0.006;

// body-frame probe offsets relative to the centre of mass
const SPH_LOCAL = SPHERES.map(([y, r]) => [y - COM_Y, r]);
const RIM_LOCAL = [];
for (let i = 0; i < BASE_RIM_N; i++) {
  const a = (i / BASE_RIM_N) * Math.PI * 2;
  RIM_LOCAL.push([Math.cos(a) * BASE_RIM_R, PROBE_R - COM_Y, Math.sin(a) * BASE_RIM_R]);
}
for (let i = 0; i < TOP_RIM_N; i++) {
  const a = ((i + 0.5) / TOP_RIM_N) * Math.PI * 2;
  RIM_LOCAL.push([Math.cos(a) * TOP_RIM_R, BOTTLE_H - PROBE_R - COM_Y, Math.sin(a) * TOP_RIM_R]);
}

// ---- solver tuning --------------------------------------------------------
const GRAVITY = 9.81;
const MAX_SUBSTEP = 1 / 200;
const MAX_SUBSTEPS = 9;               // only reached when the frame rate sags (World caps at 4 steps)
const ITERATIONS = 10;
const SPECULATIVE = 0.003;            // contacts gathered this far before touching
const SLOP = 0.0008;
const BETA = 0.25;
const MAX_PUSH = 0.6;                 // m/s cap on penetration recovery
const RESTITUTION_MIN = 0.6;          // slower approaches never bounce
const WAKE_SPEED = 0.06;              // approach that wakes a sleeper (m/s)
const WAKE_DEPTH = 0.004;
const WAKE_SLIP = 0.1;                // sliding speed at a touching contact that wakes
const SUPPORT_MOVE = 0.0025;          // supporter drift that wakes a dependant
const SLEEP_V = 0.035, SLEEP_W = 0.4, SLEEP_TIME = 0.45;
const AXIAL_ROLL_DAMP = 2.2;          // rolling resistance on the bottle's own axis
const MAX_V = 9, MAX_W = 35;
const MAX_CONTACTS = 900;
const IMPACT_MIN = 0.3;               // approach speed that makes a sound

// contact material pairs
export const MAT = {
  bottle: { mu: 0.3, e: 0.18 },
  // base-on-mouth: smooth rolled rims, they slide where bodies grip
  face:   { mu: 0.12 },
  ball:   { mu: 0.22, e: 0.32 },
};

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _rv = new THREE.Vector3();
const ZERO = new THREE.Vector3();   // a ball proxy's (absent) spin

/* ------------------------------------------------------------- bodies ---- */

export class RigidBottle {
  constructor(index, mass) {
    this.index = index;
    this.isBall = false;
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.w = new THREE.Vector3();
    this.vP = new THREE.Vector3();
    this.wP = new THREE.Vector3();
    this.mass = mass;
    // solid-cylinder inertia about the CoM — close enough for a fat bottle
    const r = 0.046, h = BOTTLE_H;
    const ixx = mass * (3 * r * r + h * h) / 12;
    const iyy = mass * r * r / 2;
    this.invIb = new THREE.Vector3(1 / ixx, 1 / iyy, 1 / ixx);
    this.invI = new Float64Array(9);  // world (booth-local) inverse inertia
    this.invM = 0;                    // effective (0 unless awake)
    this.inertiaOn = false;
    /** 'asleep' | 'awake' | 'kinematic' */
    this.state = 'asleep';
    /** reset uses this to pin restacked bottles while the hoist works */
    this.noWake = false;
    this.sleepT = 0;
    this.touching = false;
    // world-space (booth-local) probe cache, refreshed per substep
    this.up = new THREE.Vector3(0, 1, 0);
    this.base = new THREE.Vector3();
    this.mid = new THREE.Vector3();
    this.sph = new Float64Array(NS * 3);
    this.rim = new Float64Array(NR * 3);
    // what this bottle was resting on when it fell asleep
    this.sup = [null, null, null, null];
    this.supPos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this.supUp = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this.nSup = 0;
    // strongest impact this frame, read and cleared by the game for sound
    this.impSpeed = 0;
    this.impKind = '';
    this.impPoint = new THREE.Vector3();
    this.impOther = null;
  }

  /** place at rest (asleep) with base centre at `base`, upright or `quat` */
  placeAt(base, quat) {
    if (quat) this.quat.copy(quat); else this.quat.identity();
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    this.pos.copy(base).addScaledVector(this.up, COM_Y);
    this.vel.set(0, 0, 0);
    this.w.set(0, 0, 0);
    this.state = 'asleep';
    this.sleepT = 0;
    this.nSup = 0;
  }

  /** base-centre of the bottle (booth-local) */
  getBase(out) {
    _v.set(0, 1, 0).applyQuaternion(this.quat);
    return out.copy(this.pos).addScaledVector(_v, -COM_Y);
  }

  wake() {
    if (this.state !== 'asleep' || this.noWake) return;
    this.state = 'awake';
    this.sleepT = 0;
  }

  sleep() {
    this.state = 'asleep';
    this.vel.set(0, 0, 0);
    this.w.set(0, 0, 0);
    this.sleepT = 0;
  }

  /** record a supporter (another bottle this one rests on) */
  addSupporter(b) {
    for (let i = 0; i < this.nSup; i++) if (this.sup[i] === b) return;
    if (this.nSup >= 4) return;
    this.sup[this.nSup] = b;
    this.supPos[this.nSup].copy(b.pos);
    this.supUp[this.nSup].set(0, 1, 0).applyQuaternion(b.quat);
    this.nSup++;
  }
}

export class BallProxy {
  constructor(radius, mass) {
    this.isBall = true;
    this.radius = radius;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.w = ZERO;
    this.vP = new THREE.Vector3();
    this.wP = ZERO;
    this.invI = null;
    this.inertiaOn = false;
    this.invMass0 = 1 / mass;
    this.invM = this.invMass0;
    this.from = new THREE.Vector3();
    this.to = new THREE.Vector3();
    this.active = false;
    /** the bottles changed this ball's course: write pos/vel back */
    this.diverged = false;
    this.impSpeed = 0;
    this.impPoint = new THREE.Vector3();
    this.impBottle = null;
  }
}

/* -------------------------------------------------------------- world ---- */

class Contact {
  constructor() {
    this.a = null; this.b = null;
    this.nx = 0; this.ny = 0; this.nz = 0;
    this.px = 0; this.py = 0; this.pz = 0;
    this.depth = 0; this.mu = 0; this.e = 0;
    this.kind = '';
    this.rax = 0; this.ray = 0; this.raz = 0;
    this.rbx = 0; this.rby = 0; this.rbz = 0;
    this.t1x = 0; this.t1y = 0; this.t1z = 0;
    this.t2x = 0; this.t2y = 0; this.t2z = 0;
    this.kN = 0; this.kT1 = 0; this.kT2 = 0;
    this.jn = 0; this.jt1 = 0; this.jt2 = 0; this.jp = 0;
    this.target = 0; this.ptarget = 0;
  }
}

export class BottleWorld {
  constructor() {
    this.bottles = [];
    this.balls = [];
    this.statics = [];   // { min, max, mu, e, tag }
    this.contacts = Array.from({ length: MAX_CONTACTS }, () => new Contact());
    this.nContacts = 0;
    this.time = 0;
    /** region balls must be inside to be handed to the solver */
    this.regionMin = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    this.regionMax = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.floorMu = 0.55;
    this.floorE = 0.12;
  }

  addBottle(mass) {
    const b = new RigidBottle(this.bottles.length, mass);
    this.bottles.push(b);
    return b;
  }

  addBall(radius, mass) {
    const p = new BallProxy(radius, mass);
    this.balls.push(p);
    return p;
  }

  addStatic(min, max, { mu = 0.5, e = 0.15, tag = 'wood' } = {}) {
    this.statics.push({ min: min.clone(), max: max.clone(), mu, e, tag });
  }

  /** anything to simulate this frame? (all asleep + no balls near = free) */
  get busy() {
    for (const b of this.bottles) if (b.state !== 'asleep') return true;
    for (const p of this.balls) if (p.active) return true;
    return false;
  }

  /**
   * Advance by dt (a render frame). Balls must have from/to/vel/active set
   * by the caller for this frame.
   */
  step(dt) {
    if (dt <= 0) return;
    this.#checkSupports();
    if (!this.busy) { this.time += dt; return; }
    const n = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(dt / MAX_SUBSTEP)));
    const h = dt / n;
    for (const p of this.balls) p.diverged = false;
    for (let k = 0; k < n; k++) {
      // ball proxies ride their real path until a bottle deflects them
      const f = (k + 1) / n;
      for (const p of this.balls) {
        if (!p.active) continue;
        if (p.diverged) {
          p.vel.y -= GRAVITY * h;
          p.pos.addScaledVector(p.vel, h);
        }
        else p.pos.lerpVectors(p.from, p.to, f);
      }
      this.#substep(h);
      this.#checkSupports();
    }
    this.time += dt;
  }

  /* ------------------------------------------------------- internals ---- */

  #substep(h) {
    const bottles = this.bottles;
    // forces + effective mass
    for (const b of bottles) {
      if (b.state === 'awake') {
        b.vel.y -= GRAVITY * h;
        b.invM = 1 / b.mass;
        b.inertiaOn = true;
      } else {
        b.invM = 0;
        b.inertiaOn = false;
      }
      b.vP.set(0, 0, 0);
      b.wP.set(0, 0, 0);
      b.touching = false;
      this.#refreshProbes(b);
    }
    for (const p of this.balls) {
      p.vP.set(0, 0, 0);
      p.invM = p.invMass0;
    }

    // ---- gather, and wake whatever the contacts disturb ----
    // Waking propagates within the substep: a struck bottle wakes, which
    // wakes the bottles riding on it, and so on up the stack — all BEFORE
    // the solve. Otherwise the bottles above would still be immovable when
    // the ball's impulse arrives, and the struck bottle would be pinned
    // under a stack of infinitely heavy sleepers.
    for (let pass = 0; pass < 4; pass++) {
      this.#gather();
      if (!this.#wakePass(h)) break;
    }
    const cs = this.contacts, nc = this.nContacts;
    for (const b of bottles) if (b.inertiaOn) this.#updateInertia(b);
    for (let i = 0; i < nc; i++) this.#prepare(cs[i], h);

    // ---- solve ----
    for (let it = 0; it < ITERATIONS; it++) {
      for (let i = 0; i < nc; i++) this.#solve(cs[i]);
    }

    // ---- integrate ----
    for (const b of bottles) {
      if (b.state !== 'awake') continue;
      if (b.vel.lengthSq() > MAX_V * MAX_V) b.vel.setLength(MAX_V);
      if (b.w.lengthSq() > MAX_W * MAX_W) b.w.setLength(MAX_W);
      b.vel.multiplyScalar(1 - 0.04 * h);
      b.w.multiplyScalar(1 - 0.15 * h);
      if (b.touching) {
        // rolling resistance: bleed spin about the bottle's own axis, so a
        // bottle rolling on its side slows and stops, but a topple (which
        // turns about a horizontal axis) is untouched
        const ax = b.w.dot(b.up) * Math.min(1, AXIAL_ROLL_DAMP * h);
        b.w.addScaledVector(b.up, -ax);
      }
      b.pos.x += (b.vel.x + b.vP.x) * h;
      b.pos.y += (b.vel.y + b.vP.y) * h;
      b.pos.z += (b.vel.z + b.vP.z) * h;
      const wx = b.w.x + b.wP.x, wy = b.w.y + b.wP.y, wz = b.w.z + b.wP.z;
      const q = b.quat;
      const hh = 0.5 * h;
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      q.set(
        qx + hh * (wx * qw + wy * qz - wz * qy),
        qy + hh * (wy * qw + wz * qx - wx * qz),
        qz + hh * (wz * qw + wx * qy - wy * qx),
        qw + hh * (-wx * qx - wy * qy - wz * qz),
      ).normalize();
      if (!Number.isFinite(b.pos.x + b.pos.y + b.pos.z + q.w)) {
        // never let a numerical blow-up escape: drop it on the floor, asleep
        b.pos.set(b.pos.x || 0, BOTTLE_R, b.pos.z || 0);
        q.setFromAxisAngle(_v.set(0, 0, 1), Math.PI / 2);
        b.sleep();
        continue;
      }
      // sleep once still
      if (b.vel.lengthSq() < SLEEP_V * SLEEP_V && b.w.lengthSq() < SLEEP_W * SLEEP_W) {
        b.sleepT += h;
        if (b.sleepT > SLEEP_TIME) this.#putToSleep(b);
      } else {
        b.sleepT = 0;
      }
    }
    for (const p of this.balls) {
      if (!p.active || !p.diverged) continue;
      p.pos.addScaledVector(p.vP, h);
    }
  }

  #gather() {
    const bottles = this.bottles;
    this.nContacts = 0;
    for (const b of bottles) {
      if (b.state === 'awake') this.#gatherStatic(b);
    }
    for (let i = 0; i < bottles.length; i++) {
      const A = bottles[i];
      for (let j = i + 1; j < bottles.length; j++) {
        const B = bottles[j];
        if (A.state !== 'awake' && B.state !== 'awake') continue;
        if (A.mid.distanceToSquared(B.mid) > (2 * BOUND_R) ** 2) continue;
        this.#gatherPair(A, B);
      }
    }
    for (const p of this.balls) {
      if (!p.active) continue;
      for (const B of bottles) {
        const rr = BOUND_R + p.radius + SPECULATIVE;
        if (p.pos.distanceToSquared(B.mid) > rr * rr) continue;
        this.#gatherBall(p, B);
      }
    }

  }

  /** wake sleepers the gathered contacts disturb; true if any woke */
  #wakePass(h) {
    const cs = this.contacts, nc = this.nContacts;
    let woke = false;
    for (let i = 0; i < nc; i++) {
      const c = cs[i];
      // the sleeping side of the contact (either slot can hold it)
      let S = null, up = 0;
      if (c.b && !c.b.isBall && c.b.state === 'asleep') { S = c.b; up = -c.ny; }
      else if (c.a && !c.a.isBall && c.a.state === 'asleep') { S = c.a; up = c.ny; }
      if (!S || S.noWake) continue;
      // struck (approach), dug into, dragged (a bottle sliding out from
      // under a sleeper must wake it so friction can pull it along), or
      // simply RESTING ON something that is moving: a sleeper is immovable
      // to the solver, and an immovable bottle sitting on top of awake ones
      // would clamp them like a ceiling instead of weighing on them
      const vn = this.#relNormalVel(c);
      const touching = c.depth > -0.001;
      const slip = touching && _rv.lengthSq() > WAKE_SLIP * WAKE_SLIP;
      const carried = touching && up > 0.3 && (c.a === S ? c.b : c.a)?.state === 'awake';
      if (-vn > WAKE_SPEED || c.depth > WAKE_DEPTH || slip || carried) {
        S.wake();
        S.invM = 1 / S.mass;
        S.inertiaOn = true;
        S.vel.y -= GRAVITY * h;
        woke = true;
      }
    }
    return woke;
  }

  #putToSleep(b) {
    b.sleep();
    b.nSup = 0;
    // whatever it rests on now becomes its support set
    const cs = this.contacts;
    for (let i = 0; i < this.nContacts; i++) {
      const c = cs[i];
      if (c.a === b && c.b && !c.b.isBall && c.ny > 0.3) b.addSupporter(c.b);
      else if (c.b === b && c.a && !c.a.isBall && c.ny < -0.3) b.addSupporter(c.a);
    }
  }

  /** sleeping bottles whose support moved away wake up and fall */
  #checkSupports() {
    for (const b of this.bottles) {
      if (b.state !== 'asleep' || b.noWake || b.nSup === 0) continue;
      for (let i = 0; i < b.nSup; i++) {
        const s = b.sup[i];
        _v.set(0, 1, 0).applyQuaternion(s.quat);
        if (s.pos.distanceToSquared(b.supPos[i]) > SUPPORT_MOVE * SUPPORT_MOVE ||
            _v.dot(b.supUp[i]) < 0.9995) {
          b.wake();
          break;
        }
      }
    }
  }

  #refreshProbes(b) {
    const q = b.quat;
    b.up.set(0, 1, 0).applyQuaternion(q);
    b.base.copy(b.pos).addScaledVector(b.up, -COM_Y);
    b.mid.copy(b.base).addScaledVector(b.up, BOTTLE_H / 2);
    for (let i = 0; i < NS; i++) {
      const o = SPH_LOCAL[i][0];
      b.sph[i * 3] = b.pos.x + b.up.x * o;
      b.sph[i * 3 + 1] = b.pos.y + b.up.y * o;
      b.sph[i * 3 + 2] = b.pos.z + b.up.z * o;
    }
    for (let i = 0; i < NR; i++) {
      const r = RIM_LOCAL[i];
      _v.set(r[0], r[1], r[2]).applyQuaternion(q);
      b.rim[i * 3] = b.pos.x + _v.x;
      b.rim[i * 3 + 1] = b.pos.y + _v.y;
      b.rim[i * 3 + 2] = b.pos.z + _v.z;
    }
  }

  #updateInertia(b) {
    // I_world^-1 = R diag(invIb) R^T
    const q = b.quat;
    const x = q.x, y = q.y, z = q.z, w = q.w;
    const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - z * w), r02 = 2 * (x * z + y * w);
    const r10 = 2 * (x * y + z * w), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - x * w);
    const r20 = 2 * (x * z - y * w), r21 = 2 * (y * z + x * w), r22 = 1 - 2 * (x * x + y * y);
    const a = b.invIb.x, bb = b.invIb.y, c = b.invIb.z;
    const I = b.invI;
    I[0] = r00 * r00 * a + r01 * r01 * bb + r02 * r02 * c;
    I[1] = r00 * r10 * a + r01 * r11 * bb + r02 * r12 * c;
    I[2] = r00 * r20 * a + r01 * r21 * bb + r02 * r22 * c;
    I[3] = I[1];
    I[4] = r10 * r10 * a + r11 * r11 * bb + r12 * r12 * c;
    I[5] = r10 * r20 * a + r11 * r21 * bb + r12 * r22 * c;
    I[6] = I[2];
    I[7] = I[5];
    I[8] = r20 * r20 * a + r21 * r21 * bb + r22 * r22 * c;
  }

  #add(A, B, nx, ny, nz, px, py, pz, depth, mu, e, kind) {
    if (this.nContacts >= MAX_CONTACTS) return;
    const c = this.contacts[this.nContacts++];
    c.a = A; c.b = B;
    c.nx = nx; c.ny = ny; c.nz = nz;
    c.px = px; c.py = py; c.pz = pz;
    c.depth = depth; c.mu = mu; c.e = e;
    c.kind = kind;
    if (A && !A.isBall) A.touching = true;
    if (B && !B.isBall) B.touching = true;
  }

  /* ---- static world ---- */

  #gatherStatic(b) {
    // floor plane
    for (let i = 0; i < NS; i++) {
      const y = b.sph[i * 3 + 1], r = SPH_LOCAL[i][1];
      if (y - r < SPECULATIVE) {
        this.#add(b, null, 0, 1, 0, b.sph[i * 3], 0, b.sph[i * 3 + 2], r - y, this.floorMu, this.floorE, 'floor');
      }
    }
    for (let i = 0; i < NR; i++) {
      const y = b.rim[i * 3 + 1];
      if (y - PROBE_R < SPECULATIVE) {
        this.#add(b, null, 0, 1, 0, b.rim[i * 3], 0, b.rim[i * 3 + 2], PROBE_R - y, this.floorMu, this.floorE, 'floor');
      }
    }
    // boxes
    const m = b.mid;
    for (const s of this.statics) {
      const r = BOUND_R + SPECULATIVE;
      if (m.x < s.min.x - r || m.x > s.max.x + r || m.y < s.min.y - r ||
          m.y > s.max.y + r || m.z < s.min.z - r || m.z > s.max.z + r) continue;
      for (let i = 0; i < NS; i++) {
        this.#probeBox(b, s, b.sph[i * 3], b.sph[i * 3 + 1], b.sph[i * 3 + 2], SPH_LOCAL[i][1]);
      }
      for (let i = 0; i < NR; i++) {
        this.#probeBox(b, s, b.rim[i * 3], b.rim[i * 3 + 1], b.rim[i * 3 + 2], PROBE_R);
      }
    }
  }

  #probeBox(b, s, cx, cy, cz, r) {
    const qx = Math.max(s.min.x, Math.min(s.max.x, cx));
    const qy = Math.max(s.min.y, Math.min(s.max.y, cy));
    const qz = Math.max(s.min.z, Math.min(s.max.z, cz));
    const dx = cx - qx, dy = cy - qy, dz = cz - qz;
    const d2 = dx * dx + dy * dy + dz * dz;
    const rr = r + SPECULATIVE;
    if (d2 > rr * rr) return;
    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      this.#add(b, null, dx / d, dy / d, dz / d, qx, qy, qz, r - d, s.mu, s.e, s.tag);
      return;
    }
    // centre inside the box: out along the shallowest face
    let pen = cx - s.min.x, nx = -1, ny = 0, nz = 0;
    if (s.max.x - cx < pen) { pen = s.max.x - cx; nx = 1; }
    if (cy - s.min.y < pen) { pen = cy - s.min.y; nx = 0; ny = -1; }
    if (s.max.y - cy < pen) { pen = s.max.y - cy; nx = 0; ny = 1; }
    if (cz - s.min.z < pen) { pen = cz - s.min.z; nx = 0; ny = 0; nz = -1; }
    if (s.max.z - cz < pen) { pen = s.max.z - cz; nx = 0; ny = 0; nz = 1; }
    this.#add(b, null, nx, ny, nz, cx, cy, cz, pen + r, s.mu, s.e, s.tag);
  }

  /* ---- bottle vs bottle ---- */

  #gatherPair(A, B) {
    const mu = MAT.bottle.mu, e = MAT.bottle.e;
    // side spheres against side spheres
    for (let i = 0; i < NS; i++) {
      const ax = A.sph[i * 3], ay = A.sph[i * 3 + 1], az = A.sph[i * 3 + 2], ar = SPH_LOCAL[i][1];
      for (let j = 0; j < NS; j++) {
        this.#sphereSphere(A, B, ax, ay, az, ar,
          B.sph[j * 3], B.sph[j * 3 + 1], B.sph[j * 3 + 2], SPH_LOCAL[j][1], mu, e, 'bottle');
      }
    }
    this.#probesVs(A, B, mu, e);
    this.#probesVs(B, A, mu, e);
  }

  /** A's rim probes vs B's spheres; all of A's probes vs B's two faces */
  #probesVs(A, B, mu, e) {
    for (let i = 0; i < NR; i++) {
      const px = A.rim[i * 3], py = A.rim[i * 3 + 1], pz = A.rim[i * 3 + 2];
      for (let j = 0; j < NS; j++) {
        this.#sphereSphere(A, B, px, py, pz, PROBE_R,
          B.sph[j * 3], B.sph[j * 3 + 1], B.sph[j * 3 + 2], SPH_LOCAL[j][1], mu, e, 'bottle');
      }
      this.#probeFaces(A, B, px, py, pz, PROBE_R, MAT.face.mu, e, 'bottle');
    }
    for (let i = 0; i < NS; i++) {
      this.#probeFaces(A, B, A.sph[i * 3], A.sph[i * 3 + 1], A.sph[i * 3 + 2], SPH_LOCAL[i][1], MAT.face.mu, e, 'bottle');
    }
  }

  #sphereSphere(A, B, ax, ay, az, ar, bx, by, bz, br, mu, e, kind) {
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    const d2 = dx * dx + dy * dy + dz * dz;
    const rs = ar + br + SPECULATIVE;
    if (d2 > rs * rs || d2 < 1e-12) return;
    const d = Math.sqrt(d2);
    const nx = dx / d, ny = dy / d, nz = dz / d;
    // contact point: on B's surface toward A
    this.#add(A, B, nx, ny, nz, bx + nx * br, by + ny * br, bz + nz * br, ar + br - d, mu, e, kind);
  }

  /** probe (of A) against B's mouth (top) and base (bottom) discs */
  #probeFaces(A, B, px, py, pz, pr, mu, e, kind) {
    const u = B.up;
    const dx = px - B.base.x, dy = py - B.base.y, dz = pz - B.base.z;
    const axial = dx * u.x + dy * u.y + dz * u.z;
    if (axial > BOTTLE_H - FACE_DEPTH && axial - pr < BOTTLE_H + SPECULATIVE) {
      const rad2 = dx * dx + dy * dy + dz * dz - axial * axial;
      if (rad2 < TOP_FACE_R * TOP_FACE_R) {
        this.#add(A, B, u.x, u.y, u.z, px - u.x * pr, py - u.y * pr, pz - u.z * pr,
          BOTTLE_H - (axial - pr), mu, e, kind);
      }
    } else if (axial < FACE_DEPTH && axial + pr > -SPECULATIVE) {
      const rad2 = dx * dx + dy * dy + dz * dz - axial * axial;
      if (rad2 < BASE_FACE_R * BASE_FACE_R) {
        this.#add(A, B, -u.x, -u.y, -u.z, px + u.x * pr, py + u.y * pr, pz + u.z * pr,
          axial + pr, mu, e, kind);
      }
    }
  }

  /* ---- ball vs bottle ---- */

  #gatherBall(p, B) {
    const mu = MAT.ball.mu, e = MAT.ball.e;
    const bx = p.pos.x, by = p.pos.y, bz = p.pos.z, r = p.radius;
    for (let j = 0; j < NS; j++) {
      this.#sphereSphere(p, B, bx, by, bz, r,
        B.sph[j * 3], B.sph[j * 3 + 1], B.sph[j * 3 + 2], SPH_LOCAL[j][1], mu, e, 'ball');
    }
    this.#probeFaces(p, B, bx, by, bz, r, mu, e, 'ball');
    // the bottle's rims against the ball (an edge-on clip)
    for (let i = 0; i < NR; i++) {
      this.#sphereSphere(B, p, B.rim[i * 3], B.rim[i * 3 + 1], B.rim[i * 3 + 2], PROBE_R,
        bx, by, bz, r, mu, e, 'ball');
    }
  }

  /* ---- solver ---- */

  #relNormalVel(c) {
    const A = c.a, B = c.b;
    let vx = 0, vy = 0, vz = 0;
    if (A) {
      const rx = c.px - A.pos.x, ry = c.py - A.pos.y, rz = c.pz - A.pos.z;
      vx += A.vel.x + A.w.y * rz - A.w.z * ry;
      vy += A.vel.y + A.w.z * rx - A.w.x * rz;
      vz += A.vel.z + A.w.x * ry - A.w.y * rx;
    }
    if (B) {
      const rx = c.px - B.pos.x, ry = c.py - B.pos.y, rz = c.pz - B.pos.z;
      vx -= B.vel.x + B.w.y * rz - B.w.z * ry;
      vy -= B.vel.y + B.w.z * rx - B.w.x * rz;
      vz -= B.vel.z + B.w.x * ry - B.w.y * rx;
    }
    _rv.set(vx, vy, vz);   // full relative velocity, for the wake test
    return vx * c.nx + vy * c.ny + vz * c.nz;
  }

  /** effective-mass term for direction (dx,dy,dz) at offset r on body */
  #angK(body, rx, ry, rz, dx, dy, dz) {
    if (!body || !body.inertiaOn) return 0;
    const cx = ry * dz - rz * dy, cy = rz * dx - rx * dz, cz = rx * dy - ry * dx;
    const I = body.invI;
    const ix = I[0] * cx + I[1] * cy + I[2] * cz;
    const iy = I[3] * cx + I[4] * cy + I[5] * cz;
    const iz = I[6] * cx + I[7] * cy + I[8] * cz;
    return cx * ix + cy * iy + cz * iz;
  }

  #effMass(c, invSum, dx, dy, dz) {
    const s = invSum +
      this.#angK(c.a, c.rax, c.ray, c.raz, dx, dy, dz) +
      this.#angK(c.b, c.rbx, c.rby, c.rbz, dx, dy, dz);
    return s > 1e-9 ? 1 / s : 0;
  }

  #prepare(c, h) {
    const A = c.a, B = c.b;
    if (A) { c.rax = c.px - A.pos.x; c.ray = c.py - A.pos.y; c.raz = c.pz - A.pos.z; }
    if (B) { c.rbx = c.px - B.pos.x; c.rby = c.py - B.pos.y; c.rbz = c.pz - B.pos.z; }
    const invA = A ? A.invM : 0, invB = B ? B.invM : 0;
    const nx = c.nx, ny = c.ny, nz = c.nz;
    // tangent basis
    if (Math.abs(nx) < 0.57) {
      // t1 = n x X
      const l = Math.hypot(nz, ny);
      c.t1x = 0; c.t1y = nz / l; c.t1z = -ny / l;
    } else {
      const l = Math.hypot(nx, nz);
      c.t1x = -nz / l; c.t1y = 0; c.t1z = nx / l;
    }
    c.t2x = ny * c.t1z - nz * c.t1y;
    c.t2y = nz * c.t1x - nx * c.t1z;
    c.t2z = nx * c.t1y - ny * c.t1x;
    c.kN = this.#effMass(c, invA + invB, nx, ny, nz);
    c.kT1 = this.#effMass(c, invA + invB, c.t1x, c.t1y, c.t1z);
    c.kT2 = this.#effMass(c, invA + invB, c.t2x, c.t2y, c.t2z);
    c.jn = c.jt1 = c.jt2 = c.jp = 0;

    const vn = this.#relNormalVel(c);
    c.target = c.depth < 0 ? c.depth / h : 0;
    if (vn < -RESTITUTION_MIN) c.target = Math.max(c.target, -c.e * vn);
    c.ptarget = c.depth > SLOP ? Math.min(MAX_PUSH, BETA * (c.depth - SLOP) / h) : 0;

    // impact bookkeeping for sound (and the game's knock detection)
    if (c.kN > 0 && -vn > IMPACT_MIN && c.depth > -0.0015) {
      const s = -vn;
      const bottle = A && !A.isBall ? A : B;
      const other = bottle === A ? B : A;
      if (bottle && !bottle.isBall && s > bottle.impSpeed) {
        bottle.impSpeed = s;
        bottle.impKind = c.kind;
        bottle.impPoint.set(c.px, c.py, c.pz);
        bottle.impOther = other;
      }
      if (other && other.isBall && s > other.impSpeed) {
        other.impSpeed = s;
        other.impPoint.set(c.px, c.py, c.pz);
        other.impBottle = bottle;
      }
    }
  }

  #applyImpulse(body, rx, ry, rz, jx, jy, jz, pseudo) {
    if (!body || body.invM === 0) return;
    const v = pseudo ? body.vP : body.vel;
    v.x += jx * body.invM; v.y += jy * body.invM; v.z += jz * body.invM;
    if (body.isBall) {
      body.diverged = true;
      return;
    }
    if (!body.inertiaOn) return;
    const cx = ry * jz - rz * jy, cy = rz * jx - rx * jz, cz = rx * jy - ry * jx;
    const I = body.invI;
    const w = pseudo ? body.wP : body.w;
    w.x += I[0] * cx + I[1] * cy + I[2] * cz;
    w.y += I[3] * cx + I[4] * cy + I[5] * cz;
    w.z += I[6] * cx + I[7] * cy + I[8] * cz;
  }

  #relVel(c, pseudo, out) {
    const A = c.a, B = c.b;
    let vx = 0, vy = 0, vz = 0;
    if (A) {
      const v = pseudo ? A.vP : A.vel, w = pseudo ? A.wP : A.w;
      vx += v.x + w.y * c.raz - w.z * c.ray;
      vy += v.y + w.z * c.rax - w.x * c.raz;
      vz += v.z + w.x * c.ray - w.y * c.rax;
    }
    if (B) {
      const v = pseudo ? B.vP : B.vel, w = pseudo ? B.wP : B.w;
      vx -= v.x + w.y * c.rbz - w.z * c.rby;
      vy -= v.y + w.z * c.rbx - w.x * c.rbz;
      vz -= v.z + w.x * c.rby - w.y * c.rbx;
    }
    out.set(vx, vy, vz);
    return out;
  }

  #push(c, jx, jy, jz, pseudo) {
    this.#applyImpulse(c.a, c.rax, c.ray, c.raz, jx, jy, jz, pseudo);
    this.#applyImpulse(c.b, c.rbx, c.rby, c.rbz, -jx, -jy, -jz, pseudo);
  }

  #solve(c) {
    if (c.kN === 0) return;
    const rv = this.#relVel(c, false, _v);
    // normal
    const vn = rv.x * c.nx + rv.y * c.ny + rv.z * c.nz;
    let dj = (c.target - vn) * c.kN;
    const jn = Math.max(0, c.jn + dj);
    dj = jn - c.jn;
    c.jn = jn;
    if (dj !== 0) this.#push(c, c.nx * dj, c.ny * dj, c.nz * dj, false);
    // friction (box-clamped Coulomb)
    if (c.jn > 0) {
      const lim = c.mu * c.jn;
      this.#relVel(c, false, _v);
      let vt = _v.x * c.t1x + _v.y * c.t1y + _v.z * c.t1z;
      let jt = Math.max(-lim, Math.min(lim, c.jt1 - vt * c.kT1));
      dj = jt - c.jt1; c.jt1 = jt;
      if (dj !== 0) this.#push(c, c.t1x * dj, c.t1y * dj, c.t1z * dj, false);
      this.#relVel(c, false, _v);
      vt = _v.x * c.t2x + _v.y * c.t2y + _v.z * c.t2z;
      jt = Math.max(-lim, Math.min(lim, c.jt2 - vt * c.kT2));
      dj = jt - c.jt2; c.jt2 = jt;
      if (dj !== 0) this.#push(c, c.t2x * dj, c.t2y * dj, c.t2z * dj, false);
    }
    // penetration recovery (pseudo-velocity, never becomes bounce)
    if (c.ptarget > 0) {
      this.#relVel(c, true, _v);
      const vpn = _v.x * c.nx + _v.y * c.ny + _v.z * c.nz;
      let dp = (c.ptarget - vpn) * c.kN;
      const jp = Math.max(0, c.jp + dp);
      dp = jp - c.jp;
      c.jp = jp;
      if (dp !== 0) this.#push(c, c.nx * dp, c.ny * dp, c.nz * dp, true);
    }
  }
}
