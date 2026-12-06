import * as THREE from 'three';
import { DISPLAY_FONT } from '../core/textures.js';

/**
 * milkBottleTextures — painted artwork for the MILK BOTTLES booth,
 * generated on canvas at load like everything else in the repo.
 *
 * The look is the old dairy-wagon midway stand: a quilted moving-blanket
 * backstop in dairy blue (real milk-bottle stalls hang padding behind the
 * stands so the heavy bottles and balls don't wreck the back wall), a
 * cream show-card banner across the top, and baseballs with red stitching.
 */

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function toTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function grain(ctx, w, h, amp = 6) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 2 * amp;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Quilted padding backstop (≈ 1.9:1). Diamond-stitched puffs with baked
 * shading — each quilted cell is lit from above and sags at the bottom —
 * so the flat plane reads as a thick hanging blanket under Lambert light.
 * A cream banner across the top carries the house rules in show lettering.
 */
export function milkBackdropTexture() {
  const W = 1024, H = 540;
  const [c, ctx] = makeCanvas(W, H);
  const base = '#1f4f96';
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  // quilted diamonds: radial highlight per cell, dark stitch lines between
  const cell = 64;
  for (let row = -1; row < H / (cell / 2) + 1; row++) {
    for (let col = -1; col < W / cell + 1; col++) {
      const cx = col * cell + (row % 2 ? cell / 2 : 0);
      const cy = row * (cell / 2);
      const g = ctx.createRadialGradient(cx, cy - 10, 4, cx, cy, cell * 0.62);
      g.addColorStop(0, '#4f86d6');
      g.addColorStop(0.55, '#2a5fae');
      g.addColorStop(1, '#173c75');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(cx, cy - cell / 2);
      ctx.lineTo(cx + cell / 2, cy);
      ctx.lineTo(cx, cy + cell / 2);
      ctx.lineTo(cx - cell / 2, cy);
      ctx.closePath();
      ctx.fill();
    }
  }
  // stitching
  ctx.strokeStyle = 'rgba(10,22,48,0.85)';
  ctx.lineWidth = 3;
  ctx.setLineDash([7, 5]);
  for (let k = -H; k < W + H; k += cell) {
    ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k + H, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(k, H); ctx.lineTo(k + H, 0); ctx.stroke();
  }
  ctx.setLineDash([]);

  // bound edge: cream binding tape all round
  ctx.strokeStyle = '#efe6cf';
  ctx.lineWidth = 16;
  ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.strokeStyle = 'rgba(120,90,40,0.6)';
  ctx.lineWidth = 2;
  ctx.strokeRect(17, 17, W - 34, H - 34);

  // show-card banner across the top
  const by = 34, bh = 92;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(84, by + 8, W - 160, bh);
  const bg = ctx.createLinearGradient(0, by, 0, by + bh);
  bg.addColorStop(0, '#fff8e6');
  bg.addColorStop(1, '#e9dcbc');
  ctx.fillStyle = bg;
  ctx.fillRect(78, by, W - 156, bh);
  ctx.strokeStyle = '#c4282f';
  ctx.lineWidth = 6;
  ctx.strokeRect(86, by + 8, W - 172, bh - 16);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `58px ${DISPLAY_FONT}`;
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillText('KNOCK EM CLEAN OFF!', W / 2 + 3, by + bh / 2 + 4);
  ctx.fillStyle = '#c4282f';
  ctx.fillText('KNOCK EM CLEAN OFF!', W / 2, by + bh / 2 + 1);
  // painted milk-bottle pictograms flanking the banner
  for (const x of [46, W - 46]) {
    ctx.fillStyle = '#fbf7ee';
    ctx.beginPath();
    ctx.moveTo(x - 17, by + bh);
    ctx.lineTo(x - 17, by + 38);
    ctx.quadraticCurveTo(x - 17, by + 22, x - 9, by + 16);
    ctx.lineTo(x - 9, by + 4);
    ctx.lineTo(x + 9, by + 4);
    ctx.lineTo(x + 9, by + 16);
    ctx.quadraticCurveTo(x + 17, by + 22, x + 17, by + 38);
    ctx.lineTo(x + 17, by + bh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#c4282f';
    ctx.fillRect(x - 17, by + 56, 34, 10);
    ctx.fillRect(x - 9, by + 2, 18, 7);
  }

  grain(ctx, W, H, 5);
  return toTexture(c);
}

/**
 * Baseball skin for a UV sphere: white horsehide with the classic figure-
 * eight seam, drawn as two sine lobes across the equirectangular map with
 * red V stitches either side of the seam.
 */
export function baseballTexture() {
  const W = 512, H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#f2ede2');
  g.addColorStop(0.5, '#fbf8f1');
  g.addColorStop(1, '#e9e2d3');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // seam path: v = 0.5 + 0.28 sin(2u) — on a sphere that's the figure-8
  const seamY = (x) => H * (0.5 + 0.28 * Math.sin((x / W) * Math.PI * 4));
  ctx.strokeStyle = 'rgba(150,140,120,0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let x = 0; x <= W; x += 4) ctx.lineTo(x, seamY(x));
  ctx.stroke();
  ctx.strokeStyle = '#c62a2a';
  ctx.lineWidth = 3;
  for (let x = 0; x < W; x += 9) {
    const y = seamY(x), y2 = seamY(x + 5);
    const dy = (y2 - y) / 5;
    const nx = -dy, ny = 1;
    const l = Math.hypot(nx, ny);
    const ox = (nx / l) * 9, oy = (ny / l) * 9;
    ctx.beginPath();
    ctx.moveTo(x + ox, y + oy);
    ctx.lineTo(x + 3, y + dy * 3);
    ctx.lineTo(x + 6 + ox * 0.2, y2 + oy);
    ctx.moveTo(x - ox, y - oy);
    ctx.lineTo(x + 3, y + dy * 3);
    ctx.lineTo(x + 6 - ox * 0.2, y2 - oy);
    ctx.stroke();
  }
  grain(ctx, W, H, 4);
  return toTexture(c);
}
