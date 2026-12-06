import * as THREE from 'three';
import { World } from './core/World.js';
import { Input } from './core/Input.js';
import { Grabbables } from './core/Grabbables.js';
import { DartGripTuner } from './core/DartGripTuner.js';
import { GunGripTuner } from './core/GunGripTuner.js';
import { Locomotion } from './core/Locomotion.js';
import { AudioManager } from './core/AudioManager.js';
import { BlobShadows } from './core/Shadows.js';
import { Hands } from './core/Hands.js';
import { Comfort } from './core/Comfort.js';
import { MusicControl } from './core/MusicControl.js';
import { settings } from './core/settings.js';
import { Progress } from './core/Progress.js';
import { Events } from './core/Events.js';
import { Effects } from './core/Effects.js';
import { initEnvironment } from './core/environment.js';
import { loadFonts } from './core/textures.js';
import { Tent, TENT_RADIUS, PAD_RADIUS } from './env/Tent.js';
import { Midway } from './env/Midway.js';
import { ExitBell } from './components/ExitBell.js';
import { PrizeCounter } from './env/PrizeCounter.js';
import { BallTossGame } from './games/BallTossGame.js';
import { BalloonDartGame } from './games/BalloonDartGame.js';
import { RingTossGame } from './games/RingTossGame.js';
import { ShootingGalleryGame } from './games/ShootingGalleryGame.js';
import { Splash } from './core/Splash.js';
import { Session } from './core/Session.js';
import { FirstTimeHints } from './core/FirstTimeHints.js';
import { SettingsBoard } from './components/SettingsBoard.js';
import { HowToPlacards } from './components/HowToPlacards.js';
import { MilkBottlesGame } from './games/MilkBottlesGame.js';

/**
 * Carnival Arcade VR — entry point.
 *
 * Boot order matters a little:
 *  1. The display fonts load FIRST — every sign/scoreboard is painted to
 *     canvas once at build time, so the type must be ready before the scene
 *  2. World (renderer/scene/loop) and Input register their update hooks
 *  3. The env map bakes, then environment + games build the scene/physics
 *  4. Audio preloads, then the overlay buttons enter VR / desktop mode
 *
 * ADDING A BOOTH: see src/games/registry.js — build a MiniGame subclass and
 * hand it a free pad below.
 */

// the front gate shows real progress through every boot stage below
const splash = new Splash();
splash.progress(0.03, 'unrolling the canvas…');

// carnival lettering for the canvas-painted signage (falls back to serif
// offline — loadFonts resolves either way)
await loadFonts();
await splash.step(0.15, 'painting the signs…');

const world = new World(document.getElementById('app'));
const input = new Input(world);
const audio = new AudioManager(world.camera, world.scene);
const grabbables = new Grabbables(world, input, audio);
// in-headset grip tuning (hold the object + squeeze the empty hand's grip);
// registered BEFORE Locomotion so their stick claims land the same frame
const gripTuner = new DartGripTuner(world, input, grabbables);
const gunTuner = new GunGripTuner(world, input, grabbables);
const locomotion = new Locomotion(world, input);
const shadows = new BlobShadows(world);
// big white carnival gloves for your hands + the comfort vignette
const hands = new Hands(world, input, grabbables);
const comfort = new Comfort(world, input, locomotion);
audio.setMusicEnabled(settings.data.music);
// music on/off toggle (Quest: B/Y face button, desktop: M) — the last
// survivor of the removed operator panel, so players can turn music back on
const musicControl = new MusicControl(world, input, audio);

// bake the carnival-toned env map (one-off, ~ms) so every shiny material
// built after this picks up real reflections
initEnvironment(world.renderer);

world.physics.boundsRadius = TENT_RADIUS - 0.2;

await splash.step(0.25, 'raising the big top…');
const tent = new Tent(world, locomotion);
// the night midway outside — visible through the doorway and wall windows
const midway = new Midway(world, audio);

// game-feel + progression core: persistent record (best scores, tickets,
// prizes), a tiny event bus the booths report rounds on, and pooled
// world-space effects (score popups, confetti, sparks)
const progress = new Progress();
const events = new Events();
const fx = new Effects(world);

/** everything a booth needs, in one bag */
const deps = { world, input, audio, grabbables, locomotion, shadows, fx, progress, events };

