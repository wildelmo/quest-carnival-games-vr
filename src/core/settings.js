/**
 * settings — tiny persistent store for player-facing options. Values
 * survive sessions via localStorage; systems either read `settings.data.X`
 * live each frame (vignette, turning, walk speed, height) or subscribe
 * with onChange (music, the settings board's painted readouts).
 *
 * Every option the in-tent SETTINGS board can change is described once in
 * OPTIONS below: its allowed values and how each value reads on the board.
 * `cycle(key)` steps to the next allowed value, which is all a board
 * button needs to do. Stored values that are no longer allowed (an older
 * build, a hand-edited localStorage) fall back to the default on load, so
 * a stale profile can never put Locomotion into a mode it doesn't support.
 */

const KEY = 'carnival.settings.v1';

/**
 * key -> { values, def, label(value) }. Order of `values` is the order a
 * board button cycles through them.
 */
export const OPTIONS = {
  // bandstand ragtime on/off (also the B/Y face button and M key)
  music:      { values: [true, false], def: true, label: (v) => (v ? 'ON' : 'OFF') },
  // comfort iris that closes in while you smooth-walk or smooth-turn
  vignette:   { values: [true, false], def: true, label: (v) => (v ? 'ON' : 'OFF') },
  // turning on the turn stick: instant snaps or a continuous rotation
  turnMode:   { values: ['snap', 'smooth'], def: 'snap', label: (v) => (v === 'snap' ? 'SNAP' : 'SMOOTH') },
  // snap-turn step, degrees
  snapDeg:    { values: [15, 30, 45, 90], def: 30, label: (v) => `${v}°` },
  // smooth-turn rate, degrees per second at full stick
  smoothTurnDeg: { values: [60, 90, 135], def: 90, label: (v) => ({ 60: 'SLOW', 90: 'MEDIUM', 135: 'FAST' })[v] },
  // smooth-walk speed at full stick, m/s
  moveSpeed:  { values: [1.4, 2.2, 3.0], def: 2.2, label: (v) => ({ 1.4: 'SLOW', 2.2: 'NORMAL', 3: 'FAST' })[v] },
  // which controller's stick walks; the other one turns and teleports
  walkHand:   { values: ['left', 'right'], def: 'left', label: (v) => (v === 'left' ? 'LEFT' : 'RIGHT') },
  // seated play: lift the whole player rig so a seated head sits at
  // standing height and the counters come back within reach (XR only)
  heightOffset: { values: [0, 0.2, 0.4], def: 0, label: (v) => (v === 0 ? 'STANDING' : `+${Math.round(v * 100)} CM`) },
  // first-time hints: each flips to true once the player has done the
  // thing, and the hint for it never shows again
  learnedMove:  { values: [false, true], def: false, label: (v) => String(v) },
  learnedGrab:  { values: [false, true], def: false, label: (v) => String(v) },
  learnedThrow: { values: [false, true], def: false, label: (v) => String(v) },
};

/** the three first-time hint flags, in the order a newcomer meets them */
export const HINT_KEYS = ['learnedMove', 'learnedGrab', 'learnedThrow'];

function defaults() {
  const d = {};
  for (const [k, o] of Object.entries(OPTIONS)) d[k] = o.def;
  return d;
}

function load() {
  const data = defaults();
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    for (const [k, v] of Object.entries(stored)) {
      // keep only values the current build understands
      if (OPTIONS[k] && OPTIONS[k].values.includes(v)) data[k] = v;
    }
  } catch { /* corrupt or blocked storage: defaults */ }
  return data;
}

export const settings = {
  data: load(),
  _listeners: [],
  set(key, value) {
    if (this.data[key] === value) return;
    this.data[key] = value;
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch {}
    for (const fn of this._listeners) fn(key, value);
  },
  /** step `key` to its next allowed value (wrapping); returns the new value */
  cycle(key) {
    const { values } = OPTIONS[key];
    const i = values.indexOf(this.data[key]);
    const next = values[(i + 1) % values.length];
    this.set(key, next);
    return next;
  },
  /** how the current value of `key` reads on a sign */
  label(key) { return OPTIONS[key].label(this.data[key]); },
  onChange(fn) { this._listeners.push(fn); },
};
