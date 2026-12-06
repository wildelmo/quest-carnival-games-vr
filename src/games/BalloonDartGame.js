import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MiniGame } from './registry.js';
import { noseOutHoldQuat } from '../core/Grabbables.js';
import { buildDartMesh } from './dartMesh.js';
import { BoothBase } from '../components/BoothBase.js';
import { corkTexture, candyStripeTexture, CARNIVAL_PALETTE } from '../core/textures.js';
import { shiny, makeGlowPoints } from '../core/environment.js';
import { BalloonDartAudio } from './BalloonDartAudio.js';

/**
 * BALLOON DARTS — pop the wall of balloons.
 *
 * A 1.9m x 1.55m (~6ft x 5ft) cork board carries a 7x5 grid of balloons,
 * each tied to a little brass nozzle. Darts lie flat in a tray on the
 * counter, noses already aimed at the board; throw them, they arc, stick
 * into the cork (or a balloon — POP, shards, points) and are quietly
 * re-racked by the invisible attendant a couple of seconds later.
 *
 * WHAT THERE IS TO PLAY FOR
 *
 * - Plain balloons pay 10.
 * - CANDY-STRIPE balloons are FIRECRACKERS (15): pop one and it sets off
 *   every balloon around it in a crackling ripple — and a striped
 *   neighbour sets off ITS neighbours. Worth aiming for the one with the
 *   most balloons still around it.
 * - GOLD balloons (25) hide a PRIZE STAR: popping one springs a stamped
 *   tin star out of the cork where it was. It only stays a few seconds —
 *   put a dart's needle in that little star for +100, a tin "ting", the
 *   booth bell and a burst of confetti. The precision shot the first-timer
 *   won't make and the regular hunts for.
 * - Clear the board and it's a new WAVE: a bonus, +8 seconds, and the
 *   attendant's air hose sweeps the manifold and re-inflates the whole
 *   board — every balloon worth more (×2, ×3…), more specials, and from
 *   wave 2 the balloons bob and sway on their nozzles. So a clear leads
 *   somewhere better instead of ending the round early.
 *
 * The round starts on the first dart you throw. The big red RESET button
 * re-racks every loose dart, folds away any prize star, and runs the
 * re-inflation show back to a wave-1 board: balloons whose colours
 * change deflate first, nozzles refill limp scraps of rubber that swell
 * back into balloons with a wobbly overshoot — no balloon ever just
 * "appears".
 *
 * A picked-up dart SNAPS INTO A THROWING GRIP: the glove pinches into the
 * classic "OK sign" around the barrel (index and middle at the thumb, see
 * Hands.js) while the dart itself swings nose-out over the fingertips —
 * however you plucked it from the tray, a beat later you're visibly
 * holding a dart, not a dart-through-fist. From there it rides the wrist
 * 1:1; on release the needle swings into the flight path over the first
 * fraction of a second, so any arm action throws true.
 *
 * Darts are NOT physics bodies: they fly on a swept segment each frame and
 * test balloon spheres + the board plane, which is cheaper and far more
 * reliable at Quest frame rates than collision-resolving a fast needle.
 *
 * DRAW CALLS: the balloons are instanced — one InstancedMesh per look
 * (plain colours via instance colour, gold, candy-stripe), each sized for
 * the whole board and repacked every frame with just the live balloons
 * wearing that look (the transforms are rewritten each frame for the
 * jiggle anyway, so packing is free and the GPU never draws a parked
 * instance). Nozzles and prize stars are instanced too. The whole board
 * is ~5 draw calls (it was ~105 when every balloon, knot and nozzle was
 * its own mesh), and a balloon changing type costs nothing.
 */

const COLS = 7, ROWS = 5;
const COUNT = COLS * ROWS;
const BALLOON_R = 0.105;
const BOARD_W = 1.9, BOARD_H = 1.55;
const DART_COUNT = 6;
const DART_GRAVITY = -5.5;   // darts fly a bit flat — feels accurate, not floaty
const RERACK_DELAY = 2.5;
const NEEDLE_LEN = 0.1;      // needle tip rides this far ahead of the dart origin
const FACE = 0.045;          // board-local z where a needle meets the cork

// what each balloon pays on wave 1 (later waves multiply)
const POINTS = { plain: 10, fire: 15, gold: 25 };
// specials per wave: wave 1, 2, 3+ (the rest are plain)
// (three firecrackers on wave 1 so a good player can actually clear the
// board inside the round — play-tested: with two, even a near-perfect
// thrower ran out of clock a few balloons short)
const WAVE_LAYOUT = [{ gold: 2, fire: 3 }, { gold: 3, fire: 3 }, { gold: 3, fire: 4 }];
const WAVE_BONUS = 100;      // × the wave just cleared
const WAVE_TIME = 8;         // seconds a clear adds to the clock
const WAVE_PAUSE = 0.9;      // beat between the last pop and the air hose
const WAVE_STAGGER = 0.035;  // seconds between nozzles as a new wave fills
const BOB = [0, 0, 0.022, 0.036]; // bob amplitude (m) by wave, capped at 3

// the prize star behind a gold balloon
const STAR_POINTS = 100;
const STAR_TIME = 4.5;       // seconds it stays out
const STAR_R = 0.085;        // tip radius; the needle must land within 0.75 R of its centre
const STAR_SLOTS = 4;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _v6 = new THREE.Vector3();
const _v7 = new THREE.Vector3();
const _m1 = new THREE.Matrix4();
const _m0 = new THREE.Matrix4().makeScale(0, 0, 0);
const _c1 = new THREE.Color();
const _q1 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _s1 = new THREE.Vector3();