// ---- live games (pads 0..5 ring the tent) -------------------------------
// The shooting gallery is a DOUBLE-WIDE booth: it takes both of the old
// whack-a-mole and skee-ball slots (5 & 6 of 7), centred on their boundary.
const GALLERY_ANGLE = (5.5 / 7) * Math.PI * 2;
const galleryPad = {
  position: new THREE.Vector3(
    Math.sin(GALLERY_ANGLE) * PAD_RADIUS, 0, -Math.cos(GALLERY_ANGLE) * PAD_RADIUS),
  angle: -GALLERY_ANGLE,
};
const games = [
  new BallTossGame(deps, tent.getPad(0)),
  new BalloonDartGame(deps, tent.getPad(1)),
  new RingTossGame(deps, tent.getPad(2)),
  new ShootingGalleryGame(deps, galleryPad),
];

// ---- the fifth booth, on the pad left of the entrance ----
games.push(new MilkBottlesGame(deps, tent.getPad(3)));

// ---- prize counter: spend tickets, collect prizes (beside the entrance) --
const prizeCounter = new PrizeCounter(deps);

await splash.step(0.55, 'tuning the calliope…');

// ---- spawn: face the ball toss booth, offset so the pole isn't in view ----
world.rig.position.set(1.1, 0, 2.4);

// ---- onboarding: how-to placards, first-time hints, settings board ------
// placards are mounted from OUTSIDE the booths, one per game that has an
// entry in HowToPlacards' table (a new booth just adds a table entry)
const placards = new HowToPlacards(world);
for (const game of games) placards.mount(game);
const hints = new FirstTimeHints(deps);
// the settings board clamps to the centre pole, turned toward the spawn
// and away from the exit bell (see SettingsBoard for reach/size numbers);
// on desktop its buttons give way to E presses aimed at the bell's cord
const settingsBoard = new SettingsBoard(deps, {
  hints, yieldTo: () => exitBell._cordWorld,
});
settingsBoard.group.rotation.y = 0.9;
world.scene.add(settingsBoard.group);

// ---- overlay / session management ----------------------------------------
const overlay = document.getElementById('overlay');
const btnVR = document.getElementById('btn-vr');
const btnDesktop = document.getElementById('btn-desktop');
// fade up/down, headset-off + hidden-tab audio pause, no dt spike on return
// (must exist before world.start() installs the animation loop)
const session = new Session(world, audio);

/** the player is in: hide the gate, start the sound, fade the world up */
function walkIn(xrSession = null) {
  audio.start(world.scene, tent.musicAnchor);
  splash.hide();
  session.enter(xrSession);
  hints.begin();
}

/** back at the gate (bell, headset exit, or the browser ending the session) */
function backAtGate() {
  hints.end();
  session.ended();
  splash.showReturning(games.map((g) => ({ name: g.booth?.name ?? '', best: g.best })));
}

/**
 * Fully leave the experience: fade to black and silence, then end the VR
 * session (or release the desktop pointer lock) and bring the gate back.
 * The doors there resume from here.
 */
async function exitExperience() {
  await session.leave();
  const xrSession = world.renderer.xr.getSession();
  if (xrSession) {
    xrSession.end().catch(() => {});        // 'end' handler shows the gate
  } else {
    if (document.pointerLockElement) document.exitPointerLock();
    backAtGate();
  }
}

// ---- exit bell at the centre pole ----------------------------------------
const exitBell = new ExitBell(deps, { onExit: exitExperience });
exitBell.group.position.set(-0.55, 0, 0.7);
exitBell.group.rotation.y = -0.5;           // angle the sign toward the spawn
world.scene.add(exitBell.group);

async function boot() {
  splash.trackLoads(0.6, 0.97, 'filling the prize shelves…');
  await audio.load();

  // WebXR support check
  let vr = false;
  try {
    vr = !!navigator.xr && await navigator.xr.isSessionSupported('immersive-vr');
  } catch { vr = false; }
  splash.ready({ vr });

  btnVR.addEventListener('click', async () => {
    try {
      const xrSession = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      xrSession.addEventListener('end', backAtGate);
      await world.renderer.xr.setSession(xrSession);
      walkIn(xrSession);
    } catch (err) {
      console.error('Failed to start XR session', err);
      splash.error('could not start VR: ' + err.message);
    }
  });

  btnDesktop.addEventListener('click', () => {
    walkIn();
    input.requestPointerLock();
  });

  // clicking the canvas re-locks the pointer on desktop
  world.renderer.domElement.addEventListener('click', () => {
    if (!input.isXR && !input.pointerLocked && overlay.classList.contains('hidden')) {
      input.requestPointerLock();
    }
  });
}

boot();
world.start();

// dev convenience: expose for console poking
window.__carnival = {
  world, games, tent, midway, input, deps, exitBell, exitExperience,
  hands, comfort, musicControl, settings, gripTuner, gunTuner,
  fx, progress, events, prizeCounter,
  splash, session, hints, settingsBoard, placards, locomotion, audio,
};
