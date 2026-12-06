import * as THREE from 'three';
import { MEDAL_NAMES } from '../core/Progress.js';

/**
 * Mini-game registry + MiniGame base class.
 *
 * GAME FLOW: every booth has one RESET button and no start button. RESET
 * restores the booth to a fresh round (dolls up, balloons inflated, balls
 * and darts back in their trays, score zeroed) and leaves the game 'ready'.
 * The round itself begins on the player's first real throw — games call
 * tryStart() from their throw handlers.
 *
 * ADDING A NEW BOOTH
 * ------------------
 * 1. Create src/games/MyGame.js extending MiniGame. Right after super(),
 *    set the two identity properties:
 *        this.gameId = 'mygame';        // stable persistence key
 *        this.medals = [100, 250, 450]; // bronze / silver / gold scores
 * 2. Build your booth with BoothBase (gives you sign, counter, scoreboard,
 *    reset button, prize shelf, result bell) and add game contents to
 *    `this.booth.group`.
 * 3. Implement onRoundStart / onRoundEnd / onUpdate / onResetRound, call
 *    tryStart() on the first throw, addScore(points, worldPos) on every
 *    hit, endRound(reason) if the round can end early, and finishReset()
 *    when your reset sequence has finished.
 * 4. Register it in main.js:  games.push(new MyGame(deps, tent.getPad(n)))
 * Free pads are marked with "COMING SOON" signs (see main.js).
 *
 * WHAT THE BASE CLASS DOES FOR EVERY BOOTH
 * ----------------------------------------
 * - score popups (deps.fx) and a small star burst at every addScore point
 * - combo streaks: scores landing within `comboWindow` seconds of the last
 *   one build a multiplier, shown in the popup and on the scoreboard
 * - mid-round medal call-outs, last-seconds urgency (board + marquee)
 * - the round-end results beat: medal, persisted best, tickets, bell,
 *   confetti + win marquee only when earned, ending on "PRESS RESET".
 *   Booths should NOT write their own end-of-round status text.
 * - events on deps.events (see core/Events.js for payloads)
 *
 * TUNABLE PLAIN PROPERTIES (set after super(); all optional)
 *   gameId          string   persistence key   (fallback: booth name)
 *   medals          [b,s,g]  ascending scores  (fallback: no medals)
 *   comboEnabled    true     false = every score pays ×1
 *   comboWindow     2.5      seconds a streak survives without a score
 *   comboStep       2        scores per multiplier step (2 → x2 on the 3rd)
 *   comboMax        3        multiplier cap
 *   urgentSeconds   10       when the last-seconds urgency starts (0 = off)
 *   popupFallback   Vector3  booth-local point for addScore(…, null) popups
 *   scoreSparks     true     star burst at each scoring point
 *   endReasonText   {}       extra reason -> headline, e.g. { bottles: 'ALL DOWN!' }
 *
 * OVERRIDABLE HOOKS
 *   ticketsFor(score, medal, isNewBest) -> integer  (the payout formula)
 *   onRoundStart() onRoundEnd(reason) onResetRound() onUpdate(dt, t)
 *
 * READ-ONLY STATE
 *   combo, multiplier, medal (live, this round), lastResult (round:end
 *   payload of the last finished round), state, score, best, timeLeft
 */

const REASON_TEXT = {
  time: 'TIME UP!',
  cleared: 'BOARD CLEARED!',
  rings: 'OUT OF RINGS!',
};
const MEDAL_TEXT_COLORS = [null, '#ffae6b', '#e6eef8', '#ffd84a'];
const MEDAL_HEX = [0xffffff, 0xffa060, 0xe6eef8, 0xffd23f];
const BELL_STRIKES = [1, 2, 3, 5];     // none / bronze / silver / gold

