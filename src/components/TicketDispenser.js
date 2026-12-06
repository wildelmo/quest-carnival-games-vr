import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { shiny } from '../core/environment.js';
import { LED_FONT } from '../core/textures.js';
import { TicketLedger } from './TicketLedger.js';
import { TicketDispenserAudio } from './TicketDispenserAudio.js';

/**
 * TicketDispenser — the redemption-ticket machine on every booth counter.
 *
 * When a round pays out (MiniGame's 'round:tickets' beat) a strip of
 * tickets physically feeds out of the slot, one perforation at a time,
 * chattering like a real dispenser, curls over the counter's front lip and
 * piles on the floor. The machine's amber readout counts the balance up
 * ticket by ticket as they come out (see TicketLedger).
 *
 * TAKING THEM: grab the strip anywhere and pull — it tears off at the slot
 * with a rip, dangles from your glove, and when you let go it's folded
 * into your pocket ("+24 TICKETS / BALANCE 136" pops up at your hand). On
 * desktop, clicking the strip tears it straight off (there's no arm to
 * pull with); click again to pocket.
 *
 * THE STRIP IS THEATRE: the balance was credited when the round ended, so
 * nothing the player does or doesn't do loses a ticket. If the strip is
 * ignored (~40 s), the player walks away, or RESET is pressed, the machine
 * reels it back in ("TICKETS SAVED") — the readout already shows them.
 *
 * SIMULATION: the strip is a verlet chain, one node per ticket (5.5 cm),
 * in world space, colliding with the floor, the counter and the machine.
 * At most 60 tickets are drawn per strip (a gold round pays ~43); a longer
 * payout keeps counting while the tip folds into the floor pile. The chain
 * sleeps when it stops moving. Render: one InstancedMesh per dispenser,
 * hidden when there is no strip.
 *
 * COST: 2 draw calls idle (merged machine + readout), 3 while a strip is
 * out. The readout canvas repaints only when its number changes, at most
 * ~6 times a second while counting.
 *
 * PLACEMENT: booth-local, base centred on the counter top. BoothBase puts
 * it at the counter's left end by default; pass `dispenserLocal` /
 * `dispenserYaw` to BoothBase, or call `place(local, yaw)`.
 */

const TICKET_LEN = 0.055;
const TICKET_W = 0.045;
const MAX_NODES = 61;              // 60 tickets drawn per strip
const FEED_RATE = 9;               // tickets per second (real units do ~6–12)
const REEL_RATE = 24;
const REEL_RATE_FAST = 45;
const IGNORE_SECONDS = 40;
const AWAY_DIST = 5.5;
const AWAY_SECONDS = 2.5;
const ITER = 10;
const DAMP = 0.985;

// machine dimensions (dispenser-local, base on the counter top)
const BODY_W = 0.17, BODY_H = 0.2, BODY_D = 0.15, PLINTH_H = 0.02;
const SLOT_Y = 0.068;
const SLOT_LOCAL = new THREE.Vector3(0, SLOT_Y, BODY_D / 2 + 0.006);
const OUT_DIR_LOCAL = new THREE.Vector3(0, -0.22, 1).normalize();

const TICKET_COLORS = ['#ff8a3d', '#ff6fae', '#ffd23f', '#5ec8ff', '#7ed957', '#c58cff'];
let _boothCount = 0;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _f = new THREE.Vector3();
const _s = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _head = new THREE.Vector3();

