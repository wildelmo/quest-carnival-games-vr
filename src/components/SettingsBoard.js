import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DISPLAY_FONT, woodTexture } from '../core/textures.js';
import { settings, HINT_KEYS } from '../core/settings.js';
import { PushButton } from './PushButton.js';

/**
 * SettingsBoard — the player's comfort and settings board, clamped to the
 * tent's centre pole facing the spawn. Eight big arcade dome buttons
 * (the same PushButton the booths use for RESET), each beside a painted
 * readout of what it controls and its current value. Poke a dome (VR) or
 * look at it and press E (desktop) to step that setting to its next value;
 * the readout repaints and the choice persists through `settings`.
 *
 * LAYOUT — two columns x four rows, label on the left, button on the
 * right. Labels never sit under a button, so a dome can never hide the
 * words you're reading. Every dome stands UPRIGHT on its own little shelf
 * bracket: PushButton's poke test looks 5 cm straight up (world Y) from
 * its origin for the dome, so a tilted button would put the hot spot
 * beside the visible dome.
 *
 * REACH (standing adult, eyes 1.6 m, elbow ~1.05 m, shoulder ~1.35 m):
 * domes sit at 0.99–1.55 m, 0.09 m proud of the board; standing ~0.45 m
 * back puts every dome 0.35–0.55 m in front of the chest. The SEATED
 * height control is on the bottom row on purpose — a seated player
 * (eyes ~1.2 m) can reach it before the lift brings the rest into reach.
 * Rows are 0.185 m apart and columns 0.6 m, wider than PushButton's
 * 0.09 m poke radius x 2, so one poke can never press two buttons.
 *
 * LEGIBILITY at 0.5–0.7 m: labels ~26 mm caps (≈2.4°), values ~44 mm
 * (≈4°); the SETTINGS header (~70 mm caps) reads from the spawn ~2.3 m away.
 *
 * COST: one painted face + one merged wood frame + 8 buttons (2 draws
 * each) = 18 draw calls. The face repaints only when a setting changes or
 * the input mode flips (one 1024x887 upload), never per frame.
 */

const BOARD_W = 1.2, BOARD_H = 1.04, BOARD_Y = 0.86;
const FACE_Z = 0.132;               // board face, metres in front of the pole axis
const BTN_Z = FACE_Z + 0.09;        // dome centres stand this far proud
const ROW_Y = [0.95, 1.135, 1.32, 1.505];   // bracket tops, bottom row first
// each readout ends 7 cm short of its dome's collar, so even from an
// off-centre, looking-down standing view the dome and its shelf never
// overlap the words beside them
const COL_LABEL_X = [-0.57, 0.05];  // left edge of each column's readout
const LABEL_W = 0.28, LABEL_H = 0.16;
const COL_BTN_X = [-0.12, 0.48];
const PX_W = 1024;
const PX_PER_M = PX_W / BOARD_W;
const PX_H = Math.round(BOARD_H * PX_PER_M);

const _cam = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _v = new THREE.Vector3();

const GOLD = '#ffd23f', CREAM = '#ffe9c9', ON_GREEN = '#7bffa0', OFF_RED = '#ff8a9a';

/**
 * The eight controls. `row`/`col` place them; `label`/`value` say what the
 * readout shows (functions, so context-sensitive rows like the turn angle
 * can relabel themselves); `press` changes the setting. `pips` is
 * [index, count] for the "which of N" dots under cycle settings.
 */
function controls(board) {
  const pipsFor = (key, values) => [values.indexOf(settings.data[key]), values.length];
  return [
    { row: 3, col: 0, color: 0xffd23f, label: () => 'MUSIC',
      value: () => settings.label('music'), on: () => settings.data.music,
      press: () => settings.cycle('music') },
    { row: 3, col: 1, color: 0x3aa0ff, label: () => 'BEGINNER TIPS',
      value: () => (board.tipsOn() ? 'ON' : 'OFF'), on: () => board.tipsOn(),
      press: () => board.toggleTips() },
    { row: 2, col: 0, color: 0x7ac74f, label: () => 'COMFORT VIGNETTE',
      value: () => settings.label('vignette'), on: () => settings.data.vignette,
      press: () => settings.cycle('vignette') },
    { row: 2, col: 1, color: 0xff9500, label: () => 'WALK STICK',
      value: () => settings.label('walkHand'),
      pips: () => pipsFor('walkHand', ['left', 'right']),
      press: () => settings.cycle('walkHand') },
    { row: 1, col: 0, color: 0xb14fc9, label: () => 'TURNING',
      value: () => settings.label('turnMode'),
      pips: () => pipsFor('turnMode', ['snap', 'smooth']),
      press: () => settings.cycle('turnMode') },
    { row: 1, col: 1, color: 0xb14fc9,
      label: () => (settings.data.turnMode === 'snap' ? 'SNAP ANGLE' : 'TURN SPEED'),
      value: () => settings.label(settings.data.turnMode === 'snap' ? 'snapDeg' : 'smoothTurnDeg'),
      pips: () => (settings.data.turnMode === 'snap'
        ? pipsFor('snapDeg', [15, 30, 45, 90]) : pipsFor('smoothTurnDeg', [60, 90, 135])),
      press: () => settings.cycle(settings.data.turnMode === 'snap' ? 'snapDeg' : 'smoothTurnDeg') },
    { row: 0, col: 0, color: 0x3aa0ff, label: () => 'SEATED HEIGHT',
      value: () => settings.label('heightOffset'),
      pips: () => pipsFor('heightOffset', [0, 0.2, 0.4]),
      press: () => settings.cycle('heightOffset') },
    { row: 0, col: 1, color: 0xff9500, label: () => 'WALK SPEED',
      value: () => settings.label('moveSpeed'),
      pips: () => pipsFor('moveSpeed', [1.4, 2.2, 3.0]),
      press: () => settings.cycle('moveSpeed') },
  ];
}