// results beat timings (seconds after endRound)
const RESULTS_REVEAL = 1.1;            // headline holds, then the medal
const RESULTS_STEP = 1.35;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export class MiniGame {
  /**
   * @param {object} deps { world, input, audio, grabbables, locomotion,
   *                        fx?, progress?, events? }
   * @param {number} roundSeconds timer length
   */
  constructor(deps, roundSeconds = 45) {
    this.deps = deps;
    this.roundSeconds = roundSeconds;
    this.state = 'ready'; // ready | running | over | resetting
    this.readyStatus = 'THROW TO START';
    this.score = 0;
    this.best = 0;
    this.timeLeft = 0;

    // tunables — booths override after super()
    this.comboEnabled = true;
    this.comboWindow = 2.5;
    this.comboStep = 2;
    this.comboMax = 3;
    this.urgentSeconds = 10;
    this.popupFallback = null;
    this.scoreSparks = true;
    this.endReasonText = null;

    this.combo = 0;
    this.multiplier = 1;
    this.medal = 0;
    this.lastResult = null;

    this._now = 0;
    this._lastScoreAt = -1e9;
    this._urgent = false;
    this._bestLoaded = false;
    this._results = null;     // { steps, i, t0, r } while the beat plays
    this._goalKey = -1;
    this._goalText = null;
    deps.world.onUpdate((dt, t) => this.#tick(dt, t));
  }

  /* ---------------------------------------------------- identity ---- */

  /** persistence key, read lazily so subclasses can set it after super() */
  get #id() {
    if (typeof this.gameId === 'string' && this.gameId) return this.gameId;
    const name = this.booth?.name ?? this.constructor.name ?? 'game';
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  /** [bronze, silver, gold] if the booth set a sane one, else null */
  get #medals() {
    const m = this.medals;
    if (!Array.isArray(m) || m.length < 3) return null;
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(m[i]) || m[i] <= 0 || (i > 0 && m[i] < m[i - 1])) return null;
    }
    return m;
  }

  /** medal index (0 none … 3 gold) a score earns */
  medalFor(score) {
    const m = this.#medals;
    if (!m) return 0;
    let medal = 0;
    for (let i = 0; i < 3; i++) if (score >= m[i]) medal = i + 1;
    return medal;
  }

  /**
   * Tickets for a finished round. Normalised to the booth's own medal
   * scale so every booth pays alike: a first-timer's no-medal-to-bronze
   * round lands at ~5–13, silver ~18, gold 30+. Never 0 for a scoring
   * round; 1 consolation ticket for trying.
   */
  ticketsFor(score, medal, isNewBest) {
    if (score <= 0) return 1;
    const m = this.#medals;
    if (!m) return Math.min(25, 4 + Math.floor(score / 50) + (isNewBest ? 3 : 0));
    const skill = Math.min(20, Math.floor(10 * score / m[2]));
    return 4 + [0, 4, 9, 16][medal] + skill + (isNewBest ? 3 : 0);
  }

  /* ---------------------------------------------------- round flow ---- */

  /** call from the game's throw handler — the first real throw starts the round.
   *  Deliberately silent: a real carnival round just starts, no bell. */
  tryStart() {
    if (this.state !== 'ready') return;
    this.state = 'running';
    this.score = 0;
    this.timeLeft = this.roundSeconds;
    this.medal = 0;
    this.#breakCombo();
    this.#clearShow();
    this.onRoundStart();
    this.#emit('round:start', { roundSeconds: this.roundSeconds });
  }

  /**
   * Wire this to the booth's RESET button. Works from any state (including
   * mid-round): zeroes the score, stops the clock and hands off to the
   * game's onResetRound() to restore its targets and projectiles. The game
   * calls finishReset() once its reset sequence is done.
   */
  requestReset() {
    if (this.state === 'resetting') return;
    this.state = 'resetting';
    this.score = 0;
    this.timeLeft = 0;
    this.medal = 0;
    this.#breakCombo();
    this.#clearShow();
    this.onResetRound();
    this.#emit('round:reset', {});
  }

  /** games call this when their reset sequence has finished */
  finishReset() {
    this.state = 'ready';
    if (this.booth) this.booth.scoreboard.setStatus(this.readyStatus);
  }

  /**
   * Score `points` at world position `at` (a THREE.Vector3; copied, so a
   * scratch vector is fine; null falls back to a point over the booth).
   * Applies the combo multiplier, pops the score up in the world, and
   * returns true if it counted (false when no round is running).
   * Options: { combo: false } pays ×1 and leaves the streak alone (bonuses).
   */
  addScore(points, at, opts) {
    if (this.state !== 'running') return false;
    let mult = 1;
    const useCombo = this.comboEnabled && !(opts && opts.combo === false) && points > 0;
    if (useCombo) {
      this.combo = this._now - this._lastScoreAt <= this.comboWindow ? this.combo + 1 : 1;
      this._lastScoreAt = this._now;
      const step = Math.max(1, this.comboStep | 0);
      const next = Math.min(Math.max(1, this.comboMax | 0), 1 + Math.floor((this.combo - 1) / step));
      if (next > this.multiplier) this.#emit('combo', { combo: this.combo, multiplier: next });
      this.multiplier = next;
      mult = next;
    }
    const gained = points * mult;
    this.score += gained;

    const fx = this.deps.fx;
    const where = at ?? this.#fallbackPoint(_v);
    if (fx) {
      fx.scorePopup(where, gained, mult);
      if (at && this.scoreSparks) {
        fx.sparks(at, { count: gained >= 100 ? 16 : 9, color: mult > 1 ? 0xffb347 : 0xffe27a });
      }
    }
    if (this.booth) {
      this.booth.flashMarquee(gained >= 100 ? 1 : 0.55);
      this.booth.scoreboard.setCombo(this.multiplier);
    }

    // crossing a medal line mid-round gets a call-out over the board
    const medal = this.medalFor(this.score);
    if (medal > this.medal) {
      this.medal = medal;
      if (fx && this.booth) {
        // over the play area, under the board — where the eyes already are
        this.booth.celebrationPoint(_v2).y -= 0.25;
        fx.popup(_v2, MEDAL_NAMES[medal] + '!', { color: MEDAL_HEX[medal], size: 1.25, life: 1.6 });
      }
      if (this.booth) this.booth.flashMarquee(1);
      this.#emit('medal', { medal, medalName: MEDAL_NAMES[medal], score: this.score });
    }

    this.#emit('score', {
      points: gained, base: points, multiplier: mult, combo: this.combo,
      score: this.score, at: at ? at.clone() : null,
    });
    return true;
  }

  endRound(reason = 'time') {
    if (this.state !== 'running') return;
    this.state = 'over';
    this.#breakCombo();
    this.#setUrgent(false);

    const id = this.#id;
    const score = this.score;
    const medal = this.medalFor(score);
    const progress = this.deps.progress;
    let rec;
    if (progress) {
      rec = progress.recordRound(id, score, medal);
    } else {
      // no store wired (tests, older harness): remember in memory only
      const prevBest = this.best;
      rec = { best: Math.max(prevBest, score), prevBest, isNewBest: score > prevBest, plays: 0 };
    }
    this.best = Math.max(this.best, rec.best);
    const tickets = Math.max(0, Math.round(this.ticketsFor(score, medal, rec.isNewBest)) | 0);
    progress?.addTickets(tickets, id);
    const celebrate = medal > 0 || (rec.isNewBest && score > 0);

    this.lastResult = {
      game: this, gameId: id, reason, score, best: this.best, prevBest: rec.prevBest,
      isNewBest: rec.isNewBest, medal, medalName: MEDAL_NAMES[medal], tickets,
      plays: rec.plays, celebrate,
    };
    this.#startResults(this.lastResult);
    this.onRoundEnd(reason);
    this.deps.events?.emit('round:end', this.lastResult);
  }

  /* ------------------------------------------------- results beat ---- */

  #headline(reason) {
    return this.endReasonText?.[reason] ?? REASON_TEXT[reason] ?? 'ROUND OVER!';
  }

  /** Build the scoreboard sequence; #tick plays it one beat at a time. */
  #startResults(r) {
    const steps = [];
    steps.push({ at: 0, text: this.#headline(r.reason), color: '#ffeed4' });
    let at = RESULTS_REVEAL;
    if (r.medal > 0) {
      steps.push({ at, text: `${r.medalName} MEDAL!`, color: MEDAL_TEXT_COLORS[r.medal], medal: r.medal, beat: 'medal' });
    } else {
      const m = this.#medals;
      steps.push({
        at, text: m ? `BRONZE AT ${m[0]}` : `SCORE ${r.score}`, color: '#c9c9de', beat: 'medal',
      });
    }
    at += RESULTS_STEP;
    if (r.isNewBest && r.score > 0) {
      steps.push({ at, text: 'NEW BEST!', color: '#4dffe8', beat: 'best' });
      at += RESULTS_STEP;
    }
    steps.push({
      at, text: `+${r.tickets} TICKET${r.tickets === 1 ? '' : 'S'}`, color: '#ff9ad5', beat: 'tickets',
    });
    at += RESULTS_STEP + 0.3;
    steps.push({ at, text: 'PRESS RESET', color: '#ffeed4', beat: 'done' });
    this._results = { steps, i: 0, t0: this._now, r };
    if (this.booth) this.booth.scoreboard.setFooter(null);
  }

  #playResults() {
    const res = this._results;
    if (!res || !this.booth) return;
    const sb = this.booth.scoreboard;
    while (res.i < res.steps.length && this._now - res.t0 >= res.steps[res.i].at) {
      const step = res.steps[res.i++];
      sb.setResult(step.text, { color: step.color, medal: step.medal ?? 0 });
      this.#beat(step.beat, res.r);
    }
    if (res.i >= res.steps.length) this._results = null;
  }

  /** the physical side of each results beat */
  #beat(beat, r) {
    const booth = this.booth;
    if (beat === 'medal') {
      // the bell always answers the round; a better round, more strikes
      booth.strikeBell(BELL_STRIKES[r.medal], { strength: 0.7 + 0.15 * r.medal });
      if (r.celebrate) {
        booth.setMarqueeMode('win', 6);
        booth.flashMarquee(1);
        const fx = this.deps.fx;
        if (fx) {
          booth.celebrationPoint(_v);
          const big = r.medal >= 3;
          fx.confetti(_v, { count: big ? 140 : r.medal >= 2 ? 100 : 70, spread: big ? 1.4 : 1 });
          if (big) {
            // gold: two more cannons from the booth's front corners
            for (const sx of [-1, 1]) {
              booth.group.localToWorld(_v.set(sx * (booth.width / 2 - 0.15), 2.3, booth.depth / 2));
              fx.confetti(_v, { count: 60, spread: 0.7, speed: 0.8 });
            }
          }
        }
      }
    } else if (beat === 'best') {
      // a new best with no medal still earns its own small moment
      booth.flashMarquee(1);
      if (r.medal === 0) {
        booth.setMarqueeMode('win', 4);
        if (this.deps.fx) this.deps.fx.confetti(booth.celebrationPoint(_v), { count: 50 });
      }
    } else if (beat === 'tickets') {
      this.#emit('round:tickets', null, r);
    } else if (beat === 'done') {
      const medal = r.medal;
      const best = this.best > 0 ? `   BEST ${this.best}` : '';
      booth.scoreboard.setFooter(`${medal ? r.medalName + '  ' : ''}+${r.tickets} TKT${best}`, medal);
    }
  }

  /* --------------------------------------------------------- tick ---- */

  #tick(dt, t) {
    this._now = t;
    if (!this._bestLoaded) {
      // first frame: gameId/medals are set by now — show the stored best
      this._bestLoaded = true;
      this.best = Math.max(this.best, this.deps.progress?.getBest(this.#id) ?? 0);
    }
    if (this.state === 'running') {
      this.timeLeft -= dt;
      if (this.combo > 0 && t - this._lastScoreAt > this.comboWindow) this.#breakCombo();
      if (this.urgentSeconds > 0 && this.timeLeft <= this.urgentSeconds && this.timeLeft > 0) {
        if (!this._urgent) this.#emit('urgent', { timeLeft: this.timeLeft });
        this.#setUrgent(true);
      }
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.endRound('time');
      }
    }
    if (this._results) this.#playResults();
    this.onUpdate(dt, t);
    // shared scoreboard + reset button bookkeeping
    if (this.booth) {
      const sb = this.booth.scoreboard;
      sb.setScore(this.score);
      sb.setBest(this.best);
      sb.setTime(this.state === 'running' ? this.timeLeft : 0);
      if (this.state === 'running' || this.state === 'ready') sb.setFooter(this.#goalLine(), this.medal);
      sb.update(t);
      this.booth.resetButton.enabled = this.state !== 'resetting';
    }
  }

  /** footer while playing: best + the next medal to chase (string cached
   *  on its inputs — this runs every frame) */
  #goalLine() {
    const key = this.best * 8 + (this.state === 'running' ? this.medal * 2 + 1 : 0);
    if (key === this._goalKey) return this._goalText;
    this._goalKey = key;
    return (this._goalText = this.#composeGoal());
  }

  #composeGoal() {
    const m = this.#medals;
    const best = this.best > 0 ? `BEST ${this.best}` : '';
    if (!m) return best || null;
    const have = this.state === 'running' ? this.medal : 0;
    const goal = have >= 3 ? 'GOLD!' : `${MEDAL_NAMES[have + 1]} AT ${m[have]}`;
    return best ? `${best}   ${goal}` : goal;
  }

  /* ------------------------------------------------------ helpers ---- */

  /** end the current streak now — for booths where a miss should cost the
   *  multiplier (the shooting gallery's marksman streak) */
  breakCombo() { this.#breakCombo(); }

  #breakCombo() {
    this.combo = 0;
    this.multiplier = 1;
    this._lastScoreAt = -1e9;
    if (this.booth) this.booth.scoreboard.setCombo(0);
  }

  /**
   * Bonus seconds on the clock mid-round. If that lifts the clock back out
   * of the last-seconds window the urgency stands down, and is raised
   * again when the clock gets there a second time.
   */
  addTime(seconds) {
    if (this.state !== 'running') return;
    this.timeLeft += seconds;
    if (this.timeLeft > this.urgentSeconds) this.#setUrgent(false);
  }

  #setUrgent(on) {
    if (on === this._urgent) return;
    this._urgent = on;
    if (!this.booth) return;
    this.booth.scoreboard.setUrgent(on);
    // only hand the marquee back if urgency still owns it
    if (on) this.booth.setMarqueeMode('urgent');
    else if (this.booth.marqueeMode === 'urgent') this.booth.setMarqueeMode('idle');
  }

  /** drop any results beat / celebration (new round or RESET) */
  #clearShow() {
    this._results = null;
    this.#setUrgent(false);
    if (!this.booth) return;
    this.booth.scoreboard.setResult(null);
    this.booth.scoreboard.setFooter(null);
    this.booth.bell.stop();
    if (this.booth.marqueeMode !== 'idle') this.booth.setMarqueeMode('idle');
  }

  #fallbackPoint(out) {
    if (!this.booth) return out.set(0, 1.6, 0);
    if (this.popupFallback) return this.booth.group.localToWorld(out.copy(this.popupFallback));
    return this.booth.group.localToWorld(out.set(0, 1.7, 0));
  }

  #emit(type, extra, payload) {
    const ev = this.deps.events;
    if (!ev) return;
    ev.emit(type, payload ?? { game: this, gameId: this.#id, ...extra });
  }

  /* ---- override points ---- */
  onRoundStart() {}
  onRoundEnd(_reason) {}
  onResetRound() {}
  onUpdate(_dt, _t) {}
}
