/**
 * Events — a tiny synchronous emitter shared by every system (deps.events).
 *
 *   const off = events.on('round:end', (e) => { ... });   // off() to stop
 *   events.once('round:start', fn);
 *   events.emit('my:event', payload);
 *
 * Listeners run in subscription order, synchronously, inside emit(). Each
 * runs in its own try/catch: a ticket dispenser that throws must never stop
 * a booth's round from ending.
 *
 * Events MiniGame emits (every payload carries `game` — the MiniGame — and
 * `gameId`):
 *   'round:start'   { game, gameId, roundSeconds }
 *   'score'         { game, gameId, points, base, multiplier, combo, score, at }
 *                   points = base × multiplier actually added; at = world
 *                   Vector3 (a copy, safe to keep) or null
 *   'combo'         { game, gameId, combo, multiplier }  multiplier went up
 *   'medal'         { game, gameId, medal, medalName, score } crossed mid-round
 *   'urgent'        { game, gameId, timeLeft }   last-seconds warning began
 *   'round:end'     { game, gameId, reason, score, best, prevBest, isNewBest,
 *                     medal, medalName, tickets, plays, celebrate }
 *                   emitted the moment the round ends (tickets are already
 *                   credited to deps.progress)
 *   'round:tickets' same payload as round:end, emitted when the results
 *                   sequence reaches its "+N TICKETS" beat — hang the
 *                   physical ticket spew off this one
 *   'round:reset'   { game, gameId }             RESET pressed
 */
export class Events {
  constructor() {
    this._map = new Map();
  }

  /** @returns {() => void} unsubscribe */
  on(type, fn) {
    let set = this._map.get(type);
    if (!set) this._map.set(type, (set = new Set()));
    set.add(fn);
    return () => this.off(type, fn);
  }

  once(type, fn) {
    const off = this.on(type, (p) => { off(); fn(p); });
    return off;
  }

  off(type, fn) {
    this._map.get(type)?.delete(fn);
  }

  emit(type, payload) {
    const set = this._map.get(type);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error(`events '${type}' listener`, err); }
    }
  }
}
