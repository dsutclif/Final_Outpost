// The story director's data format (docs/STORY-LEVELS-V2-PLAN.md, "A: Director"). A skin's `story`
// block holds this, keyed by level id; a level without an entry plays exactly as if the director
// did not exist. Pure presentation: nothing here can reach sim state.

/**
 * A world position (world units), a manifest entity's position by id, or where the last sim event of a type happened.
 * `last: "player"` is the commander (a walk to it keeps following them); `by` shifts the spot by that many world units, so a
 * speaker can stand beside the commander in the same frame.
 */
export type StoryPlace = { at: readonly [number, number] } | { entity: string } | { last: string; by?: readonly [number, number] };

/** What fires a cue. Each cue fires once unless it sets `repeat`. */
export type StoryTrigger =
  /** Play has begun (after any film). */
  | { start: true }
  /** A sim event by its `t`; `match` compares the event's own fields, e.g. { role: "role.hauler" }; `count`: on the n-th such event; `after`: only once that cue has fired. */
  | { event: string; match?: Readonly<Record<string, string | number | boolean>>; count?: number; after?: string }
  /** An objective, by manifest objective id, became done or failed in the sim (even before its turn); `after`: only once that cue has fired. */
  | { goal: string; is: "done" | "failed"; after?: string }
  /** The player came within `r` world units (once the cue `after` has fired, when given); with `seen`, only while that place is also on screen, so a line that names it never plays before it can be seen. */
  | { near: StoryPlace; r: number; after?: string; seen?: boolean }
  /** The commander's health fell to this many hit points or fewer while he is still on his feet. */
  | { hpAtMost: number }
  /** `ticks` sim ticks after the cue `after` fired (from tick 0 without it). Sim time, so freezes don't count. */
  | { after?: string; ticks: number }
  /**
   * A hostile of type `hostile` came within `r` world units of `at` (the player without it); `fleeing` looks at the
   * ones breaking off (bossRetreat) instead of the ones fighting. Fires once the cue `after` has fired, when given.
   * `seen`: only once that hostile is inside the frame.
   */
  | { hostile: string; r: number; at?: StoryPlace; fleeing?: boolean; after?: string; seen?: boolean }
  /** The camp holds at least `credits` credits (once the cue `after` has fired, when given). */
  | { credits: number; after?: string }
  /** A hold goal `stalled` (manifest objective id) lost its progress: a job it counts stopped. Needs the cue `after` to have fired; pair with `repeat`. */
  | { stalled: string; after?: string }
  /** Cast member `who` (the level's `cast`) came within `r` world units of `at`. Fires once the cue `after` has fired, when given. */
  | { who: string; r: number; at: StoryPlace; after?: string };

/** A camera beat: pan to a place, hold, hand back to the follow camera. */
export interface StoryCameraBeat {
  to: StoryPlace;
  /** Seconds to pan there. Default 0.8. */
  pan?: number;
  /** Seconds to hold. Default 1. */
  hold?: number;
  /** Seconds to hand back. Default 0.8. */
  back?: number;
  /** Fraction of the way to the place, 0..1, for a nudge. Default 1. */
  share?: number;
  /** Camera zoom during the beat. Default: unchanged. */
  zoom?: number;
  /** Pause the sim during the beat. Default true; false for a nudge during play. */
  freeze?: boolean;
  /** A nudge stands still while a line is up, so the view a line names is still on screen when the player reads it (a stalled frame cannot play the rest of the move). Default false. */
  stay?: boolean;
}

/** The HUD parts a level can hide. Goals have their own display and are not listed. */
export type StoryHudPart = "credits" | "fuel" | "walls" | "name" | "retry" | "settings" | "help";

export interface StoryGhost {
  id: string;
  at: StoryPlace;
  /** Canonical id of what would be built there. */
  build?: string;
  price: number;
}

/**
 * What a cue does. A level's actions run one after another from a single queue. Actions marked "beat"
 * are dropped on replays (DECISIONS #14); lines stay, without pausing play.
 */
