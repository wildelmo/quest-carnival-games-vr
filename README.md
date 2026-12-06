# 🎪 Carnival Arcade VR

A Meta Quest / WebXR carnival arcade inside a cozy funhouse big-top:
striped canvas, string lights, bunting, ragtime piano from a horn speaker
on the centre pole — and a ring of physical game booths you walk or
teleport between.

The tent sits in the middle of a living night **midway**: laced canvas
windows between the booths (and the entrance doorway) look out on a lit
Ferris wheel slowly turning, glowing food stalls all the way around, a
carousel, a high striker, strolling silhouette crowds, sweeping
searchlights and fireworks bursting over the treeline — with their booms
arriving a beat late, the way distant fireworks do.

Your hands are big white **carnival gloves**: fingers curl with the
trigger, and the cuff band (blue left, orange right) glows when your
hand is near something you can grab.

Every round ends in a **medal** (bronze, silver, gold) and a strip of
**tickets** chattering out of the machine on the booth's counter. Tear it
off, carry your winnings to the **Prize Counter** by the entrance and
trade them for toys you can pick up, throw around and keep — best scores,
tickets and prizes are all still there next time you step in.

![The tent](docs/tent.png)

**Playable now:**

- **🎯 Down the Clown (ball toss)** — a chute dispenses six dense
  fabric-skinned balls into your tray: they throw and land like small
  sandbags, not hollow plastic. Knock down the wall of plush carnival
  clowns (5 wide, 4 shelves) before the timer runs out. A solid hit lands
  with a deep THUNK — synthesized wooden-core thump and cloth whump under
  a pitched-down recorded punch — and the ball punches *through* the doll
  as it slams backwards, momentum spent instead of bounced back; glancing
  hits wobble the doll and drop the ball dead. Balls get swept into the
  wall-to-wall grate at the base of the wall and ride the return pipe
  back to your tray, and a watchdog sweeps up any ball that settles
  somewhere unreachable, so all six always come back. Rows score 10–40
  (enamel plates on each shelf show the going price). Sweep a WHOLE shelf
  and it pays triple, adds three seconds and winches back up a level
  higher — worth more, and now sliding side to side — so the wall never
  runs out and the cheap easy shelf is a real choice against the pricey
  moving one. Every few seconds one clown turns GOLD, crown and all,
  ducking through trapdoors and hopping between slots: +100 if you can
  catch him.
- **🎈 Balloon Darts** — a 6ft × 5ft cork board packed with 35 jiggling
  balloons. Throw darts, pop balloons (shards, real pop sound), darts
  stick in the cork. Plain balloons are 10; candy-striped ones go off
  like firecrackers and chain-pop their neighbours in a ripple; gold ones
  are 25 and drop a little spinning star — hit the star before it's gone
  for +100. Clear the board and a compressor hisses a fresh WAVE onto it,
  column by column, with more specials, bobbing balloons and a higher
  multiplier. Hit the big red RESET button and watch the nozzles
  re-inflate the board one balloon at a time — no instant respawns.
- **⭕ Ring Toss** — a full square field of 324 glass soda bottles packed
  neck-to-neck in wooden crates, ten gold bottles hiding in the field.
  Grab rings from the bucket (20 a round) and lob them. Rings are tiny
  rigid bodies: they inherit your wrist flick as spin, tumble when they
  clip a crown, ping crown-to-crown, and pinball down between the necks
  with a quickening clatter before wedging between the shoulders — every
  contact voiced as hard plastic on glass, and each of the 324 bottles
  tinks at its own pitch. A flat ring over a crown is a RINGER: it
  rattles down the neck, chinks onto the shoulder and wobbles itself
  flat like a dropped coin. Misses skid and ring-down on the counter,
  bridge flat across the crowns, or bounce clean off the front row back
  at you — just like the real (honest-but-brutal) game. The booth calls
  every throw where it lands — MISS, BOUNCED OUT, SO CLOSE! with the
  distance, LEANER (2), BRIDGE (10) — so a round is never a silent zero,
  while a ringer (50) stays as rare as it should be and sets the bulbs
  chasing and the bell ringing; a GOLD ringer (250) sends the whole stall
  off, its neighbouring bottles ringing in turn. The field itself is
  tinted glass with rim light, pulsing gold bottles and twinkling crowns
  — still one draw call — in front of a painted RING-A-BOTTLE backdrop.
  RESET sweeps every ring back into the bucket.