export class SettingsBoard {
  /**
   * @param {object} deps { world, input, audio }
   * @param {object} opts
   *   hints   — the FirstTimeHints, so BEGINNER TIPS can replay them
   *   yieldTo — () => Vector3 | null: world point of a neighbouring desktop
   *             E-target that is NOT a PushButton (the exit bell's cord).
   *             While the player aims at it more squarely than at any of
   *             our domes, our domes stand down so E goes to it (see
   *             #arbitrate).
   */
  constructor(deps, { hints = null, yieldTo = null } = {}) {
    this.world = deps.world;
    this.input = deps.input;
    this.hints = hints;
    this.yieldTo = yieldTo;
    this.group = new THREE.Group();
    this.group.name = 'settingsBoard';
    this._dirty = true;
    this._isXR = false;

    const [canvas, ctx] = makeCanvas(PX_W, PX_H);
    this._ctx = ctx;
    this._tex = new THREE.CanvasTexture(canvas);
    this._tex.colorSpace = THREE.SRGBColorSpace;
    this._tex.anisotropy = 8;
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(BOARD_W, BOARD_H),
      new THREE.MeshBasicMaterial({ map: this._tex, toneMapped: false }),
    );
    face.position.set(0, BOARD_Y + BOARD_H / 2, FACE_Z);
    this.group.add(face);
    this.group.add(new THREE.Mesh(
      frameGeometry(), new THREE.MeshLambertMaterial({ map: woodTexture('#5a3a20') })));

    this.controls = controls(this);
    // registered BEFORE the buttons so it runs ahead of their E checks
    this.world.onUpdate(() => this.#arbitrate());
    for (const c of this.controls) {
      c.button = new PushButton(deps, { color: c.color, onPress: () => c.press() });
      c.button.group.position.set(COL_BTN_X[c.col], ROW_Y[c.row], BTN_Z);
      this.group.add(c.button.group);
    }

    // any settings change (from here, the B/Y music button, the hints
    // finishing) repaints the readouts — coalesced to one paint per frame
    settings.onChange(() => { this._dirty = true; });
    this.world.onUpdate(() => this.#update());
  }

  /**
   * Desktop E goes to the first in-range PushButton within ~30° of the
   * view, and PushButton only defers to other PushButtons. The exit bell
   * hangs ~1 m from this board, and from in front of the bell our left
   * column sits right behind it in the view — so an E meant for the bell
   * would change a setting instead. Here, before the buttons update, we
   * compare how squarely the player faces the bell (the same 2.4 m /
   * cos > 0.9 test the bell itself uses) against our best-aimed dome, and
   * stand our domes down for the frame if the bell wins. XR pokes are
   * distance-based and 0.7 m apart, so they never need this.
   */
  #arbitrate() {
    let stand = false;
    const target = !this.input.isXR && this.yieldTo?.();
    if (target) {
      const cam = this.world.camera;
      cam.getWorldPosition(_cam);
      cam.getWorldDirection(_dir);
      const dist = _cam.distanceTo(target);
      const bellAim = _v.subVectors(target, _cam).normalize().dot(_dir);
      if (dist < 2.4 && bellAim > 0.9) {
        let best = -1;
        for (const c of this.controls) {
          c.button.group.getWorldPosition(_v);
          _v.y += 0.05;
          best = Math.max(best, _v.sub(_cam).normalize().dot(_dir));
        }
        stand = bellAim >= best;
      }
    }
    for (const c of this.controls) if (c.button) c.button.enabled = !stand;
  }

  /** beginner tips are "on" while any first-time hint is still unlearned */
  tipsOn() { return HINT_KEYS.some((k) => !settings.data[k]); }

  toggleTips() {
    const on = this.tipsOn();
    for (const k of HINT_KEYS) settings.set(k, on);   // learned = !showing
    if (!on) this.hints?.restart();
  }

