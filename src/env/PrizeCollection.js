import * as THREE from 'three';
import { SphereBody } from '../core/Physics.js';
import { glowTexture } from '../core/environment.js';
import { CARNIVAL_PALETTE } from '../core/textures.js';
import { PRIZE_BY_ID, prizeGeometry, prizeMaterials } from './prizeCatalog.js';
import { PrizeAudio } from './PrizeAudio.js';

/**
 * PrizeCollection — the prizes the player owns, as real objects in the tent.
 *
 * Each owned prize is ONE physical toy (a SphereBody + Grabbable): pick it
 * up, carry it round the tent, throw it at the clown, squeeze it. It lives
 * in one of four states:
 *
 *   docked  sitting in its slot on the "YOUR PRIZES" bench. Not simulated
 *           (no body in the physics list) — a docked prize costs a draw
 *           call and nothing else. This is where every owned prize waits
 *           at the start of a session, so the collection is visible and
 *           grows as you win.
 *   flying  a short scripted hop (counter → delivery tray, anywhere →
 *           bench). Catchable mid-air.
 *   held    in a hand (Grabbables drives the pose).
 *   loose   simulated: thrown, dropped, or sitting in the delivery tray.
 *
 * NOTHING IS LOST: a loose prize that settles somewhere the player can't
 * reach — inside a booth (any locomotion blocker except the delivery
 * tray), or perched up high — hops home to the bench after a couple of
 * seconds, and the Prize Counter's button for an owned prize fetches it to
 * the tray from wherever it is. The tent's physics floor and wall already
 * stop anything falling through or escaping.
 *
 * BUDGET: at most MAX_LOOSE prizes are simulated at once; going over sends
 * the one left alone longest back to the bench. Every prize is 1–3 draw
 * calls (vertex-coloured merged geometry on shared materials).
 *
 * PLAY: hold with the grip and pull the trigger to squeeze/use (desktop: E
 * while holding — click still throws). Shaking is read from the held
 * object's own acceleration, so it works the same in XR and on desktop.
 */

export const MAX_LOOSE = 6;
const BAD_SPOT_SECONDS = 2.2;
const HIGH_PERCH_Y = 2.05;

const Y = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _a = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _head = new THREE.Vector3();

export class PrizeCollection {
  /**
   * @param {object} deps booth deps bag (world, input, audio, grabbables, locomotion, fx)
   * @param {object} hooks
   *   homePose(id, outPos, outQuat)  world pose of the prize's bench slot
   *   trayPose(id, outPos, outQuat)  where a delivered prize lands in the tray
   *   inTray(p)                      true if a world point is in the tray
   */
  constructor(deps, hooks) {
    this.deps = deps;
    this.hooks = hooks;
    this.sfx = new PrizeAudio(deps.audio);
    this.items = new Map();
    this._frame = 0;
    this._t = 0;
  }

  has(id) { return this.items.has(id); }

  /* ------------------------------------------------------------ spawning */

  /**
   * Make an owned prize real. With `from` (a world pose, e.g. its display
   * cubby) it hops from there into the delivery tray; without, it appears
   * docked on its bench slot.
   */
  spawn(id, from = null) {
    if (this.items.has(id)) return this.items.get(id);
    const def = PRIZE_BY_ID.get(id);
    if (!def) return null;
    const item = this.#build(def);
    this.items.set(id, item);
    if (from) {
      item.object.position.copy(from.position);
      item.object.quaternion.copy(from.quaternion);
      this.#flyTo(item, 'tray');
    } else {
      this.#dock(item);
    }
    return item;
  }

  /** bring an owned prize to the delivery tray from wherever it is */
  fetch(id) {
    const item = this.items.get(id);
    if (!item) return false;
    if (item.state === 'held') {
      // already in a hand — nothing to fetch, just a friendly wiggle
      item.squash = 1;
      return true;
    }
    this.#flyTo(item, 'tray');
    return true;
  }

  /** remove every prize object (progress reset) */
  clear() {
    const { grabbables, world } = this.deps;
    for (const item of this.items.values()) {
      for (let i = 0; i < grabbables.held.length; i++) {
        if (grabbables.held[i] === item.grab) grabbables.drop(i);
      }
      grabbables.remove(item.grab);
      world.physics.removeBody(item.body);
      item.whistleVoice?.stop();
      item.flutterVoice?.stop();
      item.object.removeFromParent();
    }
    this.items.clear();
  }

