import * as THREE from 'three';
import { DISPLAY_FONT } from './textures.js';
import { settings } from './settings.js';

/**
 * FirstTimeHints — gentle in-world nudges for the three things a newcomer
 * has to discover: moving, grabbing, throwing. Each hint appears only
 * after the player has had a moment to work it out alone, and vanishes
 * for good the first time they actually do the thing (the "learned" flags
 * persist in `settings`, so a returning player never sees them at all).
 *
 * Unmistakable to a newcomer, invisible to anyone who knows:
 *  - nothing shows until the player has hesitated (MOVE after 2.5 s of
 *    standing still at the start, GRAB after 1.5 s within reach of a booth
 *    without picking anything up, THROW after 1.5 s of holding without
 *    letting go), so someone who just plays never sees a single card
 *  - the card is a big painted sign standing in the world where the
 *    action happens — a floor sign plus glowing floor chevrons ahead of
 *    the player for MOVE, a sign over the nearest ball/dart/ring with a
 *    bouncing arrow pointing at it for GRAB, a sign over the booth counter
 *    for THROW. Never head-locked, never a flash, nothing moves the view.
 *  - only one hint at a time; the words follow the current input mode
 *    (sticks and grip in the headset, WASD and clicks on desktop) and
 *    the player's walk-stick choice.
 *
 * COST: at most three draw calls while a hint shows, none once all three
 * are learned (the update returns immediately). The card canvas repaints
 * only when the hint changes — a handful of times per newcomer, ever.
 */

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _head = new THREE.Vector3();
const _dir = new THREE.Vector3();

const MOVE_DELAY = 2.5;     // s standing still before the MOVE sign appears
const GRAB_DELAY = 1.5;     // s within reach of something before GRAB shows
const THROW_DELAY = 1.5;    // s holding before THROW shows
const GRAB_RANGE = 2.4;     // m (horizontal) from the head to a grabbable
const MOVE_LEARN_M = 0.75;  // m of stick locomotion that counts as "moved"
const FLY_CHECK = 0.22;     // s after a release to see if the object flew
const FLY_DIST = 0.3;       // m it must have travelled to count as a throw

const CARD_W = 0.62, CARD_H = 0.31;
const PX_W = 640, PX_H = 320;

