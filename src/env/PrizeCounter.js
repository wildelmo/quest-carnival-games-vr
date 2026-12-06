import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BoxCollider } from '../core/Physics.js';
import { shiny, makeGlowPoints } from '../core/environment.js';
import {
  signTexture, barberPoleTexture, DISPLAY_FONT, LED_FONT,
} from '../core/textures.js';
import { BoothBell } from '../components/BoothBell.js';
import { TicketLedger } from '../components/TicketLedger.js';
import { PRIZES, PRIZE_BY_ID, prizeMaterials, appendPrizeParts } from './prizeCatalog.js';
import { PrizeCollection } from './PrizeCollection.js';

/**
 * PrizeCounter — where tickets are spent.
 *
 * A prize wall in the classic redemption-counter style, against the tent
 * wall between the entrance doorway and the window beside the Milk Bottles
 * pad (pad 3), facing back into the tent so it's the first thing you see
 * when you turn round from the spawn point:
 *
 *   - a marquee "PRIZES" sign ringed with chasing bulbs
 *   - a big ticket-balance board ("TICKETS 136") readable from the spawn,
 *     with a one-line hint underneath that always says what to do next
 *     ("WIN 12 TICKETS FOR THE RUBBER DUCK!" at zero)
 *   - a 3×3 wall of cubbies, one prize each, cheapest at the bottom and the
 *     gold trophy crowning the top row — "aim higher"
 *   - under every cubby a price tag and a big dome button: poke it in VR,
 *     or look at the prize or its button up close and press E on desktop.
 *     Tags and domes are green when you can afford the prize, red when you
 *     can't yet, gold once it's yours.
 *   - a delivery tray at counter height: a bought prize hops out of its
 *     cubby and lands in the tray in front of you, ready to grab
 *   - beside it, under the window, the "YOUR PRIZES" bench where everything
 *     you own waits between sessions (see PrizeCollection)
 *
 * BUY: enough tickets → the counter's brass bell rings twice, confetti,
 * "SOLD!", the cubby empties (a WON! card stays) and the prize is yours.
 * Too few → a dull clunk from the locked button and "NEED 34 MORE" over
 * the tag (the tag flashes). Owned → the button FETCHES that prize to the
 * tray from wherever it is in the tent.
 *
 * BUDGET: ~14 draw calls for counter + bench at zero prizes owned (one
 * merged world-space structure, one merged display of every unsold prize,
 * one atlas mesh for all tags, one instanced mesh for all domes, the sign,
 * bulbs, glow, board, bench labels and the bell). Owned prizes add 1–3
 * each (see PrizeCollection). Canvas repaints happen only on balance or
 * ownership changes, and the board's count-up is capped at ~8/s.
 */

// placement: pad-angle space (wall point at angle a = (sin a·R, -cos a·R)).
// The entrance is at 3/7·2π ≈ 2.693 and the window by pad 3 at π: the
// clear wall between their frames is ≈ 2.86 … 3.03 at the canvas.
const CAB_ANGLE = 2.946;
const CAB_RADIUS = 7.73;          // front face of the cubby wall
const CAB_W = 1.4, CAB_D = 0.42;
const TRAY_TOP = 0.85, TRAY_D = 0.36;
const ROW_Y = [1.05, 1.5, 1.95];  // cubby floors
const COL_X = [-0.44, 0, 0.44];
const CUBBY_TOP = 2.5;
const BOARD_Y = 2.68;
const SIGN_Y = 3.06;
// the collection bench under the window
const BENCH_POS = new THREE.Vector3(-0.25, 0, 7.82);
const BENCH_YAW = Math.PI;
const BENCH_W = 1.9, BENCH_FRONT_D = 0.24, BENCH_BACK_D = 0.18;
const BENCH_FRONT_TOP = 0.42, BENCH_BACK_TOP = 0.74;
const BENCH_X = { front: [-0.72, -0.36, -0.08, 0.22, 0.6], back: [-0.66, -0.22, 0.22, 0.66] };

const BUTTON_REACH = 0.075;        // grip-centre to dome centre (VR poke)
const DESKTOP_RANGE = 2.4;
const COOLDOWN = 0.6;

const C_RED = '#7a1424', C_GREEN = '#1f8a4c', C_GOLD = '#d9a520';
const DOME_RED = new THREE.Color(0xd8243c);
const DOME_GREEN = new THREE.Color(0x2fd36a);
const DOME_GOLD = new THREE.Color(0xffc93a);

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _s = new THREE.Vector3(1, 1, 1);

