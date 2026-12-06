import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DISPLAY_FONT, woodTexture } from '../core/textures.js';

/**
 * HowToPlacards — a little painted "HOW TO PLAY" easel standing on the
 * counter of every booth: what to grab, how to throw (or shoot), what
 * scores. A newcomer walking up to a stall learns the game from the stall
 * itself instead of from the splash page they can no longer see.
 *
 * Mounted FROM OUTSIDE the booth code: main.js walks `games` and hands each
 * one to `mount(game)`, which reads only the public booth surface
 * (`group`, `width`, `depth`, `counterHeight`). The words live in the
 * HOW_TO_PLAY table below, keyed by the game's stable `gameId` if it has
 * one, else by its booth name.
 *
 * ADDING A BOOTH'S PLACARD: add one entry to HOW_TO_PLAY with three steps
 * (icon + title + sub-line) and a footer. Pass `x` (booth-local, metres
 * from the counter centre; negative = player's left) if the default spot
 * at the counter's left end collides with that booth's trays or buttons.
 *
 * LEGIBILITY (checked against a standing adult, eyes at 1.6 m, playing
 * from the middle of the counter ~0.45 m back): the easel stands at the
 * counter's left end, ~1.2–1.5 m from the eyes, leaned back 16° and yawed
 * toward the player's spot. At 1280 px/m the step titles have ~38 mm caps
 * (≈1.5° at 1.5 m) and the sub-lines ~26 mm (≈1°) — comfortably above
 * what a Quest 2/3 resolves for painted text.
 *
 * COST: two draw calls per placard (painted face + one merged wood easel).
 * Faces are repainted only when the input mode flips between VR and
 * desktop (the sub-lines say "squeeze grip" vs "click"), never per frame.
 */

/**
 * Step icons: grab · throw · ring · dart · trigger · balloons · clowns ·
 * target · bottles. Text: `title` is the big painted verb, `sub` the line
 * under it — either a plain string or `{ xr, desktop }` when the controls
 * differ between the headset and the mouse.
 */
export const HOW_TO_PLAY = {
  'DOWN THE CLOWN': {
    x: -1.15,
    steps: [
      { icon: 'grab', title: 'GRAB A BALL', sub: { xr: 'squeeze grip at the tray', desktop: 'click a ball in the tray' } },
      { icon: 'throw', title: 'THROW IT HARD', sub: { xr: 'swing your arm, let go', desktop: 'click again to throw' } },
      { icon: 'clowns', title: 'SWEEP A WHOLE SHELF', sub: 'pays triple, adds time, raises its price' },
    ],
    footer: 'Golden clown +100 · he ducks and hops, be quick',
  },
  // narrower counter: the ticket machine and dart tray fill the left end,
  // so the card stands at the right end, beyond RESET
  'BALLOON DARTS': {
    x: 1.08,
    steps: [
      { icon: 'grab', title: 'GRAB A DART', sub: { xr: 'squeeze grip at the tray', desktop: 'click a dart in the tray' } },
      { icon: 'dart', title: 'THROW AT BALLOONS', sub: { xr: 'a firm flick, let go', desktop: 'click again to throw' } },
      { icon: 'balloons', title: 'POP = 10 POINTS', sub: 'striped pops its neighbours · gold 25' },
    ],
    footer: 'Gold drops a star: hit it for +100 · clear the board for a new wave',
  },
  'RING TOSS': {
    x: -1.15,
    steps: [
      { icon: 'grab', title: 'GRAB A RING', sub: { xr: 'squeeze grip at the bucket', desktop: 'click the ring bucket' } },
      { icon: 'ring', title: 'TOSS IT FLAT', sub: { xr: 'a gentle frisbee flick', desktop: 'click again to toss' } },
      { icon: 'bottles', title: 'RING A NECK = 50', sub: 'gold bottles pay 250' },
    ],
    footer: 'Bridge two crowns 10 · leaner 2 · RESET = new round',
  },
  'SHOOTING GALLERY': {
    x: -1.3,
    steps: [
      { icon: 'grab', title: 'PICK UP A PISTOL', sub: { xr: 'squeeze grip, keep holding', desktop: 'click a pistol' } },
      { icon: 'trigger', title: 'PULL THE TRIGGER', sub: { xr: 'aim down the barrel', desktop: 'click to fire' } },
      { icon: 'target', title: 'DUCKS 10 · BIRDS 25', sub: "the clown's red nose: 150!" },
    ],
    footer: 'First shot starts the clock · RESET = new round',
  },
  // the left end of this counter is full (ticket machine, ball-return
  // spout, tray), so the card stands at the right end, beyond RESET
  'MILK BOTTLES': {
    x: 1.52,
    steps: [
      { icon: 'grab', title: 'GRAB A BALL', sub: { xr: 'squeeze grip at the tray', desktop: 'click a ball' } },
      { icon: 'throw', title: 'THROW AT THE BASE', sub: { xr: 'swing hard, let go', desktop: 'click again to throw' } },
      { icon: 'bottles', title: 'KNOCK EM CLEAN OFF', sub: '10 a bottle · tipped over is not off' },
    ],
    footer: 'Clear a stand +30 · all three +100 · RESET = new round',
  },
};

