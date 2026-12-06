import * as THREE from 'three';
import { DISPLAY_FONT, signTexture } from '../core/textures.js';

/**
 * tentArt — the one painted atlas behind all the tent's set dressing.
 *
 * Sideshow banners, vintage posters, the cart signs, crate stencils, the
 * podium drum band, the floor ring and the window-frame woodwork are all
 * painted onto ONE 2048×1024 canvas at load, so every dressing surface in
 * the tent can share a single material and merge into a single draw call.
 * A block of plain white sits in the corner for parts that only need a
 * vertex colour.
 *
 * Like every other texture in the game it's painted by hand on canvas —
 * no image files. The banners imitate the hand-lettered, flat-colour,
 * heavy-outline style of old travelling-show canvases: a title ribbon at
 * the top, one bold scene, a shouted caption at the bottom.
 */

const W = 2048, H = 1024;

/** Region rectangles in canvas pixels (x, y, w, h). */
const RECTS = {
  bannerFire: [0, 0, 384, 640],
  bannerStrong: [384, 0, 384, 640],
  bannerZora: [768, 0, 384, 640],
  bannerCannon: [1152, 0, 384, 640],
  podium: [1536, 0, 512, 128],
  floorRing: [1536, 128, 512, 128],
  canopyRed: [1536, 256, 512, 128],
  canopyPink: [1536, 384, 512, 128],
  wood: [1536, 512, 256, 128],
  barrel: [1792, 512, 192, 128],
  white: [1984, 512, 64, 64],
  enamel: [1984, 576, 64, 64],
  posterElephant: [0, 640, 256, 384],
  posterTrapeze: [256, 640, 256, 384],
  header: [512, 640, 1024, 256],
  popcornSign: [512, 896, 512, 128],
  candySign: [1024, 896, 512, 128],
  crate: [1536, 640, 256, 256],
  posterLemon: [1792, 640, 256, 384],
};

let _atlas = null;

/**
 * Build (once) and return the dressing atlas:
 * `{ texture, rect(name) → {u0, v0, u1, v1}, solid }` where `solid` is a UV
 * rect inside the white block for vertex-colour-only geometry.
 */
export function tentDressingAtlas() {
  if (_atlas) return _atlas;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  // many grain passes read the canvas back: keep it CPU-side while painting
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const paint = (name, fn) => {
    const [x, y, w, h] = RECTS[name];
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    fn(ctx, w, h);
    ctx.restore();
  };

  paint('bannerFire', bannerFireEater);
  paint('bannerStrong', bannerStrongman);
  paint('bannerZora', bannerFortune);
  paint('bannerCannon', bannerCannonball);
  paint('posterElephant', posterElephant);
  paint('posterTrapeze', posterTrapeze);
  paint('posterLemon', posterLemonade);
  paint('podium', podiumBand);
  paint('floorRing', floorRingBand);
  paint('canopyRed', (g, w, h) => canopyBand(g, w, h, '#b3122e', '#f3e6cc'));
  paint('canopyPink', (g, w, h) => canopyBand(g, w, h, '#e86aa6', '#fbf1f4'));
  paint('wood', woodGrain);
  paint('barrel', barrelStaves);
  paint('crate', crateFace);
  paint('enamel', (g, w, h) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); });
  paint('popcornSign', (g, w, h) => cartSign(g, w, h, 'POPCORN', '#b3122e', '#ffd23f', 'FRESH · HOT · 5¢'));
  paint('candySign', (g, w, h) => cartSign(g, w, h, 'COTTON CANDY', '#e86aa6', '#fff6d8', 'SPUN TO ORDER'));
  // the entrance header reuses the house sign painter, copied into place
  paint('header', (g, w, h) => {
    g.drawImage(signTexture('WELCOME!', { bg: '#7a1f33' }).image, 0, 0, w, h);
  });

  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  // a few pixels of inset keeps mip-mapped samples from bleeding into the
  // neighbouring region
  const rect = (name, inset = 3) => {
    const [x, y, w, h] = RECTS[name];
    return {
      u0: (x + inset) / W, u1: (x + w - inset) / W,
      v0: 1 - (y + h - inset) / H, v1: 1 - (y + inset) / H,
    };
  };
  const [sx, sy, sw, sh] = RECTS.white;
  const su = (sx + sw / 2) / W, sv = 1 - (sy + sh / 2) / H;
  _atlas = { texture, rect, solid: { u0: su, u1: su, v0: sv, v1: sv } };
  return _atlas;
}

/* ------------------------------------------------------------ helpers ---- */

/** Per-pixel film grain. getImageData works in absolute canvas space, so grain needs the region's
 *  real offset — read it back off the current transform. */
