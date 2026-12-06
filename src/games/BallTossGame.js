import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MiniGame } from './registry.js';
import { BoothBase } from '../components/BoothBase.js';
import { BoxCollider, ForceZone, SphereBody } from '../core/Physics.js';
import { CARNIVAL_PALETTE, valuePlateAtlas } from '../core/textures.js';
import { shiny } from '../core/environment.js';
import { BallTossAudio } from './BallTossAudio.js';

/**
 * DOWN THE CLOWN — knock down the wall of plush clown dolls (5 wide,
 * 4 shelves high), boardwalk / Dave & Buster's style.
 *
 * A chute dispenses six dense fabric-skinned balls into a counter tray —
 * they throw and land like small sandbags, not bouncy rubber. Throw them
 * at the shelves of plush clowns; a solid hit punches THROUGH the doll
 * (it slams backwards on its hinge and the ball carries on, momentum
 * spent), glancing hits make it wobble and drop the ball dead. Balls land
 * with a low thunk, get swept to a grate spanning the base of the wall by
 * the sloped floor (a force zone), ride a return pipe, and pop back out
 * into the tray. A watchdog sweeps up any ball that comes to rest where
 * the player can't reach it, so the six balls always come back.
 *
 * WHAT THERE IS TO PLAY FOR
 *
 * - SHELVES. Each shelf wears an enamel price plate at both ends: 10 / 20
 *   / 30 / 40 bottom→top. Knock down EVERY doll on one shelf and it's a
 *   SWEEP: a bonus worth three dolls, +3 seconds on the clock, the shelf's
 *   red lip lights up and a ratchet winch cranks all five dolls straight
 *   back up — PROMOTED. A promoted shelf pays half as much again (then
 *   double) and its dolls start sliding side to side along the shelf
 *   track, faster at level 3. So the wall never runs dry, the best players never run out
 *   of round, and there's a real choice: pick off the easy high-value
 *   dolls, or finish a shelf to make it worth more (and harder).
 * - THE GOLDEN CLOWN. A few seconds into the round one doll ducks into a
 *   trapdoor in its shelf and springs back up gilded and crowned. It's
 *   worth 100 — but it won't hold still: every second or so it ducks
 *   again and pops up in another doll's place, and after a few hops it
 *   is gone until the attendant sets it out again. A glancing hit only
 *   scares it into hopping early. Down it and the whole wall shudders,
 *   the booth bell rings and gold confetti bursts off the shelf.
 *
 * The round starts on the first ball you throw. The RESET button restores
 * everything: dolls winch back up, promoted shelves slide home and drop
 * back to their base price, the golden clown ducks away, loose balls ride
 * the return pipe back to the tray, and the next throw begins a fresh
 * round.
 *
 * Each clown is ONE mesh: all its parts (body, ruff, head, hair, face)
 * are merged into a single vertex-coloured geometry shared by every
 * doll, so the whole wall costs 20 draw calls. The golden clown is the
 * same mesh with a second merged geometry (gilded, crowned) and material
 * swapped in while it's hidden in the trapdoor — no extra draw call. All
 * eight price plates are one mesh; a promotion rewrites a plate's UVs
 * into a pre-painted atlas rather than repainting a canvas.
 */

const BALL_COUNT = 6;
const BALL_RADIUS = 0.043;    // ~plum-sized foam ball (was 0.062, ~30% smaller)
const COLS = 5;
const ROWS = 4;               // 4 rows leaves real headroom between shelves
const ROW_SPACING = 0.36;     // dolls are ~0.27 tall; ~6cm of air above each
const KNOCK_SPEED = 1.5;      // m/s impact needed to knock a target down
const DOWN_ANGLE = -1.72;     // radians the pivot falls back to
const SHELF_Z = -1.05;        // hinge line of every doll (booth-local)
const DOLL_HALF_H = 0.135;    // collider half-height; centre sits this far up

// shelves: base price per doll, bottom → top, and what a promotion does
const ROW_BASE = [10, 20, 30, 40];
const MAX_LEVEL = 3;
const SWEEP_DOLLS = 3;        // a sweep pays this many dolls' worth on top
const SWEEP_TIME = 3;         // seconds a sweep adds to the clock
const SWEEP_RERAISE = 1.35;   // pause after the last doll drops, then the winch
// promoted shelves slide on their track: amplitude (m) and angular speed
const SLIDE = [null, { amp: 0, w: 0 }, { amp: 0.13, w: 1.5 }, { amp: 0.2, w: 2.5 }];
// price multiplier per level. Gentle on purpose: promotions stack with the
// combo multiplier, and ×2/×3 shelves let a hot streak run away with the
// medal scale (play-tested — see the report)
const LEVEL_MULT = [0, 1, 1.5, 2];
const PLATE_VALUES = [10, 15, 20, 30, 40, 45, 60, 80]; // every base × level

