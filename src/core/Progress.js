/**
 * Progress — the player's persistent carnival record (deps.progress).
 *
 * Holds, per game: best score, best medal and play count; plus the ticket
 * balance, lifetime tickets earned, and the prize ids the player owns.
 * Lives under its own localStorage key, separate from the player settings
 * (`carnival.settings.v1`), so wiping one never touches the other.
 *
 * Storage may be missing (private mode, sandboxed iframe), full, or hold
 * garbage from an older build. Every read is sanitised field by field and
 * every write is best-effort: the game always runs, at worst forgetting
 * progress on reload.
 *
 * API
 * ---
 *   progress.getGame(id)            -> { best, medal, plays }  (a copy)
 *   progress.getBest(id)            -> number
 *   progress.recordRound(id, score, medal)
 *                                   -> { best, prevBest, isNewBest, medal, plays }
 *   progress.tickets                -> current balance (read-only)
 *   progress.lifetimeTickets        -> total ever earned (read-only)
 *   progress.addTickets(n, source?) -> new balance
 *   progress.spendTickets(n)        -> true if the balance covered it (and
 *                                      was debited), false otherwise
 *   progress.ownPrize(id)           -> true if newly added
 *   progress.hasPrize(id)           -> boolean
 *   progress.prizes                 -> array copy of owned prize ids
 *   progress.onChange(fn)           -> unsubscribe(); fn(kind, detail)
 *        kinds: 'round' {id, ...recordRound result}, 'tickets' {delta,
 *        balance, source}, 'prize' {id}, 'reset' {}
 *   progress.reset()                -> wipe everything (dev / settings)
 *
 * Medals are stored as an index: 0 none, 1 bronze, 2 silver, 3 gold
 * (MEDAL_NAMES below).
 */

const KEY = 'carnival.progress.v1';
export const MEDAL_NAMES = ['NONE', 'BRONZE', 'SILVER', 'GOLD'];

/** non-negative finite integer, or the fallback */
function count(v, fallback = 0) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function blank() {
  return { v: 1, games: {}, tickets: 0, lifetimeTickets: 0, prizes: [] };
}

/** rebuild a trusted record from whatever was in storage */
function sanitise(raw) {
  const out = blank();
  if (!raw || typeof raw !== 'object') return out;
  if (raw.games && typeof raw.games === 'object') {
    for (const [id, g] of Object.entries(raw.games)) {
      if (!g || typeof g !== 'object') continue;
      out.games[id] = {
        best: count(g.best),
        medal: Math.min(3, count(g.medal)),
        plays: count(g.plays),
      };
    }
  }
  out.tickets = count(raw.tickets);
  out.lifetimeTickets = Math.max(count(raw.lifetimeTickets), out.tickets);
  if (Array.isArray(raw.prizes)) {
    out.prizes = [...new Set(raw.prizes.filter(p => typeof p === 'string' && p))];
  }
  return out;
}

function storage() {
  try {
    const s = globalThis.localStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch {
    return null; // some sandboxes throw on mere access
  }
}

export class Progress {
  /** @param {string} key localStorage key (override for tests) */
  constructor(key = KEY) {
    this.key = key;
    this._store = storage();
    this._listeners = new Set();
    this.data = this.#load();
  }

  /* ------------------------------------------------------- per game ---- */

  getGame(id) {
    const g = this.data.games[id];
    return g ? { ...g } : { best: 0, medal: 0, plays: 0 };
  }

  getBest(id) { return this.data.games[id]?.best ?? 0; }

  /**
   * Log a finished round. Updates best score, best medal and play count,
   * persists, and tells listeners. Called once per round by MiniGame.
   */
  recordRound(id, score, medal = 0) {
    score = count(score);
    medal = Math.min(3, count(medal));
    const g = this.data.games[id] ?? (this.data.games[id] = { best: 0, medal: 0, plays: 0 });
    const prevBest = g.best;
    // a new best has to beat something: a 0 on a first play is not a record
    const isNewBest = score > prevBest;
    if (isNewBest) g.best = score;
    if (medal > g.medal) g.medal = medal;
    g.plays++;
    this.#save();
    const result = { best: g.best, prevBest, isNewBest, medal, bestMedal: g.medal, plays: g.plays };
    this.#emit('round', { id, ...result });
    return result;
  }

  /* -------------------------------------------------------- tickets ---- */

  get tickets() { return this.data.tickets; }
  get lifetimeTickets() { return this.data.lifetimeTickets; }

  addTickets(n, source = '') {
    n = count(n);
    if (n === 0) return this.data.tickets;
    this.data.tickets += n;
    this.data.lifetimeTickets += n;
    this.#save();
    this.#emit('tickets', { delta: n, balance: this.data.tickets, source });
    return this.data.tickets;
  }

  /** debit the balance if it covers `n`; returns whether it did */
  spendTickets(n) {
    n = count(n, -1);
    if (n < 0 || n > this.data.tickets) return false;
    if (n === 0) return true;
    this.data.tickets -= n;
    this.#save();
    this.#emit('tickets', { delta: -n, balance: this.data.tickets, source: 'spend' });
    return true;
  }

  /* --------------------------------------------------------- prizes ---- */

  get prizes() { return [...this.data.prizes]; }

  hasPrize(id) { return this.data.prizes.includes(id); }

  ownPrize(id) {
    if (typeof id !== 'string' || !id || this.hasPrize(id)) return false;
    this.data.prizes.push(id);
    this.#save();
    this.#emit('prize', { id });
    return true;
  }

  /* ----------------------------------------------------------- misc ---- */

  /** @returns {() => void} unsubscribe */
  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  reset() {
    this.data = blank();
    this.#save();
    this.#emit('reset', {});
  }

  #emit(kind, detail) {
    for (const fn of this._listeners) {
      // one broken listener must never stop a round from finishing
      try { fn(kind, detail); } catch (err) { console.error('progress listener', err); }
    }
  }

  #load() {
    if (!this._store) return blank();
    try {
      return sanitise(JSON.parse(this._store.getItem(this.key) ?? 'null'));
    } catch {
      return blank(); // corrupt JSON: start fresh rather than crash
    }
  }

  #save() {
    if (!this._store) return;
    try { this._store.setItem(this.key, JSON.stringify(this.data)); } catch { /* full / denied */ }
  }
}