  #build(def) {
    const { world, grabbables } = this.deps;
    const mats = prizeMaterials();
    const geo = prizeGeometry(def, false);
    const object = new THREE.Group();
    object.name = `prize:${def.id}`;
    const meshes = {};
    if (geo.body) object.add(meshes.body = new THREE.Mesh(geo.body, mats.body));
    if (geo.metal) object.add(meshes.metal = new THREE.Mesh(geo.metal, mats.metal));
    if (geo.glass) {
      meshes.glass = new THREE.Mesh(geo.glass, mats.glass);
      meshes.glass.renderOrder = 2;
      object.add(meshes.glass);
    }
    if (geo.star) {
      // the wand's star gets its own material so it can glow as you wave it
      const starMat = mats.metal.clone();
      starMat.emissive = new THREE.Color(0xffb830);
      starMat.emissiveIntensity = 0.35;
      object.add(meshes.star = new THREE.Mesh(geo.star, starMat));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture(), color: 0xffd36a, transparent: true, opacity: 0.25,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
      glow.scale.setScalar(0.2);
      glow.position.copy(geo.starPoint);
      object.add(meshes.glow = glow);
    }
    if (geo.spin) {
      // spinning parts pivot about their own anchor
      const spinGeo = geo.spinPivot ? geo.spin.clone().translate(
        -geo.spinPivot.x, -geo.spinPivot.y, -geo.spinPivot.z) : geo.spin;
      meshes.spin = new THREE.Mesh(spinGeo, def.id === 'whistle' ? mats.metal : mats.body);
      if (geo.spinPivot) meshes.spin.position.copy(geo.spinPivot);
      object.add(meshes.spin);
    }
    if (geo.snowCenter) meshes.snow = this.#buildSnow(object, geo.snowCenter);
    world.scene.add(object);