export type StoryAction =
  /** One line in the dialogue strip. Times itself, or with `tap` pauses play until a tap (first play only). */
  /** `head`: a status row above the text, for a terminal readout (a boot header); off by default. */
  | { line: string; who?: string; tap?: boolean; seconds?: number; head?: string }
  /** Crew introduction: name, tag ("hauler") and line; play pauses until a tap (first play only). */
  | { crew: string; who: string; tag?: string }
  /** Beat: a camera move. */
  | { camera: StoryCameraBeat }
  /** Beat: pause or resume the sim. Released automatically when the queue runs dry, so play cannot stick. */
  | { freeze: boolean }
  /** Beat: wait for a tap, paused. */
  | { tap: true }
  /** Change the world lighting to a named preset over `seconds`. The renderer reads it from director.world. */
  | { light: string; seconds?: number; real?: boolean }
  /** Beat: a film or live scene by id, paused until it ends. An unknown id is skipped. */
  | { film: string }
  /**
   * Beat, paused: the hostile of `kind` that just broke off (its fleeingModels swap, with a `fall` clip) is shot down
   * in play, filmed in the level itself: the camera eases in closer and lower (`zoom`, `pitch` degrees), the fall
   * plays where it was hit, what it carried on its head (its heldBy capture) comes off and rolls to where it lies in
   * play, and the camera eases back. Without the models it plays `film` instead (when given).
   */
  | { fall: { kind: string; zoom?: number; pitch?: number; film?: string } }
  /**
   * Beat, paused: the commander kneels and lifts in both hands what the player just picked up (the last `captured`
   * spot; manifest `pickup`), with the commander model's `kneel` clip, and holds that pose to the level's end.
   * Skipped when the clip is missing.
   */
  | { kneel: true }
  /** A live scene in a small frame over play; the queue carries on beside it (lines keep coming). */
  | { inset: string }
  /** Beat: wait this many seconds (play carries on), e.g. for an inset to reach its moment. With `seen`, the wait ends early as soon as that place is on screen and the seconds are only the time-out, so a line after it never names what the player cannot see (and it cannot hang). */
  | { wait: number; seen?: StoryPlace | { hostile: string } }
  /** Show a goal whose StoryGoal has `hold`. */
  | { goal: string }
  | { hide: readonly StoryHudPart[] }
  | { show: readonly StoryHudPart[] }
  /** Beat: text card over black; a tap ends it early. `image`: a skin image shown above the text (a close-up). */
  | { card: string; sub?: string; seconds?: number; image?: string }
  /** Beat: large day card over black ("DAY 4,023"); a tap ends it early. */
  | { day: string; sub?: string; seconds?: number }
  /** Show a build ghost with its price. The renderer reads it from director.world. */
  | { ghost: StoryGhost }
  | { ghostOff: string }
  /** The large Try again prompt, with optional different wording. */
  | { tryAgain: true; text?: string }
  /** Small pulsing lights on the ground, replacing any before; `period` seconds a beat. */
  | { dots: readonly StoryPlace[]; period?: number }
  | { dotsOff: true }
  /** Hold a pickup capture back (true) or let it be taken (false): while held, standing on it does nothing. Level 5's helmet waits for KILN's line about it. */
  | { pickupHold: boolean }
  /** The kiosk's clerk-pad coin, shelf crates, count chips and coin pile draw only while lit (default lit); false keeps it dark until a cue lights it. */
  | { kioskLit: boolean }
  /** Story kiosk: cross-fade the ruined model (params kiosk.aged) into the ordinary kiosk over this many seconds, then keep it for the level. */
  | { kioskRestore: number }
  /** Slow pulses from one fixed screen side, for as long as the level runs; `k` their strength, 0..1. */
  | { ridge: "left" | "right" | "top" | "bottom"; period?: number; k?: number }
  /** That many quick flashes from the ridge's side, on top of its slow pulse. */
  | { ridgeFlash: number }
  /** The reactor spirit: bloom out of the flare, glitch red, or an explicit state. */
  | { spirit: "bloom" | "pulse" | "idle" | "fading" | "off" }
  /**
   * The cloud drifts to the player and floats beside them, at a fixed offset in screen directions (ground
   * units: `right` toward the screen's right, `up` toward its top) with a soft lag, its ground patch with it.
   * `delay` seconds first, so the bloom stays above the reactor. `false` sends it home.
   */
  | { spiritFollow: { right: number; up: number; lag?: number; delay?: number; height?: number; size?: number; glow?: number } | false }
  /**
   * A glow on the screen edge toward a place off screen; it fades as the place comes into view. Null removes it.
   * `size` is the disc across in vmin (default 36), `strength` its peak opacity, 0..1 (default 0.4).
   * `arrow`: an edge pointer in the glow pointing at the place, gone with the glow (off by default).
   */
  | { edgeGlow: (StoryPlace & { size?: number; strength?: number; arrow?: boolean }) | null }
  /**
   * Turn the guide arrows on or off (see StoryLevel.noGuide). `to`: the arrows lead straight to this place instead of
   * the guide's own pick, with no coach marks, until the next guide action (off by default).
   */
  | { guide: boolean; to?: StoryPlace }
  /**
   * A cast member walks to a place and holds there, drawn only (the sim keeps its own position); `walk: false`
   * walks them back to where the sim has them. Keys are StoryLevel.cast keys.
   * `arrive`: the queue waits, play held, until the drawn figure stands there (about 8 s at most). The commander can walk too (`walk: "commander"`):
   * a drawn move only, the camera stays where the sim has him (the level-end scenes walk him out of a building).
   */
  | { walk: string; to: StoryPlace | false; arrive?: boolean }
  /**
   * Put a cast member on screen beside the commander before the next line: they walk in from just outside the frame (or
   * from where they stand when that is already on screen) to `by` (default [-16, 24]) beside the commander, and the queue
   * waits, play held, until they have arrived (about 8 s at most). Someone the story cannot walk (a trader) is waited for
   * until they are in frame, with play running. Replaces a fixed `freeze` + `wait` around a walk-up.
   */
  | { stage: string; by?: readonly [number, number] }
  /**
   * A vehicle drawn in the world (Sela's buggy, id "buggy"): it drives the `path` (places) over `seconds`, eased to a
   * stop at the last one, and stays parked there with its headlights on (`lights: false` for dark). Drawn only. `rider` (a cast key that is a customer) is
   * not drawn while the vehicle drives, and steps out beside it once it has parked.
   */
  | { vehicle: string; path: readonly StoryPlace[]; seconds?: number; lights?: boolean; rider?: string; parked?: boolean }
  /** Take a vehicle out of the world. */
  | { vehicleOff: string };