function regionGrain(g, w, h, amp) {
  const m = g.getTransform();
  const img = g.getImageData(m.e, m.f, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 2 * amp;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, m.e, m.f);
}

/** Sunburst rays from (cx, cy) — the sideshow-banner backdrop staple. */
function sunburst(g, w, h, cx, cy, colA, colB, rays = 18) {
  g.fillStyle = colA;
  g.fillRect(0, 0, w, h);
  g.fillStyle = colB;
  const R = Math.hypot(w, h);
  for (let i = 0; i < rays; i++) {
    const a0 = (i / rays) * Math.PI * 2;
    const a1 = a0 + Math.PI / rays;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
    g.lineTo(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R);
    g.closePath();
    g.fill();
  }
}

/** Fit text to a width and draw it with a dark keyline + drop shadow. */
function shoutText(g, text, x, y, maxW, size, fill, { stroke = '#2a120a', font = DISPLAY_FONT } = {}) {
  g.save();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let s = size;
  g.font = `${s}px ${font}`;
  while (g.measureText(text).width > maxW && s > 10) { s -= 2; g.font = `${s}px ${font}`; }
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillText(text, x + s * 0.05, y + s * 0.07);
  g.lineJoin = 'round';
  g.lineWidth = Math.max(3, s * 0.12);
  g.strokeStyle = stroke;
  g.strokeText(text, x, y);
  g.fillStyle = fill;
  g.fillText(text, x, y);
  g.restore();
}

/** Curling title ribbon across the top of a banner. */
function ribbon(g, w, y, text, colour = '#c8102e', ink = '#ffe9a8') {
  const h = 62;
  g.save();
  // tails
  g.fillStyle = shadeHex(colour, 0.55);
  for (const s of [-1, 1]) {
    const x = s < 0 ? 10 : w - 10;
    g.beginPath();
    g.moveTo(x, y + 10);
    g.lineTo(x + s * -46, y + 10);
    g.lineTo(x + s * -46, y + h + 12);
    g.lineTo(x, y + h + 12);
    g.lineTo(x + s * -18, y + h / 2 + 12);
    g.closePath();
    g.fill();
  }
  // band with a gentle upward arch
  g.beginPath();
  g.moveTo(34, y + 6);
  g.quadraticCurveTo(w / 2, y - 14, w - 34, y + 6);
  g.lineTo(w - 34, y + h + 6);
  g.quadraticCurveTo(w / 2, y + h - 14, 34, y + h + 6);
  g.closePath();
  const grad = g.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, shadeHex(colour, 1.25));
  grad.addColorStop(1, shadeHex(colour, 0.8));
  g.fillStyle = grad;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = '#2a120a';
  g.stroke();
  g.restore();
  shoutText(g, text, w / 2, y + h / 2 - 2, w - 96, 40, ink);
}