const CARD_W = 0.6, CARD_H = 0.45;           // metres
const PX_W = 768, PX_H = 576;                // 1280 px per metre
const TILT = THREE.MathUtils.degToRad(16);   // leaned back toward the eyes
const LIFT = 0.035;                          // card bottom above the counter
const AIM_Z = 1.2;                           // yaw toward a spot this far in front of the counter

const CREAM = '#ffe9c9';
const GOLD = '#ffd23f';
const ENAMEL = '#1d2a63';

export class HowToPlacards {
  /** @param {import('../core/World.js').World} world */
  constructor(world) {
    this.world = world;
    this.placards = [];   // { entry, ctx, tex }
    this._isXR = false;
    this._woodMat = new THREE.MeshLambertMaterial({ map: woodTexture('#6b4426') });
    // the sub-lines name the controls, which differ between modes — repaint
    // on the (rare) mode flip, never per frame
    world.renderer.xr.addEventListener('sessionstart', () => this.#setMode(true));
    world.renderer.xr.addEventListener('sessionend', () => this.#setMode(false));
  }

  /**
   * Stand a placard on this game's counter. Games without a table entry are
   * skipped (returns null), so an unlisted booth never breaks the boot.
   * @param {import('../games/registry.js').MiniGame} game
   */
  mount(game) {
    const booth = game.booth;
    if (!booth) return null;
    const entry = HOW_TO_PLAY[game.gameId] ?? HOW_TO_PLAY[booth.name];
    if (!entry) return null;

    const [canvas, ctx] = makeCanvas(PX_W, PX_H);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const placard = { entry, ctx, tex };
    paint(placard, this._isXR);

    const x = entry.x ?? -Math.min(booth.width / 2 - 0.55, 1.3);
    const z = booth.depth / 2 + 0.02;   // counter centre line, nudged forward
    const g = new THREE.Group();
    g.name = `howto:${booth.name}`;
    g.position.set(x, booth.counterHeight, z);
    g.rotation.y = Math.atan2(-x, AIM_Z);

    // the painted face, leaned back on its easel
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W, CARD_H),
      new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
    );
    face.position.set(0, LIFT + (CARD_H / 2) * Math.cos(TILT), -(CARD_H / 2) * Math.sin(TILT));
    face.rotation.x = -TILT;
    g.add(face);
    g.add(new THREE.Mesh(easelGeometry(), this._woodMat));

    booth.group.add(g);
    placard.group = g;
    this.placards.push(placard);
    return g;
  }

