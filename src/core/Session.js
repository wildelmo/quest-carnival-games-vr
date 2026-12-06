import * as THREE from 'three';

/**
 * Session — the edges of a visit: walking in, stepping away, walking out.
 *
 *  - FADE UP on entry: the world rises out of black over ~1 s (a head-
 *    attached shell drawn over everything) while the tent's sound swells
 *    in with it, instead of popping on at full brightness and volume.
 *    Leaving fades back down first. A slow fade to/from black is the
 *    standard Quest transition — no flash, no motion.
 *  - PAUSE WHEN NOBODY'S THERE: taking the headset off (XR session
 *    visibility 'hidden') or hiding the tab suspends all audio; putting
 *    it back on resumes it. 'visible-blurred' (the Quest system menu over
 *    the scene) keeps playing — the player is still in the headset.
 *  - NO TIME-STEP SPIKE ON RETURN: while the page or session is hidden no
 *    frames run, so the first frame back would carry the whole absence as
 *    one giant dt (World clamps it to 0.1 s — still a visible physics
 *    lurch and a chunk off a running round's clock). The animation-loop
 *    callback is wrapped so the first frame after a known absence (tab
 *    shown again, headset back on, a VR session starting or ending) is
 *    replayed as one nominal frame instead: rounds, physics and animations
 *    resume exactly where they paused. Ordinary slow frames are left alone
 *    — only real absences are rewritten, so a slow renderer still runs in
 *    real time.
 *
 * Construct BEFORE world.start() — the clock wrapper has to be in place
 * when World installs its animation loop.
 */

const NOMINAL_DT = 1 / 72;     // what a replayed absence advances the clock by
const FADE_IN_S = 1.1;
const FADE_OUT_S = 0.45;

export class Session {
  /**
   * @param {import('./World.js').World} world
   * @param {import('./AudioManager.js').AudioManager} audio
   */
  constructor(world, audio) {
    this.world = world;
    this.audio = audio;
    /** true while the player is in the tent (VR session or desktop mode) */
    this.inside = false;
    this._xrHidden = false;
    this._resync = false;      // next frame follows an absence: replay it as one frame
    this._fade = 1;            // 1 = black
    this._fadeTarget = 1;
    this._fadeRate = 1;
    this._fadeDone = null;

    this.#wrapClock();
    this.#buildShell();
    world.onUpdate((dt) => this.#update(dt));

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this._resync = true;
      this.#syncAudio();
    });
    // three swaps the window rAF for the session's frame loop (and back),
    // and the two clocks needn't agree — treat each swap as an absence
    world.renderer.xr.addEventListener('sessionstart', () => { this._resync = true; });
    world.renderer.xr.addEventListener('sessionend', () => { this._resync = true; });
  }

  /**
   * The player just walked in. Fades the world and its sound up from
   * black. Pass the XR session (if any) so headset-off can pause audio.
   * @param {XRSession} [xrSession]
   */
  enter(xrSession = null) {
    this.inside = true;
    this._xrHidden = false;
    if (xrSession) {
      xrSession.addEventListener('visibilitychange', () => {
        const hidden = xrSession.visibilityState === 'hidden';
        if (this._xrHidden && !hidden) this._resync = true;
        this._xrHidden = hidden;
        this.#syncAudio();
      });
    }
    this._fade = 1;
    this.#fadeTo(0, FADE_IN_S);
    this.#rampVolume(1, FADE_IN_S);
    this.#syncAudio();
  }

  /**
   * Fade down to black (and silence), then resolve — call before ending
   * the VR session or showing the splash again.
   * @returns {Promise<void>}
   */
  leave() {
    this.#rampVolume(0, FADE_OUT_S);
    return this.#fadeTo(1, FADE_OUT_S).then(() => {
      this.inside = false;
      this.#syncAudio();
    });
  }

  /** the session ended underneath us (headset button, browser) */
  ended() {
    this.inside = false;
    this._fade = this._fadeTarget = 1;
    this.#syncAudio();
  }

  /** suspend audio whenever nobody can hear it; resume when they're back */
  #syncAudio() {
    const present = this.inside && !document.hidden && !this._xrHidden;
    if (present) this.audio.resume();
    else this.audio.suspend();
  }

  #rampVolume(to, seconds) {
    // the listener's gain is the master bus: every bed, sample and the
    // music pass through it. Fading in always starts from silence.
    const gain = this.audio.listener.gain.gain;
    const now = this.audio.ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(to > 0 ? 0 : gain.value, now);
    gain.linearRampToValueAtTime(to, now + seconds);
  }

  #fadeTo(target, seconds) {
    this._fadeTarget = target;
    this._fadeRate = 1 / seconds;
    if (this._fadeDone) this._fadeDone();     // supersede an older wait
    return new Promise((resolve) => { this._fadeDone = resolve; });
  }

  /** inside-out black sphere on the head, drawn over everything */
  #buildShell() {
    this.shell = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 16, 8),
      new THREE.MeshBasicMaterial({
        color: 0x000000, side: THREE.BackSide, transparent: true, opacity: 1,
        depthTest: false, depthWrite: false, toneMapped: false,
      }),
    );
    this.shell.renderOrder = 1000;
    this.shell.frustumCulled = false;
    this.world.camera.add(this.shell);
  }

  #update(dt) {
    if (this._fade !== this._fadeTarget) {
      const step = this._fadeRate * dt;
      this._fade = this._fade < this._fadeTarget
        ? Math.min(this._fadeTarget, this._fade + step)
        : Math.max(this._fadeTarget, this._fade - step);
      if (this._fade === this._fadeTarget && this._fadeDone) {
        const done = this._fadeDone;
        this._fadeDone = null;
        done();
      }
    }
    // ease the curve so the last few percent of black don't linger
    const f = this._fade;
    this.shell.material.opacity = f * f * (3 - 2 * f);
    this.shell.visible = f > 0.002;
  }

  /**
   * Wrap the renderer's animation-loop callback so the frame after an
   * absence (tab hidden, headset off, session switch) reaches World as one
   * nominal frame. World keeps its own small-hitch clamp; this only
   * rewrites absences, so normal timing is untouched.
   */
  #wrapClock() {
    const renderer = this.world.renderer;
    const install = renderer.setAnimationLoop.bind(renderer);
    let lastRaw = null, offset = 0;
    renderer.setAnimationLoop = (cb) => install(cb && ((time, frame) => {
      if (lastRaw !== null) {
        const gap = (time - lastRaw) / 1000;
        // a clock that jumps BACKWARD is always a loop swap
        if (this._resync || gap < 0) offset += gap - NOMINAL_DT;
        this._resync = false;
      }
      lastRaw = time;
      cb(time - offset * 1000, frame);
    }));
  }
}
