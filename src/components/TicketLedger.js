/**
 * TicketLedger — the ticket balance the WORLD shows (dispenser readouts,
 * the Prize Counter board), as opposed to the balance progress stores.
 *
 * MiniGame credits a round's tickets to deps.progress the instant the
 * round ends, but the booth's dispenser only spits the strip out a few
 * seconds later, on the scoreboard's "+N TICKETS" beat. If every readout
 * jumped at round end, the strip would arrive after the number had
 * already moved and feel like decoration. So each dispenser declares the
 * tickets it still OWES the player (credited but not yet fed out), and the
 * world shows `progress.tickets - owed`: readouts tick up one ticket at a
 * time as the strip feeds, then settle on the true balance. Spending
 * always uses the true balance.
 *
 *   const ledger = TicketLedger.for(deps)   // one per progress store
 *   ledger.balance                          // what readouts display
 *   ledger.setOwed(key, n)                  // a dispenser's unfed tickets
 *   ledger.onChange(fn)                     // -> unsubscribe
 */

const ledgers = new WeakMap();

export class TicketLedger {
  /** the shared ledger for this deps bag's progress store (created lazily) */
  static for(deps) {
    const progress = deps.progress;
    if (!progress) return null;
    let l = ledgers.get(progress);
    if (!l) ledgers.set(progress, (l = new TicketLedger(progress)));
    return l;
  }

  constructor(progress) {
    this.progress = progress;
    this._owed = new Map();
    this._listeners = new Set();
    progress.onChange((kind) => {
      if (kind === 'reset') this._owed.clear();
      if (kind === 'tickets' || kind === 'reset') this.#emit();
    });
  }

  get owed() {
    let n = 0;
    for (const v of this._owed.values()) n += v;
    return n;
  }

  get balance() { return Math.max(0, this.progress.tickets - this.owed); }

  setOwed(key, n) {
    n = Math.max(0, n | 0);
    if ((this._owed.get(key) ?? 0) === n) return;
    if (n) this._owed.set(key, n); else this._owed.delete(key);
    this.#emit();
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  #emit() {
    const b = this.balance;
    for (const fn of this._listeners) {
      try { fn(b); } catch (err) { console.error('ticket ledger listener', err); }
    }
  }
}