  #setMode(isXR) {
    if (isXR === this._isXR) return;
    this._isXR = isXR;
    for (const p of this.placards) paint(p, isXR);
  }
}

/** frame + back strut + foot as ONE geometry (one draw call per easel) */
function easelGeometry() {
  const parts = [];
  const add = (geo, x, y, z, rx = 0) => {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, 0)),
      new THREE.Vector3(1, 1, 1));
    parts.push(geo.applyMatrix4(m));
  };
  const cy = LIFT + (CARD_H / 2) * Math.cos(TILT);
  const cz = -(CARD_H / 2) * Math.sin(TILT);
  // backing board just behind the face (gives the card an edge and a back)
  const back = new THREE.BoxGeometry(CARD_W + 0.03, CARD_H + 0.03, 0.018);
  back.translate(0, 0, -0.011);
  add(back, 0, cy, cz, -TILT);
  // ledge the card rests on
  add(new THREE.BoxGeometry(CARD_W + 0.05, 0.03, 0.06), 0, 0.015, 0.0);
  // back strut from the card's top down to the counter behind it
  const topY = LIFT + CARD_H * Math.cos(TILT), topZ = -CARD_H * Math.sin(TILT);
  const footZ = topZ - 0.16;
  const len = Math.hypot(topY, topZ - footZ);
  const strut = new THREE.BoxGeometry(0.03, len, 0.02);
  add(strut, 0, topY / 2, (topZ + footZ) / 2 - 0.02, Math.atan2(topZ - footZ, topY));
  return mergeGeometries(parts);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

/** fit `text` to maxW by shrinking the font; returns the size used */
function fitFont(ctx, text, family, size, maxW, min = 18) {
  ctx.font = `${size}px ${family}`;
  while (ctx.measureText(text).width > maxW && size > min) {
    size -= 2;
    ctx.font = `${size}px ${family}`;
  }
  return size;
}

/** Paint a placard face for the given input mode, then flag the upload. */
function paint(placard, isXR) {
  const { ctx, entry, tex } = placard;
  const W = PX_W, H = PX_H;
  // enamel panel with a vertical sheen, same family as the booth marquees
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#2c3d86');
  bg.addColorStop(0.45, ENAMEL);
  bg.addColorStop(1, '#121a40');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#6b5010'; ctx.lineWidth = 14; ctx.strokeRect(7, 7, W - 14, H - 14);
  ctx.strokeStyle = '#e9c14f'; ctx.lineWidth = 6; ctx.strokeRect(12, 12, W - 24, H - 24);
  ctx.strokeStyle = '#ff5d73'; ctx.lineWidth = 2; ctx.strokeRect(22, 22, W - 44, H - 44);

  // title ribbon
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `50px ${DISPLAY_FONT}`;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillText('HOW TO PLAY', W / 2 + 3, 66 + 4);
  ctx.fillStyle = GOLD;
  ctx.fillText('HOW TO PLAY', W / 2, 66);
  ctx.fillStyle = '#e9c14f';
  ctx.fillRect(60, 100, W - 120, 3);

  // three numbered steps, icon left, words right
  const rowTop = 116, rowH = 128;
  entry.steps.slice(0, 3).forEach((step, i) => {
    const y = rowTop + i * rowH;
    const cy = y + rowH / 2;
    // icon medallion
    ctx.fillStyle = 'rgba(255,233,201,0.10)';
    ctx.beginPath(); ctx.arc(102, cy, 54, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(233,193,79,0.7)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(102, cy, 54, 0, Math.PI * 2); ctx.stroke();
    drawIcon(ctx, step.icon, 102, cy, 92);
    // step number badge
    ctx.fillStyle = '#c2183c';
    ctx.beginPath(); ctx.arc(56, y + 24, 19, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = CREAM;
    ctx.font = `bold 26px Georgia, serif`;
    ctx.fillText(String(i + 1), 56, y + 25);

    // title + sub-line
    ctx.textAlign = 'left';
    const tx = 178, maxW = W - tx - 40;
    fitFont(ctx, step.title, DISPLAY_FONT, 52, maxW);
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillText(step.title, tx + 3, cy - 22 + 4);
    ctx.fillStyle = GOLD;
    ctx.fillText(step.title, tx, cy - 22);
    const sub = typeof step.sub === 'string' ? step.sub : (isXR ? step.sub.xr : step.sub.desktop);
    fitFont(ctx, sub, 'Georgia, serif', 38, maxW);
    ctx.font = ctx.font.replace(/^(\d+px)/, 'bold $1');
    ctx.fillStyle = CREAM;
    ctx.fillText(sub, tx, cy + 30);
    ctx.textAlign = 'center';
  });

  // footer band
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(26, H - 76, W - 52, 50);
  ctx.fillStyle = CREAM;
  const size = fitFont(ctx, entry.footer, 'Georgia, serif', 30, W - 90);
  ctx.font = `bold italic ${size}px Georgia, serif`;
  ctx.fillText(entry.footer, W / 2, H - 50);
  tex.needsUpdate = true;
}

/* ---------------------------------------------------------------------- */
/* step icons — simple bold shapes that read at arm's length in a headset  */

function drawIcon(ctx, kind, cx, cy, s) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s / 100, s / 100);   // icons are drawn in a 100-unit box
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  (ICONS[kind] ?? ICONS.target)(ctx);
  ctx.restore();
}