- **🔫 Shooting Gallery** — a deep double-wide cabinet (it took over the
  old whack-a-mole and skee-ball pads): a painted countryside backdrop,
  three stepped conveyor rows of tin animal silhouettes — ducks waddling
  one way, rabbits hopping the other, quick little bluebirds along the
  top — sliding behind scalloped water-wave rails and turning around out
  of sight behind the prize cabinets. Two spinning star targets flank a
  fez-wearing cymbal MONKEY who claps you a celebration every time your
  score crosses a threshold (and chatters indignantly if you shoot him).
  Two tethered toy six-shooters rest on the counter: grip to draw one
  (the glove closes into a real pistol grip, its trigger finger riding
  your analog trigger), trigger to fire — no reloading, the cylinder just
  clicks round a fresh chamber forever. Hits ring each target's own tin
  TING and slap the plate down — and they're tested against the painted
  silhouette itself, so you have to actually hit the duck, not the air
  beside it. Misses leave fading dents in the paintwork. Downed animals
  pop back up as the conveyor carries them behind the cabinets, so the
  wall never runs empty — and every 10–20 passes one comes back as the
  WILD CLOWN, worth +150 and a confetti-spinning, slide-whistle-honking
  celebration — but only if you plink his little red nose. The rest of
  him just wobbles and mocks you. And the cabinet is
  crowded with sideshow shots, like the real travelling galleries: a
  carnival PRIZE WHEEL that spins against a clacking flapper and pays
  whatever wedge it lands on (the gold 200 wedge earns a monkey ovation),
  four small gold-rimmed precision pips worth a fat payout (two hide
  behind the duck row), a brass bell over the big top that rings and
  swings, spiral lollipops that whirl when clipped — and the painted sun
  hides a once-a-round bonus for anyone who thinks to shoot it. Each shot
  kicks back with a star of muzzle flash, a tracer to where it went and a
  second tap in your hand when the tin answers. Clean hits in a row build
  a MARKSMAN streak (×2, then ×3) that a single miss ends — spraying
  still scores, it just never multiplies — and the last ten seconds are a
  FINAL RUSH: the crank ratchets up, the conveyors speed and the clown
  comes out.

- **🥛 Milk Bottles** — three stands, each with a 3-2-1 pyramid of heavy
  painted milk bottles, and a tray of baseballs. Knock them CLEAN OFF:
  a bottle that tips over but stays on the stand scores nothing, just
  like the real thing. The bottles are a small booth-local rigid-body
  simulation — rock-steady until something hits or undermines them, then
  they topple, clank into each other (each at its own pitch) and roll.
  A centred throw at the base clears most of a stack; a weak or glancing
  one only shifts a bottle. 10 a bottle, +30 for clearing a stand, +100
  for all three. Balls roll to a grate and come back down the pipe, and
  RESET sends an overhead hoist along its beam to clamp each bottle by
  the neck and restack the pyramids one at a time.

### Rounds, medals and tickets

The first throw (or shot) starts the clock. From then on the booth itself
keeps you posted: a score pops up at the spot you hit, quick consecutive
hits build a combo multiplier, crossing a medal line calls it out over
the play area, and in the last ten seconds the timer and the marquee
bulbs start to hurry you. When the round ends the scoreboard runs through
the result — medal, NEW BEST, tickets won — a brass bell on the booth's
corner post is struck (once for taking part, five times for gold), and
confetti flies if you earned it.

