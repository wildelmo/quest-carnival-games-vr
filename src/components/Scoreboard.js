import * as THREE from 'three';
import { DISPLAY_FONT, LED_FONT } from '../core/textures.js';
import { shiny } from '../core/environment.js';

/**
 * Scoreboard — glowing dot-matrix style panel shared by every booth.
 *
 * One 512×256 canvas uploaded as a texture. That upload is the expensive
 * part on Quest, so the board repaints LAZILY: setters only mark it dirty
 * when a value actually changes, update() paints at most once a frame, and
 * the only time-driven repaints are the last-seconds timer blink (3 a
 * second) and the end of a result-line flash — both only while active.
 *
 * Layout:  title / big SCORE · COMBO badge · TIME / status line / footer.
 *
 *   setScore(n) setBest(n) setTime(seconds) setStatus(text)
 *   setCombo(multiplier)       ≤1 hides the badge
 *   setUrgent(bool)            timer blinks red/white, TIME label goes red
 *   setResult(text, {color, medal}) | setResult(null)
 *                              overrides the status line (results beat);
 *                              each new line flashes bright for a moment.
 *                              Games may keep calling setStatus meanwhile —
 *                              it shows again once the result is cleared.
 *   setFooter(text, medal = 0) | setFooter(null)
 *                              bottom line; null falls back to "BEST n".
 *                              medal 1–3 draws a bronze/silver/gold disc.
 *   update(t)                  once per frame (t = elapsed seconds)
 */

const MEDAL_COLORS = [null, '#d98a45', '#dfe6f0', '#ffd23f'];
const MEDAL_RIMS = [null, '#7a4618', '#7f8794', '#a8780c'];
const RIBBON = ['#c2183c', '#1d4fd8'];