export class FirstTimeHints {
  /**
   * @param {object} deps { world, input, grabbables, locomotion }
   */
  constructor({ world, input, grabbables, locomotion }) {
    this.world = world;
    this.input = input;
    this.grabbables = grabbables;
    this.locomotion = locomotion;
    this.active = false;        // only counts time while the player is in the tent
    this._kind = null;          // hint on the card (kept while it fades out)
    this._want = null;          // hint the player needs this frame, or null
    this._paintedKey = '';
    this._fade = 0;
    this._t = 0;                // time inside the experience
    this._still = 0;            // time since entering without moving
    this._nearT = 0;            // time within reach of a grabbable, empty-handed
    this._holdT = 0;            // time holding without throwing
    this._travelAtStart = 0;
    this._pendingFly = [];      // releases awaiting the did-it-fly check
    this._prevHeld = [null, null];
    this._grabTarget = null;
    this._scan = 0;

    this.#build();
    world.onUpdate((dt) => this.#update(dt));
  }

  /** all three learned → nothing to do, ever (until tips are replayed) */
  get done() {
    return settings.data.learnedMove && settings.data.learnedGrab && settings.data.learnedThrow;
  }

  /** the player just entered the tent (VR session or desktop) */
  begin() {
    this.active = true;
    this._still = 0;
    this._travelAtStart = this.locomotion.travelled;
  }

  /** the player left — freeze the clocks and hide everything */
  end() {
    this.active = false;
    this._want = null;
    this._fade = 0;
    this.#applyFade();
  }

  /** BEGINNER TIPS turned back on from the settings board */
  restart() {
    this._still = 0;
    this._nearT = this._holdT = 0;
    this._travelAtStart = this.locomotion.travelled;
  }

  #build() {
    const c = document.createElement('canvas');
    c.width = PX_W; c.height = PX_H;
    this._ctx = c.getContext('2d');
    this._tex = new THREE.CanvasTexture(c);
    this._tex.colorSpace = THREE.SRGBColorSpace;
    this._tex.anisotropy = 8;
    // the card is double-sided basic material drawn late, so it reads
    // against anything; depthTest stays ON so it never shows through walls
    this.card = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W, CARD_H),
      new THREE.MeshBasicMaterial({
        map: this._tex, transparent: true, opacity: 0, toneMapped: false, depthWrite: false,
      }),
    );
    this.card.renderOrder = 20;
    this.card.visible = false;

    // bouncing arrow over the thing to grab (one cone, tip down)
    this.arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.045, 0.11, 12).rotateX(Math.PI),
      new THREE.MeshBasicMaterial({ color: 0x7bffa0, transparent: true, opacity: 0, toneMapped: false }),
    );
    this.arrow.visible = false;

    // floor chevrons leading away from the start — ONE merged mesh
    const chevrons = [];
    for (let i = 0; i < 4; i++) {
      const s = new THREE.Shape();
      s.moveTo(-0.26, 0); s.lineTo(0, 0.24); s.lineTo(0.26, 0);
      s.lineTo(0.26, -0.1); s.lineTo(0, 0.14); s.lineTo(-0.26, -0.1);
      s.closePath();
      const g = new THREE.ShapeGeometry(s);
      g.rotateX(-Math.PI / 2);          // lie flat; shape +Y becomes -Z (forward)
      g.translate(0, 0, -i * 0.42);
      chevrons.push(g);
    }
    const geo = new THREE.BufferGeometry();
    // tiny manual merge (avoids pulling BufferGeometryUtils in for 4 shapes)
    const pos = [], idx = [];
    for (const g of chevrons) {
      const base = pos.length / 3;
      pos.push(...g.attributes.position.array);
      for (const k of g.index.array) idx.push(base + k);
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.chevrons = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0x7bffa0, transparent: true, opacity: 0, depthWrite: false, toneMapped: false,
    }));
    this.chevrons.visible = false;

    this.world.scene.add(this.card, this.arrow, this.chevrons);
  }

  /** stand the MOVE sign + chevrons in front of wherever the player faces */
  #placeMoveSign() {
    this.world.getHeadPosition(_head);
    this.world.camera.getWorldDirection(_dir);
    _dir.y = 0;
    if (_dir.lengthSq() < 1e-4) _dir.set(0, 0, -1);
    _dir.normalize();
    this._movePos = new THREE.Vector3(_head.x + _dir.x * 1.7, 1.25, _head.z + _dir.z * 1.7);
    this._moveYaw = Math.atan2(-_dir.x, -_dir.z);
    // chevrons start just past the sign (a headset sees the floor from
    // ~1.4 m ahead) and lead on toward whatever the player was facing
    this.chevrons.position.set(_head.x + _dir.x * 1.9, 0.015, _head.z + _dir.z * 1.9);
    this.chevrons.rotation.y = this._moveYaw;
  }

  #update(dt) {
    if (!this.active || this.done) {
      if (this._fade > 0) { this._fade = Math.max(0, this._fade - dt * 3); this.#applyFade(); }
      return;
    }
    this._t += dt;
    this.#learn(dt);

    // ---- decide which hint (if any) the player needs right now
    const held = this.grabbables.held.find(Boolean) ?? null;
    let want = null;
    if (held && !settings.data.learnedThrow) {
      this._holdT += dt;
      if (this._holdT > THROW_DELAY) want = 'throw';
    } else {
      this._holdT = 0;
    }
    if (!want && !held && !settings.data.learnedGrab) {
      // scanning ~40 grabbables is cheap, but there's no need every frame
      if ((this._scan -= dt) <= 0) {
        this._scan = 0.15;
        this._grabTarget = this.#nearestGrabbable();
      }
      if (this._grabTarget) {
        this._nearT += dt;
        if (this._nearT > GRAB_DELAY) want = 'grab';
      } else {
        this._nearT = 0;
      }
    }
    if (!want && !settings.data.learnedMove) {
      this._still += dt;
      if (this._still > MOVE_DELAY) want = 'move';
    }

    // switching straight from one hint to another: let the old card fade
    // out first rather than repainting it in place at full opacity
    if (want && this._kind && want !== this._kind && this._fade > 0.05) want = null;
    if (want !== this._want) {
      if (want) this.#appear(want, held);
      this._want = want;
    }
    if (want) this.#repaint(want, held);
    // fade in slowly (it's a suggestion), out quickly (they've got it)
    const target = want ? 1 : 0;
    this._fade += (target - this._fade) * Math.min(1, dt * (want ? 2.5 : 6));
    this.#place();
    this.#applyFade();
  }

  /** watch for each first: moved, grabbed, threw */
  #learn(dt) {
    if (!settings.data.learnedMove
        && this.locomotion.travelled - this._travelAtStart > MOVE_LEARN_M) {
      settings.set('learnedMove', true);
    }
    const { held } = this.grabbables;
    for (let i = 0; i < 2; i++) {
      const g = held[i], prev = this._prevHeld[i];
      if (g && !settings.data.learnedGrab) settings.set('learnedGrab', true);
      // a tool that fires while held (the gallery pistols): firing it is
      // this booth's "throw"
      if (g && g.onTriggerFire && !settings.data.learnedThrow) {
        const hand = this.input.hands[i];
        // (g === prev: the edge that grabbed it doesn't count as a shot)
        const fired = g === prev && (this.input.isXR ? hand.justTriggered : hand.justGrabbed);
        if (fired) settings.set('learnedThrow', true);
      }
      // released: did it fly, or was it just set down?
      if (prev && !g) {
        prev.object.getWorldPosition(_v1);
        this._pendingFly.push({ g: prev, at: _v1.clone(), t: FLY_CHECK });
      }
      this._prevHeld[i] = g;
    }
    for (let k = this._pendingFly.length - 1; k >= 0; k--) {
      const p = this._pendingFly[k];
      if ((p.t -= dt) > 0) continue;
      p.g.object.getWorldPosition(_v1);
      if (_v1.distanceTo(p.at) > FLY_DIST && !settings.data.learnedThrow) {
        settings.set('learnedThrow', true);
      }
      this._pendingFly.splice(k, 1);
    }
  }

  #nearestGrabbable() {
    this.world.getHeadPosition(_head);
    let best = null, bestD = GRAB_RANGE;
    for (const g of this.grabbables.items) {
      if (!g.enabled || g.heldBy) continue;
      g.object.getWorldPosition(_v1);
      // only things at hand height (in a tray, on a counter) — not a ball
      // lying on the far side of a booth
      if (_v1.y < 0.6 || _v1.y > 1.6) continue;
      const d = Math.hypot(_v1.x - _head.x, _v1.z - _head.z);
      if (d < bestD) { best = g; bestD = d; }
    }
    return best;
  }

  /** repaint the card's words only when they actually change */
  #repaint(kind, held) {
    this._kind = kind;
    const tool = kind === 'throw' && !!held?.onTriggerFire;
    const key = `${kind}|${tool}|${this.input.isXR}|${settings.data.walkHand}`;
    if (key === this._paintedKey) return;
    this._paintedKey = key;
    this.#paint(kind, tool);
  }

  /** a hint is about to fade in: pin its world anchor once, here */
  #appear(kind, held) {
    if (kind === 'move') {
      // re-stand the sign ahead of the player if it has faded out (they
      // may have turned around since it was last placed)
      if (this._fade < 0.05 || !this._movePos) this.#placeMoveSign();
    } else if (kind === 'throw') {
      // stand the THROW card a metre ahead, up and off to the LEFT of where
      // they're facing — in view, but above the counter placards and clear
      // of the line
      // they'll throw (or shoot) along. It stays put while they wave it.
      this.world.getHeadPosition(_head);
      this.world.camera.getWorldDirection(_dir).setY(0);
      if (_dir.lengthSq() < 1e-4) _dir.set(0, 0, -1);
      _dir.normalize();
      this._throwPos = new THREE.Vector3(
        _head.x + _dir.x * 1.0 + _dir.z * 0.6,
        _head.y + 0.1,
        _head.z + _dir.z * 1.0 - _dir.x * 0.6);
    }
  }

  /** pose the card (and arrow) for the hint on it — live or fading out */
  #place() {
    const t = this._t, kind = this._kind;
    this.world.getHeadPosition(_head);
    this.arrow.visible = false;
    // the GRAB card floats close to the player, so it can be smaller
    this.card.scale.setScalar(kind === 'grab' ? 0.8 : 1);
    if (kind === 'move') {
      this.card.position.copy(this._movePos);
      this.card.rotation.set(0, this._moveYaw, 0);
    } else if (kind === 'grab') {
      const g = this._grabTarget;
      if (g) {
        g.object.getWorldPosition(_v1);
        // arrow bobs just over the object; card floats above that
        this.arrow.position.set(_v1.x, _v1.y + 0.16 + Math.sin(t * 5) * 0.03, _v1.z);
        this.arrow.visible = true;
        _v2.set(_v1.x, _v1.y + 0.45, _v1.z);
        // pull the card a touch toward the player so it never sinks into
        // the booth behind the tray
        _dir.set(_head.x - _v1.x, 0, _head.z - _v1.z).normalize();
        _v2.addScaledVector(_dir, 0.15);
        this.card.position.copy(_v2);
      }
    } else if (kind === 'throw') {
      this.card.position.copy(this._throwPos);
    }
    if (kind && kind !== 'move') {
      // face the player (yaw only, so it stays upright like a real sign)
      this.card.rotation.set(0, Math.atan2(_head.x - this.card.position.x,
        _head.z - this.card.position.z), 0);
    }
    this.chevrons.visible = this._kind === 'move' && this._fade > 0.01;
  }

  #applyFade() {
    const f = this._fade;
    this.card.material.opacity = f;
    this.card.visible = f > 0.01;
    this.arrow.material.opacity = f;
    if (this.arrow.visible) this.arrow.visible = f > 0.01;
    // chevrons breathe gently while showing (a material uniform, free)
    this.chevrons.material.opacity = f * (0.75 + 0.25 * Math.sin(this._t * 3));
    if (f <= 0.01) this.chevrons.visible = false;
  }

  /** paint the card: one big verb line and one how-to line */
  #paint(kind, tool) {
    const ctx = this._ctx, W = PX_W, H = PX_H;
    const xr = this.input.isXR;
    const walk = settings.data.walkHand === 'right' ? 'RIGHT' : 'LEFT';
    const turn = walk === 'LEFT' ? 'RIGHT' : 'LEFT';
    const copy = {
      move: xr
        ? ['WALK AROUND', `push the ${walk} stick to walk`, `${turn} stick forward: teleport`]
        : ['WALK AROUND', 'W A S D to walk, mouse to look', 'walk up to a booth counter'],
      grab: xr
        ? ['PICK IT UP', 'reach out and squeeze GRIP', '(the button under your middle finger)']
        : ['PICK IT UP', 'look at it and CLICK', 'it must be within arm’s reach'],
      throw: tool
        ? (xr ? ['FIRE!', 'pull the TRIGGER to shoot', 'keep squeezing grip to hold it']
              : ['FIRE!', 'CLICK to shoot', 'aim with the crosshair'])
        : (xr ? ['THROW IT', 'swing your arm and LET GO', 'release grip as your hand moves']
              : ['THROW IT', 'CLICK again to throw', 'aim with the crosshair']),
    }[kind];

    ctx.clearRect(0, 0, W, H);
    // rounded enamel card with a green "go" rule — distinct from booth signs
    ctx.fillStyle = 'rgba(16,30,22,0.92)';
    ctx.beginPath(); ctx.roundRect(6, 6, W - 12, H - 12, 28); ctx.fill();
    ctx.strokeStyle = '#7bffa0'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.roundRect(10, 10, W - 20, H - 20, 24); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `76px ${DISPLAY_FONT}`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(copy[0], W / 2 + 3, 82);
    ctx.fillStyle = '#ffd23f';
    ctx.fillText(copy[0], W / 2, 78);
    fit(ctx, copy[1], 'bold 44px Georgia, serif', W - 60);
    ctx.fillStyle = '#ffe9c9';
    ctx.fillText(copy[1], W / 2, 170);
    fit(ctx, copy[2], 'italic 34px Georgia, serif', W - 60);
    ctx.fillStyle = 'rgba(255,233,201,0.8)';
    ctx.fillText(copy[2], W / 2, 240);
    this._tex.needsUpdate = true;
  }
}

function fit(ctx, text, font, maxW) {
  const m = font.match(/(\d+)px/);
  let size = +m[1];
  ctx.font = font;
  while (ctx.measureText(text).width > maxW && size > 18) {
    size -= 2;
    ctx.font = font.replace(/\d+px/, `${size}px`);
  }
}