Then the ticket machine on the counter whirrs and feeds out your strip.
Grab it and pull to tear it off; let go to pocket it. Ignore it, walk
away or hit RESET and it reels itself back in — tickets are never lost.
Every machine's little display, and the big board on the Prize Counter,
show your balance.

### The Prize Counter

Beside the entrance: a wall of nine prizes with price tags, from a rubber
duck (12 tickets — one decent round) up to a gold trophy (500). Poke the
button under the one you want. Too few tickets and the tag tells you how
many more you need; enough and it is SOLD, with a bell and confetti, and
the prize hops into the tray. Prizes are real objects — carry them,
throw them, and *use* them (squeeze the trigger while holding one, or
press `E` on desktop): the duck squeaks, the maraca rattles, the snow
globe snows and plays its music box, the wand throws sparks, the slide
whistle follows your hand up and down. Everything you have won waits on
the bench next to the counter each time you come back, and a prize thrown
somewhere it can't be reached flies home to its spot.

### Finding your feet

Each booth has a painted **HOW TO PLAY** card on its counter. A first-time
player who hesitates gets a gentle nudge — where to walk, what to grab,
how to throw — which disappears for good once they've done it. The
**SETTINGS** board on the centre pole has eight poke buttons: music,
beginner tips, comfort vignette, which stick walks, snap or smooth
turning, turn angle or speed, seated-play height and walk speed. All of
it is remembered.

A brass **EXIT bell** on a striped post by the tent's centre pole ends the
experience — pull its cord (or press `E` on desktop) to ring out, drop back
to the splash screen and pause the audio.

The bandstand **music** can be toggled on or off at any time — press the
`B`/`Y` face button on either Quest controller, or `M` on desktop. The choice
is remembered between sessions.

![Ball toss booth](docs/balltoss.png)
![Balloon dart booth](docs/darts.png)

## Running it

```bash
npm install
npm run dev        # vite dev server on http://localhost:5173
```

**On Quest:** WebXR needs a secure context. Easiest paths:

- `npx vite --host` and open your machine's LAN IP in the Quest browser
  (fine for `localhost`-style dev if you use adb reverse:
  `adb reverse tcp:5173 tcp:5173`, then browse to `http://localhost:5173`), or
- serve `npm run build` output (`dist/`) from any HTTPS host.

Click **START VR** on the splash screen. No headset? *play on desktop
instead* gives you a mouse/keyboard version of the same tent.

## Controls

| | Quest controllers | Desktop |
|---|---|---|
| Move | left stick (smooth walk) | WASD (+Shift to hurry) |
| Turn | right stick left/right = 30° snap | mouse look (click to lock pointer) |
| Teleport | push right stick forward, aim arc, release | — |
| Grab ball/dart/ring/gun | grip or trigger near the object | click (nearest object ahead) |
| Throw | swing arm + release grip | click again (throws along view) |
| Fire six-shooter (endless ammo) | trigger while holding it (grip release puts it down) | click again (fires along view) |
| Take your tickets | grab the strip and pull it off, let go to pocket | click the strip |
| Use a prize | trigger while holding it | `E` while holding it |
| Buttons / exit bell / settings / buy a prize | physically poke / touch | look at it up close, press `E` |

## Project layout

