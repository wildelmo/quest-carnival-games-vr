import * as THREE from 'three';

/**
 * Splash — drives the 2D front-gate page in index.html: real loading
 * progress while the fonts, scene and sound samples come in, then one of
 * three ready states, chosen by what the player can actually do:
 *
 *   .has-vr     a headset is available — START VR is the big button
 *   .no-vr      no WebXR immersive-vr — desktop becomes the main path and
 *               a note explains how to get the headset version
 *   .returning  back from a visit via the EXIT bell (or the headset's own
 *               exit) — a thank-you, tonight's best scores, and the same
 *               buttons relabelled to step back in
 *
 * All styling lives in index.html; this only flips classes and text.
 */

/** let the browser paint the bar before the next synchronous build chunk */
function nextPaint() {
  return new Promise((resolve) => {
    // rAF never fires in a background tab — don't stall the boot on it
    const t = setTimeout(resolve, 60);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); resolve(); }, 0));
  });
}

export class Splash {
  constructor() {
    this.overlay = document.getElementById('overlay');
    this.fill = document.getElementById('progress-fill');
    this.bar = document.getElementById('progress');
    this.loading = document.getElementById('loading');
    this.btnVR = document.getElementById('btn-vr');
    this.btnDesktop = document.getElementById('btn-desktop');
    this.bests = document.getElementById('bests');
    this._shown = 0;
  }

  /** set the bar (0..1, never moves backward) and the status line */
  progress(fraction, label) {
    this._shown = Math.max(this._shown, Math.min(1, fraction));
    const pct = Math.round(this._shown * 100);
    this.fill.style.transform = `scaleX(${this._shown})`;
    this.bar.setAttribute('aria-valuenow', String(pct));
    if (label !== undefined) this._label = label;
    this.loading.textContent = `${this._label} ${pct}%`;
  }

  /** progress(), then yield one paint so the bar visibly moves */
  async step(fraction, label) {
    this.progress(fraction, label);
    await nextPaint();
  }

  /**
   * Map everything three's loaders fetch (the sound samples) onto the
   * [from, to] stretch of the bar, file by file.
   */
  trackLoads(from, to, label) {
    this.progress(from, label);
    THREE.DefaultLoadingManager.onProgress = (_url, loaded, total) => {
      this.progress(from + (to - from) * (loaded / Math.max(1, total)));
    };
  }

  /** loading finished: show the buttons for what this device can do */
  ready({ vr }) {
    THREE.DefaultLoadingManager.onProgress = undefined;
    this.progress(1, 'the tent is open!');
    this.overlay.classList.remove('is-loading');
    this.overlay.classList.add(vr ? 'has-vr' : 'no-vr');
    this.btnDesktop.disabled = false;
    this.btnVR.disabled = !vr;
    (vr ? this.btnVR : this.btnDesktop).focus({ preventScroll: true });
  }

  hide() { this.overlay.classList.add('hidden'); }

  /**
   * Back at the gate after a visit.
   * @param {{name: string, best: number}[]} bests per-booth best scores
   */
  showReturning(bests = []) {
    this.overlay.classList.add('returning');
    this.bests.replaceChildren(...bests.filter((b) => b.best > 0).map((b) => {
      const li = document.createElement('li');
      const n = document.createElement('span');
      n.textContent = b.name;
      const s = document.createElement('b');
      s.textContent = String(b.best);
      li.append(n, s);
      return li;
    }));
    this.overlay.classList.toggle('has-bests', this.bests.children.length > 0);
    this.overlay.classList.remove('hidden');
  }

  /** a VR start failed: say why under the buttons */
  error(message) {
    document.getElementById('error-line').textContent = message;
    this.overlay.classList.add('has-error');
  }
}