  #update() {
    const isXR = this.input.isXR;
    if (isXR !== this._isXR) { this._isXR = isXR; this._dirty = true; }
    if (!this._dirty) return;
    this._dirty = false;
    this.#paint();
  }

  #paint() {
    const ctx = this._ctx, W = PX_W, H = PX_H;
    // deep plum enamel with a gold double rule, like the booth marquees
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#4a1830');
    bg.addColorStop(0.5, '#2e0f1e');
    bg.addColorStop(1, '#1d0913');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#6b5010'; ctx.lineWidth = 16; ctx.strokeRect(8, 8, W - 16, H - 16);
    ctx.strokeStyle = '#e9c14f'; ctx.lineWidth = 6; ctx.strokeRect(14, 14, W - 28, H - 28);

    // header
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `92px ${DISPLAY_FONT}`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText('SETTINGS', W / 2 + 4, 92 + 5);
    ctx.fillStyle = GOLD;
    ctx.fillText('SETTINGS', W / 2, 92);
    ctx.font = 'bold italic 34px Georgia, serif';
    ctx.fillStyle = CREAM;
    ctx.fillText(this._isXR ? 'poke a button to change it' : 'look at a button and press E',
      W / 2, 158);

    for (const c of this.controls) this.#paintCell(ctx, c);
    this._tex.needsUpdate = true;
  }

  /** one readout: label, big value, which-of-N pips, arrow to its dome */
  #paintCell(ctx, c) {
    // board-local metres -> canvas pixels (canvas y runs down from the top)
    const x0 = (COL_LABEL_X[c.col] + BOARD_W / 2) * PX_PER_M;
    const yTop = (BOARD_Y + BOARD_H - (ROW_Y[c.row] + 0.04 + LABEL_H / 2)) * PX_PER_M;
    const w = LABEL_W * PX_PER_M, h = LABEL_H * PX_PER_M;

    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.roundRect(x0, yTop, w, h, 12); ctx.fill();
    ctx.strokeStyle = 'rgba(233,193,79,0.55)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(x0, yTop, w, h, 12); ctx.stroke();

    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const label = c.label();
    fitFont(ctx, label, DISPLAY_FONT, 30, w - 24);
    ctx.fillStyle = GOLD;
    ctx.fillText(label, x0 + 12, yTop + 28);

    const value = c.value();
    const isOn = c.on ? c.on() : null;
    fitFont(ctx, value, DISPLAY_FONT, 56, w - 24);
    ctx.fillStyle = isOn === null ? CREAM : (isOn ? ON_GREEN : OFF_RED);
    ctx.fillText(value, x0 + 12, yTop + 80);

    // "which of N" pips under cycle settings, an on/off lamp for toggles
    const py = yTop + h - 16;
    if (c.pips) {
      const [i, n] = c.pips();
      for (let k = 0; k < n; k++) {
        ctx.beginPath(); ctx.arc(x0 + 22 + k * 24, py, 7, 0, Math.PI * 2);
        if (k === i) { ctx.fillStyle = GOLD; ctx.fill(); } else {
          ctx.strokeStyle = 'rgba(255,233,201,0.5)'; ctx.lineWidth = 2; ctx.stroke();
        }
      }
    }
    // arrow toward the dome on the right of the readout
    const ax = x0 + w + 8, ay = yTop + h / 2 + 10;
    ctx.fillStyle = 'rgba(233,193,79,0.85)';
    ctx.beginPath(); ctx.moveTo(ax, ay - 12); ctx.lineTo(ax + 16, ay); ctx.lineTo(ax, ay + 12);
    ctx.closePath(); ctx.fill();
  }
}

/**
 * Backing board, edge trim, the eight button shelves with gussets and two
 * pole clamps, merged into ONE geometry (one draw call).
 */
function frameGeometry() {
  const parts = [];
  const box = (w, h, d, x, y, z) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g);
  };
  const cy = BOARD_Y + BOARD_H / 2;
  // backing board (face plane sits a hair in front of it)
  box(BOARD_W + 0.06, BOARD_H + 0.06, 0.03, 0, cy, FACE_Z - 0.016);
  // a little crest on top so it reads as a sign, not a panel
  box(0.5, 0.05, 0.04, 0, BOARD_Y + BOARD_H + 0.05, FACE_Z - 0.016);
  // pole clamps: blocks from the pole surface to the back of the board
  for (const y of [BOARD_Y + 0.18, BOARD_Y + BOARD_H - 0.18]) {
    box(0.16, 0.08, FACE_Z - 0.03 - 0.07, 0, y, (0.07 + FACE_Z - 0.03) / 2);
  }
  // shelf + gusset under every dome
  for (const y of ROW_Y) {
    for (const x of COL_BTN_X) {
      box(0.2, 0.025, 0.16, x, y - 0.0125, FACE_Z + 0.08);
      box(0.02, 0.08, 0.12, x, y - 0.065, FACE_Z + 0.06);
    }
  }
  return mergeGeometries(parts);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function fitFont(ctx, text, family, size, maxW, min = 16) {
  ctx.font = `${size}px ${family}`;
  while (ctx.measureText(text).width > maxW && size > min) {
    size -= 2;
    ctx.font = `${size}px ${family}`;
  }
  return size;
}
