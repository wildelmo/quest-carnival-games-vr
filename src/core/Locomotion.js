import * as THREE from 'three';
import { TENT_RADIUS } from '../env/Tent.js';
import { settings } from './settings.js';

/**
 * Locomotion — comfort-first movement inside the tent.
 *
 *  - Walk stick (left by default): smooth walk, head-relative, capped speed
 *  - Turn stick (the other one) left/right: snap turns, or a continuous
 *    smooth turn if the player picked SMOOTH on the settings board
 *  - Turn stick forward: hold to aim a teleport arc, release to jump
 *  - Desktop: WASD relative to the camera
 *
 * Every comfort choice is read live from `settings` each frame (walk hand,
 * turn mode, snap angle, smooth-turn rate, walk speed, seated height), so
 * a poke on the settings board takes effect on the very next frame with
 * nothing to re-wire.
 *
 * Movement is clamped to the tent floor (circle) so you can't wander
 * through the canvas walls or into the booths. Booth no-go zones are
 * ORIENTED rectangles (booths sit at angles around the tent), and if the
 * player somehow ends up inside one — room-scale walking and snap turns
 * aren't gated — movement is never blocked, so you can always walk out.
 */

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _head = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

const WALK_SPEED = 2.2;       // m/s — desktop default; XR reads settings.moveSpeed
const STICK_DEAD = 0.15;
// walkable radius: just inside the visible canvas wall
const WALK_RADIUS = TENT_RADIUS - 0.5;