    const body = new SphereBody(object, def.r, { ...def.physics, tag: 'prize' });
    const item = {
      def, object, meshes, body, grab: null,
      state: 'docked', lastTouched: 0, badTime: 0, grabFrame: -1,
      flight: null, impactCooldown: 0,
      vel: new THREE.Vector3(), prevPos: new THREE.Vector3(), accel: new THREE.Vector3(),
      lastPeak: new THREE.Vector3(), shakeCooldown: 0,
      squash: 0, spinRate: 0, sparkleCooldown: 0, playingUntil: 0,
      whistleVoice: null, whistleGlide: -1, flutterVoice: null,
    };
    body.onImpact = (speed, tag) => this.#impact(item, speed, tag);
    item.grab = grabbables.add(object, {
      radius: def.r + 0.03,
      body,
      holdOffset: { palm: Math.min(0.16, def.r * 0.85 + 0.01), fingers: 0.02 },
      holdCurl: def.r > 0.1 ? 0.4 : 0.7,
      throwBoost: 1.15,
      onGrab: () => this.#onGrab(item),
      onThrow: () => this.#onRelease(item),
    });
    return item;
  }

  /** ~40 flakes inside the globe, in globe space (one Points draw call) */
  #buildSnow(object, center) {
    const N = 40;
    const pos = new Float32Array(N * 3);
    const vel = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * 0.042;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = -0.044 + Math.random() * 0.004;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(g, new THREE.PointsMaterial({
      color: 0xffffff, size: 0.0065, sizeAttenuation: true,
    }));
    pts.position.copy(center);
    pts.frustumCulled = false;
    pts.renderOrder = 1;
    object.add(pts);
    return { points: pts, vel, active: 0 };
  }

  /* -------------------------------------------------------------- states */

  #dock(item) {
    const { world } = this.deps;
    world.physics.removeBody(item.body);
    item.body.enabled = false;
    item.body.velocity.set(0, 0, 0);
    this.hooks.homePose(item.def.id, item.object.position, item.object.quaternion);
    item.body.position.copy(item.object.position);
    item.state = 'docked';
    item.flight = null;
    item.badTime = 0;
  }

  #makeLoose(item) {
    const { world } = this.deps;
    if (!world.physics.bodies.includes(item.body)) world.physics.addBody(item.body);
    item.body.enabled = true;
    item.body.wake();
    item.state = 'loose';
    item.badTime = 0;
    item.lastTouched = this._t;
  }

  #onGrab(item) {
    const { world } = this.deps;
    // Grabbables has already disabled the body; make sure it is in the
    // physics list for when it's thrown (docked prizes aren't)
    if (!world.physics.bodies.includes(item.body)) world.physics.addBody(item.body);
    item.state = 'held';
    item.flight = null;
    item.grabFrame = this._frame;
    item.prevPos.copy(item.object.position);
    item.vel.set(0, 0, 0);
    item.accel.set(0, 0, 0);
    item.lastTouched = this._t;
  }

  #onRelease(item) {
    item.state = 'loose';
    item.lastTouched = this._t;
    item.badTime = 0;
    item.whistleVoice?.stop();
    item.whistleVoice = null;
    item.whistleGlide = -1;
  }

  /**
   * Scripted hop to the tray or the bench along a quadratic arc. The prize
   * can be caught on the way (grabbing cancels the flight).
   */
  #flyTo(item, target) {
    const { world, fx } = this.deps;
    world.physics.removeBody(item.body);
    item.body.enabled = false;
    const p0 = item.object.position.clone();
    const q0 = item.object.quaternion.clone();
    const p1 = new THREE.Vector3();
    const q1 = new THREE.Quaternion();
    if (target === 'tray') {
      this.hooks.trayPose(item.def.id, p1, q1);
    } else {
      this.hooks.homePose(item.def.id, p1, q1);
    }
    const dist = p0.distanceTo(p1);
    const ctrl = p0.clone().lerp(p1, 0.5);
    ctrl.y = Math.max(p0.y, p1.y) + 0.12 + Math.min(1.2, dist * 0.25);
    if (target === 'tray' && dist < 1.4) {
      // out of a display cubby: forward first, then drop into the tray
      ctrl.copy(p0).lerp(p1, 0.85);
      ctrl.y = p0.y + 0.08;
    }
    item.flight = { p0, p1, ctrl, q0, q1, t: 0, dur: Math.min(1.3, 0.5 + dist * 0.12), target };
    item.state = 'flying';
    if (fx) fx.sparks(p0, { count: 8, color: 0xfff1a8, speed: 0.5 });
  }

  #land(item) {
    const f = item.flight;
    item.flight = null;
    if (f.target === 'home') {
      this.#dock(item);
      this.deps.fx?.sparks(item.object.position, { count: 6, color: 0xfff1a8, speed: 0.4 });
      return;
    }
    item.object.position.copy(f.p1);
    item.body.position.copy(f.p1);
    item.body.velocity.set(0, -0.6, 0);
    this.#makeLoose(item);
    this.#impact(item, 1.6, 'wood');
  }

  /* -------------------------------------------------------------- update */

  update(dt, t) {
    this._frame++;
    this._t = t;
    let loose = 0;
    let oldest = null;
    for (const item of this.items.values()) {
      // a force-drop (Grabbables.drop) leaves no callback: notice it here
      if (item.state === 'held' && !item.grab.heldBy) this.#onRelease(item);
      item.impactCooldown = Math.max(0, item.impactCooldown - dt);
      item.shakeCooldown = Math.max(0, item.shakeCooldown - dt);
      item.sparkleCooldown = Math.max(0, item.sparkleCooldown - dt);

      if (item.state === 'flying') this.#updateFlight(item, dt);
      else if (item.state === 'held') this.#updateHeld(item, dt, t);
      else if (item.state === 'loose') {
        this.#updateLoose(item, dt);
        if (item.state === 'loose') {
          loose++;
          if (!oldest || item.lastTouched < oldest.lastTouched) oldest = item;
        }
      }
      this.#animate(item, dt, t);
    }
    // simulation cap: the prize left alone longest goes home
    if (loose > MAX_LOOSE && oldest) this.#flyTo(oldest, 'home');
  }

  #updateFlight(item, dt) {
    const f = item.flight;
    f.t += dt / f.dur;
    const k = Math.min(1, f.t);
    const e = k * k * (3 - 2 * k);
    const u = 1 - e;
    // quadratic Bézier
    item.object.position.set(0, 0, 0)
      .addScaledVector(f.p0, u * u)
      .addScaledVector(f.ctrl, 2 * u * e)
      .addScaledVector(f.p1, e * e);
    item.object.quaternion.slerpQuaternions(f.q0, f.q1, e);
    // a little celebratory twirl on the way
    _q.setFromAxisAngle(Y, Math.sin(e * Math.PI) * 0.9);
    item.object.quaternion.premultiply(_q);
    if (k >= 1) this.#land(item);
  }

  #updateLoose(item, dt) {
    const { body, def, object } = item;
    const speed = body.velocity.length();
    // stand toys back up as they come to rest (the sim only spins spheres)
    if (def.restUp && body.grounded && speed < 0.45) {
      body.spinSpeed = 0;
      _v.fromArray(def.restUp).applyQuaternion(object.quaternion);
      _q.setFromUnitVectors(_v, Y);
      _q2.copy(_q).multiply(object.quaternion);
      object.quaternion.slerp(_q2, Math.min(1, dt * 7));
    }
    // unreachable resting places send the prize home
    const p = body.position;
    const bad = (this.#insideBlocker(p) && !this.hooks.inTray(p))
      || (body.asleep && p.y > HIGH_PERCH_Y);
    item.badTime = bad ? item.badTime + dt : 0;
    if (item.badTime > BAD_SPOT_SECONDS) this.#flyTo(item, 'home');
  }

  #insideBlocker(p) {
    const blockers = this.deps.locomotion?.blockers;
    if (!blockers) return false;
    for (const b of blockers) {
      const dx = p.x - b.cx, dz = p.z - b.cz;
      const lx = dx * b.cos - dz * b.sin;
      const lz = dx * b.sin + dz * b.cos;
      if (Math.abs(lx) < b.hx && Math.abs(lz) < b.hz) return true;
    }
    return false;
  }

  /** the held prize's own motion drives shakes; the trigger/E squeezes */
  #updateHeld(item, dt, t) {
    const { input } = this.deps;
    const p = item.object.position;
    if (dt > 0) {
      _v.copy(p).sub(item.prevPos).divideScalar(dt);
      _a.copy(_v).sub(item.vel).divideScalar(dt);
      item.vel.lerp(_v, 0.5);
      item.accel.lerp(_a, 0.5);
    }
    item.prevPos.copy(p);

    // a shake = a hard acceleration that reverses direction
    const aLen = item.accel.length();
    if (aLen > 28 && item.shakeCooldown <= 0) {
      if (item.lastPeak.lengthSq() > 0 && item.accel.dot(item.lastPeak) < 0) {
        item.shakeCooldown = 0.07;
        this.#onShake(item, Math.min(1.5, aLen / 70));
      }
      item.lastPeak.copy(item.accel);
    }

    const hand = item.grab.heldBy;
    let squeeze = false;
    if (hand) {
      if (input.isXR) {
        // hold with the grip, pull the trigger to squeeze — the grabbing
        // edge itself never counts
        const fresh = this._frame - item.grabFrame > 1;
        if (fresh && hand.gripPressed && hand.justTriggered) this.#onUse(item);
        squeeze = fresh && hand.gripPressed && hand.triggerPressed;
      } else if (input.consumeInteract()) {
        this.#onUse(item);
      }
    }
    if (item.def.behaviour === 'whistle') this.#updateWhistle(item, dt, squeeze, hand);
  }

  /* ----------------------------------------------------------- behaviour */

  #out(item) { return this.sfx.outputFor(item.object); }

  #onUse(item) {
    const { fx } = this.deps;
    const out = this.#out(item);
    item.lastTouched = this._t;
    switch (item.def.behaviour) {
      case 'squeak':
        item.squash = 1;
        this.sfx.squeak(out, { pitch: 1, strength: 1 });
        break;
      case 'teddy':
        item.squash = 1;
        this.sfx.squeak(out, { pitch: 0.42, strength: 1.2, len: 0.3 });
        break;
      case 'bounce':
        item.squash = 0.6;
        this.sfx.squeak(out, { pitch: 1.9, strength: 0.25, len: 0.07 });
        break;
      case 'rattle':
        this.sfx.rattle(out, 1.2);
        break;
      case 'pinwheel':
        // blow on it
        item.spinRate = Math.max(item.spinRate, 38);
        break;
      case 'globe':
        if (this._t > item.playingUntil) {
          item.playingUntil = this._t + this.sfx.musicBox(out);
        }
        this.#stirSnow(item, 0.5);
        break;
      case 'wand':
        this.sfx.jingle(out, 1.2);
        if (fx) fx.sparks(this.#starWorld(item, _v), { count: 22, color: 0xffe27a, speed: 0.9 });
        if (item.meshes.star) item.meshes.star.material.emissiveIntensity = 2.2;
        break;
      case 'whistle':
        if (!this.deps.input.isXR) item.whistleGlide = 0;
        break;
      case 'trophy':
        this.sfx.ting(out, 1.1);
        if (fx) {
          item.object.localToWorld(_v.set(0, 0.16, 0));
          fx.sparks(_v, { count: 18, color: 0xffd23f, speed: 0.8 });
          fx.confetti(_v, { count: 24, spread: 0.5, speed: 0.6 });
        }
        break;
    }
  }

  #onShake(item, k) {
    const out = this.#out(item);
    switch (item.def.behaviour) {
      case 'rattle': this.sfx.rattle(out, k); break;
      case 'globe': this.#stirSnow(item, k); break;
      case 'wand': this.sfx.jingle(out, k * 0.7); break;
      case 'trophy':
        this.sfx.ting(out, k * 0.35);
        item.shakeCooldown = 0.3;   // a cup rings, it doesn't buzz
        break;
      case 'teddy': if (k > 0.8) this.sfx.squeak(out, { pitch: 0.48, strength: 0.4, len: 0.15 }); break;
      case 'squeak': if (k > 0.9) this.sfx.squeak(out, { pitch: 1.15, strength: 0.35, len: 0.1 }); break;
    }
  }

  #impact(item, speed, tag) {
    if (item.impactCooldown > 0) return;
    item.impactCooldown = 0.06;
    const { audio } = this.deps;
    const out = this.#out(item);
    const k = Math.min(1, speed / 4);
    const at = item.object;
    switch (item.def.behaviour) {
      case 'squeak':
        if (speed > 1.2) this.sfx.squeak(out, { pitch: 1.1, strength: 0.25 + 0.5 * k, len: 0.12 });
        break;
      case 'bounce': this.sfx.boing(out, speed); break;
      case 'rattle': this.sfx.rattle(out, 0.4 + k); break;
      case 'teddy':
        audio.play('mittThudSoft', { at, volume: 0.25 + 0.5 * k, rate: 0.8 });
        break;
      case 'globe':
        audio.play('glassLight', { at, volume: 0.15 + 0.35 * k, rate: 1.3 });
        break;
      case 'trophy':
        audio.play('knock', { at, volume: 0.2 + 0.4 * k, rate: 1.3 });
        this.sfx.ting(out, 0.25 + 0.5 * k);
        break;
      case 'wand':
        this.sfx.jingle(out, 0.3 + 0.6 * k);
        audio.play('tick', { at, volume: 0.2 + 0.4 * k });
        break;
      default:
        audio.play(tag === 'floor' ? 'knock' : 'tick', { at, volume: 0.15 + 0.4 * k, rate: 1.4 });
    }
  }

  #starWorld(item, out) {
    return item.object.localToWorld(out.copy(prizeGeometry(item.def).starPoint));
  }

  #stirSnow(item, k) {
    const snow = item.meshes.snow;
    if (!snow) return;
    const v = snow.vel;
    for (let i = 0; i < v.length; i++) v[i] += (Math.random() * 2 - 1) * 0.35 * k;
    for (let i = 1; i < v.length; i += 3) v[i] += 0.15 * k;
    snow.active = 4;
  }

  #updateWhistle(item, dt, squeeze, hand) {
    const out = this.#out(item);
    let freq = 0, on = false;
    if (squeeze && hand) {
      // XR: the hand's height relative to the head is the plunger
      this.deps.world.getHeadPosition(_head);
      const rel = THREE.MathUtils.clamp(hand.gripPosition.y - _head.y + 0.65, 0, 1);
      freq = 480 * Math.pow(2, rel * 2.1);
      on = true;
    } else if (item.whistleGlide >= 0) {
      // desktop: one classic "wheee-ooop" per E press
      item.whistleGlide += dt;
      const g = item.whistleGlide / 1.3;
      if (g >= 1) item.whistleGlide = -1;
      else {
        freq = 480 * Math.pow(2, 2.1 * (g < 0.55 ? g / 0.55 : 1 - (g - 0.55) / 0.45 * 0.8));
        on = true;
      }
    }
    if (on) {
      if (!item.whistleVoice) item.whistleVoice = this.sfx.whistle(out);
      item.whistleVoice?.set(freq, 1);
    } else if (item.whistleVoice) {
      item.whistleVoice.stop();
      item.whistleVoice = null;
    }
    // plunger follows the pitch: pushed in = higher
    if (item.meshes.spin) {
      const k = on ? Math.log2(freq / 480) / 2.1 : 0;
      const target = 0.09 * k;
      item.meshes.spin.position.y += (target - item.meshes.spin.position.y) * Math.min(1, dt * 18);
    }
  }

  /** per-frame visuals that run in any state (squash, spin, snow, glow) */
  #animate(item, dt, t) {
    const { meshes, object } = item;
    if (item.squash > 0.001) {
      item.squash = Math.max(0, item.squash - dt * 3.2);
      const s = Math.sin(item.squash * Math.PI) * 0.5 * item.squash;
      object.scale.set(1 + 0.25 * s, 1 - 0.35 * s, 1 + 0.25 * s);
    } else if (item.squash !== 0) {
      item.squash = 0;
      object.scale.set(1, 1, 1);
    }

    if (item.def.behaviour === 'pinwheel' && meshes.spin) {
      let air = 0;
      if (item.state === 'held') air = item.vel.length();
      else if (item.state === 'loose' && !item.body.asleep) air = item.body.velocity.length();
      else if (item.state === 'flying') air = 2;
      const drive = air * 22;
      if (drive > item.spinRate) item.spinRate += (drive - item.spinRate) * Math.min(1, dt * 4);
      else item.spinRate *= Math.exp(-dt * 0.7);
      if (item.spinRate > 0.05) {
        meshes.spin.rotation.z -= item.spinRate * dt;
        if (!item.flutterVoice && item.spinRate > 4) item.flutterVoice = this.sfx.flutter(this.#out(item));
      }
      item.flutterVoice?.set(item.spinRate);
    }

    if (meshes.star) {
      const speed = item.state === 'held' ? item.vel.length() : 0;
      const mat = meshes.star.material;
      const target = 0.35 + Math.min(1.6, speed * 0.6);
      mat.emissiveIntensity += (target - mat.emissiveIntensity) * Math.min(1, dt * 6);
      meshes.glow.material.opacity = 0.15 + mat.emissiveIntensity * 0.22;
      if (speed > 1.6 && item.sparkleCooldown <= 0 && this.deps.fx) {
        item.sparkleCooldown = 0.07;
        this.deps.fx.sparks(this.#starWorld(item, _v2), {
          count: 3, speed: 0.35,
          color: CARNIVAL_PALETTE[(Math.random() * CARNIVAL_PALETTE.length) | 0],
        });
      }
    }

    const snow = meshes.snow;
    if (snow && snow.active > 0) this.#stepSnow(item, snow, dt);
  }

  /** flakes drift down through the "water" toward the globe's floor */
  #stepSnow(item, snow, dt) {
    const pos = snow.points.geometry.attributes.position;
    const a = pos.array, v = snow.vel;
    // world-down expressed in globe space, so tilting the globe pours the snow
    _q.copy(item.object.quaternion).invert();
    _v.set(0, -0.06, 0).applyQuaternion(_q);
    const drag = Math.exp(-dt * 2.5);
    let moving = 0;
    for (let i = 0; i < a.length; i += 3) {
      v[i] = v[i] * drag + _v.x * dt;
      v[i + 1] = v[i + 1] * drag + _v.y * dt;
      v[i + 2] = v[i + 2] * drag + _v.z * dt;
      a[i] += v[i] * dt; a[i + 1] += v[i + 1] * dt; a[i + 2] += v[i + 2] * dt;
      // stay inside the dome, and above the snowy ground in an upright globe
      const r = Math.hypot(a[i], a[i + 1], a[i + 2]);
      if (r > 0.048) {
        const s = 0.048 / r;
        a[i] *= s; a[i + 1] *= s; a[i + 2] *= s;
        v[i] *= -0.2; v[i + 1] *= -0.2; v[i + 2] *= -0.2;
      }
      if (a[i + 1] < -0.046) { a[i + 1] = -0.046; v[i + 1] = 0; v[i] *= 0.5; v[i + 2] *= 0.5; }
      moving += Math.abs(v[i]) + Math.abs(v[i + 1]) + Math.abs(v[i + 2]);
    }
    pos.needsUpdate = true;
    snow.active -= dt;
    if (moving > 0.15) snow.active = Math.max(snow.active, 0.5);
  }
}