/** One test on the game's state, for StoryGuideRule.when. */
export type StoryCond =
  /** A cue with this id has fired. */
  | { fired: string }
  /** No cue with this id has fired yet. */
  | { not: string }
  /** The commander carries this resource. */
  | { carrying: string; atLeast?: number }
  /** None of this resource anywhere the commander could pick it up: not carried, not lying on the ground. */
  | { none: string }
  /** A raider is alive. */
  | { raiders: true }
  /** The commander carries enough to pay this pad now (its price climbs with each defence bought, so a fixed count is wrong). */
  | { canPay: string }
  /** A wave is on the field or its raiders are queued to spawn (true through the lulls between kills within a wave, false in the countdown before one). */
  | { wave: true }
  /** At least this many credits in hand. */
  | { credits: number }
  /** The pad with this id is on the map (not hidden behind a step still to do). */
  | { padVisible: string }
  /** The pad is on the map and can be used now (a hire pad is locked while nobody is free to hire). */
  | { padUsable: string }
  /** Coins wait at the register for the commander to collect. */
  | { coinsWaiting: true }
  /** A finished good waits at the output of a converter of this type (conv.food_processor) for the commander to pick up. */
  | { outputWaiting: string }
  /** Every shelf of the kiosk is at its cap: more goods cannot be put on it. */
  | { shelfFull: true }
  /** The kiosk has sold out: nothing is left on any shelf. */
  | { shelfEmpty: true }
  /** Some good is on a shelf of the kiosk. */
  | { shelfHas: true }
  /** The commander carries nothing. */
  | { backpackEmpty: true }
  /** The commander is on his feet with this many hit points or fewer. */
  | { hpAtMost: number }
  /** A goal (sim objective or story step) is done / still open. */
  | { goal: string; is: "done" | "open" };