/** fill a geometry with one colour (non-indexed, position/normal/color) */
function painted(geo, color, matrix) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (matrix) g.applyMatrix4(matrix);
  _c.set(color);
  const col = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < col.length; i += 3) { col[i] = _c.r; col[i + 1] = _c.g; col[i + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class PrizeCounter {
  /** @param {object} deps the shared deps bag (world, input, audio, grabbables, locomotion, fx, progress, events) */
  constructor(deps) {
    this.deps = deps;
    const { world } = deps;
    this.progress = deps.progress;
    this.ledger = TicketLedger.for(deps);

    // cubby-wall frame: origin on the floor at the centre of the front face,
    // +Z out into the tent
    this.group = new THREE.Group();
    this.group.name = 'prize-counter';
    this.group.position.set(Math.sin(CAB_ANGLE) * CAB_RADIUS, 0, -Math.cos(CAB_ANGLE) * CAB_RADIUS);
    this.group.rotation.y = -CAB_ANGLE;
    world.scene.add(this.group);
    this.bench = new THREE.Group();
    this.bench.name = 'prize-bench';
    this.bench.position.copy(BENCH_POS);
    this.bench.rotation.y = BENCH_YAW;
    world.scene.add(this.bench);
    this.group.updateWorldMatrix(true, true);
    this.bench.updateWorldMatrix(true, true);
    this._quat = this.group.getWorldQuaternion(new THREE.Quaternion());
    this._benchQuat = this.bench.getWorldQuaternion(new THREE.Quaternion());

    this.slots = PRIZES.map((def) => this.#slotFor(def));
    this.#buildStructure();
    this.#buildSign();
    this.#buildBoard();
    this.#buildTags();
    this.#buildButtons();
    this.#buildBenchLabels();
    this.bell = new BoothBell(deps, { pitch: 1.18 });
    this.bell.group.position.set(CAB_W / 2 + 0.02, 2.25, 0.07);
    this.group.add(this.bell.group);
    this.#addColliders();
    this.#addBlockers();

    this.collection = new PrizeCollection(deps, {
      homePose: (id, p, q) => this.#homePose(id, p, q),
      trayPose: (id, p, q) => this.#trayPose(id, p, q),
      inTray: (p) => this.#inTray(p),
    });

    this._display = null;
    this._now = 0;
    this._boardShown = -1;
    this._boardTarget = 0;
    this._boardPaintAt = 0;
    this._boardHint = '';
    this._tagsKey = '';
    this._aimed = -1;
    this.#syncOwned();
    this.#refresh(true);

    this.progress?.onChange((kind) => {
      if (kind === 'reset') this.collection.clear();
      if (kind === 'prize' || kind === 'reset') this.#syncOwned();
      this.#refresh(kind === 'prize' || kind === 'reset');
    });
    this.ledger?.onChange(() => this.#refresh(false));
    world.onUpdate((dt, t) => this.#update(dt, t));
  }

  /* -------------------------------------------------------------- public */

  /** press the button under a prize (what a poke / E does); for tests too */
  press(id) {
    const i = this.slots.findIndex(s => s.def.id === id);
    if (i >= 0) this.#press(i, null);
  }

  /** world point in front of the wall at eye height (for tests / guides) */
  viewPoint(out = new THREE.Vector3(), dist = 1.0) {
    return this.group.localToWorld(out.set(0, 1.55, TRAY_D + dist));
  }

  owned(id) { return !!this.progress?.hasPrize(id); }

  /* --------------------------------------------------------------- slots */

  #slotFor(def) {
    const [col, row] = def.slot;
    const x = COL_X[col], yf = ROW_Y[row];
    return {
      def,
      prizeLocal: new THREE.Vector3(x, yf + def.r + 0.004, -0.2),
      buttonLocal: new THREE.Vector3(x - 0.13, yf - 0.055, 0.035),
      tagLocal: new THREE.Vector3(x + 0.075, yf - 0.055, 0.032),
      cooldown: 0, press: 0, flash: 0,
    };
  }

  #homePose(id, outPos, outQuat) {
    const def = PRIZE_BY_ID.get(id);
    const [tier, idx] = def.bench;
    const front = tier === 'front';
    const y = (front ? BENCH_FRONT_TOP : BENCH_BACK_TOP) + def.r + 0.004;
    const z = front ? -BENCH_FRONT_D / 2 : -BENCH_FRONT_D - BENCH_BACK_D / 2;
    this.bench.localToWorld(outPos.set(BENCH_X[tier][idx], y, z));
    outQuat.copy(this._benchQuat).multiply(def.displayQuat);
  }

  /** where a delivered / fetched prize lands: in the tray under its cubby, facing you */
  #trayPose(id, out, outQuat) {
    const def = PRIZE_BY_ID.get(id);
    const x = THREE.MathUtils.clamp(COL_X[def.slot[0]] * 0.95, -0.45, 0.45);
    outQuat.copy(this._quat).multiply(def.displayQuat);
    return this.group.localToWorld(out.set(x, TRAY_TOP + def.r + 0.01, Math.max(0.15, def.r + 0.005)));
  }

  #inTray(p) {
    _v1.copy(p);
    this.group.worldToLocal(_v1);
    return Math.abs(_v1.x) < CAB_W / 2 && _v1.z > -0.05 && _v1.z < TRAY_D + 0.05 && _v1.y < TRAY_TOP + 0.45;
  }

  /* ------------------------------------------------------------- build */

  /** cabinet + bench as one vertex-coloured mesh in world space */
  #buildStructure() {
    const parts = [];
    const gm = this.group.matrixWorld, bm = this.bench.matrixWorld;
    const box = (frame, w, h, d, x, y, z, color) => {
      _m.makeTranslation(x, y, z).premultiply(frame);
      parts.push(painted(new THREE.BoxGeometry(w, h, d), color, _m.clone()));
    };
    const WOOD = 0x6b4426, DARKWOOD = 0x3d2614, RED = 0xa3173a, CREAM = 0xf3e6c8,
      GOLD = 0xd8b13f, VELVET = 0x4a0f22, SHELF = 0x8a5a33;
    const hw = CAB_W / 2;
    // lower counter with the delivery tray on top
    box(gm, CAB_W, TRAY_TOP - 0.03, CAB_D + TRAY_D, 0, (TRAY_TOP - 0.03) / 2, (TRAY_D - CAB_D) / 2, RED);
    box(gm, CAB_W + 0.04, 0.03, CAB_D + TRAY_D + 0.02, 0, TRAY_TOP - 0.015, (TRAY_D - CAB_D) / 2, WOOD);
    box(gm, CAB_W - 0.04, 0.008, TRAY_D - 0.04, 0, TRAY_TOP + 0.002, TRAY_D / 2, 0x2a1a10); // felt
    box(gm, CAB_W + 0.04, 0.05, 0.02, 0, TRAY_TOP + 0.025, TRAY_D - 0.01, GOLD);           // lip
    for (const sx of [-1, 1]) box(gm, 0.02, 0.05, TRAY_D, sx * (hw + 0.01), TRAY_TOP + 0.025, TRAY_D / 2, GOLD);
    // cream panels on the counter front, like the booth skirts
    for (let i = 0; i < 4; i++) {
      box(gm, CAB_W / 4 - 0.04, TRAY_TOP - 0.14, 0.006, -hw + CAB_W / 8 + i * CAB_W / 4, (TRAY_TOP - 0.03) / 2, TRAY_D + 0.003, i % 2 ? CREAM : 0xd23a52);
    }
    box(gm, CAB_W + 0.02, 0.06, 0.02, 0, 0.03, TRAY_D + 0.005, DARKWOOD);                  // kick plate
    // the cubby wall
    const wallH = CUBBY_TOP - TRAY_TOP;
    box(gm, CAB_W, wallH, 0.02, 0, TRAY_TOP + wallH / 2, -CAB_D + 0.01, VELVET);          // back
    for (const sx of [-1, 1]) box(gm, 0.04, wallH + 0.4, CAB_D, sx * (hw - 0.02), TRAY_TOP + (wallH + 0.4) / 2, -CAB_D / 2, RED);
    for (const x of [-0.22, 0.22]) box(gm, 0.02, wallH, CAB_D - 0.02, x, TRAY_TOP + wallH / 2, -CAB_D / 2, SHELF);
    for (const y of ROW_Y) box(gm, CAB_W - 0.06, 0.03, CAB_D - 0.02, 0, y - 0.015, -CAB_D / 2, SHELF);
    box(gm, CAB_W, 0.04, CAB_D, 0, CUBBY_TOP + 0.02, -CAB_D / 2, WOOD);                     // top
    box(gm, CAB_W - 0.06, ROW_Y[0] - 0.11 - TRAY_TOP, 0.03, 0, (TRAY_TOP + ROW_Y[0] - 0.11) / 2, 0.0, DARKWOOD);
    // price rails under each row (buttons + tags mount on them)
    for (const y of ROW_Y) {
      box(gm, CAB_W - 0.04, 0.11, 0.03, 0, y - 0.055, 0.012, CREAM);
      box(gm, CAB_W - 0.04, 0.012, 0.035, 0, y - 0.004, 0.014, GOLD);
      box(gm, CAB_W - 0.04, 0.008, 0.034, 0, y - 0.108, 0.013, GOLD);
    }
    // board frame and sign backing
    box(gm, CAB_W + 0.06, 0.36, 0.05, 0, BOARD_Y, -0.02, DARKWOOD);
    box(gm, 1.56, 0.42, 0.05, 0, SIGN_Y, -0.075, 0x3a2a10);
    for (const sx of [-1, 1]) box(gm, 0.04, SIGN_Y - CUBBY_TOP - 0.2, 0.04, sx * 0.55, (SIGN_Y + CUBBY_TOP) / 2 - 0.05, -0.1, DARKWOOD);
    // button collars (the domes are one instanced mesh)
    for (const s of this.slots) {
      _m.compose(s.buttonLocal, _q.setFromAxisAngle(_v1.set(1, 0, 0), Math.PI / 2), _s).premultiply(gm);
      parts.push(painted(new THREE.CylinderGeometry(0.05, 0.058, 0.02, 12, 1, true), 0x3a3d4a, _m.clone()));
      parts.push(painted(new THREE.CircleGeometry(0.05, 12), 0x3a3d4a, _m.clone().multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 0.01, 0))));
    }
    // the YOUR PRIZES bench: two stepped tiers on short legs
    const bw = BENCH_W;
    box(bm, bw, BENCH_FRONT_TOP - 0.03, BENCH_FRONT_D, 0, (BENCH_FRONT_TOP - 0.03) / 2, -BENCH_FRONT_D / 2, RED);
    box(bm, bw + 0.03, 0.03, BENCH_FRONT_D + 0.02, 0, BENCH_FRONT_TOP - 0.015, -BENCH_FRONT_D / 2, WOOD);
    const bz = -BENCH_FRONT_D - BENCH_BACK_D / 2;
    box(bm, bw, BENCH_BACK_TOP - 0.03, BENCH_BACK_D, 0, (BENCH_BACK_TOP - 0.03) / 2, bz, RED);
    box(bm, bw + 0.03, 0.03, BENCH_BACK_D + 0.02, 0, BENCH_BACK_TOP - 0.015, bz, WOOD);
    box(bm, bw + 0.03, 0.012, 0.012, 0, BENCH_FRONT_TOP + 0.006, 0.004, GOLD);
    box(bm, bw + 0.03, 0.012, 0.012, 0, BENCH_BACK_TOP + 0.006, -BENCH_FRONT_D + 0.004, GOLD);

    const mesh = new THREE.Mesh(mergeGeometries(parts),
      shiny({ vertexColors: true, roughness: 0.62, envIntensity: 0.4 }));
    mesh.name = 'prize-counter-structure';
    this.deps.world.scene.add(mesh);

    // candy-striped corner poles up to the sign (one shared material)
    const poles = [];
    for (const sx of [-1, 1]) {
      _m.makeTranslation(sx * (hw + 0.025), 1.5, 0.03).premultiply(gm);
      const g = new THREE.CylinderGeometry(0.035, 0.035, 3.0, 10);
      g.applyMatrix4(_m);
      poles.push(g);
    }
    const poleMesh = new THREE.Mesh(mergeGeometries(poles),
      new THREE.MeshLambertMaterial({ map: barberPoleTexture('#c2183c', '#f6ead7') }));
    poleMesh.name = 'prize-counter-poles';
    this.deps.world.scene.add(poleMesh);
  }

  #buildSign() {
    const signW = 1.5, signH = signW / 4;
    const marquee = new THREE.Group();
    // proud of its backing board and tipped down toward the tent floor
    marquee.position.set(0, SIGN_Y, -0.02);
    marquee.rotation.x = 0.08;
    this.group.add(marquee);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(signW, signH),
      new THREE.MeshBasicMaterial({
        map: signTexture('PRIZES', { bg: '#7a1f33', fg: '#ffd23f', sub: 'TRADE YOUR TICKETS HERE', rainbow: true, bulbs: false }),
        toneMapped: false,
      }),
    );
    marquee.add(face);
    const pts = [];
    const nx = 11;
    for (let i = 0; i <= nx; i++) {
      const x = -signW / 2 + (i / nx) * signW;
      pts.push(new THREE.Vector3(x, signH / 2 + 0.025, 0.02), new THREE.Vector3(x, -signH / 2 - 0.025, 0.02));
    }
    for (const sy of [-0.25, 0.25]) {
      pts.push(new THREE.Vector3(-signW / 2 - 0.03, sy * signH, 0.02), new THREE.Vector3(signW / 2 + 0.03, sy * signH, 0.02));
    }
    const bulbs = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.024, 6, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), pts.length);
    pts.forEach((p, i) => {
      _m.makeTranslation(p.x, p.y, p.z);
      bulbs.setMatrixAt(i, _m);
      bulbs.setColorAt(i, _c.setHex(0xffe9b0));
    });
    marquee.add(bulbs);
    this._bulbs = bulbs;
    this._glow = makeGlowPoints(pts, { size: 0.12, opacity: 0.5 });
    marquee.add(this._glow.points);
  }

  #buildBoard() {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 256;
    this._boardCtx = c.getContext('2d');
    this._boardTex = new THREE.CanvasTexture(c);
    this._boardTex.colorSpace = THREE.SRGBColorSpace;
    this._boardTex.anisotropy = 4;
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(CAB_W - 0.02, (CAB_W - 0.02) / 4),
      new THREE.MeshBasicMaterial({ map: this._boardTex, toneMapped: false }),
    );
    board.position.set(0, BOARD_Y, 0.008);
    this.group.add(board);
  }

  #paintBoard(value, hint) {
    const ctx = this._boardCtx;
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#1c0c10'); g.addColorStop(1, '#0d0507');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1024, 256);
    ctx.strokeStyle = '#e9c14f'; ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, 1012, 244);
    ctx.textBaseline = 'middle';
    // label
    ctx.fillStyle = '#ffe9c9';
    ctx.textAlign = 'left';
    ctx.font = `64px ${DISPLAY_FONT}`;
    ctx.fillText('TICKETS', 44, 92);
    // a little painted ticket icon
    ctx.save();
    ctx.translate(410, 92); ctx.rotate(-0.18);
    ctx.fillStyle = '#ff8a3d'; ctx.fillRect(-34, -22, 68, 44);
    ctx.strokeStyle = 'rgba(60,20,10,0.7)'; ctx.lineWidth = 3; ctx.strokeRect(-28, -16, 56, 32);
    ctx.fillStyle = 'rgba(60,20,10,0.8)'; ctx.font = 'bold 22px Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText('★', 0, 1);
    ctx.restore();
    // LED digits
    ctx.textAlign = 'right';
    ctx.font = `150px ${LED_FONT}`;
    ctx.fillStyle = 'rgba(255,140,40,0.1)';
    ctx.fillText('88888', 980, 98);
    ctx.fillStyle = '#ffcf6a';
    ctx.shadowColor = '#ff8a1a'; ctx.shadowBlur = 18;
    ctx.fillText(String(Math.min(99999, value)), 980, 98);
    ctx.shadowBlur = 0;
    // the hint: what to do next
    ctx.textAlign = 'center';
    let size = 46;
    ctx.font = `${size}px ${DISPLAY_FONT}`;
    while (ctx.measureText(hint).width > 940 && size > 24) { size -= 2; ctx.font = `${size}px ${DISPLAY_FONT}`; }
    ctx.fillStyle = '#7dffb0';
    ctx.fillText(hint, 512, 205);
    this._boardTex.needsUpdate = true;
  }

  /** all nine price tags (and WON! cards) from one canvas atlas */
  #buildTags() {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 512;
    this._tagCtx = c.getContext('2d');
    this._tagTex = new THREE.CanvasTexture(c);
    this._tagTex.colorSpace = THREE.SRGBColorSpace;
    this._tagTex.anisotropy = 4;
    this._tagMesh = new THREE.Mesh(new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ map: this._tagTex, vertexColors: true, toneMapped: false, transparent: true }));
    this._tagMesh.name = 'prize-tags';
    this.group.add(this._tagMesh);
    this.#paintWonCard();
  }

  /** atlas cell (col, row) → uv rect; cells are 341×128 */
  #cellUV(i) {
    const col = i % 3, row = Math.floor(i / 3);
    const u0 = (col * 341) / 1024, u1 = ((col + 1) * 341 - 2) / 1024;
    const v1 = 1 - (row * 128) / 512, v0 = 1 - ((row + 1) * 128 - 2) / 512;
    return [u0, v0, u1, v1];
  }

  #paintWonCard() {
    // cell 9 (row 3, col 0): the card left standing in a sold cubby
    const ctx = this._tagCtx;
    const x = 0, y = 384;
    ctx.clearRect(x, y, 341, 128);
    ctx.fillStyle = '#fff3d6';
    ctx.beginPath(); ctx.roundRect(x + 6, y + 6, 329, 116, 14); ctx.fill();
    ctx.strokeStyle = C_GOLD; ctx.lineWidth = 6; ctx.stroke();
    ctx.fillStyle = '#c2183c';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `62px ${DISPLAY_FONT}`;
    ctx.fillText('★ WON! ★', x + 170, y + 56);
    ctx.fillStyle = '#6b4426';
    ctx.font = `24px ${DISPLAY_FONT}`;
    ctx.fillText('SEE YOUR PRIZE BENCH', x + 170, y + 102);
  }

  #paintTag(i, state, def, need) {
    const ctx = this._tagCtx;
    const col = i % 3, row = Math.floor(i / 3);
    const x = col * 341, y = row * 128;
    ctx.clearRect(x, y, 341, 128);
    const bg = state === 'owned' ? C_GOLD : state === 'afford' ? C_GREEN : C_RED;
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.roundRect(x + 3, y + 3, 335, 122, 12); ctx.fill();
    ctx.strokeStyle = state === 'afford' ? '#b6ffcf' : '#e9c14f';
    ctx.lineWidth = 5; ctx.stroke();
    // punched hole like a real hanging tag
    ctx.fillStyle = '#1d1208';
    ctx.beginPath(); ctx.arc(x + 22, y + 64, 8, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = state === 'owned' ? '#3a2208' : '#fff3d6';
    let size = 30;
    ctx.font = `${size}px ${DISPLAY_FONT}`;
    while (ctx.measureText(def.name).width > 290 && size > 18) { size -= 2; ctx.font = `${size}px ${DISPLAY_FONT}`; }
    ctx.fillText(def.name, x + 182, y + 28);
    if (state === 'owned') {
      ctx.font = `50px ${DISPLAY_FONT}`;
      ctx.fillText('WON!', x + 128, y + 86);
      ctx.font = `21px ${DISPLAY_FONT}`;
      ctx.fillText('PRESS TO', x + 276, y + 72);
      ctx.fillText('FETCH', x + 276, y + 98);
    } else {
      ctx.font = `68px ${LED_FONT}`;
      ctx.fillStyle = state === 'afford' ? '#ffffff' : '#ffd8a0';
      ctx.fillText(String(def.price), x + 140, y + 86);
      ctx.font = `22px ${DISPLAY_FONT}`;
      ctx.fillStyle = '#fff3d6';
      if (state === 'afford') {
        ctx.fillText('TICKETS', x + 268, y + 72);
        ctx.fillText('BUY ►', x + 268, y + 100);
      } else {
        ctx.fillText('TICKETS', x + 268, y + 72);
        ctx.fillText(`${need} MORE`, x + 268, y + 100);
      }
    }
  }

  /** rebuild the tag quads (9 tags + one WON! card per sold cubby) */
  #rebuildTagGeometry() {
    const pos = [], uv = [], col = [];
    const quad = (center, w, h, rect, zOff = 0) => {
      const [u0, v0, u1, v1] = rect;
      const x0 = center.x - w / 2, x1 = center.x + w / 2, y0 = center.y - h / 2, y1 = center.y + h / 2;
      const z = center.z + zOff;
      pos.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
      uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
      for (let k = 0; k < 6; k++) col.push(1, 1, 1);
    };
    this._tagColorStart = [];
    this.slots.forEach((s, i) => {
      this._tagColorStart[i] = col.length / 3;
      quad(s.tagLocal, 0.27, 0.1, this.#cellUV(i));
    });
    this.slots.forEach((s) => {
      if (!this.owned(s.def.id)) return;
      // the WON! card stands at the back of the empty cubby
      quad(_v1.set(s.prizeLocal.x, s.prizeLocal.y - s.def.r + 0.12, -0.36),
        0.3, 0.113, this.#cellUV(9));
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this._tagMesh.geometry.dispose();
    this._tagMesh.geometry = g;
  }

  #buildButtons() {
    const dome = new THREE.SphereGeometry(0.04, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    dome.rotateX(Math.PI / 2);   // bulge toward +Z: a wall-mounted button
    this._domes = new THREE.InstancedMesh(dome,
      shiny({ roughness: 0.14, envIntensity: 1.2, emissive: 0x202020 }), this.slots.length);
    this._domes.name = 'prize-buttons';
    this.slots.forEach((s, i) => this._domes.setColorAt(i, DOME_RED));
    this.group.add(this._domes);
    this.#placeDomes();
  }

  #placeDomes() {
    this.slots.forEach((s, i) => {
      _v1.copy(s.buttonLocal);
      _v1.z += 0.008 - s.press;
      _m.makeTranslation(_v1.x, _v1.y, _v1.z);
      this._domes.setMatrixAt(i, _m);
    });
    this._domes.instanceMatrix.needsUpdate = true;
  }

  #buildBenchLabels() {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 512;
    this._benchCtx = c.getContext('2d');
    this._benchTex = new THREE.CanvasTexture(c);
    this._benchTex.colorSpace = THREE.SRGBColorSpace;
    this._benchTex.anisotropy = 4;
    // front fascia (top 256 px of the atlas) + back-tier riser (bottom 256)
    const front = new THREE.PlaneGeometry(BENCH_W, BENCH_FRONT_TOP - 0.06);
    front.translate(0, (BENCH_FRONT_TOP - 0.03) / 2, 0.002);
    this.#remapUV(front, 0.5, 1);
    const riserH = BENCH_BACK_TOP - BENCH_FRONT_TOP - 0.04;
    const back = new THREE.PlaneGeometry(BENCH_W, riserH);
    back.translate(0, BENCH_FRONT_TOP + 0.01 + riserH / 2, -BENCH_FRONT_D + 0.002);
    this.#remapUV(back, 0, 0.5);
    const mesh = new THREE.Mesh(mergeGeometries([front, back]),
      new THREE.MeshBasicMaterial({ map: this._benchTex, toneMapped: false }));
    mesh.name = 'prize-bench-labels';
    this.bench.add(mesh);
  }

  #remapUV(geo, v0, v1) {
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
  }

  #paintBench() {
    const ctx = this._benchCtx;
    const owned = PRIZES.filter(p => this.owned(p.id)).length;
    const xToPx = (x) => 512 + (x / BENCH_W) * 1024;
    // front fascia
    let g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#8e1430'); g.addColorStop(1, '#5a0c1e');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1024, 256);
    ctx.strokeStyle = '#e9c14f'; ctx.lineWidth = 6; ctx.strokeRect(5, 5, 1014, 246);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffd23f';
    ctx.font = `58px ${DISPLAY_FONT}`;
    ctx.fillText(`★ YOUR PRIZES ★  ${owned} OF ${PRIZES.length}`, 512, 70);
    const label = (def, x, y) => {
      const has = this.owned(def.id);
      ctx.fillStyle = has ? '#fff3d6' : 'rgba(255,233,201,0.38)';
      // two short lines so neighbouring slots (~0.3 m apart) never collide
      const words = def.name.split(' ');
      const lines = words.length > 1 ? [words.slice(0, -1).join(' '), words[words.length - 1]] : [def.name];
      if (!has) lines[0] = `? ${lines[0]}`;
      let size = 26;
      ctx.font = `${size}px ${DISPLAY_FONT}`;
      const widest = () => Math.max(...lines.map(l => ctx.measureText(l).width));
      while (widest() > 135 && size > 14) { size -= 1; ctx.font = `${size}px ${DISPLAY_FONT}`; }
      lines.forEach((l, k) => ctx.fillText(l, x, y + (k - (lines.length - 1) / 2) * size * 1.05));
    };
    // the label planes face the viewer in bench space, so canvas x maps
    // straight onto bench-local x: each label sits under its slot
    for (const def of PRIZES) {
      if (def.bench[0] === 'front') label(def, xToPx(BENCH_X.front[def.bench[1]]), 182);
    }
    // back riser
    g = ctx.createLinearGradient(0, 256, 0, 512);
    g.addColorStop(0, '#7a1228'); g.addColorStop(1, '#4e0a19');
    ctx.fillStyle = g; ctx.fillRect(0, 256, 1024, 256);
    for (const def of PRIZES) {
      if (def.bench[0] === 'back') label(def, xToPx(BENCH_X.back[def.bench[1]]), 290);
    }
    this._benchTex.needsUpdate = true;
  }

  #addColliders() {
    const { physics } = this.deps.world;
    const add = (frame, quat, cx, cy, cz, hx, hy, hz, tag = 'wood') => {
      const c = frame.localToWorld(new THREE.Vector3(cx, cy, cz));
      physics.addCollider(new BoxCollider(c, new THREE.Vector3(hx, hy, hz), quat, { restitution: 0.3, tag }));
    };
    const hw = CAB_W / 2;
    // cubby wall, lower counter, tray lips
    add(this.group, this._quat, 0, (TRAY_TOP + SIGN_Y) / 2, -CAB_D / 2, hw, (SIGN_Y - TRAY_TOP) / 2, CAB_D / 2);
    add(this.group, this._quat, 0, TRAY_TOP / 2, (TRAY_D - CAB_D) / 2, hw, TRAY_TOP / 2, (CAB_D + TRAY_D) / 2);
    add(this.group, this._quat, 0, TRAY_TOP + 0.025, TRAY_D - 0.01, hw + 0.02, 0.025, 0.01);
    for (const sx of [-1, 1]) add(this.group, this._quat, sx * (hw + 0.01), TRAY_TOP + 0.025, TRAY_D / 2, 0.01, 0.025, TRAY_D / 2);
    // the bench tiers
    add(this.bench, this._benchQuat, 0, BENCH_FRONT_TOP / 2, -BENCH_FRONT_D / 2, BENCH_W / 2, BENCH_FRONT_TOP / 2, BENCH_FRONT_D / 2);
    add(this.bench, this._benchQuat, 0, BENCH_BACK_TOP / 2, -BENCH_FRONT_D - BENCH_BACK_D / 2, BENCH_W / 2, BENCH_BACK_TOP / 2, BENCH_BACK_D / 2);
  }

  /** keep the player out of the counter and the bench, like BoothBase */
  #addBlockers() {
    const loco = this.deps.locomotion;
    if (!loco) return;
    const c = this.group.localToWorld(new THREE.Vector3(0, 0, (TRAY_D - CAB_D) / 2));
    loco.addBlocker(c.x, c.z, CAB_W / 2 + 0.1, (CAB_D + TRAY_D) / 2 + 0.1, this.group.rotation.y);
    const depth = BENCH_FRONT_D + BENCH_BACK_D;
    const b = this.bench.localToWorld(new THREE.Vector3(0, 0, -depth / 2));
    loco.addBlocker(b.x, b.z, BENCH_W / 2 + 0.08, depth / 2 + 0.08, this.bench.rotation.y);
  }

  /* --------------------------------------------------------- refresh */

  /** spawn any owned prize that isn't in the world yet (boot, purchase) */
  #syncOwned() {
    for (const def of PRIZES) {
      if (this.owned(def.id) && !this.collection.has(def.id) && !this._delivering?.has(def.id)) {
        this.collection.spawn(def.id);
      }
    }
  }

  /** rebuild what depends on the balance / ownership (cheap; on change only) */
  #refresh(ownershipChanged) {
    const bal = this.ledger ? this.ledger.balance : (this.progress?.tickets ?? 0);
    const states = this.slots.map(s => {
      if (this.owned(s.def.id)) return 'owned';
      return bal >= s.def.price ? 'afford' : 'short';
    });
    const key = states.join(',') + '|' + (states.includes('short') ? bal : '');
    if (key !== this._tagsKey || ownershipChanged) {
      this._tagsKey = key;
      this.slots.forEach((s, i) => this.#paintTag(i, states[i], s.def, Math.max(0, s.def.price - bal)));
      this._tagTex.needsUpdate = true;
      this.slots.forEach((s, i) => this._domes.setColorAt(i,
        states[i] === 'owned' ? DOME_GOLD : states[i] === 'afford' ? DOME_GREEN : DOME_RED));
      this._domes.instanceColor.needsUpdate = true;
      this._states = states;
    }
    if (ownershipChanged || !this._display) {
      this.#rebuildDisplay();
      this.#rebuildTagGeometry();
      this.#paintBench();
    }
    this._boardTarget = bal;
    this._boardHint = this.#hint(bal);
  }

  #hint(bal) {
    const unowned = PRIZES.filter(p => !this.owned(p.id));
    if (!unowned.length) return 'YOU WON THEM ALL! THANKS FOR PLAYING!';
    if (unowned.some(p => p.price <= bal)) return 'PICK A PRIZE - PRESS THE BUTTON UNDER IT!';
    const next = unowned.reduce((a, b) => (a.price <= b.price ? a : b));
    return `WIN ${next.price - bal} MORE TICKETS FOR THE ${next.name}!`;
  }

  /** the unsold prizes on display, merged into ≤3 meshes */
  #rebuildDisplay() {
    if (this._display) {
      for (const m of this._display) { m.geometry.dispose(); m.removeFromParent(); }
    }
    const buckets = { body: [], metal: [], glass: [] };
    for (const s of this.slots) {
      if (this.owned(s.def.id) || this._delivering?.has(s.def.id)) continue;
      _m.compose(s.prizeLocal, s.def.displayQuat, _s);
      appendPrizeParts(s.def, _m, buckets);
    }
    const mats = prizeMaterials();
    this._display = [];
    for (const k of ['body', 'metal', 'glass']) {
      if (!buckets[k].length) continue;
      const mesh = new THREE.Mesh(mergeGeometries(buckets[k]), mats[k]);
      mesh.name = `prize-display-${k}`;
      if (k === 'glass') mesh.renderOrder = 2;
      this.group.add(mesh);
      this._display.push(mesh);
    }
  }

  /* ----------------------------------------------------------- buying */

  #press(i, hand) {
    const s = this.slots[i];
    if (s.cooldown > 0) return;
    s.cooldown = COOLDOWN;
    s.press = 0.016;
    if (hand) hand.pulse(0.8, 60);
    const { audio, fx } = this.deps;
    const def = s.def;
    const at = this.group.localToWorld(_v1.copy(s.buttonLocal));
    const popAt = this.group.localToWorld(_v2.set(s.tagLocal.x, s.tagLocal.y + 0.16, 0.12));

    if (this.owned(def.id)) {
      audio.play('tick', { at, volume: 0.5, rate: 0.75, jitter: 0.08 });
      if (this.collection.fetch(def.id)) {
        fx?.popup(popAt, 'HERE IT COMES!', { color: 0xffd23f, size: 0.8, life: 1.3 });
      }
      return;
    }
    const progress = this.progress;
    if (!progress) return;
    const need = def.price - progress.tickets;
    if (need > 0) {
      // locked: the dome only half-travels and the latch clunks
      s.press = 0.006;
      audio.play('knock', { at, volume: 0.45, rate: 0.62, jitter: 0.05 });
      s.flash = 1;
      fx?.popup(popAt, `NEED ${need} MORE`, { color: 0xff8a7a, size: 0.85, life: 1.6 });
      return;
    }
    audio.play('tick', { at, volume: 0.55, rate: 0.75, jitter: 0.08 });
    if (!progress.spendTickets(def.price)) return;
    // the prize hops out of its cubby (the display copy goes with it)
    this._delivering ??= new Set();
    this._delivering.add(def.id);
    progress.ownPrize(def.id);                 // → refresh: cubby empties
    const from = {
      position: this.group.localToWorld(new THREE.Vector3().copy(s.prizeLocal)),
      quaternion: this._quat.clone().multiply(def.displayQuat),
    };
    this.collection.spawn(def.id, from);
    this._delivering.delete(def.id);
    this.bell.strike(2, { interval: 0.22, strength: 1 });
    if (fx) {
      fx.popup(popAt, 'SOLD!', { color: 0x7dffb0, size: 1.3, life: 1.6 });
      fx.confetti(this.group.localToWorld(_v3.set(s.prizeLocal.x, s.prizeLocal.y + 0.25, 0.1)), { count: 60, spread: 0.6 });
    }
  }

  /* ------------------------------------------------------------ update */

  #update(dt, t) {
    this._now = t;
    this.#updateButtons(dt);
    this.#updateMarquee(t);
    this.#updateBoard(t);
    // owned prizes run after the buttons so an E press aimed at the wall
    // buys instead of squeezing whatever you're holding
    this.collection.update(dt, t);
  }

  #updateButtons(dt) {
    const { input, world } = this.deps;
    let moved = false;
    for (const s of this.slots) {
      s.cooldown = Math.max(0, s.cooldown - dt);
      if (s.press > 0) { s.press = Math.max(0, s.press - dt * 0.06); moved = true; }
      if (s.flash > 0) s.flash = Math.max(0, s.flash - dt * 1.6);
    }
    if (moved || this._wasMoved) this.#placeDomes();
    this._wasMoved = moved;

    let aimed = -1;
    if (input.isXR) {
      for (const hand of input.hands) {
        if (!hand.connected) continue;
        for (let i = 0; i < this.slots.length; i++) {
          const s = this.slots[i];
          if (s.cooldown > 0) continue;
          this.group.localToWorld(_v1.copy(s.buttonLocal));
          if (hand.gripPosition.distanceTo(_v1) < BUTTON_REACH) {
            // only from the front: reaching past to a higher row mustn't press
            _v2.copy(hand.gripPosition);
            this.group.worldToLocal(_v2);
            if (_v2.z > s.buttonLocal.z - 0.03) this.#press(i, hand);
          }
        }
      }
    } else {
      // desktop: aim at a prize or its button from close range, press E
      const cam = world.camera;
      cam.getWorldPosition(_v2);
      cam.getWorldDirection(_v3);
      let bestErr = 0.9;
      for (let i = 0; i < this.slots.length; i++) {
        const s = this.slots[i];
        const err = Math.max(this.#aimErr(s.buttonLocal), this.#aimErr(s.prizeLocal));
        if (err > bestErr) { bestErr = err; aimed = i; }
      }
      if (aimed >= 0 && input.consumeInteract()) this.#press(aimed, null);
    }
    // aimed / flashing feedback, written only when it changes
    let flashing = false;
    for (const s of this.slots) if (s.flash > 0) flashing = true;
    if (aimed !== this._aimed || flashing || this._wasFlashing) {
      this._aimed = aimed;
      this.#tintTags(aimed);
    }
    this._wasFlashing = flashing;
  }

  /** how squarely the desktop view ray hits a counter-local point (0 if out of range) */
  #aimErr(local) {
    this.group.localToWorld(_v1.copy(local));
    if (_v1.distanceTo(_v2) > DESKTOP_RANGE) return 0;
    return _v1.sub(_v2).normalize().dot(_v3);
  }

  #tintTags(aimed) {
    const col = this._tagMesh.geometry.attributes.color;
    if (!col || !this._states) return;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      // a "short" tag flashes white-hot when you try to buy it too early
      const f = s.flash > 0 ? 0.5 + 0.5 * Math.sin(s.flash * 22) : 0;
      const k = (i === aimed ? 1.25 : 1) + f * 0.8;
      const start = this._tagColorStart[i];
      for (let v = 0; v < 6; v++) col.setXYZ(start + v, k, k, k);
      const base = this._states[i] === 'owned' ? DOME_GOLD : this._states[i] === 'afford' ? DOME_GREEN : DOME_RED;
      _c.copy(base).multiplyScalar(i === aimed ? 1.5 : 1 + f);
      this._domes.setColorAt(i, _c);
    }
    col.needsUpdate = true;
    this._domes.instanceColor.needsUpdate = true;
  }

  #updateMarquee(t) {
    const n = this._bulbs.count;
    // the classic 3-phase chase; faster when there's something you can buy
    const speed = this._states?.includes('afford') ? 3.2 : 1.6;
    for (let i = 0; i < n; i++) {
      const k = 0.5 + 0.5 * Math.sin(((i % 3) / 3 - t * speed) * Math.PI * 2);
      const v = 0.3 + 0.7 * k * k;
      _c.setRGB(v, v * 0.88, v * 0.62);
      this._bulbs.setColorAt(i, _c);
      this._glow.setColor(i, _c);
    }
    this._bulbs.instanceColor.needsUpdate = true;
    this._glow.commit();
  }

  /** the big balance rolls toward its target, ≤ ~8 repaints a second */
  #updateBoard(t) {
    const target = this._boardTarget;
    if (this._boardShown === target && this._boardHintShown === this._boardHint) return;
    if (t - this._boardPaintAt < 0.12 && this._boardShown !== -1) return;
    this._boardPaintAt = t;
    if (this._boardShown < 0) this._boardShown = target;
    const diff = target - this._boardShown;
    const step = Math.sign(diff) * Math.max(1, Math.ceil(Math.abs(diff) / 6));
    this._boardShown = Math.abs(diff) <= Math.abs(step) ? target : this._boardShown + step;
    this._boardHintShown = this._boardHint;
    this.#paintBoard(this._boardShown, this._boardHint);
  }
}