// plain balloon colours: the palette minus its yellow, so nothing on the
// board can be mistaken for a gold balloon from the throw line
const PLAIN_COLORS = CARNIVAL_PALETTE.filter(c => c !== 0xffd23f);
const GOLD_SHARD = new THREE.Color(0xffd23f);
const FIRE_SHARDS = [new THREE.Color(0xe8132f), new THREE.Color(0xfff1dc)];

export class BalloonDartGame extends MiniGame {
  constructor(deps, pad) {
    super(deps, 40);
    this.readyStatus = 'THROW A DART TO START';
    this.gameId = 'darts';
    // play-tested calibration (see the report): a first-timer's dozen pops
    // makes bronze; silver wants a firecracker chain or a star; gold needs
    // a cleared board and a wave-2 run
    this.medals = [120, 450, 1200];
    const { world } = deps;

    this.sfx = new BalloonDartAudio(deps.audio, world.scene);

    this.booth = new BoothBase(deps, {
      name: 'BALLOON DARTS',
      width: 3.6, depth: 2.6, pad,
      colorA: '#1d2a63', colorB: '#ffd23f',
      signColors: { bg: '#7a1f33', fg: '#ffd23f', sub: 'GOLD HIDES A STAR · STRIPES GO BANG' },
      shelfY: 2.46, // the 5ft balloon board needs the wall below it clear
      // RESET sits just right of the dart tray so it's an easy,
      // straight-on reach from the throwing spot
      resetButtonLocal: new THREE.Vector3(0.35, 0.98, 1.45),
      onReset: () => this.requestReset(),
    });
    this.booth.group.updateWorldMatrix(true, true);
    this._now = 0;
    this.balloons = [];
    this.darts = [];
    this._inflateQueue = [];   // { balloon, at } waiting for their nozzle turn
    this._chainQueue = [];     // { balloon, at } firecracker ripple pops
    this.wave = 1;
    this._waveAt = 0;          // when the next wave's air hose starts (0 = none)
    this._bob = 0;             // current bob amplitude (eases to the wave's)
    this._bobGoal = 0;

    this.#buildBoard();
    this.#buildBalloons();
    this.#buildStars();
    this.#buildDarts();
    this.#buildShardPool();

    this.booth.scoreboard.setStatus(this.readyStatus);
  }

  /* ---------------------------------------------------------- build ---- */