function glove(ctx, closed) {
  // the house carnival glove: puffy palm, three fingers, thumb, cuff band
  ctx.fillStyle = '#f2ece0'; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 4;
  const finger = (x, y, h) => {
    ctx.beginPath();
    ctx.roundRect(x - 8, y - h, 16, h + 10, 8);
    ctx.fill(); ctx.stroke();
  };
  if (closed) {
    for (const x of [-14, 2, 18]) {
      ctx.beginPath(); ctx.arc(x, -12, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  } else {
    finger(-16, -10, 30); finger(0, -14, 34); finger(16, -10, 30);
  }
  ctx.beginPath(); ctx.ellipse(0, 6, 26, 22, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(-26, 2, 9, 15, -0.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ff7a30';
  ctx.beginPath(); ctx.roundRect(-22, 26, 44, 12, 4); ctx.fill(); ctx.stroke();
}

function ball(ctx, x, y, r, color = '#e02249') {
  ctx.fillStyle = color; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.3, 0, Math.PI * 2); ctx.fill();
}

function arcArrow(ctx, x0, y0, cx, cy, x1, y1) {
  ctx.strokeStyle = '#7bffa0'; ctx.lineWidth = 5; ctx.setLineDash([9, 8]);
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1); ctx.stroke();
  ctx.setLineDash([]);
  const a = Math.atan2(y1 - cy, x1 - cx);
  ctx.fillStyle = '#7bffa0';
  ctx.beginPath();
  ctx.moveTo(x1 + Math.cos(a) * 10, y1 + Math.sin(a) * 10);
  ctx.lineTo(x1 + Math.cos(a + 2.5) * 14, y1 + Math.sin(a + 2.5) * 14);
  ctx.lineTo(x1 + Math.cos(a - 2.5) * 14, y1 + Math.sin(a - 2.5) * 14);
  ctx.closePath(); ctx.fill();
}

function bottle(ctx, x, y, h, color = '#3f9e5a') {
  ctx.fillStyle = color; ctx.strokeStyle = '#1a2a10'; ctx.lineWidth = 3;
  const w = h * 0.36;
  ctx.beginPath();
  ctx.moveTo(x - w / 2, y);
  ctx.lineTo(x - w / 2, y - h * 0.55);
  ctx.quadraticCurveTo(x - w / 2, y - h * 0.72, x - w * 0.18, y - h * 0.78);
  ctx.lineTo(x - w * 0.18, y - h);
  ctx.lineTo(x + w * 0.18, y - h);
  ctx.lineTo(x + w * 0.18, y - h * 0.78);
  ctx.quadraticCurveTo(x + w / 2, y - h * 0.72, x + w / 2, y - h * 0.55);
  ctx.lineTo(x + w / 2, y);
  ctx.closePath(); ctx.fill(); ctx.stroke();
}

const ICONS = {
  grab(ctx) { glove(ctx, false); },
  throw(ctx) {
    ball(ctx, -30, 24, 12);
    arcArrow(ctx, -22, 12, 0, -48, 36, -10);
  },
  ring(ctx) {
    bottle(ctx, 22, 40, 56);
    ctx.strokeStyle = '#ff5d73'; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.ellipse(-22, -18, 18, 7, -0.15, 0, Math.PI * 2); ctx.stroke();
    arcArrow(ctx, -4, -24, 18, -44, 22, -22);
  },
  dart(ctx) {
    ctx.save(); ctx.rotate(-0.6);
    ctx.strokeStyle = '#d8d8e0'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(-8, 0); ctx.lineTo(40, 0); ctx.stroke();
    ctx.fillStyle = '#e9c14f';
    ctx.beginPath(); ctx.roundRect(-14, -5, 28, 10, 4); ctx.fill();
    ctx.fillStyle = '#ff5d73';
    ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(-40, -14); ctx.lineTo(-34, 0); ctx.lineTo(-40, 14); ctx.closePath(); ctx.fill();
    ctx.restore();
  },
  trigger(ctx) {
    ctx.fillStyle = '#c9ccd6'; ctx.strokeStyle = '#1d1d26'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.roundRect(-40, -26, 76, 18, 5); ctx.fill(); ctx.stroke();      // barrel
    ctx.fillStyle = '#7a4a2a';
    ctx.beginPath();
    ctx.moveTo(0, -10); ctx.lineTo(26, -10); ctx.lineTo(34, 34); ctx.lineTo(12, 36); ctx.closePath();
    ctx.fill(); ctx.stroke();                                                           // grip
    ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(2, 2, 10, 0.2, Math.PI * 0.9); ctx.stroke();                // trigger guard
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath(); ctx.moveTo(-50, -17); ctx.lineTo(-40, -24); ctx.lineTo(-40, -10); ctx.closePath(); ctx.fill(); // muzzle flash
  },
  balloons(ctx) {
    const b = (x, y, c) => {
      ctx.fillStyle = c; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(x, y, 16, 20, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x, y + 20); ctx.lineTo(x, y + 40); ctx.stroke();
    };
    b(-22, -6, '#e02249'); b(22, -6, '#3aa0ff'); b(0, -22, '#ffd23f');
  },
  clowns(ctx) {
    ctx.fillStyle = '#f6ead7'; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(0, -4, 28, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#e02249';
    ctx.beginPath(); ctx.arc(0, 0, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1d1d26';
    ctx.beginPath(); ctx.arc(-10, -12, 4, 0, Math.PI * 2); ctx.arc(10, -12, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff9500';
    ctx.beginPath(); ctx.arc(-28, -22, 12, 0, Math.PI * 2); ctx.arc(28, -22, 12, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#e02249'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(0, 8, 12, 0.2, Math.PI - 0.2); ctx.stroke();
    ctx.fillStyle = '#7bffa0';
    ctx.font = 'bold 22px Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText('POW', 0, 44);
  },
  target(ctx) {
    for (const [r, c] of [[38, '#e02249'], [28, '#f6ead7'], [18, '#e02249'], [8, '#f6ead7']]) {
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, 38, 0, Math.PI * 2); ctx.stroke();
  },
  bottles(ctx) {
    bottle(ctx, -22, 40, 44, '#3f9e5a'); bottle(ctx, 22, 40, 44, '#3f9e5a');
    bottle(ctx, 0, -2, 44, '#e9c14f');
  },
};