function ticketTexture(color) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 80;
  const ctx = c.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 80);
  // darker printed border and a star, like a roll of carnival tickets
  ctx.strokeStyle = 'rgba(60,20,10,0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(5, 6, 54, 68);
  ctx.fillStyle = 'rgba(60,20,10,0.7)';
  ctx.font = 'bold 15px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('★', 32, 24);
  ctx.font = 'bold 11px Georgia, serif';
  ctx.fillText('ADMIT', 32, 44);
  ctx.fillText('ONE', 32, 57);
  // perforations at both ends
  ctx.fillStyle = 'rgba(40,10,5,0.6)';
  for (let x = 2; x < 64; x += 6) { ctx.fillRect(x, 0, 3, 2); ctx.fillRect(x, 78, 3, 2); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** a strip of tickets: verlet nodes in world space */
class Strip {
  constructor() {
    this.pos = new Float32Array(MAX_NODES * 3);
    this.prev = new Float32Array(MAX_NODES * 3);
    this.n = 0;
    this.attached = true;   // node 0 pinned at the slot
    this.rest0 = 0;         // length of paper between the slot and node 1
    this.count = 0;         // whole tickets on this strip (can exceed drawn)
    this.held = -1;         // node index pinned to the hand
    this.pin1 = false;      // node 1 held by the feed rollers
    this.pocketT = -1;      // >= 0 while folding into the pocket
    this.still = 0;
    this.asleep = false;
  }

  set(i, v) { const k = i * 3; this.pos[k] = v.x; this.pos[k + 1] = v.y; this.pos[k + 2] = v.z; }
  setBoth(i, v) { this.set(i, v); const k = i * 3; this.prev[k] = v.x; this.prev[k + 1] = v.y; this.prev[k + 2] = v.z; }
  get(i, out) { const k = i * 3; return out.set(this.pos[k], this.pos[k + 1], this.pos[k + 2]); }

  /** push a fresh node in at index 0 (the slot); drops the tip when full */
  insertFront(slot) {
    const n = Math.min(this.n, MAX_NODES - 1);
    this.pos.copyWithin(3, 0, n * 3);
    this.prev.copyWithin(3, 0, n * 3);
    this.n = n + 1;
    this.setBoth(0, slot);
    if (this.held >= 0) this.held = Math.min(this.n - 1, this.held + 1);
  }

  /** remove node 1 (reeling in): node 2 becomes the one next to the slot */
  removeSecond() {
    if (this.n <= 2) { this.n = 1; return; }
    this.pos.copyWithin(3, 6, this.n * 3);
    this.prev.copyWithin(3, 6, this.n * 3);
    this.n--;
  }

  wake() { this.asleep = false; this.still = 0; }
}

export class TicketDispenser {
  /**
   * @param {object} deps booth deps bag
   * @param {import('./BoothBase.js').BoothBase} booth
   * @param {object} opts { local?: Vector3, yaw?: number, color?: string }
   */
  constructor(deps, booth, opts = {}) {
    this.deps = deps;
    this.booth = booth;
    this.ledger = TicketLedger.for(deps);
    this.color = opts.color ?? TICKET_COLORS[_boothCount++ % TICKET_COLORS.length];

    this.group = new THREE.Group();
    this.group.name = 'ticket-dispenser';
    booth.group.add(this.group);
    this.#buildMachine();
    this.#buildStripMesh();
    this.sfx = new TicketDispenserAudio(deps.audio, this.group, SLOT_LOCAL);

    // counter + machine collision boxes for the strip, booth-local
    this._boothInv = new THREE.Matrix4();
    this._boxes = [];
    this.place(opts.local ?? this.defaultLocal(), opts.yaw ?? 0);

    this.attached = null;      // Strip still hanging from the slot
    this.torn = null;          // Strip torn off (held / folding into a pocket)
    this.pending = 0;          // tickets still to feed out
    this.awaiting = 0;         // credited at round end, before the tickets beat
    this._awaitT = 0;
    this.feeding = false;
    this.reeling = 0;          // tickets/s while reeling in (0 = not)
    this._reelNote = false;
    this._idle = 0;
    this._away = 0;
    this._shown = -1;
    this._paintAt = 0;
    this._now = 0;
    this._heldStrip = null;
    this._heldHand = null;
    this._grabAt = 0;

    // the grab handle: an invisible point that hops to the strip node
    // nearest the player's hand, so the whole strip is grabbable anywhere
    this.proxy = new THREE.Object3D();
    this.proxy.name = 'ticket-strip-grab';
    deps.world.scene.add(this.proxy);
    this.grab = deps.grabbables.add(this.proxy, {
      radius: 0.035,
      holdOffset: { palm: 0.035, fingers: 0.05 },
      holdCurl: 0.85,
      throwBoost: 1,
      onGrab: (hand) => this.#onGrab(hand),
      onThrow: () => this.#onRelease(),
    });
    this.grab.enabled = false;

    const ev = deps.events;
    if (ev) {
      ev.on('round:end', (e) => this.#mine(e) && this.#onRoundEnd(e));
      ev.on('round:tickets', (e) => this.#mine(e) && this.#onTickets(e));
      ev.on('round:reset', (e) => this.#mine(e) && this.#onReset());
    }
    deps.world.onUpdate((dt, t) => this.#update(dt, t));
  }

  /** default spot: the counter's left end, slot near the front lip */
  defaultLocal() {
    const b = this.booth;
    return new THREE.Vector3(-(b.width / 2 - 0.42), b.counterHeight, b.depth / 2 + 0.1);
  }

  /** move the machine (booth-local base centre on the counter, yaw about Y) */
  place(local, yaw = 0) {
    this.group.position.copy(local);
    this.group.rotation.y = yaw;
    const b = this.booth;
    b.group.updateWorldMatrix(true, true);
    this._boothInv.copy(b.group.matrixWorld).invert();
    const h = b.counterHeight;
    this._boxes = [
      // the counter itself
      { c: new THREE.Vector3(0, h / 2, b.depth / 2), h: new THREE.Vector3(b.width / 2, h / 2, 0.25) },
      // the machine (axis-aligned in booth space; yaw is small or 0)
      { c: new THREE.Vector3(local.x, h + PLINTH_H + BODY_H / 2, local.z),
        h: new THREE.Vector3(BODY_W / 2 + 0.01, BODY_H / 2 + PLINTH_H, BODY_D / 2) },
    ];
    this._slot = this.group.localToWorld(SLOT_LOCAL.clone());
    this._outDir = OUT_DIR_LOCAL.clone().transformDirection(this.group.matrixWorld);
    this._side = new THREE.Vector3(1, 0, 0).transformDirection(this.group.matrixWorld);
  }

  /** world position of the slot (for tests / other systems) */
  slotWorld(out = new THREE.Vector3()) { return out.copy(this._slot); }

  /** tickets currently out on strips (drawn or not) */
  get ticketsOut() { return (this.attached?.count ?? 0) + (this.torn?.count ?? 0); }

  /* ------------------------------------------------------------- build */

  #buildMachine() {
    const parts = [];
    const add = (geo, color, x, y, z) => {
      const g = geo.index ? geo.toNonIndexed() : geo;
      g.deleteAttribute('uv');
      g.translate(x, y, z);
      const c = new THREE.Color(color);
      const col = new Float32Array(g.attributes.position.count * 3);
      for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    };
    const RED = 0xa8162f, BRASS = 0xd8b13f, DARK = 0x16100c;
    const by = PLINTH_H + BODY_H / 2;
    add(new THREE.BoxGeometry(BODY_W + 0.04, PLINTH_H, BODY_D + 0.04), 0x3a2618, 0, PLINTH_H / 2, 0);
    add(new THREE.BoxGeometry(BODY_W, BODY_H, BODY_D), RED, 0, by, 0);
    // rounded-looking cap + brass trim bands
    add(new THREE.BoxGeometry(BODY_W + 0.012, 0.018, BODY_D + 0.012), BRASS, 0, PLINTH_H + BODY_H + 0.009, 0);
    add(new THREE.BoxGeometry(BODY_W + 0.008, 0.01, BODY_D + 0.008), BRASS, 0, PLINTH_H + 0.006, 0);
    // slot bezel and the dark throat the strip comes out of
    add(new THREE.BoxGeometry(0.085, 0.026, 0.012), BRASS, 0, SLOT_Y, BODY_D / 2 + 0.004);
    add(new THREE.BoxGeometry(0.058, 0.007, 0.004), DARK, 0, SLOT_Y, BODY_D / 2 + 0.011);
    // little feed-roller hubs on the sides, so it reads as a machine
    for (const sx of [-1, 1]) {
      const hub = new THREE.CylinderGeometry(0.018, 0.018, 0.01, 12);
      hub.rotateZ(Math.PI / 2);
      add(hub, BRASS, sx * (BODY_W / 2 + 0.004), SLOT_Y + 0.01, 0.02);
    }
    // readout bezel (the canvas sits just in front of it)
    add(new THREE.BoxGeometry(0.152, 0.082, 0.008), DARK, 0, 0.158, BODY_D / 2 + 0.003);
    const mesh = new THREE.Mesh(mergeGeometries(parts),
      shiny({ vertexColors: true, roughness: 0.38, metalness: 0.25, envIntensity: 0.9 }));
    mesh.name = 'ticket-dispenser-body';
    this.group.add(mesh);

    // amber readout: the player's balance, on the machine they just won at
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    this._readoutCtx = c.getContext('2d');
    this._readoutTex = new THREE.CanvasTexture(c);
    this._readoutTex.colorSpace = THREE.SRGBColorSpace;
    const readout = new THREE.Mesh(
      new THREE.PlaneGeometry(0.14, 0.07),
      new THREE.MeshBasicMaterial({ map: this._readoutTex, toneMapped: false }),
    );
    readout.position.set(0, 0.158, BODY_D / 2 + 0.0075);
    this.group.add(readout);
  }

  #buildStripMesh() {
    const geo = new THREE.PlaneGeometry(TICKET_W, TICKET_LEN);
    this.stripMesh = new THREE.InstancedMesh(
      geo,
      new THREE.MeshLambertMaterial({ map: ticketTexture(this.color), side: THREE.DoubleSide }),
      MAX_NODES * 2,
    );
    this.stripMesh.name = 'ticket-strip';
    this.stripMesh.count = 0;
    this.stripMesh.visible = false;
    // instances roam (into your hand, across the floor): bounds are stale
    this.stripMesh.frustumCulled = false;
    this.deps.world.scene.add(this.stripMesh);
  }

  #paintReadout(value, header) {
    const ctx = this._readoutCtx;
    ctx.fillStyle = '#120806';
    ctx.fillRect(0, 0, 256, 128);
    ctx.fillStyle = '#ffb347';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `30px ${LED_FONT}`;
    ctx.fillText(header, 128, 24);
    // dim "88888" ghost segments behind the lit digits, like a real LED
    ctx.font = `76px ${LED_FONT}`;
    ctx.fillStyle = 'rgba(255,140,40,0.12)';
    ctx.fillText('88888', 128, 82);
    ctx.fillStyle = '#ffcf6a';
    ctx.shadowColor = '#ff8a1a';
    ctx.shadowBlur = 10;
    ctx.fillText(String(Math.min(99999, value)).padStart(5, ' '), 128, 82);
    ctx.shadowBlur = 0;
    this._readoutTex.needsUpdate = true;
  }

  /* ------------------------------------------------------------ events */

  #mine(e) { return !!e && e.game?.booth === this.booth; }

  #syncOwed() { this.ledger?.setOwed(this, this.awaiting + this.pending); }

  #onRoundEnd(e) {
    const n = Math.max(0, e.tickets | 0);
    if (!n) return;
    this.awaiting += n;
    this._awaitT = 0;
    this.#syncOwed();
  }

  #onTickets(e) {
    const n = Math.max(0, e.tickets | 0);
    if (!n) return;
    this.awaiting = Math.max(0, this.awaiting - n);
    this.pending += n;
    this.#syncOwed();
    this.reeling = 0;
    if (!this.feeding) {
      this.feeding = true;
      this.sfx.motorOn(false);
    }
  }

  #onReset() {
    // anything not yet fed out was credited anyway: stop owing it
    const unfed = this.awaiting + this.pending;
    this.awaiting = 0;
    this.pending = 0;
    this.#syncOwed();
    this.feeding = false;
    if (this.attached && this.attached.held < 0) this.#startReel(REEL_RATE_FAST, unfed > 0 || this.attached.count > 0);
    else this.sfx.motorOff();
  }

  /* -------------------------------------------------------------- grab */

  #onGrab(hand) {
    const strip = this.attached;
    if (!strip) return;
    // pin the node the proxy was parked on (the one nearest the hand)
    let best = 1, bestD = Infinity;
    this.proxy.getWorldPosition(_v1);
    for (let i = 1; i < strip.n; i++) {
      const d = strip.get(i, _v2).distanceToSquared(_v1);
      if (d < bestD) { bestD = d; best = i; }
    }
    strip.held = best;
    strip.wake();
    this.reeling = 0;
    if (!this.feeding) this.sfx.motorOff();
    this._heldStrip = strip;
    this._heldHand = hand;
    this._grabAt = this._now;
    this._idle = 0;
  }

  #onRelease() {
    const strip = this._heldStrip;
    this._heldStrip = null;
    this._heldHand = null;
    if (!strip) return;
    if (strip === this.torn) {
      this.#pocket(strip);
    } else {
      strip.held = -1;      // still attached: it just drops back
      strip.wake();
    }
  }

  /** tear the attached strip off at the slot; it stays in the hand */
  #tear() {
    const strip = this.attached;
    if (!strip || this.torn) return;
    // a ticket half out of the slot comes away with the strip
    if (this.feeding && strip.rest0 < TICKET_LEN && this.pending > 0) {
      strip.count++;
      this.pending--;
      this.#syncOwed();
      this.sfx.tick();
    }
    const torn = new Strip();
    torn.attached = false;
    torn.n = strip.n - 1;
    torn.pos.set(strip.pos.subarray(3, strip.n * 3));
    torn.prev.set(strip.prev.subarray(3, strip.n * 3));
    torn.count = strip.count;
    torn.held = Math.max(0, strip.held - 1);
    this.torn = torn;
    this._heldStrip = torn;
    this.attached = null;
    this.sfx.rip();
    this._heldHand?.pulse(0.6, 40);
    if (this.pending === 0 && this.feeding) {
      this.feeding = false;
      this.sfx.motorOff();
    }
  }

  #pocket(strip) {
    strip.held = -1;
    strip.pocketT = 0;
    this.proxy.getWorldPosition(_v1);
    strip._pocketAt = _v1.clone();
    this.sfx.fwip(_v1);
    const fx = this.deps.fx;
    if (fx && strip.count > 0) {
      fx.popup(_v1, `+${strip.count} TICKET${strip.count === 1 ? '' : 'S'}`, { color: 0xff9ad5, size: 1.1, life: 1.6 });
      const bal = this.ledger ? this.ledger.balance : (this.deps.progress?.tickets ?? 0);
      _v2.copy(_v1); _v2.y -= 0.09;
      fx.popup(_v2, `BALANCE ${bal}`, { color: 0xffe9c9, size: 0.8, life: 1.8, rise: 0.22 });
    }
  }

  #startReel(rate, announce) {
    if (!this.attached) return;
    this.reeling = rate;
    this._reelNote = announce;
    this.attached.wake();
    this.sfx.motorOn(true);
  }

  /* ------------------------------------------------------------ update */

  #update(dt, t) {
    this._now = t;
    // the chain integrates at <= 1/60 s; a slow frame runs a few substeps
    const steps = Math.min(4, Math.ceil(dt * 60));
    const sub = dt / steps;
    if (this.awaiting > 0) {
      // safety net: the tickets beat never came (booth interrupted)
      this._awaitT += dt;
      if (this._awaitT > 9) { this.awaiting = 0; this.#syncOwed(); }
    }
    if (this.feeding) this.#feed(dt);
    if (this.reeling) this.#reel(dt);

    // held + still attached: pull hard enough and it tears at the slot.
    // Desktop has no arm to pull with, so a grab yanks it straight off.
    const strip = this.attached;
    if (strip && strip.held > 0 && this._heldStrip === strip) {
      this.proxy.getWorldPosition(_v1);
      const path = strip.rest0 + (strip.held - 1) * TICKET_LEN;
      const desktopYank = !this.deps.input.isXR && t - this._grabAt > 0.12;
      if (desktopYank || _v1.distanceTo(this._slot) > path + 0.06) this.#tear();
    }

    for (let k = 0; k < steps; k++) {
      if (this.attached) this.#simulate(this.attached, sub);
      if (this.torn && this.torn.pocketT < 0) this.#simulate(this.torn, sub);
    }
    if (this.torn && this.torn.pocketT >= 0) {
      this.torn.pocketT += dt / 0.28;
      if (this.torn.pocketT >= 1) this.torn = null;
    }
    this.#ignoreRules(dt);
    this.#placeProxy();
    this.#render();
    this.#updateReadout(t);
  }

  #feed(dt) {
    if (!this.attached) {
      if (this.pending <= 0) { this.feeding = false; this.sfx.motorOff(); return; }
      const s = new Strip();
      s.n = 2;
      s.setBoth(0, this._slot);
      s.setBoth(1, this._slot);
      s.rest0 = 0;
      this.attached = s;
    }
    const s = this.attached;
    s.wake();
    s.rest0 += FEED_RATE * TICKET_LEN * dt;
    while (s.rest0 >= TICKET_LEN) {
      s.count++;
      this.pending--;
      this.#syncOwed();
      this.sfx.tick();
      if (this.pending > 0) {
        s.rest0 -= TICKET_LEN;
        s.insertFront(this._slot);
      } else {
        s.rest0 = TICKET_LEN;
        this.feeding = false;
        this.sfx.motorOff();
        this._idle = 0;
        break;
      }
    }
    if (this.feeding) {
      // the rollers hold the emerging ticket straight out of the throat
      _v1.copy(this._slot).addScaledVector(this._outDir, s.rest0);
      s.set(1, _v1);
      _v1.addScaledVector(this._outDir, -FEED_RATE * TICKET_LEN * dt);
      const k = 3;
      s.prev[k] = _v1.x; s.prev[k + 1] = _v1.y; s.prev[k + 2] = _v1.z;
    }
  }

  #reel(dt) {
    const s = this.attached;
    if (!s || s.held >= 0) { this.reeling = 0; this.sfx.motorOff(); return; }
    s.wake();
    s.rest0 -= this.reeling * TICKET_LEN * dt;
    let ticks = 0;
    while (s.rest0 <= 0 && s.n > 1) {
      s.removeSecond();
      s.rest0 += TICKET_LEN;
      if (ticks++ < 2) this.sfx.tick();
    }
    if (s.n <= 1) {
      this.attached = null;
      this.reeling = 0;
      this.sfx.motorOff();
      if (this._reelNote && this.deps.fx) {
        _v1.copy(this._slot); _v1.y += 0.22;
        this.deps.fx.popup(_v1, 'TICKETS SAVED', { color: 0xffcf6a, size: 0.75, life: 1.5, rise: 0.2 });
      }
      return;
    }
    // node 1 is drawn back into the throat along its current line
    s.get(1, _v1).sub(this._slot);
    const len = _v1.length();
    if (len > 1e-5) _v1.multiplyScalar(s.rest0 / len); else _v1.copy(this._outDir).multiplyScalar(s.rest0);
    _v1.add(this._slot);
    s.set(1, _v1);
  }

  /** walk away, or leave it hanging long enough, and the machine banks it */
  #ignoreRules(dt) {
    const s = this.attached;
    if (!s || s.held >= 0 || this.feeding || this.reeling) { this._idle = 0; this._away = 0; return; }
    this._idle += dt;
    this.deps.world.getHeadPosition(_head);
    if (_head.distanceTo(this._slot) > AWAY_DIST) this._away += dt; else this._away = 0;
    if (this._idle > IGNORE_SECONDS || this._away > AWAY_SECONDS) this.#startReel(REEL_RATE, true);
  }

  /* -------------------------------------------------------- simulation */

  #simulate(s, dt) {
    if (s.asleep) return;
    const n = s.n;
    if (n < 2) return;
    const pos = s.pos, prev = s.prev;
    const g = -9.81 * dt * dt;
    const pinRoller = s.attached && this.feeding && s === this.attached;
    const reelPin = s.attached && this.reeling > 0;
    // node 1 is held by the feed rollers while feeding or reeling
    s.pin1 = pinRoller || reelPin;
    const isPinned = TicketDispenser.#pinned;

    if (s.held >= 0) {
      this.proxy.getWorldPosition(_v1);
      s.setBoth(s.held, _v1);
    }
    let motion = 0;
    for (let i = 0; i < n; i++) {
      if (isPinned(s, i)) continue;
      const k = i * 3;
      for (let a = 0; a < 3; a++) {
        const v = (pos[k + a] - prev[k + a]) * DAMP;
        prev[k + a] = pos[k + a];
        pos[k + a] += v;
        motion = Math.max(motion, Math.abs(v));
      }
      pos[k + 1] += g;
    }

    for (let it = 0; it < ITER; it++) {
      for (let i = 0; i < n - 1; i++) {
        const rest = (s.attached && i === 0) ? Math.max(0.0005, s.rest0) : TICKET_LEN;
        this.#solve(s, i, i + 1, rest, 1, isPinned(s, i), isPinned(s, i + 1));
      }
      // card stock is stiff: resist folding tighter than ~100°
      for (let i = 0; i < n - 2; i++) {
        const k0 = i * 3, k2 = (i + 2) * 3;
        const dx = pos[k2] - pos[k0], dy = pos[k2 + 1] - pos[k0 + 1], dz = pos[k2 + 2] - pos[k0 + 2];
        const d = Math.hypot(dx, dy, dz);
        if (d < TICKET_LEN * 1.45 && d > 1e-6) {
          this.#solve(s, i, i + 2, TICKET_LEN * 1.45, 0.2, isPinned(s, i), isPinned(s, i + 2));
        }
      }
      if (it % 2 === 1) this.#collide(s);
    }
    // paper on the floor doesn't skate: kill sliding at ground contact
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      if (pos[k + 1] < 0.004) {
        prev[k] = pos[k] - (pos[k] - prev[k]) * 0.2;
        prev[k + 2] = pos[k + 2] - (pos[k + 2] - prev[k + 2]) * 0.2;
      }
    }
    // sleep when still and nothing is driving it
    if (motion < 0.00025 && s.held < 0 && !pinRoller && !reelPin) {
      s.still += dt;
      if (s.still > 0.8) s.asleep = true;
    } else {
      s.still = 0;
    }
  }

  static #pinned(s, i) {
    return (s.attached && i === 0) || (s.pin1 && i === 1) || i === s.held;
  }

  #solve(s, i, j, rest, stiffness, pi, pj) {
    if (pi && pj) return;
    const pos = s.pos;
    const ki = i * 3, kj = j * 3;
    let dx = pos[kj] - pos[ki], dy = pos[kj + 1] - pos[ki + 1], dz = pos[kj + 2] - pos[ki + 2];
    let d = Math.hypot(dx, dy, dz);
    if (d < 1e-7) {
      // coincident (a fresh ticket at the slot): separate along the feed
      dx = this._outDir.x; dy = this._outDir.y; dz = this._outDir.z; d = 1e-7;
      const wi = pi ? 0 : 0.5, wj = pj ? 0 : 0.5;
      const c = rest * stiffness / ((wi + wj) || 1);
      pos[ki] -= dx * c * wi; pos[ki + 1] -= dy * c * wi; pos[ki + 2] -= dz * c * wi;
      pos[kj] += dx * c * wj; pos[kj + 1] += dy * c * wj; pos[kj + 2] += dz * c * wj;
      return;
    }
    const diff = (d - rest) / d * stiffness;
    const wi = pi ? 0 : 1, wj = pj ? 0 : 1;
    const sum = wi + wj;
    const ci = diff * wi / sum, cj = diff * wj / sum;
    pos[ki] += dx * ci; pos[ki + 1] += dy * ci; pos[ki + 2] += dz * ci;
    pos[kj] -= dx * cj; pos[kj + 1] -= dy * cj; pos[kj + 2] -= dz * cj;
  }

  /** floor, counter and machine: push nodes out along the shallowest face */
  #collide(s) {
    const pos = s.pos;
    const mw = this.booth.group.matrixWorld;
    for (let i = 0; i < s.n; i++) {
      if (TicketDispenser.#pinned(s, i)) continue;
      const k = i * 3;
      if (pos[k + 1] < 0.002) pos[k + 1] = 0.002;
      _v1.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(this._boothInv);
      let moved = false;
      for (const b of this._boxes) {
        const lx = _v1.x - b.c.x, ly = _v1.y - b.c.y, lz = _v1.z - b.c.z;
        const m = 0.004;
        const px = b.h.x + m - Math.abs(lx), py = b.h.y + m - Math.abs(ly), pz = b.h.z + m - Math.abs(lz);
        if (px <= 0 || py <= 0 || pz <= 0) continue;
        // never push down through the floor: the bottom face doesn't count
        const pyTop = ly > 0 ? py : Infinity;
        if (pyTop <= px && pyTop <= pz) _v1.y += pyTop;
        else if (pz <= px) _v1.z += Math.sign(lz) * pz;
        else _v1.x += Math.sign(lx) * px;
        moved = true;
      }
      if (moved) {
        _v1.applyMatrix4(mw);
        pos[k] = _v1.x; pos[k + 1] = _v1.y; pos[k + 2] = _v1.z;
      }
    }
  }

  /* ------------------------------------------------------- grab handle */

  #placeProxy() {
    const grabbing = this._heldStrip !== null;
    const s = this.attached;
    this.grab.enabled = grabbing || (!!s && s.n > 1 && this.reeling === 0 && s.count > 0);
    if (grabbing || !this.grab.enabled) return;
    // park the handle on the node nearest any hand
    let best = Infinity;
    for (const hand of this.deps.input.hands) {
      if (!hand.connected) continue;
      for (let i = 1; i < s.n; i++) {
        const d = s.get(i, _v2).distanceToSquared(hand.gripPosition);
        if (d < best) { best = d; this.proxy.position.copy(_v2); }
      }
    }
    // a hand reaching in wakes a sleeping strip and holds off the auto-bank
    if (best < 0.25) { s.wake(); this._idle = 0; }
  }

  /* ------------------------------------------------------------ render */

  #render() {
    const mesh = this.stripMesh;
    let idx = this.#renderStrip(this.attached, 0);
    idx = this.#renderStrip(this.torn, idx);
    mesh.count = idx;
    mesh.visible = idx > 0;
    if (idx > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  /** write one strip's ticket matrices from instance `idx`; returns the next */
  #renderStrip(s, idx) {
    if (!s || s.n < 2) return idx;
    const mesh = this.stripMesh;
    {
      let shrink = 1;
      if (s.pocketT >= 0) {
        // fold toward the hand and shrink away
        const k = Math.min(1, s.pocketT);
        shrink = 1 - k;
        for (let i = 0; i < s.n; i++) {
          s.get(i, _v1).lerp(s._pocketAt, k * 0.35);
          s.set(i, _v1);
        }
      }
      for (let i = 0; i < s.n - 1; i++) {
        if (s.attached && i === 0) {
          // the emerging ticket: drawn full length from node 1 back into
          // the throat (the machine hides the part still inside)
          s.get(1, _v1);
          _f.copy(this._slot).sub(_v1);
          if (_f.lengthSq() < 1e-10) _f.copy(this._outDir).negate();
          _f.normalize();
          _v2.copy(_v1).addScaledVector(_f, TICKET_LEN);
        } else {
          s.get(i, _v2);
          s.get(i + 1, _v1);
        }
        this.#ticketMatrix(_v1, _v2, shrink);
        mesh.setMatrixAt(idx++, _m);
      }
    }
    return idx;
  }

  /** basis for one ticket quad spanning a→b, its width kept near-horizontal */
  #ticketMatrix(a, b, shrink) {
    _f.copy(b).sub(a);
    const len = _f.length() || TICKET_LEN;
    _f.divideScalar(len);
    _s.copy(this._side).addScaledVector(_f, -_f.dot(this._side));
    if (_s.lengthSq() < 1e-4) _s.set(0, 0, 1).addScaledVector(_f, -_f.z);
    _s.normalize();
    _n.crossVectors(_s, _f);
    const sl = Math.max(0.001, shrink);
    _m.makeBasis(
      _v3.copy(_s).multiplyScalar(sl),
      _f.multiplyScalar((len / TICKET_LEN) * sl),
      _n.multiplyScalar(sl),
    );
    _v3.copy(a).add(b).multiplyScalar(0.5);
    _m.setPosition(_v3);
  }

  #updateReadout(t) {
    const value = this.ledger ? this.ledger.balance : (this.deps.progress?.tickets ?? 0);
    const feedingCount = this.feeding ? this.attached?.count ?? 0 : -1;
    const key = value * 1000 + feedingCount;
    if (key === this._shown) return;
    if (t - this._paintAt < 0.16 && this._shown !== -1) return;
    this._shown = key;
    this._paintAt = t;
    this.#paintReadout(value, feedingCount >= 0 ? `+${feedingCount} TICKETS` : 'YOUR TICKETS');
  }
}