export class Scoreboard {
  /**
   * @param {string} title booth name shown across the top
   */
  constructor(title) {
    this.title = title;
    this.score = 0;
    this.best = 0;
    this.time = 0;
    this.status = 'THROW TO START';
    this.combo = 0;
    this.urgent = false;
    this.result = null;        // { text, color, medal }
    this.footer = null;        // { text, medal }
    this._blink = 0;
    this._flashUntil = 0;
    this._now = 0;
    this._dirty = true;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 256;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;

    // panel in a chunky brass marquee frame
    this.group = new THREE.Group();
    // half-metal so the gold keeps its colour even at reflection-poor
    // angles (full metal reads near-black from behind)
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(1.06, 0.56, 0.06),
      shiny({ color: 0xc9a02e, metalness: 0.55, roughness: 0.4, envIntensity: 1.1 }),
    );
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.46),
      new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false }),
    );
    screen.position.z = 0.035;
    this.group.add(frame, screen);
    this.#paint();
  }

  setScore(v) { if (v !== this.score) { this.score = v; this._dirty = true; } }
  setBest(v) { if (v !== this.best) { this.best = v; this._dirty = true; } }
  setTime(v) {
    const rounded = Math.max(0, Math.ceil(v));
    if (rounded !== this.time) { this.time = rounded; this._dirty = true; }
  }
  setStatus(s) { if (s !== this.status) { this.status = s; this._dirty = true; } }

  setCombo(mult) {
    const m = mult > 1 ? mult : 0;
    if (m !== this.combo) { this.combo = m; this._dirty = true; }
  }

  setUrgent(on) {
    on = !!on;
    if (on !== this.urgent) { this.urgent = on; this._blink = 0; this._dirty = true; }
  }

  setResult(text, { color = '#ffeed4', medal = 0 } = {}) {
    if (text == null) {
      if (this.result) { this.result = null; this._flashUntil = 0; this._dirty = true; }
      return;
    }
    this.result = { text, color, medal };
    this._flashUntil = this._now + 0.22;
    this._dirty = true;
  }

  setFooter(text, medal = 0) {
    const f = this.footer;
    if (text == null) {
      if (f) { this.footer = null; this._dirty = true; }
      return;
    }
    if (!f || f.text !== text || f.medal !== medal) {
      this.footer = { text, medal };
      this._dirty = true;
    }
  }

  /** call once per frame from the game; t = elapsed seconds */
  update(t = 0) {
    this._now = t;
    if (this.urgent) {
      const phase = Math.floor(t * 3) & 1;
      if (phase !== this._blink) { this._blink = phase; this._dirty = true; }
    }
    if (this._flashUntil && t >= this._flashUntil) {
      this._flashUntil = 0;
      this._dirty = true;
    }
    if (this._dirty) this.#paint();
  }

  #medal(ctx, x, y, r, medal) {
    // two ribbon tails, then the disc with a darker rim and a star stamp
    ctx.fillStyle = RIBBON[0];
    ctx.beginPath();
    ctx.moveTo(x - r * 0.9, y - r * 1.9); ctx.lineTo(x - r * 0.1, y - r * 1.9);
    ctx.lineTo(x + r * 0.2, y - r * 0.4); ctx.lineTo(x - r * 0.5, y - r * 0.4);
    ctx.fill();
    ctx.fillStyle = RIBBON[1];
    ctx.beginPath();
    ctx.moveTo(x + r * 0.1, y - r * 1.9); ctx.lineTo(x + r * 0.9, y - r * 1.9);
    ctx.lineTo(x + r * 0.5, y - r * 0.4); ctx.lineTo(x - r * 0.2, y - r * 0.4);
    ctx.fill();
    ctx.shadowColor = MEDAL_COLORS[medal];
    ctx.shadowBlur = 10;
    ctx.fillStyle = MEDAL_RIMS[medal];
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = MEDAL_COLORS[medal];
    ctx.beginPath(); ctx.arc(x, y, r * 0.78, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = MEDAL_RIMS[medal];
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = (i & 1 ? 0.22 : 0.5) * r;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.fill();
  }

  /** centred text with an optional medal disc ahead of it */
  #line(ctx, text, y, medal, r) {
    if (!medal) { ctx.fillText(text, 256, y); return; }
    const w = ctx.measureText(text).width;
    const gap = r * 2 + 10;
    const x0 = 256 - (w + gap) / 2;
    ctx.save();                     // the disc must not leak its paint state
    ctx.shadowBlur = 0;
    this.#medal(ctx, x0 + r, y - r * 0.75, r, medal);
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.fillText(text, x0 + gap, y);
    ctx.textAlign = 'center';
  }

  #paint() {
    this._dirty = false;
    const { ctx } = this;
    // deep glass with a slight top sheen
    const bg = ctx.createLinearGradient(0, 0, 0, 256);
    bg.addColorStop(0, '#101018');
    bg.addColorStop(0.12, '#0a0a10');
    bg.addColorStop(1, '#07070c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 256);
    // scanline flavour
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    for (let y = 0; y < 256; y += 6) ctx.fillRect(0, y, 512, 2);

    ctx.textAlign = 'center';
    ctx.font = `34px ${DISPLAY_FONT}`;
    ctx.shadowColor = '#ffb300';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#ffd23f';
    ctx.fillText(this.title, 256, 44);
    ctx.shadowBlur = 0;
    // thin rule under the title
    ctx.fillStyle = 'rgba(255,210,63,0.35)';
    ctx.fillRect(56, 58, 400, 2);

    // LED digits with their own glow
    ctx.font = `88px ${LED_FONT}`;
    ctx.shadowColor = '#2ee6d0';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#4dffe8';
    ctx.textAlign = 'left';
    ctx.fillText(String(this.score).padStart(4, '0'), 52, 142);
    // the clock: steady red, or in the last seconds a hard red/white blink
    // (only the digits — never a whole-panel flash)
    const hot = this.urgent && this._blink === 1;
    ctx.shadowColor = hot ? '#ffffff' : '#ff2f52';
    ctx.shadowBlur = this.urgent ? 24 : 16;
    ctx.fillStyle = hot ? '#fff4f4' : this.urgent ? '#ff3048' : '#ff6079';
    ctx.textAlign = 'right';
    ctx.fillText(`${String(this.time).padStart(2, '0')}s`, 462, 142);
    ctx.shadowBlur = 0;

    ctx.font = `22px ${LED_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8d8da8';
    ctx.fillText('SCORE', 54, 170);
    ctx.textAlign = 'right';
    ctx.fillStyle = this.urgent ? '#ff4d63' : '#8d8da8';
    ctx.fillText(this.urgent ? 'HURRY!' : 'TIME', 460, 170);

    // combo badge in the gap between score and clock
    if (this.combo > 1) {
      ctx.textAlign = 'center';
      ctx.font = `58px ${LED_FONT}`;
      ctx.shadowColor = '#ff9a2e';
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#ffc24a';
      ctx.fillText(`x${this.combo}`, 280, 132);
      ctx.shadowBlur = 0;
      ctx.font = `20px ${LED_FONT}`;
      ctx.fillStyle = '#ffb347';
      ctx.fillText('COMBO', 280, 152);
    }

    ctx.textAlign = 'center';
    if (this.result) {
      // results beat: bigger, coloured, a bright flash as each line lands
      const flash = this._flashUntil > 0;
      ctx.font = `40px ${LED_FONT}`;
      ctx.shadowColor = this.result.color;
      ctx.shadowBlur = flash ? 30 : 12;
      ctx.fillStyle = flash ? '#ffffff' : this.result.color;
      this.#line(ctx, this.result.text, 216, this.result.medal, 15);
    } else {
      ctx.font = `36px ${LED_FONT}`;
      ctx.shadowColor = '#ffe9c9';
      ctx.shadowBlur = 9;
      ctx.fillStyle = '#ffeed4';
      ctx.fillText(this.status, 256, 214);
    }
    ctx.shadowBlur = 0;

    const footer = this.footer ?? (this.best > 0 ? { text: `BEST ${this.best}`, medal: 0 } : null);
    if (footer) {
      ctx.font = `22px ${LED_FONT}`;
      ctx.fillStyle = '#a9a9c4';
      this.#line(ctx, footer.text, 246, footer.medal, 8);
    }
    this.texture.needsUpdate = true;
  }
}