export class Locomotion {
  /**
   * @param {import('./World.js').World} world
   * @param {import('./Input.js').Input} input
   */
  constructor(world, input) {
    this.world = world;
    this.input = input;
    /** no-go zones (booth footprints) as oriented XZ rectangles */
    this.blockers = [];
    /** current stick-driven walk speed (m/s) — the comfort vignette reads it */
    this.smoothSpeed = 0;
    /** current smooth-turn rate (rad/s, signed) — the vignette reads it too */
    this.turnSpeed = 0;
    /** metres of stick locomotion so far (walks + teleports, not room-scale
     *  steps) — the first-time hints watch it to learn the player can move */
    this.travelled = 0;
    this._snapReady = true;
    this._teleporting = false;

    this.#buildTeleportArc();
    world.onUpdate((dt) => this.#update(dt));
  }

  /**
   * Register an oriented rectangular no-go zone.
   * @param {number} cx world centre x
   * @param {number} cz world centre z
   * @param {number} hx half extent along the rect's local x
   * @param {number} hz half extent along the rect's local z
   * @param {number} yaw rotation around Y (radians)
   */
  addBlocker(cx, cz, hx, hz, yaw = 0) {
    // three.js Y-rotation maps local (x,z) -> (x cosY + z sinY, -x sinY + z cosY);
    // the inverse used in #positionAllowed is (dx cosY - dz sinY, dx sinY + dz cosY)
    this.blockers.push({ cx, cz, hx, hz, cos: Math.cos(yaw), sin: Math.sin(yaw) });
  }

  #buildTeleportArc() {
    // dashed arc = 24 small glowing spheres, plus a landing ring
    const geo = new THREE.SphereGeometry(0.02, 6, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0x2ee6d0 });
    this.arcDots = new THREE.InstancedMesh(geo, mat, 24);
    this.arcDots.visible = false;
    this.arcDots.frustumCulled = false;
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.26, 24),
      new THREE.MeshBasicMaterial({ color: 0x2ee6d0, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.visible = false;
    this.world.scene.add(this.arcDots, this.ring);
  }

  #positionAllowed(x, z) {
    if (Math.hypot(x, z) > WALK_RADIUS) return false;
    for (const b of this.blockers) {
      // transform into the rect's local frame, then a plain extent test
      const dx = x - b.cx, dz = z - b.cz;
      const lx = dx * b.cos - dz * b.sin;
      const lz = dx * b.sin + dz * b.cos;
      if (Math.abs(lx) < b.hx && Math.abs(lz) < b.hz) return false;
    }
    return true;
  }

  #update(dt) {
    // seated play lifts the whole rig (head AND hands) so a seated player's
    // head lands at standing height and the 0.95 m counters are in reach.
    // XR only: the desktop camera already sits at a fixed 1.6 m.
    this.world.rig.position.y = this.input.isXR ? settings.data.heightOffset : 0;
    if (this.input.isXR) this.#updateXR(dt);
    else this.#updateDesktop(dt);
  }

  #moveRig(dx, dz) {
    const rig = this.world.rig;
    // clamp against tent + booth blockers using the HEAD position, since in
    // XR the player can be physically offset from the rig origin
    this.world.getHeadPosition(_head);
    // ESCAPE RULE: room-scale walking and snap turns can land the head
    // inside a blocker without ever passing this check. If we're already
    // in a bad spot, never block movement — otherwise the player is stuck.
    if (!this.#positionAllowed(_head.x, _head.z)) {
      rig.position.x += dx;
      rig.position.z += dz;
      this.travelled += Math.hypot(dx, dz);
      return;
    }
    const nx = _head.x + dx, nz = _head.z + dz;
    let mx = this.#positionAllowed(nx, _head.z) ? dx : 0;
    let mz = this.#positionAllowed(_head.x, nz) ? dz : 0;
    // each axis alone can pass while the diagonal step lands inside a
    // ROTATED blocker's corner — and once inside, the escape rule above
    // lets the player walk through everything (walls included). Keep only
    // the larger axis in that case so they slide along the edge instead.
    if (mx && mz && !this.#positionAllowed(_head.x + mx, _head.z + mz)) {
      if (Math.abs(dx) >= Math.abs(dz)) mz = 0; else mx = 0;
    }
    rig.position.x += mx;
    rig.position.z += mz;
    this.travelled += Math.hypot(mx, mz);
  }

  #updateXR(dt) {
    const { hands } = this.input;
    // hands may map either way; use handedness when known
    let left = hands[0], right = hands[1];
    if (hands[0].handedness === 'right' || hands[1].handedness === 'left') {
      left = hands[1]; right = hands[0];
    }
    // the settings board can swap which stick walks and which turns
    const walk = settings.data.walkHand === 'right' ? right : left;
    const turn = walk === left ? right : left;
    const speed = settings.data.moveSpeed;

    // ---- smooth walk (walk stick), head-relative — unless something else
    // (the dart grip tuner) has claimed the stick this frame
    this.smoothSpeed = 0;
    this.turnSpeed = 0;
    if (!walk.stickClaimed &&
        (Math.abs(walk.stick.x) > STICK_DEAD || Math.abs(walk.stick.y) > STICK_DEAD)) {
      const head = this.world.camera;
      _v1.set(walk.stick.x, 0, walk.stick.y);
      // rotate by camera yaw only
      _v2.set(0, 0, -1).applyQuaternion(head.getWorldQuaternion(_q));
      const yaw = Math.atan2(_v2.x, _v2.z) + Math.PI;
      _v1.applyAxisAngle(_up, yaw);
      this.smoothSpeed = _v1.length() * speed;
      this.#moveRig(_v1.x * speed * dt, _v1.z * speed * dt);
    }

    // a claimed turn stick tunes a grip — cancel any half-aimed teleport
    // (no surprise jump on release) and skip turning/teleport
    if (turn.stickClaimed) {
      if (this._teleporting) {
        this._teleporting = false;
        this.arcDots.visible = this.ring.visible = false;
        this._arcTarget = null;
      }
      return;
    }

    // ---- turning (turn stick x): snap steps or a smooth rotation, both
    // pivoting on the head. Turning is suspended while a teleport is being
    // aimed so a diagonal push doesn't spin the arc out from under you.
    const tx = turn.stick.x;
    if (settings.data.turnMode === 'smooth') {
      this._snapReady = true;
      if (!this._teleporting && Math.abs(tx) > STICK_DEAD) {
        // rescale past the dead zone so the rate starts from zero
        const k = (Math.abs(tx) - STICK_DEAD) / (1 - STICK_DEAD);
        this.turnSpeed = -Math.sign(tx) * k * THREE.MathUtils.degToRad(settings.data.smoothTurnDeg);
        this.#rotateAboutHead(this.turnSpeed * dt);
      }
    } else if (Math.abs(tx) > 0.6) {
      if (this._snapReady && !this._teleporting) {
        this._snapReady = false;
        const snap = THREE.MathUtils.degToRad(settings.data.snapDeg);
        this.#rotateAboutHead(-Math.sign(tx) * snap);
      }
    } else if (Math.abs(tx) < 0.3) {
      this._snapReady = true;
    }

    // ---- teleport (turn stick pushed forward)
    const aiming = turn.stick.y < -0.55 && turn.connected;
    if (aiming) {
      this._teleporting = true;
      this.#showArc(turn);
    } else if (this._teleporting) {
      this._teleporting = false;
      this.arcDots.visible = this.ring.visible = false;
      if (this._arcTarget) {
        // move rig so the HEAD lands on the target
        this.world.getHeadPosition(_head);
        const rig = this.world.rig;
        const jx = this._arcTarget.x - _head.x, jz = this._arcTarget.z - _head.z;
        rig.position.x += jx;
        rig.position.z += jz;
        this.travelled += Math.hypot(jx, jz);
        this._arcTarget = null;
      }
    }
  }

  /** rotate the rig around the player's head, not the rig origin (snap
   *  steps and per-frame smooth turning both come through here) */
  #rotateAboutHead(angle) {
    const rig = this.world.rig;
    this.world.getHeadPosition(_head);
    _q.setFromAxisAngle(_up, angle);
    rig.position.sub(_head);
    rig.position.applyQuaternion(_q);
    rig.position.add(_head);
    rig.quaternion.premultiply(_q);
  }

  /** Ballistic arc from the right controller; marks valid landing spots. */
  #showArc(hand) {
    const origin = hand.gripPosition;
    _v1.set(0, 0, -1).applyQuaternion(hand.gripQuaternion).multiplyScalar(6);
    _v1.y += 2.2; // loft
    const g = -9.8;
    let target = null;
    const m = new THREE.Matrix4();
    for (let i = 0; i < 24; i++) {
      const t = i * 0.05;
      _v2.set(
        origin.x + _v1.x * t,
        origin.y + _v1.y * t + 0.5 * g * t * t,
        origin.z + _v1.z * t,
      );
      if (_v2.y <= 0.02 && !target) {
        target = { x: _v2.x, z: _v2.z };
        _v2.y = 0.02;
      }
      m.setPosition(_v2);
      this.arcDots.setMatrixAt(i, m);
    }
    this.arcDots.instanceMatrix.needsUpdate = true;
    this.arcDots.visible = true;

    const ok = target && this.#positionAllowed(target.x, target.z);
    this.ring.visible = !!target;
    if (target) {
      this.ring.position.set(target.x, 0.03, target.z);
      this.ring.material.color.set(ok ? 0x2ee6d0 : 0xe02249);
    }
    this._arcTarget = ok ? target : null;
  }

  #updateDesktop(dt) {
    const keys = this.input.keys;
    if (!this.input.pointerLocked) return;
    _v1.set(
      (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0),
      0,
      (keys.has('KeyS') ? 1 : 0) - (keys.has('KeyW') ? 1 : 0),
    );
    if (_v1.lengthSq() === 0) return;
    _v1.normalize().applyAxisAngle(_up, this.input.look.yaw);
    // the settings board's walk speed applies here too (NORMAL = WALK_SPEED)
    const base = settings.data.moveSpeed ?? WALK_SPEED;
    const speed = keys.has('ShiftLeft') ? base * 1.8 : base;
    this.#moveRig(_v1.x * speed * dt, _v1.z * speed * dt);
  }
}