/** The arrows go to `to` (or off) whenever every condition holds; the first matching rule wins each frame. */
export interface StoryGuideRule { when: readonly StoryCond[]; to?: StoryPlace; off?: boolean; /** the arrows stand on the coin pile at the register */ toPile?: true; /** the arrows lead to the resident of this role nearest the commander (the medic, for a hurt commander) */ toRole?: string }

export interface StoryCue {
  /** Needed only when another cue's `after` names it. */
  id?: string;
  on: StoryTrigger;
  do: readonly StoryAction[];
  repeat?: boolean;
  /**
   * Run every action in line order, world changes included (light, spirit, ridge, dots...), so a dim or a flash
   * can land on a given line. Default: world changes apply the moment the cue fires.
   */
  ordered?: boolean;
  /** Belongs to the walk from the level's start: skipped when an in-level retry starts at `retryFrom` instead. */
  walk?: boolean;
  /** Skipped once the cue with this id has fired: a fallback for a trigger the player can outrun (the level 5 retreat lines when the helmet is picked up first). */
  unless?: string;
}

/** One star slot, in display order. Goals show one at a time; one met early completes on its turn. */
export interface StoryGoal {
  /** The manifest objective id. */
  id: string;
  /** Missing it raises the large Try again prompt at once (L1 Fill the reactor, L2 Bring everyone home). */
  tryAgain?: boolean;
  /** Wait for a `{ goal: id }` action before appearing. The slot still shows. */
  hold?: boolean;
  /** Shown as the goal line while this goal is still held back, so the line under the stars is never empty (no card, no star yet). */
  soon?: string;
  /** The goal's wording here and on the result screen, instead of the skin's generic one. `{left}` is the time left on a timed goal; `{waves}` is "n waves left" on a waves goal. */
  label?: string;
  /**
   * A story step, not a manifest objective: it shows like a goal (card and top line) but has no star slot, and it is
   * done when this trigger fires (an event, a goal, or the player coming near). `id` is then the step's own name.
   */
  until?: StoryTrigger;
}

/**
 * Who a cast key is on the map, for speech bubbles and walks: the hero, the crewmate out of a capture (manifest
 * capture order), the n-th starting resident (manifest `people` order), the boss, or a fixed place.
 */
/** `customer`: the n-th trader to arrive (0 = the first), while at or walking to and from the kiosk. `arrival`: the n-th recruit to come up the road to the gate (0 = the first). */
export type StoryCastRef = { player: true } | { capture: number } | { person: number } | { arrival: number } | { boss: true } | { customer: number } | StoryPlace;