// the golden clown
const GOLD_POINTS = 100;
const GOLD_FIRST = 6;         // seconds into the round before its first show
const GOLD_GAP = [5, 8];      // seconds between shows (after a hit or an escape)
const GOLD_HOPS = 3;          // hops per show before it ducks away for good
const GOLD_SHOW = 1.55;       // seconds it holds still between hops (shrinks per hop)
const DUCK_TIME = 0.16;       // trapdoor down (and back up) time

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export class BallTossGame extends MiniGame {
  constructor(deps, pad) {
    super(deps, 45);
    this.readyStatus = 'THROW A BALL TO START';
    this.gameId = 'balltoss';
    // play-tested calibration (see the report): a first-timer's handful of
    // knocks reaches bronze, a steady thrower who sweeps a shelf or downs
    // the golden clown gets silver, gold takes promoted shelves + clowns
    this.medals = [150, 600, 1600];
    // throws land ~1.2 s apart, so the default 2.5 s window chains well; a
    // ×2 cap (not ×3) because promoted shelves already multiply the prices
    this.comboMax = 2;
    const { world, audio, grabbables } = deps;

    // the booth's sandbag-on-doll voice (see BallTossAudio)
    this.sfx = new BallTossAudio(audio, world.scene);

    this.booth = new BoothBase(deps, {
      name: 'DOWN THE CLOWN',
      scoreboardTitle: 'DOWN THE CLOWN',
      width: 4, depth: 3, pad,
      colorA: '#c2183c', colorB: '#f6ead7',
      signColors: { bg: '#2a0f38', rainbow: true, sub: 'SWEEP A SHELF · DOWN THE GOLDEN CLOWN' },
      shelfY: 2.46, // prize shelf clears the top clown row
      // RESET sits just right of the ball tray (tray centre x=0.35), near
      // the front of the counter so it's an easy straight-on reach
      resetButtonLocal: new THREE.Vector3(0.95, 0.98, 1.62),
      onReset: () => this.requestReset(),
    });
    const g = this.booth.group;
    g.updateWorldMatrix(true, true);
    this._worldQuat = g.getWorldQuaternion(new THREE.Quaternion());

    this.targets = [];
    this.rows = [];
    this.balls = [];
    this._pendingReturns = []; // {ball, at} queued by the grate
    this._dispenseQueue = [];  // {ball, at} queued by round start
    this._downCount = 0;
    this._now = 0;
    // the golden clown's show: 'off' between shows, 'on' while it's out.
    // `token` invalidates trapdoor callbacks queued by a show that's over.
    this._gold = { phase: 'off', slot: null, nextAt: Infinity, hopAt: 0, hopsLeft: 0, token: 0 };

    // balls that somehow escape the world come back through the machine
    world.physics.onBodyLost = (body) => {
      const ball = this.balls.find(b => b.body === body);
      if (ball) { body.velocity.set(0, 0, 0); this.#dispense(ball); }
    };

    this.#buildWallColliders();
    this.#buildTargets();
    this.#buildTrayAndChute();
    this.#buildGutter();
    this.#spawnBalls(grabbables, audio, world);

    this.booth.scoreboard.setStatus(this.readyStatus);
  }

  /* ---------------------------------------------------------- build ---- */

  #localToWorld(x, y, z) {
    return this.booth.group.localToWorld(new THREE.Vector3(x, y, z));
  }
  #localDir(x, y, z) {
    return new THREE.Vector3(x, y, z).applyQuaternion(this._worldQuat);
  }

  /** back + side wall colliders so balls stay inside the stall */
  #buildWallColliders() {
    const { physics } = this.deps.world;
    const b = this.booth;
    // draped canvas soaks a heavy ball up — barely any bounce back
    physics.colliderFromMesh(b.backWall, new THREE.Vector3(b.width, 2.6, 0.08), { restitution: 0.15, friction: 0.6, tag: 'canvas' });
    for (const mesh of [b.group.children.filter(c => c.geometry?.parameters?.depth === b.depth)].flat()) {
      physics.colliderFromMesh(mesh, new THREE.Vector3(0.08, 2.6, b.depth), { restitution: 0.15, friction: 0.6, tag: 'canvas' });
    }
  }

  /**
   * One merged, vertex-coloured plush-clown geometry: white pear body,
   * yellow ruffled dress + collar, white head with orange hair puffs,
   * blue nose, bead eyes, red grin, yellow pom on top. Base sits at y=0
   * (the hinge line), face looks down +Z at the player.
   *
   * `golden` builds the golden clown's variant from the same parts: gilded
   * plush and dress (its material is metallic), the face left in its own
   * colours so it still reads as the same friendly doll, and a jewelled
   * crown merged on top.
   */
  static #buildClownGeometry(golden = false) {
    const paint = (geo, hex) => {
      const c = new THREE.Color(hex).convertSRGBToLinear();
      const n = geo.attributes.position.count;
      const colors = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.deleteAttribute('uv'); // mergeGeometries wants matching attributes
      return geo;
    };
    const PLUSH = golden ? '#ffe7a0' : '#ffffff';
    const YELLOW = golden ? '#f5b92e' : '#ffd23f';
    const HAIR = golden ? '#ffb43a' : '#ff6a2a';
    const parts = [
      // yellow dress skirt with white chest and arms above — mostly-white
      // doll with a yellow band, like the real boardwalk plush
      paint(new THREE.ConeGeometry(0.1, 0.13, 11), YELLOW).translate(0, 0.085, 0),
      paint(new THREE.SphereGeometry(0.06, 10, 8), PLUSH)
        .scale(1, 1.15, 0.85).translate(0, 0.16, 0),
      paint(new THREE.SphereGeometry(0.028, 7, 5), PLUSH).translate(-0.078, 0.14, 0),
      paint(new THREE.SphereGeometry(0.028, 7, 5), PLUSH).translate(0.078, 0.14, 0),
      // head
      paint(new THREE.SphereGeometry(0.058, 10, 8), PLUSH).translate(0, 0.235, 0),
      // hair puffs
      paint(new THREE.SphereGeometry(0.03, 7, 5), HAIR).translate(-0.056, 0.248, 0),
      paint(new THREE.SphereGeometry(0.03, 7, 5), HAIR).translate(0.056, 0.248, 0),
      // face: blue nose, bead eyes, red grin
      paint(new THREE.SphereGeometry(0.017, 7, 5), '#3a6bff').translate(0, 0.235, 0.05),
      paint(new THREE.SphereGeometry(0.009, 5, 4), '#1b1b1b').translate(-0.022, 0.256, 0.046),
      paint(new THREE.SphereGeometry(0.009, 5, 4), '#1b1b1b').translate(0.022, 0.256, 0.046),
      paint(new THREE.SphereGeometry(1, 8, 5), '#d4302f')
        .scale(0.028, 0.011, 0.009).translate(0, 0.207, 0.048),
    ];
    if (golden) {
      // five-point crown band seated on the head, ruby + sapphire studs.
      // Kept low (top ≈ 0.315 before the squash) so the crowned doll still
      // clears the shelf above.
      parts.push(
        paint(new THREE.CylinderGeometry(0.042, 0.036, 0.03, 10, 1, true), '#ffcc33')
          .translate(0, 0.296, 0),
        paint(new THREE.SphereGeometry(0.009, 6, 4), '#e8132f').translate(0, 0.297, 0.04),
        paint(new THREE.SphereGeometry(0.007, 6, 4), '#3a6bff').translate(-0.03, 0.297, 0.028),
        paint(new THREE.SphereGeometry(0.007, 6, 4), '#3a6bff').translate(0.03, 0.297, 0.028),
      );
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
        parts.push(paint(new THREE.ConeGeometry(0.011, 0.026, 5), '#ffcc33')
          .translate(Math.cos(a) * 0.038, 0.322, Math.sin(a) * 0.038));
      }
    }
    const merged = mergeGeometries(parts);
    // squat plush proportions; height stays clear of the shelf above
    merged.scale(1.14, 0.93, 0.93);
    return merged;
  }

  /** plush clowns on chunky cream-and-red shelf rows, hinged at the base */
  #buildTargets() {
    const g = this.booth.group;
    const { physics } = this.deps.world;
    const shelfTopMat = new THREE.MeshLambertMaterial({ color: 0xf2e6cd }); // cream boards
    const clownGeo = BallTossGame.#buildClownGeometry();
    const clownMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    // the golden clown: same mesh, gilded crowned geometry + a metallic
    // material swapped in while it's hidden in the trapdoor
    this._dollLook = {
      plain: { geo: clownGeo, mat: clownMat },
      gold: {
        geo: BallTossGame.#buildClownGeometry(true),
        mat: shiny({
          // half-metal: fully metallic gilt just mirrors the booth's dark
          // reds and reads orange-brown from the throw line
          vertexColors: true, metalness: 0.35, roughness: 0.32, envIntensity: 1.3,
          emissive: 0x6a4c08, emissiveIntensity: 0.8,
        }),
      },
    };

    for (let r = 0; r < ROWS; r++) {
      // rows sit just above the counter and stop below the prize shelf
      const shelfY = 0.98 + r * ROW_SPACING;
      // shelf: cream board (visual + collider so balls ricochet off ledges)
      // with a red fascia strip along the front edge, like the real cabinet.
      // Each fascia gets its own lacquer material (still one draw call per
      // shelf, as before) so a swept shelf's lip can light up on its own.
      const fasciaMat = shiny({ color: 0xc2183c, roughness: 0.28, emissive: 0xff3b3b, emissiveIntensity: 0 });
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.03, 0.3), shelfTopMat);
      shelf.position.set(0, shelfY - 0.016, SHELF_Z);
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.09, 0.02), fasciaMat);
      fascia.position.set(0, shelfY - 0.06, -0.89);
      g.add(shelf, fascia);
      physics.colliderFromMesh(shelf, new THREE.Vector3(2.4, 0.03, 0.3), { restitution: 0.3, tag: 'wood' });

      const row = {
        index: r, shelfY, fasciaMat,
        level: 1,
        targets: [],
        // promoted shelves slide: offset = amp·sin(phase); amp eases toward
        // ampGoal so a promotion (or RESET) never jerks the dolls
        amp: 0, ampGoal: 0, w: 0, phase: 0, offset: 0,
        glow: 0,          // fascia emissive, eased toward the level's glow
        flash: 0,         // sweep flash on top, decays
        reraiseAt: 0,     // when a swept shelf's winch starts (0 = none)
        centre: g.localToWorld(new THREE.Vector3(0, shelfY + 0.14, SHELF_Z)),
      };
      this.rows.push(row);

      for (let col = 0; col < COLS; col++) {
        const x = -0.84 + col * 0.42;

        const root = new THREE.Group();          // hinge point on the shelf
        root.position.set(x, shelfY, SHELF_Z);
        const pivot = new THREE.Group();          // rotates backwards when hit
        root.add(pivot);
        const doll = new THREE.Mesh(clownGeo, clownMat);
        pivot.add(doll);
        g.add(root);

        // world-space collider wrapping the standing doll
        root.updateWorldMatrix(true, true);
        const center = root.localToWorld(new THREE.Vector3(0, DOLL_HALF_H, 0));
        // a plush body over a wooden core: essentially zero bounce-back
        // (restitution near 0, heavy tangential grab), and when a hit
        // knocks the doll down the ball punches through the vacated space
        // keeping ~45% of its speed (see Physics punchThrough)
        const collider = physics.addCollider(new BoxCollider(
          center, new THREE.Vector3(0.115, DOLL_HALF_H, 0.05), this._worldQuat,
          { restitution: 0.04, friction: 0.85, punchThrough: 0.45, tag: 'target' },
        ));

        const target = {
          root, pivot, doll, collider, row, col, baseX: x,
          state: 'up',        // up | falling | down | rising
          angVel: 0,
          wobble: 0, wobbleVel: 0,
          downTime: 0,
          worldPos: center.clone(),
          gold: false,
          spin: 0,            // the golden clown pirouettes as it falls
          // trapdoor: duck 0 = standing, 1 = squashed down into the shelf.
          // duckGoal drives it; onHidden runs once at the bottom.
          duck: 0, duckGoal: 0, onHidden: null,
          riseRate: 2.6,
        };
        collider.onHit = (body, impact) => this.#onTargetHit(target, impact);
        row.targets.push(target);
        this.targets.push(target);
      }
    }
    this.#buildPricePlates();

    // cream beadboard backing keeps balls from wedging behind the shelves
    const backboard = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 1.9),
      new THREE.MeshLambertMaterial({ color: 0xd9c9a8 }),
    );
    backboard.position.set(0, 1.85, -1.32);
    this.booth.group.add(backboard);
  }

  /**
   * Enamel price plates, one at each end of every shelf lip — the wall's
   * prices readable from the throw line. All eight are quads of ONE mesh
   * over a pre-painted atlas of every price a shelf can show; a promotion
   * rewrites that shelf's two quads' UVs (#setPlate).
   */
  #buildPricePlates() {
    this._plateAtlas = valuePlateAtlas(PLATE_VALUES);
    const W = 0.2, H = 0.1, X = 1.06;
    const pos = [], uv = [], idx = [];
    for (const row of this.rows) {
      for (const sx of [-1, 1]) {
        const cx = sx * X, cy = row.shelfY - 0.06, z = -0.877;
        const base = pos.length / 3;
        pos.push(cx - W / 2, cy - H / 2, z, cx + W / 2, cy - H / 2, z,
          cx + W / 2, cy + H / 2, z, cx - W / 2, cy + H / 2, z);
        uv.push(0, 0, 0, 0, 0, 0, 0, 0);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const tex = this._plateAtlas.texture;
    this._plates = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
      map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.3,
    }));
    this.booth.group.add(this._plates);
    for (const row of this.rows) this.#setPlate(row);
  }

  /** point a shelf's two plates at its current price in the atlas */
  #setPlate(row) {
    const [u0, v0, u1, v1] = this._plateAtlas.uv(this.#dollValue(row));
    const uv = this._plates.geometry.attributes.uv;
    for (let k = 0; k < 2; k++) {
      const o = (row.index * 2 + k) * 4;
      uv.setXY(o, u0, v0); uv.setXY(o + 1, u1, v0);
      uv.setXY(o + 2, u1, v1); uv.setXY(o + 3, u0, v1);
    }
    uv.needsUpdate = true;
  }

  #dollValue(row) { return ROW_BASE[row.index] * LEVEL_MULT[row.level]; }

  #onTargetHit(target, impact) {
    if (target.state !== 'up' || target.duck >= 0.45) return;
    if (impact >= KNOCK_SPEED) {
      target.state = 'falling';
      target.angVel = -impact * 1.4;
      target.collider.enabled = false; // Physics sees this and lets the ball punch through
      // caught mid-duck: it springs full height and just goes over
      target.duck = target.duckGoal = 0;
      target.onHidden = null;
      target.pivot.scale.set(1, 1, 1);
      this._downCount++;
      const running = this.state === 'running';
      if (target.gold) {
        this.#goldDown(target, impact, running);
      } else {
        // the full sandbag-on-doll THUNK: synthesized wooden-core thump +
        // cloth whump under the recorded punch, pitched down for weight
        this.sfx.dollThunk(target.worldPos, impact);
        if (running) this.addScore(this.#dollValue(target.row), target.worldPos);
      }
      // a doll that was about to become the golden clown (mid-hop) can't now
      if (this._gold.slot === target && !target.gold) this.#endGoldShow(false);
      if (running && target.row.targets.every(x => x.state !== 'up')) this.#sweep(target.row);
    } else {
      // glancing blow: satisfying wobble but no points — the ball drops dead
      target.wobbleVel += impact * 3.5 * (Math.random() > 0.5 ? 1 : -1);
      this.sfx.dollTap(target.worldPos, impact);
      // the golden clown won't stand for being grazed: it hops right away
      if (target.gold && this._gold.phase === 'on' && this._gold.slot === target) {
        this._gold.hopAt = Math.min(this._gold.hopAt, this._now + 0.12);
      }
    }
  }

  /* ---------------------------------------------------- golden clown ---- */

  /** dress (or undress) a doll as the golden clown — only ever while hidden */
  #setGold(target, on) {
    target.gold = on;
    const look = on ? this._dollLook.gold : this._dollLook.plain;
    target.doll.geometry = look.geo;
    target.doll.material = look.mat;
  }

  /** send a standing doll down its trapdoor; `then` runs at the bottom */
  #duck(target, then) {
    target.duckGoal = 1;
    target.onHidden = then;
    this.sfx.springPop(target.worldPos, false);
  }

  /** a standing doll free to take part in a trapdoor swap */
  #free(t) {
    return t.state === 'up' && t.duck === 0 && t.duckGoal === 0 && !t.gold;
  }

  #pickGoldSlot(from) {
    // first show favours the upper shelves; a hop stays on its shelf or
    // the one next door, and always moves to a different column
    const pool = this.targets.filter(t => this.#free(t) && (!from ||
      (Math.abs(t.row.index - from.row.index) <= 1 && t.col !== from.col)));
    if (!pool.length) return null;
    let total = 0;
    for (const t of pool) total += from ? 1 : 1 + t.row.index;
    let pick = Math.random() * total;
    for (const t of pool) {
      pick -= from ? 1 : 1 + t.row.index;
      if (pick <= 0) return t;
    }
    return pool[pool.length - 1];
  }

  #updateGold(t) {
    const G = this._gold;
    if (this.state !== 'running') return;
    if (G.phase === 'off') {
      if (t < G.nextAt) return;
      const slot = this.#pickGoldSlot(null);
      if (!slot) { G.nextAt = t + 1; return; }
      const token = ++G.token;
      G.phase = 'on';
      G.slot = slot;
      G.hopsLeft = GOLD_HOPS;
      G.hopAt = t + DUCK_TIME * 2 + GOLD_SHOW + 0.4; // first look lasts a touch longer
      this.#duck(slot, () => {
        if (token !== G.token) return;
        this.#setGold(slot, true);
        this.booth.scoreboard.setStatus('GOLDEN  CLOWN!');
      });
      return;
    }
    const cur = G.slot;
    if (!cur || t < G.hopAt || cur.duckGoal !== 0 || cur.duck !== 0 || !cur.gold) return;
    const dest = G.hopsLeft > 0 ? this.#pickGoldSlot(cur) : null;
    if (!dest) { this.#endGoldShow(true); return; }
    // the swap: both dolls duck together; at the bottom the gilt moves over
    const token = ++G.token;
    G.hopsLeft--;
    G.slot = dest;
    G.hopAt = t + DUCK_TIME * 2 + GOLD_SHOW * (0.75 + 0.25 * G.hopsLeft / GOLD_HOPS);
    this.#duck(cur, () => { if (cur.state === 'up') this.#setGold(cur, false); });
    this.#duck(dest, () => { if (token === G.token) this.#setGold(dest, true); });
  }

  /**
   * Close the current show. `escape` = it ducks away still standing (end
   * of its hops, round over, RESET); otherwise it was knocked down and the
   * fallen doll keeps its gilt until it's winched back up.
   */
  #endGoldShow(escape) {
    const G = this._gold;
    const slot = G.slot;
    G.token++;
    G.phase = 'off';
    G.slot = null;
    G.nextAt = this._now + GOLD_GAP[0] + Math.random() * (GOLD_GAP[1] - GOLD_GAP[0]);
    if (escape && slot && slot.gold && slot.state === 'up') {
      this.#duck(slot, () => { if (slot.state === 'up') this.#setGold(slot, false); });
    }
    // un-gild any doll a cancelled hop left half-dressed
    for (const x of this.targets) {
      if (x.gold && x !== slot && x.state === 'up' && x.duckGoal === 0) {
        this.#duck(x, () => { if (x.state === 'up') this.#setGold(x, false); });
      }
    }
    if (this.state === 'running') this.booth.scoreboard.setStatus('KNOCK  EM  DOWN!');
  }

  /** the golden clown goes over: the booth makes a fuss */
  #goldDown(target, impact, running) {
    this.sfx.goldThunk(target.worldPos, impact);
    target.spin = 16 * (Math.random() < 0.5 ? -1 : 1);
    target.angVel *= 1.3; // heavier hit, harder fall
    // ends the show even if it was mid-hop (the doll it was hopping to
    // must not pick up the gilt)
    if (this._gold.phase === 'on') this.#endGoldShow(false);
    if (!running) return;
    this.addScore(GOLD_POINTS, target.worldPos);
    const fx = this.deps.fx;
    if (fx) {
      _v1.copy(target.worldPos);
      fx.confetti(_v1, { count: 45, spread: 0.55, speed: 0.75 });
      fx.sparks(_v1, { count: 18, color: 0xffd23f, speed: 1.2 });
      _v1.y += 0.32;
      fx.popup(_v1, 'GOLDEN CLOWN!', { color: 0xffd23f, size: 1.05, life: 1.4, rise: 0.3 });
    }
    this.booth.strikeBell(1, { strength: 0.8 });
    this.booth.flashMarquee(1);
    // the whole wall shudders — nearer dolls rock harder
    for (const x of this.targets) {
      if (x.state !== 'up' || x === target) continue;
      const d = x.worldPos.distanceTo(target.worldPos);
      x.wobbleVel += (4.5 / (1 + d * 3)) * (Math.random() < 0.5 ? -1 : 1);
    }
  }

  /* ---------------------------------------------------------- shelves ---- */

  /** every doll on a shelf is down: bonus, time, lights — then promote it */
  #sweep(row) {
    const bonus = this.#dollValue(row) * SWEEP_DOLLS;
    row.level = Math.min(MAX_LEVEL, row.level + 1);
    row.flash = 1;
    row.reraiseAt = this._now + SWEEP_RERAISE;
    this.#setPlate(row);
    this.addTime(SWEEP_TIME);
    const fx = this.deps.fx;
    _v1.copy(row.centre);
    if (fx) {
      fx.popup(_v1, 'SHELF SWEPT!', { color: 0xff9ad5, size: 1.1, life: 1.5 });
      fx.sparks(_v1, { count: 14, color: 0xff6a8a });
      _v2.copy(row.centre); _v2.y -= 0.12;
      fx.popup(_v2, `+${SWEEP_TIME} SEC`, { color: 0x6ff6ff, size: 0.85, life: 1.5, rise: 0.25 });
    }
    _v1.y += 0.16;
    this.addScore(bonus, _v1, { combo: false });
    this.booth.flashMarquee(1);
  }

  /** a swept shelf's winch: all five dolls crank up together, promoted */
  #reraiseRow(row) {
    row.reraiseAt = 0;
    for (const t of row.targets) {
      if (t.state === 'down' || t.state === 'falling') this.#startRise(t, 0.04 * t.col, 4.4);
    }
    const s = SLIDE[row.level];
    row.ampGoal = s.amp;
    row.w = s.w;
    this.sfx.ratchet(row.centre, 9, 0.055);
  }

  /** counter tray the balls live in + the return chute mouth beside it */
  #buildTrayAndChute() {
    const g = this.booth.group;
    const h = this.booth.counterHeight;
    const woodMat = new THREE.MeshLambertMaterial({ color: 0x54371f });
    const { physics } = this.deps.world;

    // tray: open box sitting on the counter
    const tray = new THREE.Group();
    tray.position.set(0.35, h, 1.5);
    const wallSpecs = [
      // [x, z, sx, sz] tray walls (0.12 tall)
      [0, -0.21, 0.86, 0.04],
      [0, 0.21, 0.86, 0.04],
      [-0.41, 0, 0.04, 0.46],
      [0.41, 0, 0.04, 0.46],
    ];
    for (const [x, z, sx, sz] of wallSpecs) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.12, sz), woodMat);
      wall.position.set(x, 0.06, z);
      tray.add(wall);
    }
    g.add(tray);
    g.updateWorldMatrix(true, true);
    for (const [x, z, sx, sz] of wallSpecs) {
      const center = tray.localToWorld(new THREE.Vector3(x, 0.06, z));
      physics.addCollider(new BoxCollider(
        center, new THREE.Vector3(sx / 2, 0.06, sz / 2), this._worldQuat,
        { restitution: 0.2, tag: 'wood' },
      ));
    }

    this.trayCenter = this.#localToWorld(0.35, h + 0.1, 1.5);

    // return spout: a short chute that rises from the left end of the tray and
    // pours balls back INTO the tray. Its mouth sits just above the tray's
    // left interior, angled down toward the middle so returned balls settle in
    // the tray rather than beside it.
    const metalMat = shiny({ color: 0xaab0c2, metalness: 0.75, roughness: 0.42 });
    const mouthLocal = new THREE.Vector3(0.02, h + 0.22, 1.5);
    // upright feeder housing behind the tray's left corner
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.16), metalMat);
    housing.position.set(-0.14, h + 0.17, 1.44);
    g.add(housing);
    // the angled spout coming off the housing, mouth over the tray
    const spout = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.07, 0.3, 12),
      metalMat,
    );
    spout.position.set(-0.06, h + 0.28, 1.48);
    spout.rotation.z = 0.85;   // tip the open mouth down toward the tray centre
    g.add(spout);
    // a rim ring at the mouth so the opening reads clearly
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.012, 8, 16), metalMat);
    rim.position.copy(mouthLocal);
    rim.rotation.set(Math.PI / 2 - 0.85, 0, 0);
    g.add(rim);
    this.chuteMouthLocal = mouthLocal.clone();
  }

  /** sloped-floor sweep + grate that swallows balls and feeds the chute */
  #buildGutter() {
    const { physics } = this.deps.world;
    const g = this.booth.group;

    // visible grate strip spanning the FULL base of the target wall —
    // wall to wall, so there is no dead corner a ball can rest in front of
    const grate = new THREE.Mesh(
      new THREE.BoxGeometry(3.85, 0.04, 0.34),
      new THREE.MeshLambertMaterial({ color: 0x1d1d26 }),
    );
    grate.position.set(0, 0.021, -1.28);
    g.add(grate);

    // sweep zone: whole booth floor pushes balls toward the grate. Spans
    // the full interior (side wall to side wall, all the way to the back
    // wall) so a ball hugging a wall still gets swept.
    physics.addZone(new ForceZone(
      this.#localToWorld(0, 0.15, 0.05),
      new THREE.Vector3(1.95, 0.18, 1.55),
      this._worldQuat,
      this.#localDir(0, 0, -2.2),
      { maxSpeed: 1.4 },
    ));

    // grate zone: consume the ball, then return it through the chute.
    // Full booth width and deep enough to reach the back wall — the old
    // narrower zone left the back corners uncovered and balls piled up
    // there for good.
    physics.addZone(new ForceZone(
      this.#localToWorld(0, 0.09, -1.3),
      new THREE.Vector3(1.95, 0.14, 0.24),
      this._worldQuat,
      new THREE.Vector3(0, 0, 0),
      {
        onEnter: (body) => this.#swallowBall(body),
      },
    ));
  }

  #swallowBall(body) {
    const ball = this.balls.find(b => b.body === body);
    if (!ball || !body.enabled) return;
    body.enabled = false;
    ball.mesh.visible = false;
    ball.grab.enabled = false;
    this.deps.audio.play('thud', { at: ball.mesh.getWorldPosition(_v1).clone(), volume: 0.4, rate: 1.05 });
    // ball travels the hidden pipe for a moment, then pops out at the tray
    this._pendingReturns.push({ ball, at: this._now + 1.6 });
  }

  #spawnBalls(grabbables, audio, world) {
    const ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 14, 10);
    const seamMat = shiny({ color: 0xf6f2ea, roughness: 0.5 });
    for (let i = 0; i < BALL_COUNT; i++) {
      const color = CARNIVAL_PALETTE[i % CARNIVAL_PALETTE.length];
      // satin rubber sheen — matte enough to read as foam, glossy enough
      // to catch a highlight in flight
      const mesh = new THREE.Mesh(ballGeo, shiny({ color, roughness: 0.38 }));
      // seam ring makes the rolling visible
      const seam = new THREE.Mesh(
        new THREE.TorusGeometry(BALL_RADIUS, 0.006, 6, 18), seamMat);
      seam.rotation.x = Math.PI / 2.6;
      mesh.add(seam);
      world.scene.add(mesh);
      this.deps.shadows?.track(mesh, { radius: BALL_RADIUS * 1.5, strength: 0.85 });

      const body = new SphereBody(mesh, BALL_RADIUS, {
        // a dense fabric ball: barely bounces, grips on contact, stops
        // rolling fast — a small sandbag, not hollow plastic
        restitution: 0.28, friction: 0.5, rollFriction: 1.3,
        linearDamping: 0.05, tag: 'ball',
        gravityScale: 0.95, // near-real weight; throwBoost keeps it aimable
      });
      world.physics.addBody(body);
      // impact noises, rate-limited per ball. Target hits are voiced by the
      // target collider's onHit (the full doll thunk) — don't double them here.
      let lastSound = 0;
      body.onImpact = (speed, tag) => {
        if (this._now - lastSound < 0.09 || tag === 'ball' || tag === 'target') return;
        lastSound = this._now;
        this.sfx.surfaceThud(mesh.getWorldPosition(_v1).clone(), speed, tag);
      };

      const ball = {
        mesh, body,
        roll: audio.createRollLoop(mesh),
        stuckTime: 0, // watchdog: seconds at rest somewhere unreachable
        grab: grabbables.add(mesh, {
          radius: BALL_RADIUS + 0.03, body,
          // generous throw assist: a relaxed flick should reach the top
          // shelf even at near-real gravity
          throwBoost: 1.85,
          // the ball's CENTRE sits its own radius past the palm surface, so
          // it rests against the palm with the fingers curling around it —
          // the looser holdCurl keeps fingertips on, not through, the foam
          holdOffset: { palm: BALL_RADIUS + 0.015, fingers: 0.015 },
          holdCurl: 0.68,
          // the first real throw starts the round (a gentle drop doesn't)
          onThrow: (vel) => { if (vel.length() > 1) this.tryStart(); },
        }),
      };
      this.balls.push(ball);
      // start life resting in the tray
      body.warp(this.trayCenter.clone().add(new THREE.Vector3(
        (i % 3 - 1) * 0.14, 0.05, (i > 2 ? 0.09 : -0.09),
      )));
    }
  }

  /* ------------------------------------------------------- gameplay ---- */

  onRoundStart() {
    this.booth.scoreboard.setStatus('KNOCK  EM  DOWN!');
    const G = this._gold;
    G.token++;
    G.phase = 'off';
    G.slot = null;
    G.nextAt = this._now + GOLD_FIRST;
  }

  onRoundEnd() {
    // (the base class runs the results beat on the scoreboard)
    // knocked dolls stay down — the wall is only re-raised when the player
    // presses RESET for the next round (see onResetRound). The golden
    // clown doesn't hang about for a round that's over.
    if (this._gold.phase === 'on') this.#endGoldShow(true);
    this._gold.nextAt = Infinity;
    for (const row of this.rows) row.reraiseAt = 0;
  }

  /**
   * RESET: winch the whole wall back up, slide promoted shelves home at
   * their base price, send the golden clown back down its trapdoor and
   * recall every loose ball. Works from any state, mid-hop and mid-winch.
   */
  onResetRound() {
    this.booth.scoreboard.setStatus('RESETTING…');
    const G = this._gold;
    if (G.phase === 'on') this.#endGoldShow(true);
    else G.token++;
    G.nextAt = Infinity;
    // any doll still gilded and standing (a cancelled hop) ducks it off
    for (const t of this.targets) {
      if (t.gold && t.state === 'up' && t.duckGoal === 0) {
        this.#duck(t, () => { if (t.state === 'up') this.#setGold(t, false); });
      }
    }
    for (const row of this.rows) {
      row.reraiseAt = 0;
      row.ampGoal = 0;
      if (row.level !== 1) {
        row.level = 1;
        this.#setPlate(row);
      }
    }
    // pull every loose ball back through the machine, one at a time
    this._pendingReturns.length = 0;
    this._dispenseQueue.length = 0;
    let slot = 0;
    for (const ball of this.balls) {
      if (ball.grab.heldBy) continue; // let players keep balls in hand
      ball.body.enabled = false;
      ball.mesh.visible = false;
      ball.grab.enabled = false;
      this._dispenseQueue.push({ ball, at: this._now + 0.4 + slot * 0.35 });
      slot++;
    }
    for (const t of this.targets) if (t.state !== 'up') this.#startRise(t);
  }

  /** winch a fallen doll upright: after `delay` s, at `rate` rad/s */
  #startRise(target, delay = Math.random() * 0.5, rate = 2.6) {
    if (target.state === 'rising') return;
    // a doll caught mid-fall is laid flat first so the winch reads clean
    if (target.state === 'falling') target.pivot.rotation.x = DOWN_ANGLE;
    target.state = 'rising';
    target.riseDelay = delay;
    target.riseRate = rate;
    // a fallen golden clown comes back up as an ordinary doll (it's lying
    // face-down behind its shelf lip, so the change is out of sight)
    if (target.gold) this.#setGold(target, false);
    target.spin = 0;
    // fold any pirouette back to the nearest whole turn as it rises
    const r = target.doll.rotation.y % (Math.PI * 2);
    target.doll.rotation.y = r > Math.PI ? r - Math.PI * 2 : r < -Math.PI ? r + Math.PI * 2 : r;
  }

  /** pop a ball out of the chute mouth so it rolls into the tray */
  #dispense(ball) {
    const mouth = this.booth.group.localToWorld(this.chuteMouthLocal.clone());
    ball.mesh.visible = true;
    ball.grab.enabled = true;
    ball.body.enabled = true;
    ball.body.warp(mouth);
    // gentle pour toward the tray centre — the mouth already sits above the
    // tray, so a soft nudge is enough to drop the ball in and let it settle
    ball.body.velocity.copy(this.#localDir(0.6, 0.15, 0));
    // soft contact tick as the ball tips out of the pipe — the tray thud
    // itself comes from the physics impact when it lands
    this.deps.audio.play('tick', { at: mouth, volume: 0.35, rate: 0.85, jitter: 0.15 });
  }

  onUpdate(dt, t) {
    this._now = t;

    // timed queues
    for (const q of [this._dispenseQueue, this._pendingReturns]) {
      for (let i = q.length - 1; i >= 0; i--) {
        if (t >= q[i].at) {
          this.#dispense(q[i].ball);
          q.splice(i, 1);
        }
      }
    }
    if (this.state === 'running') {
      for (const row of this.rows) if (row.reraiseAt && t >= row.reraiseAt) this.#reraiseRow(row);
    }
    this.#updateGold(t);
    this.#updateRows(dt);
    this.#animateTargets(dt, t);
    this.#updateBallAudio();
    this.#sweepStuckBalls(dt);

    if (this.state === 'resetting') {
      // a stray ball can knock a doll while the wall is rising — re-raise it
      // so the reset always converges on a full standing wall
      for (const target of this.targets) {
        if (target.state === 'down') this.#startRise(target);
      }
      // reset is done once every doll stands plain and still, the shelves
      // are home and the ball machine is quiet
      if (this._dispenseQueue.length === 0 && this._pendingReturns.length === 0 &&
          this.targets.every(x => x.state === 'up' && !x.gold && x.duck === 0 && x.duckGoal === 0) &&
          this.rows.every(r => r.amp < 0.002 && Math.abs(r.offset) < 0.002)) {
        for (const r of this.rows) { r.amp = 0; r.phase = 0; r.offset = 0; }
        this.#placeRows();
        this.finishReset();
      }
    }
  }

  /**
   * Shelf tracks + lights. Promoted shelves slide their five dolls side to
   * side; the colliders and popup anchors ride along. The lacquered lip
   * glows warmer with each promotion and flashes on a sweep.
   */
  #updateRows(dt) {
    let moved = false;
    for (const row of this.rows) {
      const ease = 1 - Math.exp(-dt * 2.2);
      row.amp += (row.ampGoal - row.amp) * ease;
      if (row.ampGoal === 0 && row.amp < 0.002) row.amp = 0;
      if (row.amp > 0 || row.offset !== 0) {
        row.phase += row.w * dt;
        // offset eases home when the slide is being switched off
        row.offset = row.amp > 0 ? row.amp * Math.sin(row.phase) : 0;
        moved = true;
        row._dirty = true;
      }
      const glowGoal = (row.level - 1) * 0.5;
      row.glow += (glowGoal - row.glow) * ease;
      row.flash = Math.max(0, row.flash - dt * 1.4);
      // the sweep flash strobes a few times as it decays — a lit-up lip,
      // not a full-field flash (it's a 2.4 m strip of lacquer)
      const strobe = row.flash > 0 ? row.flash * (0.6 + 0.4 * Math.sin(row.flash * 40)) : 0;
      row.fasciaMat.emissiveIntensity = row.glow + strobe * 1.6;
    }
    if (moved) this.#placeRows();
  }

  /** push each sliding shelf's offset into its dolls, colliders and anchors */
  #placeRows() {
    const g = this.booth.group;
    for (const row of this.rows) {
      if (!row._dirty) continue;
      row._dirty = false;
      for (const t of row.targets) {
        t.root.position.x = t.baseX + row.offset;
        g.localToWorld(_v1.set(t.root.position.x, row.shelfY + DOLL_HALF_H, SHELF_Z));
        t.collider.setTransform(_v1, null);
        t.worldPos.copy(_v1);
      }
    }
  }

  /**
   * Watchdog: the zones cover the floor, but a ball can still come to rest
   * somewhere the sweep can't work on it — wedged in a corner seam, sitting
   * on a shelf between two dolls, asleep on a ledge. Any ball at rest
   * behind the counter line for a few seconds gets quietly swallowed into
   * the return pipe, exactly as if the attendant kicked it into the grate —
   * all six balls ALWAYS come back to the tray.
   */
  #sweepStuckBalls(dt) {
    for (const ball of this.balls) {
      const b = ball.body;
      if (!b.enabled || ball.grab.heldBy) { ball.stuckTime = 0; continue; }
      const still = b.asleep || b.velocity.lengthSq() < 0.01;
      const local = this.booth.group.worldToLocal(_v1.copy(b.position));
      if (still && local.z < 0.5) {
        ball.stuckTime += dt;
        if (ball.stuckTime > 3) {
          ball.stuckTime = 0;
          this.#swallowBall(b);
        }
      } else {
        ball.stuckTime = 0;
      }
    }
  }

  #animateTargets(dt, t) {
    let played = 0;
    for (const target of this.targets) {
      const p = target.pivot;
      switch (target.state) {
        case 'falling':
          // hinge physics: gravity torque + bounce at the stop
          target.angVel -= 6 * dt;
          p.rotation.x += target.angVel * dt;
          if (target.spin) {
            // the golden clown pirouettes on its way over
            target.doll.rotation.y += target.spin * dt;
            target.spin *= Math.exp(-dt * 2.5);
          }
          if (p.rotation.x <= DOWN_ANGLE) {
            p.rotation.x = DOWN_ANGLE;
            if (Math.abs(target.angVel) > 0.8) {
              target.angVel *= -0.35; // clatter bounce
            } else {
              target.state = 'down';
              target.downTime = t;
            }
          }
          break;
        case 'down':
          // a knocked-down doll stays down until the next round is started
          // (onRoundStart raises the whole wall) — it never self-rights.
          break;
        case 'rising': {
          if (target.riseDelay > 0) { target.riseDelay -= dt; break; }
          p.rotation.x += target.riseRate * dt; // steady mechanical winch
          target.doll.rotation.y *= Math.exp(-dt * 6);
          if (p.rotation.x >= 0) {
            p.rotation.x = 0;
            target.doll.rotation.y = 0;
            target.state = 'up';
            target.collider.enabled = true;
            this._downCount--;
            if (played++ < 3) {
              // doll clunks upright against its stop — real wood, no blip
              this.deps.audio.play('knock', { at: target.worldPos, volume: 0.25, rate: 1.15, jitter: 0.12 });
            }
          }
          break;
        }
        case 'up':
          // damped wobble spring on Z tilt
          if (Math.abs(target.wobble) > 0.001 || Math.abs(target.wobbleVel) > 0.001) {
            target.wobbleVel += -target.wobble * 60 * dt - target.wobbleVel * 6 * dt;
            target.wobble += target.wobbleVel * dt;
            p.rotation.z = THREE.MathUtils.clamp(target.wobble, -0.35, 0.35);
          }
          this.#animateDuck(target, dt);
          break;
      }
    }
  }

  /**
   * Trapdoor squash: the doll crushes down into its shelf (squat and
   * bulging, then gone to a flat disc) and springs back up with a little
   * overshoot. The collider only counts while it's mostly standing.
   */
  #animateDuck(target, dt) {
    if (target.duck === target.duckGoal && target.duck === 0) return;
    const step = dt / DUCK_TIME;
    if (target.duckGoal > target.duck) {
      target.duck = Math.min(1, target.duck + step);
      if (target.duck >= 1) {
        const then = target.onHidden;
        target.onHidden = null;
        if (then) then();
        target.duckGoal = 0;
        this.sfx.springPop(target.worldPos, true);
      }
    } else {
      target.duck = Math.max(0, target.duck - step);
    }
    const e = target.duck;
    const rising = target.duckGoal === 0 && e > 0;
    const sy = (1 - 0.98 * e) * (rising ? 1 + 0.22 * Math.sin(Math.PI * e) : 1);
    const sxz = (1 + 0.35 * Math.sin(Math.PI * e)) * (1 - 0.6 * e * e * e);
    target.pivot.scale.set(sxz, sy, sxz);
    target.collider.enabled = e < 0.45;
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