/** Canvas hem, stitching and grommets around a whole banner. */
function bannerFrame(g, w, h, edge = '#e9c14f') {
  g.save();
  g.lineWidth = 14;
  g.strokeStyle = '#2a120a';
  g.strokeRect(7, 7, w - 14, h - 14);
  g.lineWidth = 6;
  g.strokeStyle = edge;
  g.strokeRect(16, 16, w - 32, h - 32);
  g.setLineDash([8, 6]);
  g.lineWidth = 1.5;
  g.strokeStyle = 'rgba(255,240,200,0.55)';
  g.strokeRect(25, 25, w - 50, h - 50);
  g.setLineDash([]);
  // brass grommets along the top hem — where the banner laces to its pole
  for (let x = 30; x <= w - 30; x += (w - 60) / 4) {
    g.fillStyle = '#7a5a1a';
    g.beginPath(); g.arc(x, 18, 9, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f2d27a';
    g.beginPath(); g.arc(x, 18, 6, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#1a0c06';
    g.beginPath(); g.arc(x, 18, 3, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

/** Aged-canvas finish: weave, a weathering vignette, film grain. */
function weather(g, w, h, amp = 9) {
  g.save();
  for (let y = 0; y < h; y += 3) {
    g.fillStyle = `rgba(0,0,0,${y % 6 ? 0.025 : 0.05})`;
    g.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 3) {
    g.fillStyle = `rgba(255,255,255,${x % 6 ? 0.02 : 0.035})`;
    g.fillRect(x, 0, 1, h);
  }
  const v = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, 'rgba(60,30,10,0)');
  v.addColorStop(1, 'rgba(60,30,10,0.38)');
  g.fillStyle = v;
  g.fillRect(0, 0, w, h);
  // a few water stains — these canvases have been rained on in forty towns
  for (let i = 0; i < 4; i++) {
    const sx = Math.random() * w, sy = Math.random() * h, r = 20 + Math.random() * 50;
    const s = g.createRadialGradient(sx, sy, r * 0.6, sx, sy, r);
    s.addColorStop(0, 'rgba(90,60,20,0)');
    s.addColorStop(0.85, 'rgba(90,60,20,0.10)');
    s.addColorStop(1, 'rgba(90,60,20,0)');
    g.fillStyle = s;
    g.fillRect(sx - r, sy - r, r * 2, r * 2);
  }
  g.restore();
  regionGrain(g, w, h, amp);
}

function shadeHex(hex, f) {
  const c = new THREE.Color(hex);
  c.r = Math.min(1, c.r * f); c.g = Math.min(1, c.g * f); c.b = Math.min(1, c.b * f);
  return `#${c.getHexString()}`;
}

/** Thick round-capped limb stroke with an outline (two passes). */
function limb(g, pts, width, fill) {
  for (const [lw, col] of [[width + 6, '#1d0e08'], [width, fill]]) {
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = lw;
    g.strokeStyle = col;
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.stroke();
  }
}

function blob(g, x, y, rx, ry, fill, rot = 0) {
  g.beginPath();
  g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = '#1d0e08';
  g.stroke();
}

function flame(g, x, y, s, lean = 0) {
  // three nested tongues: red outside, orange, yellow-white heart
  for (const [k, col] of [[1, '#d8261b'], [0.72, '#ff8c1a'], [0.45, '#ffe680']]) {
    g.beginPath();
    g.moveTo(x - 26 * s * k, y);
    g.bezierCurveTo(x - 34 * s * k, y - 60 * s * k, x + lean * 40 - 6 * s, y - 90 * s * k,
      x + lean * 70, y - 150 * s * k);
    g.bezierCurveTo(x + lean * 30 + 10 * s, y - 80 * s * k, x + 38 * s * k, y - 50 * s * k,
      x + 26 * s * k, y);
    g.quadraticCurveTo(x, y + 18 * s * k, x - 26 * s * k, y);
    g.fillStyle = col;
    g.fill();
  }
}

function star(g, x, y, r, fill, points = 5) {
  g.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const rr = i % 2 ? r * 0.45 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fillStyle = fill;
  g.fill();
}

/* ------------------------------------------------------------ banners ---- */

function bannerFireEater(g, w, h) {
  sunburst(g, w, h, w / 2, 330, '#8e1420', '#a8241c', 20);
  // glow behind the plume
  const gl = g.createRadialGradient(w / 2 + 30, 210, 10, w / 2 + 30, 210, 190);
  gl.addColorStop(0, 'rgba(255,220,120,0.75)');
  gl.addColorStop(1, 'rgba(255,140,40,0)');
  g.fillStyle = gl;
  g.fillRect(0, 0, w, h);
  // the fire breather: head thrown back, torch raised
  const cx = w / 2 - 20;
  // legs + body
  limb(g, [cx - 20, 450, cx - 34, 560], 24, '#20203a');
  limb(g, [cx + 20, 450, cx + 34, 560], 24, '#20203a');
  g.beginPath();
  g.moveTo(cx - 48, 300); g.lineTo(cx + 48, 300); g.lineTo(cx + 34, 460); g.lineTo(cx - 34, 460);
  g.closePath();
  g.fillStyle = '#1d6a5a'; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  // sash
  g.fillStyle = '#ffd23f';
  g.fillRect(cx - 38, 400, 76, 16);
  // arms: one on hip, one holding the torch high
  limb(g, [cx - 44, 312, cx - 74, 380, cx - 40, 420], 18, '#e3a77a');
  limb(g, [cx + 44, 312, cx + 92, 262, cx + 104, 196], 18, '#e3a77a');
  // torch
  limb(g, [cx + 104, 210, cx + 118, 150], 9, '#6b4a2c');
  flame(g, cx + 120, 150, 0.45, 0.1);
  // head tilted back, mouth to the sky
  blob(g, cx + 6, 262, 34, 30, '#e3a77a', -0.5);
  g.fillStyle = '#1d0e08';
  g.beginPath(); g.ellipse(cx - 6, 246, 28, 12, -0.5, Math.PI, Math.PI * 2); g.fill(); // hair
  g.beginPath(); g.ellipse(cx + 22, 244, 6, 3, -0.5, 0, Math.PI * 2); g.fill();        // moustache
  // the great plume
  flame(g, cx + 40, 250, 1.0, 0.5);
  ribbon(g, w, 58, 'FIRE EATER');
  shoutText(g, 'THE GREAT', w / 2, 500, w - 80, 28, '#ffe9a8');
  shoutText(g, 'ZAMBINI', w / 2, 540, w - 70, 50, '#ffd23f');
  shoutText(g, '★ ALIVE · INSIDE ★', w / 2, 594, w - 70, 24, '#fff6e0');
  bannerFrame(g, w, h);
  weather(g, w, h);
}

function bannerStrongman(g, w, h) {
  sunburst(g, w, h, w / 2, 300, '#145e66', '#1b7680', 22);
  const cx = w / 2;
  // stance
  limb(g, [cx - 28, 420, cx - 62, 490, cx - 58, 556], 30, '#c98a5c');
  limb(g, [cx + 28, 420, cx + 62, 490, cx + 58, 556], 30, '#c98a5c');
  g.fillStyle = '#1d0e08';
  g.fillRect(cx - 82, 548, 48, 14); g.fillRect(cx + 34, 548, 48, 14);       // boots
  // leopard leotard torso
  g.beginPath();
  g.moveTo(cx - 70, 260); g.quadraticCurveTo(cx, 240, cx + 70, 260);
  g.lineTo(cx + 46, 440); g.lineTo(cx - 46, 440); g.closePath();
  g.fillStyle = '#e8a23a'; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  g.fillStyle = '#5a2e10';
  for (let i = 0; i < 26; i++) {
    const sx = cx - 50 + Math.random() * 100, sy = 270 + Math.random() * 160;
    g.beginPath(); g.ellipse(sx, sy, 6, 4, Math.random() * 3, 0, Math.PI * 2); g.fill();
  }
  // belt
  g.fillStyle = '#2a120a'; g.fillRect(cx - 52, 396, 104, 20);
  g.fillStyle = '#ffd23f'; g.fillRect(cx - 14, 394, 28, 24);
  // arms up, barbell overhead
  limb(g, [cx - 64, 270, cx - 108, 220, cx - 102, 150], 28, '#c98a5c');
  limb(g, [cx + 64, 270, cx + 108, 220, cx + 102, 150], 28, '#c98a5c');
  limb(g, [cx - 160, 146, cx + 160, 146], 10, '#3a3a44');
  for (const s of [-1, 1]) {
    blob(g, cx + s * 150, 146, 44, 44, '#1e1e26');
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.beginPath(); g.arc(cx + s * 150 - 14, 132, 12, 0, Math.PI * 2); g.fill();
  }
  shoutText(g, '1000', cx - 150, 140, 70, 22, '#ffe9a8');
  shoutText(g, 'LBS', cx + 150, 140, 70, 22, '#ffe9a8');
  // head: bald dome, curled moustache
  blob(g, cx, 228, 30, 34, '#c98a5c');
  g.lineWidth = 6; g.strokeStyle = '#1d0e08'; g.lineCap = 'round';
  g.beginPath();
  g.moveTo(cx - 26, 236); g.quadraticCurveTo(cx - 12, 248, cx, 240);
  g.quadraticCurveTo(cx + 12, 248, cx + 26, 236);
  g.stroke();
  g.fillStyle = '#1d0e08';
  g.beginPath(); g.arc(cx - 11, 222, 3.5, 0, Math.PI * 2); g.arc(cx + 11, 222, 3.5, 0, Math.PI * 2); g.fill();
  ribbon(g, w, 58, 'STRONGMAN', '#d4a017', '#2a120a');
  shoutText(g, 'HERCULO', w / 2, 478, w - 80, 52, '#ffd23f');
  shoutText(g, 'MIGHTIEST MAN ALIVE', w / 2, 596, w - 70, 24, '#fff6e0');
  bannerFrame(g, w, h, '#f2d27a');
  weather(g, w, h);
}

function bannerFortune(g, w, h) {
  // indigo night with stars and a crescent moon
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#1a1040');
  bg.addColorStop(1, '#3c1858');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 40; i++) {
    star(g, Math.random() * w, 120 + Math.random() * 360, 2 + Math.random() * 5, 'rgba(255,240,190,0.85)');
  }
  g.fillStyle = '#ffe9a8';
  g.beginPath(); g.arc(300, 160, 34, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1e1244';
  g.beginPath(); g.arc(314, 150, 30, 0, Math.PI * 2); g.fill();
  const cx = w / 2;
  // the all-seeing eye over her head
  g.save();
  g.translate(cx, 150);
  g.beginPath(); g.ellipse(0, 0, 54, 24, 0, 0, Math.PI * 2);
  g.fillStyle = '#fff6e0'; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#d4a017'; g.stroke();
  g.beginPath(); g.arc(0, 0, 15, 0, Math.PI * 2); g.fillStyle = '#2a7a8a'; g.fill();
  g.beginPath(); g.arc(0, 0, 7, 0, Math.PI * 2); g.fillStyle = '#1d0e08'; g.fill();
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.strokeStyle = 'rgba(255,214,120,0.7)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(Math.cos(a) * 64, Math.sin(a) * 34);
    g.lineTo(Math.cos(a) * 84, Math.sin(a) * 50); g.stroke();
  }
  g.restore();
  // Madame: shawl, turban with a jewel
  g.beginPath();
  g.moveTo(cx - 100, 470); g.quadraticCurveTo(cx - 90, 300, cx, 290);
  g.quadraticCurveTo(cx + 90, 300, cx + 100, 470); g.closePath();
  g.fillStyle = '#7a1f5a'; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  blob(g, cx, 262, 30, 34, '#d79a72');
  blob(g, cx, 228, 40, 24, '#c8102e');
  star(g, cx, 226, 9, '#2ee6d0', 4);
  g.fillStyle = '#1d0e08';
  g.beginPath(); g.ellipse(cx - 11, 262, 7, 3, 0, 0, Math.PI * 2); g.ellipse(cx + 11, 262, 7, 3, 0, 0, Math.PI * 2); g.fill();
  // hands cupped round the glowing crystal ball
  const bx = cx, by = 400;
  const glow = g.createRadialGradient(bx, by, 4, bx, by, 120);
  glow.addColorStop(0, 'rgba(160,255,240,0.9)');
  glow.addColorStop(0.35, 'rgba(90,200,230,0.35)');
  glow.addColorStop(1, 'rgba(90,200,230,0)');
  g.fillStyle = glow;
  g.fillRect(0, 280, w, 240);
  const ball = g.createRadialGradient(bx - 14, by - 16, 6, bx, by, 52);
  ball.addColorStop(0, '#f2fffd');
  ball.addColorStop(0.5, '#7fe0e6');
  ball.addColorStop(1, '#2a6a90');
  g.beginPath(); g.arc(bx, by, 50, 0, Math.PI * 2);
  g.fillStyle = ball; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  g.fillStyle = '#d4a017';
  g.beginPath(); g.moveTo(bx - 40, by + 52); g.lineTo(bx + 40, by + 52); g.lineTo(bx + 28, by + 70); g.lineTo(bx - 28, by + 70); g.closePath(); g.fill();
  limb(g, [cx - 90, 360, cx - 62, 404], 18, '#d79a72');
  limb(g, [cx + 90, 360, cx + 62, 404], 18, '#d79a72');
  ribbon(g, w, 58, 'MADAME ZORA', '#5a2e8a', '#ffe9a8');
  shoutText(g, 'SEES ALL', w / 2, 512, w - 90, 40, '#ffd23f');
  shoutText(g, 'KNOWS ALL', w / 2, 556, w - 90, 40, '#ffd23f');
  shoutText(g, '✦ FORTUNES TOLD ✦', w / 2, 600, w - 70, 22, '#fff6e0');
  bannerFrame(g, w, h);
  weather(g, w, h);
}

function bannerCannonball(g, w, h) {
  sunburst(g, w, h, 90, 470, '#f0b429', '#f7cf5a', 24);
  // smoke puffs from the muzzle
  for (const [x, y, r] of [[150, 360, 46], [196, 330, 38], [118, 320, 34], [176, 286, 28]]) {
    blob(g, x, y, r, r * 0.85, '#f6efe2');
  }
  // the cannon: red barrel on a wheeled carriage, aimed up and right
  g.save();
  g.translate(110, 440);
  g.rotate(-0.75);
  g.fillStyle = '#b3122e';
  g.beginPath(); g.moveTo(0, -34); g.lineTo(170, -26); g.lineTo(170, 26); g.lineTo(0, 34); g.closePath(); g.fill();
  g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  for (const x of [30, 90, 150]) { g.fillStyle = '#ffd23f'; g.fillRect(x, -32, 10, 64); }
  g.restore();
  blob(g, 96, 478, 40, 40, '#5a3418');
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.strokeStyle = '#ffd23f'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(96, 478); g.lineTo(96 + Math.cos(a) * 36, 478 + Math.sin(a) * 36); g.stroke();
  }
  // the daredevil flying out, arms forward, helmet and goggles
  g.save();
  g.translate(258, 230);
  g.rotate(-0.7);
  limb(g, [-10, 30, -60, 36, -96, 20], 18, '#e8e8f0');
  limb(g, [-10, 46, -64, 64, -100, 60], 18, '#e8e8f0');
  g.beginPath(); g.ellipse(10, 34, 44, 24, 0, 0, Math.PI * 2);
  g.fillStyle = '#c8102e'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#1d0e08'; g.stroke();
  star(g, 10, 34, 14, '#fff6e0');
  limb(g, [40, 22, 84, 2], 14, '#e3a77a');
  limb(g, [40, 44, 88, 34], 14, '#e3a77a');
  blob(g, 66, 34 - 22, 20, 20, '#e3a77a');
  g.beginPath(); g.arc(66, 34 - 26, 21, Math.PI, Math.PI * 2);
  g.fillStyle = '#ffd23f'; g.fill(); g.stroke();
  g.restore();
  // speed lines
  g.strokeStyle = 'rgba(80,40,10,0.6)'; g.lineWidth = 4; g.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    g.beginPath(); g.moveTo(170 + i * 12, 330 - i * 26); g.lineTo(210 + i * 12, 290 - i * 26); g.stroke();
  }
  // BOOM starburst
  star(g, 300, 420, 64, '#c8102e', 12);
  star(g, 300, 420, 48, '#ffe680', 12);
  shoutText(g, 'BOOM!', 300, 420, 92, 34, '#c8102e');
  ribbon(g, w, 58, 'HUMAN', '#1d4fa0', '#ffe9a8');
  shoutText(g, 'CANNONBALL', w / 2, 152, w - 60, 46, '#c8102e', { stroke: '#fff6e0' });
  shoutText(g, 'SHOT 90 FEET!', w / 2, 552, w - 70, 34, '#1d4fa0', { stroke: '#fff6e0' });
  shoutText(g, 'TWICE NIGHTLY', w / 2, 598, w - 70, 22, '#2a120a', { stroke: '#f7cf5a' });
  bannerFrame(g, w, h, '#1d4fa0');
  weather(g, w, h);
}

/* ------------------------------------------------------------ posters ---- */

function posterBase(g, w, h, paper = '#efe0bf') {
  g.fillStyle = paper;
  g.fillRect(0, 0, w, h);
  g.lineWidth = 8; g.strokeStyle = '#2a120a';
  g.strokeRect(10, 10, w - 20, h - 20);
  g.lineWidth = 2;
  g.strokeRect(20, 20, w - 40, h - 40);
}

function posterElephant(g, w, h) {
  posterBase(g, w, h);
  shoutText(g, 'TONIGHT!', w / 2, 52, w - 50, 40, '#c8102e');
  shoutText(g, 'THE GRAND MENAGERIE', w / 2, 88, w - 50, 20, '#2a120a', { stroke: '#efe0bf' });
  // elephant balanced on a star drum
  const cx = w / 2, cy = 220;
  g.fillStyle = '#c8102e';
  g.fillRect(cx - 58, cy + 52, 116, 60);
  g.fillStyle = '#ffd23f';
  g.fillRect(cx - 58, cy + 52, 116, 10); g.fillRect(cx - 58, cy + 102, 116, 10);
  star(g, cx, cy + 82, 16, '#ffd23f');
  blob(g, cx, cy, 70, 46, '#8a8f9a');                            // body
  blob(g, cx + 58, cy - 30, 36, 32, '#8a8f9a');                  // head
  blob(g, cx + 36, cy - 30, 22, 30, '#7a7f8a');                  // ear
  limb(g, [cx + 86, cy - 20, cx + 104, cy + 10, cx + 96, cy + 34], 14, '#8a8f9a'); // trunk
  limb(g, [cx - 40, cy + 36, cx - 40, cy + 56], 20, '#8a8f9a');
  limb(g, [cx + 30, cy + 36, cx + 30, cy + 56], 20, '#8a8f9a');
  g.fillStyle = '#1d0e08';
  g.beginPath(); g.arc(cx + 68, cy - 38, 3.5, 0, Math.PI * 2); g.fill();
  // tasselled headdress
  g.fillStyle = '#b14fc9';
  g.beginPath(); g.moveTo(cx + 42, cy - 58); g.lineTo(cx + 80, cy - 62); g.lineTo(cx + 62, cy - 84); g.closePath(); g.fill();
  shoutText(g, 'BIGGER THAN', w / 2, 318, w - 50, 22, '#2a120a', { stroke: '#efe0bf' });
  shoutText(g, 'A HOUSE!', w / 2, 350, w - 50, 32, '#1d4fa0');
  weather(g, w, h, 10);
}

function posterTrapeze(g, w, h) {
  posterBase(g, w, h, '#f2dcc0');
  const bg = g.createLinearGradient(0, 100, 0, 300);
  bg.addColorStop(0, '#1d4fa0'); bg.addColorStop(1, '#5a2e8a');
  g.fillStyle = bg; g.fillRect(24, 100, w - 48, 200);
  for (let i = 0; i < 18; i++) star(g, 30 + Math.random() * (w - 60), 110 + Math.random() * 180, 2 + Math.random() * 3, '#ffe9a8');
  shoutText(g, 'THE FLYING', w / 2, 46, w - 50, 26, '#2a120a', { stroke: '#f2dcc0' });
  shoutText(g, 'VALENTINOS', w / 2, 80, w - 40, 34, '#c8102e');
  // two trapezes and a flyer mid-air between them
  g.strokeStyle = '#efe0bf'; g.lineWidth = 3;
  for (const [x0, ang] of [[60, 0.25], [196, -0.25]]) {
    g.save(); g.translate(x0, 100); g.rotate(ang);
    g.beginPath(); g.moveTo(-18, 0); g.lineTo(-18, 110); g.moveTo(18, 0); g.lineTo(18, 110); g.stroke();
    limb(g, [-22, 110, 22, 110], 6, '#ffd23f');
    g.restore();
  }
  // catcher hanging by knees from the right bar
  limb(g, [200, 214, 200, 252], 12, '#e3a77a');
  blob(g, 200, 262, 11, 11, '#e3a77a');
  // flyer in a tuck, mid-somersault
  g.save(); g.translate(128, 196); g.rotate(0.8);
  blob(g, 0, 0, 24, 18, '#c8102e');
  limb(g, [14, -8, 30, -22], 9, '#e3a77a');
  blob(g, -18, -16, 11, 11, '#e3a77a');
  g.restore();
  g.strokeStyle = 'rgba(255,240,200,0.5)'; g.setLineDash([5, 6]); g.lineWidth = 2;
  g.beginPath(); g.arc(128, 250, 70, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
  g.setLineDash([]);
  shoutText(g, 'DEATH-DEFYING!', w / 2, 330, w - 40, 28, '#c8102e');
  shoutText(g, 'NO NET', w / 2, 360, w - 50, 20, '#2a120a', { stroke: '#f2dcc0' });
  weather(g, w, h, 10);
}

function posterLemonade(g, w, h) {
  posterBase(g, w, h, '#fbe9a6');
  shoutText(g, 'ICE COLD', w / 2, 56, w - 50, 34, '#1d4fa0', { stroke: '#fbe9a6' });
  // a tall glass with a straw and a lemon wheel
  const cx = w / 2;
  g.beginPath(); g.moveTo(cx - 50, 110); g.lineTo(cx + 50, 110); g.lineTo(cx + 38, 290); g.lineTo(cx - 38, 290); g.closePath();
  g.fillStyle = 'rgba(255,240,140,0.95)'; g.fill();
  g.lineWidth = 4; g.strokeStyle = '#2a120a'; g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.fillRect(cx - 36, 130, 10, 140);
  for (const [x, y] of [[cx - 14, 150], [cx + 14, 180], [cx - 4, 220]]) {
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(x - 10, y - 10, 20, 20);
  }
  limb(g, [cx + 20, 140, cx + 46, 70], 6, '#c8102e');
  blob(g, cx - 46, 110, 26, 26, '#ffd23f');
  g.strokeStyle = '#f6efe2'; g.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.beginPath(); g.moveTo(cx - 46, 110); g.lineTo(cx - 46 + Math.cos(a) * 22, 110 + Math.sin(a) * 22); g.stroke();
  }
  shoutText(g, 'LEMONADE', w / 2, 324, w - 40, 36, '#c8102e');
  shoutText(g, '5¢ A GLASS', w / 2, 358, w - 50, 20, '#2a120a', { stroke: '#fbe9a6' });
  weather(g, w, h, 10);
}

/* --------------------------------------------------- strips & surfaces ---- */

/** Circus-podium drum: red with gold piping and a row of stars. */
function podiumBand(g, w, h) {
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#d81f3c'); bg.addColorStop(0.5, '#b3122e'); bg.addColorStop(1, '#6e0a1c');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = '#f2c94c'; g.fillRect(0, 10, w, 10); g.fillRect(0, h - 22, w, 10);
  g.fillStyle = '#1d4fa0'; g.fillRect(0, 26, w, 6); g.fillRect(0, h - 34, w, 6);
  for (let i = 0; i < 4; i++) star(g, (i + 0.5) * (w / 4), h / 2, 26, '#ffd23f');
  regionGrain(g, w, h, 6);
}

/** Painted floor ring around the centre pole — red band, gold keylines, stars. */
function floorRingBand(g, w, h) {
  g.fillStyle = '#9a1428'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#e9c14f'; g.fillRect(0, 8, w, 12); g.fillRect(0, h - 20, w, 12);
  g.fillStyle = '#f3e6cc';
  for (let i = 0; i < 4; i++) star(g, (i + 0.5) * (w / 4), h / 2, 26, '#f3e6cc');
  // scuffed paint where a thousand shoes have crossed it
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(${120 + Math.random() * 60},${70 + Math.random() * 30},40,${0.12 + Math.random() * 0.25})`;
    g.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 10, 1 + Math.random() * 3);
  }
  regionGrain(g, w, h, 10);
}

/** Cart-canopy stripes (vertical, with seam shading and a scalloped hem). */
function canopyBand(g, w, h, a, b) {
  const n = 8;
  for (let i = 0; i < n; i++) {
    g.fillStyle = i % 2 ? b : a;
    g.fillRect((i * w) / n, 0, w / n, h);
    g.fillStyle = 'rgba(0,0,0,0.15)';
    g.fillRect((i * w) / n, 0, 3, h);
  }
  const sh = g.createLinearGradient(0, 0, 0, h);
  sh.addColorStop(0, 'rgba(255,255,255,0.12)'); sh.addColorStop(1, 'rgba(0,0,0,0.25)');
  g.fillStyle = sh; g.fillRect(0, 0, w, h);
  regionGrain(g, w, h, 6);
}

function woodGrain(g, w, h) {
  g.fillStyle = '#6a4424'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 70; i++) {
    g.strokeStyle = `rgba(40,20,5,${0.08 + Math.random() * 0.16})`;
    g.lineWidth = 1 + Math.random() * 2;
    const y = Math.random() * h;
    g.beginPath(); g.moveTo(0, y);
    g.bezierCurveTo(w * 0.3, y + Math.random() * 8 - 4, w * 0.7, y + Math.random() * 8 - 4, w, y);
    g.stroke();
  }
  regionGrain(g, w, h, 8);
}

/** Barrel staves running vertically, with the shading of a curved belly. */
function barrelStaves(g, w, h) {
  const n = 8;
  for (let i = 0; i < n; i++) {
    const t = Math.random();
    g.fillStyle = `rgb(${120 + t * 30},${74 + t * 20},${38 + t * 10})`;
    g.fillRect((i * w) / n, 0, w / n, h);
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.fillRect((i * w) / n, 0, 2, h);
  }
  const v = g.createLinearGradient(0, 0, 0, h);
  v.addColorStop(0, 'rgba(0,0,0,0.3)'); v.addColorStop(0.5, 'rgba(255,230,190,0.1)'); v.addColorStop(1, 'rgba(0,0,0,0.3)');
  g.fillStyle = v; g.fillRect(0, 0, w, h);
  // the iron hoops are painted on
  g.fillStyle = '#2a2622';
  for (const y of [0.14, 0.32, 0.68, 0.86]) g.fillRect(0, y * h - 4, w, 8);
  regionGrain(g, w, h, 8);
}

/** Slatted prize crate with a stencilled "FRAGILE · PRIZES" mark. */
function crateFace(g, w, h) {
  g.fillStyle = '#b48650'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += h / 4) {
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y, w, 3);
    g.fillStyle = `rgba(80,50,20,${Math.random() * 0.2})`; g.fillRect(0, y + 3, w, h / 4 - 3);
  }
  // frame + diagonal brace
  g.strokeStyle = '#7a5530'; g.lineWidth = 22;
  g.strokeRect(11, 11, w - 22, h - 22);
  g.lineWidth = 18;
  g.beginPath(); g.moveTo(20, h - 20); g.lineTo(w - 20, 20); g.stroke();
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 2;
  g.strokeRect(22, 22, w - 44, h - 44);
  g.save();
  g.translate(w / 2, h / 2); g.rotate(-0.12);
  g.font = `34px ${DISPLAY_FONT}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = 'rgba(150,20,30,0.78)';
  g.fillText('PRIZES', 0, -10);
  g.font = `18px ${DISPLAY_FONT}`;
  g.fillText('FRAGILE · THIS SIDE UP', 0, 24);
  g.restore();
  regionGrain(g, w, h, 10);
}

/** Small enamel cart sign: coloured board, gold keyline, shouted word. */
function cartSign(g, w, h, word, bg, ink, sub) {
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, shadeHex(bg, 1.3)); grad.addColorStop(1, shadeHex(bg, 0.7));
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  g.lineWidth = 10; g.strokeStyle = '#6b5010'; g.strokeRect(5, 5, w - 10, h - 10);
  g.lineWidth = 4; g.strokeStyle = '#e9c14f'; g.strokeRect(10, 10, w - 20, h - 20);
  shoutText(g, word, w / 2, h * 0.42, w - 60, 62, ink);
  shoutText(g, sub, w / 2, h * 0.8, w - 80, 20, '#fff6e0');
  regionGrain(g, w, h, 5);
}