```
src/
  core/        engine-ish pieces, no game logic
    World.js         renderer, XR session, fixed-step loop, player rig
    Physics.js       tiny custom physics: spheres vs boxes/zones (Quest-cheap)
    Input.js         XR controllers + desktop fallback behind one interface
    Grabbables.js    grip-to-grab, swing-and-release throwing, hover affordance
    Locomotion.js    smooth walk, snap turn, teleport arc, no-go zones
    Hands.js         procedural carnival gloves with analog finger curl
    Comfort.js       locomotion vignette iris during smooth walking
    settings.js      persistent player settings (localStorage)
    Progress.js      persistent bests, medals, tickets, prizes won
    Events.js        tiny emitter: round start/end, score, combo, medal
    Effects.js       pooled score popups, confetti, sparks (1 draw each)
    Session.js       fade in/out, pause on hidden tab, no time-step spike
    Splash.js        front-gate page: loading progress, controls, states
    FirstTimeHints.js  move / grab / throw nudges, shown once
    AudioManager.js  positional CC0 samples + synthesized ambience beds
    textures.js      every texture, generated on <canvas> at load
    environment.js   baked PMREM env map, shiny-material factory, glows
    Shadows.js       pooled blob contact shadows for dynamic objects
  components/  reusable booth furniture
    BoothBase.js     stall structure, awning, sign, prize shelf, blockers
    Scoreboard.js    canvas-texture score / timer / status panel
    PushButton.js    pokeable arcade dome button
    BoothBell.js     struck brass bell on every booth (synthesized)
    TicketDispenser.js  counter ticket machine + tear-off strip
    TicketLedger.js  ticket balance as the player sees it
    HowToPlacards.js painted how-to card per booth (text table inside)
    SettingsBoard.js in-tent comfort and audio settings
  env/
    Tent.js          the big-top: shell (with windows + doorway), lights,
                     bunting, entrance, pads
    TentDressing.js  banners, posters, centre-pole podium and horns,
                     popcorn wagon, candy stand, crates (merged meshes)
    tentArt.js       the painted atlas all of that dressing shares
    dressingKit.js   merge-by-material helpers, banner-ripple material
    Midway.js        the night carnival outside: Ferris wheel, stalls,
                     carousel, crowds, fireworks, searchlights
    PrizeCounter.js  the prize wall: tags, buy buttons, ticket board
    PrizeCollection.js  owned prizes as grabbable toys + their bench
    prizeCatalog.js  the nine prizes: price, mesh, what "use" does
  games/
    registry.js      MiniGame base class: round flow, combos, medals,
                     results sequence, tickets + how-to-add-a-booth notes
    BallTossGame.js  sandbag-ball flight, punch-through knockdowns, ball
                     return, shelf sweeps, the golden clown
    BallTossAudio.js synthesized sandbag-on-doll thunk voice
    BalloonDartGame.js   instanced balloons, chain pops, stars, waves
    BalloonDartAudio.js  star ping, firecracker crackle, compressor
    RingTossGame.js  rigid-ring flight + analytic bottle-lattice contacts
    RingTossAudio.js modal-synth plastic-on-glass voice (per-bottle pitch)
    RingTossDressing.js  glass material, sparkles, halos, backdrop, bulbs
    ShootingGalleryGame.js   conveyor targets, cymbal monkey, six-shooters
    ShootingGalleryAudio.js  cork-gun pop, per-target tin TING, cymbals
    galleryTextures.js       painted backdrop, silhouettes, wave rails
    revolverMesh.js          the tethered toy six-shooter
    MilkBottlesGame.js       stands, ball return, the restacking hoist
    milkBottlePhysics.js     booth-local rigid-body bottle solver
    MilkBottlesAudio.js      per-bottle clanks, thuds, ratchet winch
public/assets/       CC0 sounds, free music, OFL fonts (see CREDITS.md)
```

## Adding a booth

All of the tent's pads are taken now, so a sixth booth means making room
(`Tent.getPad` lays out seven slots; the entrance has one and the
shooting gallery spans two). The recipe itself is short:

1. `src/games/MyGame.js` — subclass `MiniGame`, build on `BoothBase`
   (that alone gets you the stall, sign, scoreboard, reset button, prize
   shelf, bell and ticket machine), add your props to `this.booth.group`.
2. After `super()`, set `this.gameId` (the persistence key) and
   `this.medals = [bronze, silver, gold]`; tune `comboWindow`,
   `comboStep` and `comboMax` to your booth's tempo.