export interface StoryLevel {
  goals: readonly StoryGoal[];
  /** Speaker key to where they stand. `commander` is the hero unless set. */
  cast?: Readonly<Record<string, StoryCastRef>>;
  /**
   * Each goal opens with its card mid-screen, paused until a tap, then the card flies to its slot at the top.
   * The card waits its turn behind any lines already queued.
   */
  goalCards?: boolean;
  cues: readonly StoryCue[];
  /** HUD parts hidden from the first frame. */
  hide?: readonly StoryHudPart[];
  /** Keep the usual goal cards and overview before play. Default false: straight into play after any film. */
  intro?: boolean;
  /** No frost, buzz or heartbeat for a cold core until it is first lit (the walk to a dormant reactor). */
  calmUntilLit?: boolean;
  /** The guide arrows stay off until a `{ guide: true }` action: the light in the world leads first. */
  noGuide?: boolean;
  /** The camera starts here (world units), not on the hero, and stays until the first camera beat takes it on (story level 3: the road Sela's buggy comes up). */
  openAt?: readonly [number, number];
  /** Where the Try again prompt restarts the player (world units). The result screen's retry walks again from the start. */
  retryFrom?: readonly [number, number];
  /** Canonical ids the renderer never fades when the hero stands among them (a reactor that must stay solid). */
  solid?: readonly string[];
  /**
   * Start the camera zoomed out to match a film's last frame, easing to the play zoom: `from` is the camera
   * zoom (below 1 is out), `seconds` the ease, run when the player first moves or after `hold` seconds.
   * `film` instead gives the film's last frame in world units (width, height at the look point): the video
   * covers the screen, so the zoom fits whatever part of that frame this screen shows. `hero` draws the hero
   * at that fraction of its size until then (the film's commander is smaller), growing back with the ease.
   */
  openZoom?: { from?: number; film?: readonly [number, number]; hero?: number; seconds: number; hold?: number };
  /**
   * Every pod on the map glows with a beam, dimming as its freeze timer runs down (cold white for crew,
   * orange for a decoy), so in dim light the pods are the brightest thing around (story level 2). "glow": the
   * pods glow themselves, with no beam over them.
   */
  podLights?: boolean | "glow";
  /** The level's unbuilt wall line is not drawn (no dashes, no cost): it must exist for the tow line's rules (story level 2). */
  noWallMarks?: boolean;
  /** Three slots over the hero's head fill with the pods in tow, so the tow limit shows (story level 2). */
  tally?: boolean;
  /**
   * State-driven guide arrows: each frame the first rule whose conditions all hold sets where the arrows lead, however
   * the player got there. When none matches, the last `guide` action's target stands (so a level adds rules only for
   * the states that go stale).
   */
  guideRules?: readonly StoryGuideRule[];
  /** A line whose speaker is off screen first stages them (see the stage action). */
  autoStage?: boolean;
  /** Customers drawn with their own character model: customer id (spawn order) to model id (story level 3: Sela). */
  customerModels?: Readonly<Record<number, string>>;
  /** Hostiles drawn with another character model once they break off (bossRetreat): kind to model id (story level 5:
   *  the warlord runs off as Vale, helmet off). The run eases in from three-quarter pace over its first second. */
  fleeingModels?: Readonly<Record<string, string>>;
  /** A capture a boss carried shows where it was dropped before its `hiddenUntil` reveals it (story level 5: Vale's
   *  helmet lies at the fall spot); it can be towed only once revealed. */
  showDropped?: boolean;
  /** Captures that wait on a `hiddenUntil` are drawn dark where they lie (no glow, no pointer), and cannot be towed until
   *  revealed (story level 2: the lander's escape pod, lit by KILN's line after the pair). */
  darkPods?: boolean;
  /** Cast keys lit while their line is up: a pale key light on them from the camera's side plus a cold rim from behind, so a
   *  speaker standing in the night reads clearly (story level 5: the warlord's "stayed asleep" line under his hit particles). */
  spotTalkers?: readonly string[];
}

export interface StorySpeaker {
  name: string;
  /** Portrait key; the dialogue style draws it. Omit for crew: faces are never assumed, only names. */
  portrait?: string;
  /** Dialogue style for this speaker's lines (client/src/story/view.ts). Default: the skin's `dialogue`. */
  dialogue?: string;
  /** Speaks through the reactor spirit: the cloud brightens while this speaker's line is on screen, and the portrait is the live cloud. */
  spirit?: boolean;
  /** A bust image (public path) beside the line. */
  bust?: string;
  /** The line's job tag after the name ("hauler"). */
  tag?: string;
}

/** Wording the director's own UI needs. */
export interface StoryUi {
  missed: string;
  tryAgain: string;
  keepPlaying: string;
  seeResults: string;
  tapToContinue: string;
}

export interface SkinStory {
  ui: StoryUi;
  /** By speaker key, used by `who`. An unknown key shows as written. */
  speakers: Readonly<Record<string, StorySpeaker>>;
  /** Dialogue style name (client/src/story/view.ts). Default "strip". */
  dialogue?: string;
  /** Lighting presets for `{ light }` actions: 0 full night to 1 sunrise. */
  lights?: Readonly<Record<string, number>>;
  levels: Readonly<Record<string, StoryLevel>>;
  /** Live scenes' words and images by scene id (render-3d scene/livescene.ts reads them by key). */
  scenes?: Readonly<Record<string, { text: Readonly<Record<string, string>>; images: Readonly<Record<string, string>> }>>;
}