  #buildBoard() {
    const g = this.booth.group;
    // cork board, tilted back a touch like the real thing
    this.board = new THREE.Group();
    this.board.position.set(0, 1.62, -1.12);
    this.board.rotation.x = 0.06;
    const cork = new THREE.Mesh(
      new THREE.BoxGeometry(BOARD_W, BOARD_H, 0.05),
      new THREE.MeshLambertMaterial({ map: corkTexture() }),
    );
    // lacquered candy frame
    const frameMat = shiny({ color: 0xe02249, roughness: 0.26 });
    for (const [x, y, w, h] of [
      [0, BOARD_H / 2 + 0.04, BOARD_W + 0.16, 0.08],
      [0, -BOARD_H / 2 - 0.04, BOARD_W + 0.16, 0.08],
      [-BOARD_W / 2 - 0.04, 0, 0.08, BOARD_H],
      [BOARD_W / 2 + 0.04, 0, 0.08, BOARD_H],
    ]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), frameMat);
      bar.position.set(x, y, 0);
      this.board.add(bar);
    }
    this.board.add(cork);
    g.add(this.board);
    g.updateWorldMatrix(true, true);
  }

  /**
   * An InstancedMesh with room for the whole board. Slots are packed fresh
   * every frame (see #updateBalloons): only live balloons wearing this look
   * are written and `count` is cut to them, so the GPU never processes
   * parked instances.
   */
  #boardInstances(geo, mat, count) {
    const im = new THREE.InstancedMesh(geo, mat, count);
    im.count = 0;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // a fixed bound around the board: instances move every frame, so don't
    // let three recompute (or cull on) a bound built from parked slots
    im.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.1), 1.35);
    this.board.add(im);
    return im;
  }

  #buildBalloons() {
    // shared geometry: pear-shaped balloon + knot, merged so one instance
    // draws both
    const body = new THREE.SphereGeometry(BALLOON_R, 12, 10);
    body.scale(1, 1.18, 1);
    const knot = new THREE.ConeGeometry(0.02, 0.03, 6);
    knot.translate(0, -BALLOON_R * 1.18 - 0.012, 0);
    const balloonGeo = mergeGeometries([body, knot]);

    // taut latex: tight speculars + env glints sell "balloon" instantly
    this._looks = {
      plain: this.#boardInstances(balloonGeo, shiny({
        color: 0xffffff, roughness: 0.16, envIntensity: 1.1,
      }), COUNT),
      gold: this.#boardInstances(balloonGeo, shiny({
        color: 0xffd23f, metalness: 0.65, roughness: 0.2, envIntensity: 1.3,
        emissive: 0xffb300, emissiveIntensity: 0.3,
      }), COUNT),
      fire: this.#boardInstances(balloonGeo, shiny({
        map: candyStripeTexture(), roughness: 0.18, envIntensity: 1.1,
        emissive: 0xff2a1a, emissiveIntensity: 0.06,
      }), COUNT),
    };
    this._goldMat = this._looks.gold.material;

    // nozzles never move: one static instanced batch
    const nozzles = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.012, 0.016, 0.04, 8),
      shiny({ color: 0xd4af37, metalness: 1, roughness: 0.35 }),
      COUNT,
    );

    const spanX = BOARD_W - 0.34, spanY = BOARD_H - 0.32;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = r * COLS + c;
        const x = -spanX / 2 + (c / (COLS - 1)) * spanX + (Math.random() - 0.5) * 0.02;
        const y = -spanY / 2 + (r / (ROWS - 1)) * spanY + (Math.random() - 0.5) * 0.02;

        // nozzle is always there — it's what "inflates" the balloon on reset
        _q1.setFromAxisAngle(_v1.set(1, 0, 0), Math.PI / 2);
        _m1.compose(_v2.set(x, y, 0.045), _q1, _s1.set(1, 1, 1));
        nozzles.setMatrixAt(i, _m1);

        // seven colours over seven columns: step three per row so no
        // column (or row) is a single colour
        const color = new THREE.Color(PLAIN_COLORS[(c + r * 3) % PLAIN_COLORS.length]);
        this.balloons.push({
          i, row: r, col: c,
          kind: 'plain', color,
          alive: true,
          basePos: new THREE.Vector3(x, y + BALLOON_R * 0.9, 0.065),
          nozzlePos: new THREE.Vector3(x, y, 0.045),
          pos: new THREE.Vector3(),   // current board-local centre
          phase: Math.random() * Math.PI * 2,
          inflate: 1,          // 0..1 animated during re-inflation
          inflateT: 0,
          deflating: false,    // shrinking away before a change of type
          kick: 0,             // extra jiggle from a nearby bang, decays
          worldPos: new THREE.Vector3(),
          neighbours: null,
        });
      }
    }
    this.board.add(nozzles);
    // the plain look's per-instance colour buffer (repacked with its slots)
    this._looks.plain.setColorAt(0, _c1.setRGB(1, 1, 1));
    this._looks.plain.instanceColor.setUsage(THREE.DynamicDrawUsage);
    // 8-neighbourhood, for the firecracker ripple
    for (const b of this.balloons) {
      b.neighbours = this.balloons.filter(o => o !== b &&
        Math.abs(o.row - b.row) <= 1 && Math.abs(o.col - b.col) <= 1);
    }
    this.#assignKinds(this.#layoutFor(1), true);
    this.#updateBalloons(0, 0);
  }

  /** a stamped-tin five-point star, instanced for the few that can be out */
  #buildStars() {
    const shape = new THREE.Shape();
    for (let k = 0; k < 10; k++) {
      const a = Math.PI / 2 + (k / 10) * Math.PI * 2;
      const r = k % 2 ? STAR_R * 0.45 : STAR_R;
      if (k === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.008, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1,
    });
    this._starMat = shiny({
      color: 0xffd23f, metalness: 0.85, roughness: 0.22, envIntensity: 1.5,
      emissive: 0xffa000, emissiveIntensity: 0.5,
    });
    this._starIM = this.#boardInstances(geo, this._starMat, STAR_SLOTS);
    // a warm additive halo behind each star so it reads as a prize from
    // the throw line (one Points draw, hidden while no star is out)
    this._starGlow = makeGlowPoints(
      Array.from({ length: STAR_SLOTS }, () => new THREE.Vector3()), { size: 0.42, opacity: 0.8 });
    this._starGlow.points.visible = false;
    this.board.add(this._starGlow.points);
    this.stars = Array.from({ length: STAR_SLOTS }, () => ({
      state: 'off',          // off | out | hit | away
      t: 0,                  // seconds in this state
      pos: new THREE.Vector3(),
      worldPos: new THREE.Vector3(),
      spin: 0,
    }));
  }

  #buildDarts() {
    const g = this.booth.group;
    const h = this.booth.counterHeight;
    // shallow wooden tray on the counter: the darts lie flat in it, noses
    // already pointing at the balloon board, ready to pick up and throw
    const tray = new THREE.Group();
    tray.position.set(-0.4, h, 1.42);
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.02, 0.3),
      new THREE.MeshLambertMaterial({ color: 0x2a2a35 }),
    );
    pad.position.y = 0.01;
    tray.add(pad);
    const trayMat = new THREE.MeshLambertMaterial({ color: 0x54371f });
    for (const [x, z, sx, sz] of [
      [0, -0.16, 0.64, 0.04],
      [0, 0.16, 0.64, 0.04],
      [-0.32, 0, 0.04, 0.36],
      [0.32, 0, 0.04, 0.36],
    ]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.05, sz), trayMat);
      wall.position.set(x, 0.025, z);
      tray.add(wall);
    }
    g.add(tray);

    for (let i = 0; i < DART_COUNT; i++) {
      const color = CARNIVAL_PALETTE[(i * 2 + 1) % CARNIVAL_PALETTE.length];
      // dart anatomy lives in dartMesh.js, shared with the hand-lab page
      const dart = buildDartMesh(color);
      this.deps.world.scene.add(dart);
      this.deps.shadows?.track(dart, { radius: 0.07, strength: 0.55 });

      const rackPosLocal = new THREE.Vector3(-0.4 - 0.225 + i * 0.09, h + 0.035, 1.42);
      const d = {
        mesh: dart, state: 'racked',
        velocity: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        rackPosLocal,
        rerackAt: 0,
        stickWobble: 0,
        grab: null,
      };
      d.grab = this.deps.grabbables.add(dart, {
        radius: 0.075,
        throwBoost: 1.45, // darts are precise, not powerful — help them along
        // a picked-up dart SEATS ITSELF in a real throwing grip: the glove
        // blends into its dart pinch (see PINCH in Hands.js — index+middle
        // bunched on the barrel, thumb arced around the far side) while the
        // dart swings nose-out along the finger axis, mid-barrel landing in
        // the pocket between the finger pads. Numbers dialled in ON THE
        // HEADSET with the in-game DartGripTuner (hold a dart, squeeze the
        // empty hand's grip); /hand-lab.html has the same knobs on desktop.
        holdOffset: { palm: 0.043, fingers: 0.059, up: 0.059 },
        holdCurl: 0.55,
        holdPose: 'pinch',
        holdQuat: noseOutHoldQuat(-15.4),
        onGrab: () => { d.state = 'held'; },
        onThrow: (vel) => this.#throwDart(d, vel),
      });
      this.darts.push(d);
      this.#rackDart(d, true);
    }
  }

  /** pool of rubber shards reused for every pop */
  #buildShardPool() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(
      [-0.02, 0, 0, 0.02, 0, 0, 0, 0.035, 0], 3));
    geo.computeVertexNormals();
    this.shards = new THREE.InstancedMesh(
      geo,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.95 }),
      48,
    );
    this.shards.frustumCulled = false;
    this.deps.world.scene.add(this.shards);
    this._shardData = Array.from({ length: 48 }, () => ({
      life: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: Math.random() * 6,
    }));
    this._shardCursor = 0;
    // park all instances at zero scale
    for (let i = 0; i < 48; i++) this.shards.setMatrixAt(i, _m0);
    this.shards.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------ board types ---- */

  /** a fresh kind for every slot: the wave's specials scattered at random */
  #layoutFor(wave) {
    const spec = WAVE_LAYOUT[Math.min(wave, WAVE_LAYOUT.length) - 1];
    const kinds = new Array(COUNT).fill('plain');
    const free = Array.from({ length: COUNT }, (_, i) => i);
    const take = () => free.splice((Math.random() * free.length) | 0, 1)[0];
    for (let n = 0; n < spec.gold; n++) kinds[take()] = 'gold';
    for (let n = 0; n < spec.fire; n++) kinds[take()] = 'fire';
    return kinds;
  }

  /** dress balloons in their kinds (only call for balloons not on show) */
  #assignKinds(kinds, all = false) {
    for (const b of this.balloons) {
      if (!all && b.alive) continue;
      this.#setKind(b, kinds[b.i]);
    }
  }

  #setKind(b, kind) { b.kind = kind; }

  #pointsFor(b) { return POINTS[b.kind] * this.wave; }

  /* -------------------------------------------------------- gameplay ---- */

  onRoundStart() {
    this.booth.scoreboard.setStatus('POP  THE  BALLOONS!');
  }

  onRoundEnd() {
    // the round's over: no new wave fills, but a ripple already lit still
    // goes off (it just doesn't score)
    this._waveAt = 0;
  }

  /** RESET: the attendant re-racks every loose dart, then re-inflates */
  onResetRound() {
    this.booth.scoreboard.setStatus('RE-INFLATING…');
    for (const d of this.darts) {
      if (d.state !== 'held') this.#rackDart(d, true);
    }
    this._chainQueue.length = 0;
    this._inflateQueue.length = 0;
    this._waveAt = 0;
    this.wave = 1;
    this._bobGoal = 0;
    // any prize star still out folds away
    for (const s of this.stars) if (s.state === 'out' || s.state === 'hit') this.#starAway(s);
    // a fresh wave-1 layout. Balloons already wearing the right look stay;
    // the ones that must change deflate first, then refill with the rest
    const kinds = this.#layoutFor(1);
    const refill = [];
    for (const b of this.balloons) {
      if (b.alive && b.kind === kinds[b.i] && !b.deflating) continue;
      b.nextKind = kinds[b.i];
      if (b.alive) b.deflating = true;
      else refill.push(b);
    }
    // #updateInflateQueue calls finishReset() once the board is whole again;
    // deflating balloons queue themselves when they're empty
    refill.sort(() => Math.random() - 0.5);
    refill.forEach((b, i) => this.#queueInflate(b, this._now + 0.3 + i * 0.22));
  }

  #queueInflate(b, at) {
    if (b.nextKind) { this.#setKind(b, b.nextKind); b.nextKind = null; }
    this._inflateQueue.push({ balloon: b, at });
  }

  #throwDart(dart, vel) {
    dart.state = 'flying';
    dart.velocity.copy(vel);
    dart.mesh.getWorldPosition(dart.prevPos);
    // too gentle to fly — it just tumbles to the counter or floor
    if (vel.length() < 1.2) return;
    this.tryStart(); // the first real throw begins the round
    dart.velocity.multiplyScalar(1.05);
    // a thrown dart is silent — you only hear where it lands
  }

  #rackDart(dart, instant = false) {
    dart.state = 'racked';
    dart.mesh.position.copy(this.booth.group.localToWorld(dart.rackPosLocal.clone()));
    // lying flat in the tray, needle aimed at the board
    this.booth.group.getWorldQuaternion(dart.mesh.quaternion);
    if (!instant) this.deps.audio.play('tick', { at: dart.mesh, volume: 0.2, jitter: 0.15 });
  }

  /**
   * Burst a balloon. `chain` = set off by a firecracker (pays ×1, quieter
   * recorded pop — a ripple of eight full-gain bangs is just noise).
   */
  #popBalloon(balloon, popPos, chain = false) {
    if (!balloon.alive) return;
    balloon.alive = false;
    balloon.deflating = false;
    if (chain) {
      this.deps.audio.play('pop', { at: popPos.clone(), volume: 0.8, rate: 1.08, jitter: 0.1, refDistance: 4, rolloff: 1.0 });
    } else {
      this.deps.audio.playPop(popPos.clone());
    }
    this.#burstShards(popPos, balloon);
    // the bang rocks the balloons around it on their nozzles
    for (const n of balloon.neighbours) n.kick = Math.min(1, n.kick + (balloon.kind === 'fire' ? 0.9 : 0.45));

    const running = this.state === 'running';
    if (running) this.addScore(this.#pointsFor(balloon), popPos, chain ? { combo: false } : undefined);
    if (balloon.kind === 'fire') this.#lightFirecracker(balloon, popPos);
    if (balloon.kind === 'gold' && running) this.#springStar(balloon);
    this.#checkCleared();
  }

  /** the striped balloon goes off: every neighbour pops in a quick ripple */
  #lightFirecracker(balloon, at) {
    this.sfx.crackle(at);
    this.booth.flashMarquee(0.8);
    const fx = this.deps.fx;
    if (fx) fx.sparks(at, { count: 22, color: 0xff7a2a, speed: 1.4 });
    let k = 0;
    for (const n of balloon.neighbours) {
      if (!n.alive || n.inflate < 0.85) continue;
      if (this._chainQueue.some(q => q.balloon === n)) continue;
      // orthogonal neighbours first, diagonals a beat later — it ripples
      const diag = n.row !== balloon.row && n.col !== balloon.col;
      this._chainQueue.push({ balloon: n, at: this._now + 0.07 + (diag ? 0.09 : 0) + k++ * 0.012 });
    }
  }

  #updateChain(t) {
    for (let i = this._chainQueue.length - 1; i >= 0; i--) {
      const q = this._chainQueue[i];
      if (t < q.at) continue;
      this._chainQueue.splice(i, 1);
      if (q.balloon.alive && q.balloon.inflate >= 0.85) this.#popBalloon(q.balloon, q.balloon.worldPos, true);
    }
    if (!this._chainQueue.length) this.#checkCleared();
  }

  /** every balloon gone (and no ripple still going off) → the next wave */
  #checkCleared() {
    // (a wave still waiting on its nozzles isn't a cleared board)
    if (this.state !== 'running' || this._waveAt || this._chainQueue.length ||
        this._inflateQueue.length) return;
    if (this.balloons.some(b => b.alive)) return;
    const cleared = this.wave;
    const fx = this.deps.fx;
    this.board.localToWorld(_v7.set(0, 0.1, 0.2));
    this.addScore(WAVE_BONUS * cleared, _v7, { combo: false });
    this.addTime(WAVE_TIME);
    if (fx) {
      _v7.y += 0.25;
      fx.popup(_v7, 'BOARD CLEARED!', { color: 0xffd23f, size: 1.3, life: 1.8 });
      _v7.y -= 0.5;
      fx.popup(_v7, `+${WAVE_TIME} SEC`, { color: 0x6ff6ff, size: 1, life: 1.8, rise: 0.25 });
      fx.confetti(_v7, { count: 80, spread: 1.2 });
    }
    this.booth.strikeBell(2, { strength: 0.8 });
    this.booth.flashMarquee(1);
    // a short rainbow chase — unless the last-seconds blink owns the ring
    if (this.booth.marqueeMode !== 'urgent') this.booth.setMarqueeMode('win', 2);
    this.wave++;
    this._waveAt = this._now + WAVE_PAUSE;
  }

  /** the air hose sweeps the manifold: a whole new, livelier board */
  #inflateWave() {
    this._waveAt = 0;
    this.#assignKinds(this.#layoutFor(this.wave));
    // fill column by column, left to right, like a hose walked along the
    // manifold — the whole board in ~1.5 s
    const order = this.balloons.filter(b => !b.alive)
      .sort((a, b) => a.col - b.col || a.row - b.row);
    order.forEach((b, i) => this.#queueInflate(b, this._now + i * WAVE_STAGGER + Math.random() * 0.02));
    this.sfx.compressor(this.board.localToWorld(_v7.set(0, 0, 0.1)), order.length * WAVE_STAGGER + 0.35);
    this._bobGoal = BOB[Math.min(this.wave, BOB.length - 1)];
    this.booth.scoreboard.setStatus(`WAVE ${this.wave}  ·  ×${this.wave}`);
  }

  /* ---------------------------------------------------- prize star ---- */

  /** a popped gold balloon springs a tin star out of the cork behind it */
  #springStar(balloon) {
    let s = this.stars.find(x => x.state === 'off');
    if (!s) {
      // all slots busy (rare): recycle whichever has been out longest
      s = this.stars.reduce((a, b) => (a.state === 'out' && a.t > b.t ? a : b));
    }
    s.state = 'out';
    s.t = 0;
    s.spin = 0;
    s.pos.copy(balloon.basePos).setZ(FACE + 0.012);
    this.board.localToWorld(s.worldPos.copy(s.pos));
    this.sfx.starSpring(s.worldPos, true);
  }

  #starAway(s) {
    s.state = 'away';
    s.t = 0;
    this.sfx.starSpring(s.worldPos, false);
  }

  /** a needle landed on the prize star */
  #starHit(s, at) {
    s.state = 'hit';
    s.t = 0;
    s.spin = 26;
    this.sfx.starPing(at);
    if (this.state !== 'running') return;
    this.addScore(STAR_POINTS, at);
    const fx = this.deps.fx;
    if (fx) {
      fx.confetti(at, { count: 50, spread: 0.6, speed: 0.75 });
      fx.sparks(at, { count: 20, color: 0xffd23f, speed: 1.3 });
      _v7.copy(at); _v7.y += 0.22;
      fx.popup(_v7, 'STAR!', { color: 0xffd23f, size: 1.2, life: 1.4 });
    }
    this.booth.strikeBell(1, { strength: 0.85 });
    this.booth.flashMarquee(1);
  }

  #updateStars(dt, t) {
    let any = false, n = 0;
    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      if (s.state === 'off') continue;
      any = true;
      s.t += dt;
      let scale = 1, rotZ = 0, rotY = 0;
      if (s.state === 'out') {
        // spring out with an overshoot, then a hopeful little wobble;
        // the last second it twitches, telegraphing that it's leaving
        const k = Math.min(1, s.t / 0.22);
        scale = k < 1 ? k * (1.3 - 0.3 * k) * 1.1 : 1;
        rotZ = Math.sin(t * 5 + i) * 0.12 + (1 - k) * -1.2;
        if (s.t > STAR_TIME - 1) scale *= 1 + 0.12 * Math.sin(s.t * 30);
        if (s.t >= STAR_TIME) this.#starAway(s);
      } else if (s.state === 'hit') {
        // knocked spinning on its spring like a pinwheel, then folds away
        s.spin *= Math.exp(-dt * 1.2);
        rotY = (s.rotY = (s.rotY || 0) + s.spin * dt);
        scale = 1 + 0.25 * Math.max(0, 1 - s.t * 3);
        if (s.t > 1.1) { s.rotY = 0; this.#starAway(s); }
      } else if (s.state === 'away') {
        scale = Math.max(0, 1 - s.t / 0.2);
        rotZ = s.t * 6;
        if (s.t >= 0.2) { s.state = 'off'; continue; }
      }
      _q1.setFromEuler(_e1.set(0, rotY, rotZ));
      _m1.compose(s.pos, _q1, _s1.setScalar(Math.max(0.001, scale)));
      this._starIM.setMatrixAt(n++, _m1);
    }
    this._starIM.count = n;
    if (n) this._starIM.instanceMatrix.needsUpdate = true;
    this.#updateStarGlow(any);
    // gold latex + tin stars catch the light: a slow shimmer on the shared
    // materials (two uniforms, no texture work)
    this._goldMat.emissiveIntensity = 0.24 + 0.14 * Math.sin(t * 3.1);
    this._starMat.emissiveIntensity = 0.45 + 0.3 * Math.sin(t * 7);
  }

  #updateStarGlow(any) {
    const glow = this._starGlow;
    glow.points.visible = any;
    if (!any) return;
    const pos = glow.points.geometry.attributes.position;
    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      const k = s.state === 'out' ? Math.min(1, s.t / 0.22) * (0.8 + 0.2 * Math.sin(s.t * 9))
        : s.state === 'hit' ? Math.max(0, 1.4 - s.t) : s.state === 'away' ? Math.max(0, 1 - s.t / 0.2) * 0.5 : 0;
      pos.setXYZ(i, s.pos.x, s.pos.y, s.pos.z - 0.01);
      glow.setColor(i, _c1.setRGB(k, k * 0.72, k * 0.25));
    }
    pos.needsUpdate = true;
    glow.commit();
  }

  /* ------------------------------------------------------------ fx ---- */

  #burstShards(pos, balloon) {
    for (let n = 0; n < 8; n++) {
      const idx = this._shardCursor;
      const s = this._shardData[idx];
      this._shardCursor = (this._shardCursor + 1) % this._shardData.length;
      s.life = 0.45;
      s.pos.copy(pos);
      s.vel.set(
        (Math.random() - 0.5) * 3.2,
        Math.random() * 2.2 + 0.4,
        (Math.random() - 0.5) * 3.2,
      );
      const col = balloon.kind === 'gold' ? GOLD_SHARD
        : balloon.kind === 'fire' ? FIRE_SHARDS[n & 1] : balloon.color;
      this.shards.setColorAt(idx, _c1.copy(col));
    }
    if (this.shards.instanceColor) this.shards.instanceColor.needsUpdate = true;
  }

  onUpdate(dt, t) {
    this._now = t;
    if (this._waveAt && t >= this._waveAt && this.state === 'running') this.#inflateWave();
    this.#updateDarts(dt, t);
    this.#updateChain(t);
    this.#updateBalloons(dt, t);
    this.#updateStars(dt, t);
    this.#updateShards(dt);
    this.#updateInflateQueue(t);
  }

  #updateDarts(dt, t) {
    for (const d of this.darts) {
      switch (d.state) {
        case 'flying': {
          d.prevPos.copy(d.mesh.position);
          d.velocity.y += DART_GRAVITY * dt;
          d.mesh.position.addScaledVector(d.velocity, dt);
          // the needle SWINGS into the velocity vector rather than snapping:
          // a dart released at any angle (the pinch grip rides the wrist,
          // so the nose points wherever the hand was cocked at release)
          // visibly rights itself over the first ~100ms, like real flights
          // do. lookAt() points +Z at the target and the nose is modelled
          // on -Z, so aim at a point BEHIND the dart to make the needle lead.
          _q1.copy(d.mesh.quaternion);
          _v1.copy(d.velocity).normalize();
          _v2.copy(d.mesh.position).sub(_v1);
          d.mesh.lookAt(_v2);
          d.mesh.quaternion.slerp(_q1, Math.exp(-14 * dt));
          this.#sweepDart(d);
          // settle on whatever is below: the counter top when the dart is
          // over it (a gentle drop near the tray), otherwise the tent floor
          const rest = this.#restHeightAt(d.mesh.position);
          if (d.state === 'flying' && d.mesh.position.y < rest) {
            d.mesh.position.y = rest;
            d.state = 'fallen';
            d.rerackAt = t + RERACK_DELAY;
            this.deps.audio.play('tick', { at: d.mesh, volume: 0.3, rate: 0.9, jitter: 0.15 });
          }
          break;
        }
        case 'stuck':
          // brief wobble after impact
          if (d.stickWobble > 0) {
            d.stickWobble -= dt;
            d.mesh.rotation.z += Math.sin(t * 40) * 0.02 * (d.stickWobble / 0.3);
          }
          if (t >= d.rerackAt) this.#rackDart(d);
          break;
        case 'fallen':
          if (t >= d.rerackAt) this.#rackDart(d);
          break;
      }
    }
  }

  /** where a falling dart comes to rest: counter top when over it, else floor */
  #restHeightAt(worldPos) {
    _v3.copy(worldPos);
    this.booth.group.worldToLocal(_v3);
    const overCounter = Math.abs(_v3.x) < this.booth.width / 2 &&
      Math.abs(_v3.z - this.booth.depth / 2) < 0.25;
    return overCounter ? this.booth.counterHeight + 0.02 : 0.03;
  }

  /** swept needle-tip segment vs balloons, then vs the cork plane */
  #sweepDart(d) {
    // The needle TIP does the hitting, one NEEDLE_LEN ahead of the dart's
    // origin (mid-barrel). Sweeping the origin — and parking it offset along
    // the BOARD NORMAL — left the visible needle point NEEDLE_LEN * lateral
    // angle away from the true impact point: darts thrown at the board's
    // sides stuck a good inch from where they visibly hit. Sweep the tip
    // and park the dart along its own flight axis so the point stays put.
    const dir = _v4.copy(d.velocity).normalize();
    const tip0 = _v5.copy(d.prevPos).addScaledVector(dir, NEEDLE_LEN);
    const tip1 = _v6.copy(d.mesh.position).addScaledVector(dir, NEEDLE_LEN);

    // balloons: closest approach of the tip's segment to each alive centre
    for (const b of this.balloons) {
      if (!b.alive || b.inflate < 0.85 || b.deflating) continue;
      _v1.subVectors(tip1, tip0);
      const segLen2 = _v1.lengthSq();
      if (segLen2 < 1e-8) continue;
      _v2.subVectors(b.worldPos, tip0);
      const s = THREE.MathUtils.clamp(_v2.dot(_v1) / segLen2, 0, 1);
      _v3.copy(tip0).addScaledVector(_v1, s);
      if (_v3.distanceToSquared(b.worldPos) < (BALLOON_R * 1.12) ** 2) {
        this.#popBalloon(b, _v3);
        // dart keeps flying — often sticks into the cork right behind
      }
    }

    // cork board plane (board local z = 0.05 is the face)
    _v1.copy(tip0); this.board.worldToLocal(_v1);
    _v2.copy(tip1); this.board.worldToLocal(_v2);
    if (_v1.z > FACE && _v2.z <= FACE) {
      const s = (_v1.z - FACE) / (_v1.z - _v2.z);
      _v3.lerpVectors(_v1, _v2, s); // where the needle point meets the cork
      if (Math.abs(_v3.x) < BOARD_W / 2 + 0.08 && Math.abs(_v3.y) < BOARD_H / 2 + 0.08) {
        // dart is fast enough to stick?
        if (d.velocity.lengthSq() > 4) {
          // a prize star out at this spot? the needle has to land within
          // 0.75 of its tip radius — inside the star's body, arms excepted
          for (const st of this.stars) {
            if (st.state !== 'out' || st.t < 0.1) continue;
            const dx = _v3.x - st.pos.x, dy = _v3.y - st.pos.y;
            if (dx * dx + dy * dy < (STAR_R * 0.75) ** 2) {
              this.#starHit(st, this.board.localToWorld(_v7.copy(_v3)));
              break;
            }
          }
          d.state = 'stuck';
          d.stickWobble = 0.3;
          d.rerackAt = this._now + RERACK_DELAY;
          // park ~2cm of needle past the contact point, body trailing back
          // along the flight line, heading locked to the flight direction
          const contact = this.board.localToWorld(_v3.clone());
          d.mesh.position.copy(contact).addScaledVector(dir, 0.02 - NEEDLE_LEN);
          _v1.copy(d.mesh.position).sub(dir);
          d.mesh.lookAt(_v1); // nose is on -Z: aim at a point behind
          // real wood knock, pitched up a touch — dart thunking into cork.
          // Big refDistance so the thunk carries back to the throwing line.
          this.deps.audio.play('knock',
            { at: d.mesh, volume: 0.8, rate: 1.35, jitter: 0.1, refDistance: 3.5, rolloff: 1.0 });
        } else {
          // bounced off — dull rap on the boards, no buzzer
          d.velocity.multiplyScalar(-0.2);
          this.deps.audio.play('knock',
            { at: d.mesh, volume: 0.35, rate: 1.05, jitter: 0.12, refDistance: 3.5, rolloff: 1.0 });
        }
      }
    }
  }

  /**
   * Every live balloon's transform, written straight into its look's
   * instance slot: inflation swell, deflation, idle jiggle (bigger after
   * a nearby bang), and the wave bob that keeps later waves moving. The
   * dart hit test reads worldPos, so it follows the bob exactly.
   */
  #updateBalloons(dt, t) {
    this._bob += (this._bobGoal - this._bob) * (1 - Math.exp(-dt * 1.5));
    if (this._bobGoal === 0 && this._bob < 0.0005) this._bob = 0;
    const bob = this._bob;
    const L = this._looks;
    let nPlain = 0, nGold = 0, nFire = 0;
    for (const b of this.balloons) {
      if (!b.alive) continue;
      let sx = 1, sy = 1;
      b.pos.copy(b.basePos);
      if (b.deflating) {
        // a type change on RESET: the balloon sags empty (then refills)
        b.inflate = Math.max(0, b.inflate - dt / 0.3);
        sx = Math.max(0.08, b.inflate);
        sy = sx * (0.75 + 0.25 * b.inflate);
        b.pos.y -= (1 - b.inflate) * BALLOON_R * 0.8;
        if (b.inflate <= 0) {
          b.deflating = false;
          b.alive = false;
          this.#queueInflate(b, t + 0.1 + Math.random() * 0.4);
          continue;
        }
      } else if (b.inflate < 1) {
        // inflating: swell with a rubbery overshoot at the end
        b.inflateT += dt;
        const k = Math.min(1, b.inflateT / 0.55);
        const ease = k < 0.8 ? (k / 0.8) ** 1.6 : 1 + Math.sin((k - 0.8) / 0.2 * Math.PI) * 0.12;
        b.inflate = k;
        sx = Math.max(0.08, ease);
        sy = sx * (0.75 + 0.25 * k); // starts limp/droopy, rounds out
        b.pos.y -= (1 - k) * BALLOON_R * 0.8;
      }
      if (bob > 0) {
        // later waves: balloons bob and sway on their nozzles, out of step
        b.pos.y += Math.sin(t * 1.9 + b.phase) * bob;
        b.pos.x += Math.sin(t * 1.3 + b.phase * 1.7) * bob * 0.7;
      }
      // idle jiggle — tethered balloons are never quite still — kicked
      // harder for a moment by any pop next door
      b.kick = Math.max(0, b.kick - dt * 1.6);
      const j = 1 + b.kick * 5;
      _e1.set(Math.cos(t * 1.7 + b.phase) * 0.04 * j, 0, Math.sin(t * 2.1 + b.phase + b.kick * 9) * 0.055 * j);
      _q1.setFromEuler(_e1);
      _m1.compose(b.pos, _q1, _s1.set(sx, sy, sx));
      // pack into the next free slot of this balloon's look
      if (b.kind === 'plain') {
        L.plain.setMatrixAt(nPlain, _m1);
        L.plain.setColorAt(nPlain++, b.color);
      } else if (b.kind === 'gold') {
        L.gold.setMatrixAt(nGold++, _m1);
      } else {
        L.fire.setMatrixAt(nFire++, _m1);
      }
      this.board.localToWorld(b.worldPos.copy(b.pos));
    }
    L.plain.count = nPlain; L.gold.count = nGold; L.fire.count = nFire;
    L.plain.instanceMatrix.needsUpdate = true;
    L.plain.instanceColor.needsUpdate = true;
    L.gold.instanceMatrix.needsUpdate = true;
    L.fire.instanceMatrix.needsUpdate = true;
  }

  #updateShards(dt) {
    let any = false;
    for (let i = 0; i < this._shardData.length; i++) {
      const s = this._shardData[i];
      if (s.life <= 0) continue;
      any = true;
      s.life -= dt;
      s.vel.y -= 6 * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.spin += dt * 10;
      const sc = Math.max(0, s.life / 0.45);
      _m1.makeRotationY(s.spin);
      _m1.scale(_v1.set(sc, sc, sc));
      _m1.setPosition(s.pos);
      this.shards.setMatrixAt(i, _m1);
    }
    if (any) this.shards.instanceMatrix.needsUpdate = true;
  }

  #updateInflateQueue(t) {
    for (let i = this._inflateQueue.length - 1; i >= 0; i--) {
      const job = this._inflateQueue[i];
      if (t < job.at) continue;
      this._inflateQueue.splice(i, 1);
      const b = job.balloon;
      if (b.alive) continue;
      b.alive = true;
      b.inflate = 0.01;
      b.inflateT = 0;
      b.kick = 0;
      // re-inflation is visual only per balloon — 35 blips in a row was pure
      // arcade noise (a new wave gets ONE compressor hiss instead)
    }
    if (this.state !== 'resetting') return;
    // a stray dart can pop a balloon mid-show — refill it so the reset
    // always converges on a whole board
    for (const b of this.balloons) {
      if (!b.alive && !b.deflating && !this._inflateQueue.some(q => q.balloon === b)) {
        this.#queueInflate(b, t + 0.2);
      }
    }
    // reset finished?
    if (this._inflateQueue.length === 0 && !this._chainQueue.length &&
        this.balloons.every(b => b.alive && !b.deflating && b.inflate >= 1) &&
        this.stars.every(s => s.state === 'off') && this._bob === 0) {
      this.finishReset();
    }
  }
}