3. Implement `onRoundStart / onRoundEnd / onUpdate / onResetRound`; call
   `tryStart()` from your throw handler (the first throw starts the round),
   `addScore(points, worldPosition)` for every score, `endRound(reason)`
   when it's over, and `finishReset()` when your reset sequence finishes.
   `addTime(seconds)` and `breakCombo()` are there if your rules want them.
4. Add an entry for it to `HOW_TO_PLAY` in
   `src/components/HowToPlacards.js`, and register it in `src/main.js`.

The base class does the rest for every booth: score popups, combos, medal
call-outs, last-seconds urgency, the results sequence, the bell, confetti,
persisted bests and the ticket payout. Don't build those per booth.

Reusable bits you get for free: `SphereBody` + `BoxCollider` + `ForceZone`
physics, the grab/throw system, positional audio with sample variations,
haptics, locomotion blockers, and `deps.fx` (popups, confetti, sparks),
`deps.progress` and `deps.events`.

## Performance notes (Quest)

- Fixed 90Hz physics step, allocation-free hot paths, bodies sleep.
- ACES filmic tone mapping plus a small PMREM environment map baked once
  at boot: hero objects (glass bottles, balloons, rings, brass, buttons)
  are env-mapped `MeshStandardMaterial`, while the big canvas / plush
  surfaces stay cheap Lambert with shading baked into their textures.
- 3 point lights + a hemisphere, **no shadow maps** — dynamic objects get
  pooled multiply-blended blob shadows (one instanced draw call total).
- String lights, marquee chase bulbs, bunting and the ring-toss bottle
  field are instanced meshes; bulb glows and dust motes are additive
  point sprites (one draw call each).
- The whole midway outside is unlit silhouette geometry + emissive
  glows — no extra lights, ~29 draw calls, and since three.js sorts
  opaques front-to-back the tent wall early-z kills most of its overdraw
  from inside.
- Strongest fixed foveation is enabled; whole scene is ~88k triangles,
  most of it the 324-bottle field (a single static draw call).

## Audio

The soundscape is **diegetic-only**: no UI chimes or jingles — everything
you hear is a physical thing in the tent making that sound. The end of a
round is marked by a real brass bell on the booth being struck by its
hammer, and your winnings by the motor and roller of the ticket machine
on the counter; both are synthesized and positioned where the object is. The backbone is real recorded samples —
**CC0 packs from Kenney.nl** (Impact Sounds: glass impacts under the ring
toss's hardest hits, heavy punch impacts for the catcher's-mitt thud of a
knockdown, wood knocks for darts thunking into cork and rings rapping the
stalls) plus **recorded balloon bursts** (MIT, from the Super-Darts
project) — with random variation and pitch jitter; the music is a free
ragtime track by **Anttis Instrumentals**.

The ball toss gets a dedicated impact voice
(`src/games/BallTossAudio.js`): every doll strike layers a synthesized
low pitch-dropping thump (the wooden core) and a band-limited cloth
"whump" under the recorded punch samples, pitched down so a knockdown
reads as a small sandbag burying itself in a cloth-wrapped doll rather
than plastic bouncing off rubber; floor, shelf and wall contacts reuse
the same dead thump under muted wood/canvas layers.

The ring toss gets its own physically-modelled voice on top
(`src/games/RingTossAudio.js`): every ring–bottle contact is modal
synthesis — a hard-plastic "clak" fused with a glass "tink" whose level
and brightness follow impact speed, and **each of the 324 bottles keeps
its own pitch**, so a ring skittering across the field plays the little
atonal melody you hear at a real boardwalk. Rattle-downs, wedge clinks
and coin-style wobble ring-downs are scheduled sample-accurately on the
WebAudio clock. Two ambience beds (crowd murmur, ball rolling) are also
synthesized at runtime and can be replaced by dropping real files into
`public/assets/sounds/` — see `CREDITS.md` for the full mapping and swap
paths.
