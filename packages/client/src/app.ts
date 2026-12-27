import { CONTENT_VERSION, type Manifest } from "@fo/content";
import { ENGINE_VERSION, FP, defendWarn, type DefendWarn, padCost, IMPLEMENTED_MODULES, METER_MAX, createSim, mainGoalDead, starsOf, type Sim, type SimEvent } from "@fo/sim";
import { MISSION_CONTROL_FAILS, MODES, MODE_BLURB, MODE_LABEL, acceptStep, effectiveMode, isVeteranTrial, levelForMode, needsPicker, recordFail, recordWin, refuseStep, type Mode } from "./modes.js";
import { viewWFor, createCamera, worldToScreenPlane, type Camera, type GpuBytes, type GpuFacts } from "@fo/render-3d";
import { getSkin, levelTitle, nameOf, purposeOf, uiText, type Skin } from "@fo/skins";
import { Coach, toWorld } from "./coach.js";
import { isNew, nearbyPassive, touchedBy } from "./discovery.js";
import { Haptics, Synth } from "./feedback.js";
import { Guide, StuckTimer, towGroup, towLoopPath, type GuideTarget } from "./guide.js";
import { iconSvg, liveObjectives } from "./objectives.js";
import { GoalHud, alertMarks, alertOf, goalIcon, goalTokens, heatOf, type Alert } from "./goalhud.js";
import { InputController } from "./input.js";
import { pushLog, logText, type LogLine } from "./levellog.js";
import { offlineReady, prefetchLevels, type LevelMeta, type LevelSource } from "./levels.js";
import { FixedStepper } from "./loop.js";
import { TIME_TARGET_STEPS, applyTimeTarget, normalizeTimeTargetPct } from "./timetarget.js";
import { webPlatform, type Platform } from "./platform.js";
import { progressReport, reportProgress } from "./supply.js";
import { chapters, isUnlocked, nextLevel, starText, starTotalOf } from "./progress.js";
import { PROBE_SEC, autoTier, createRenderer, thumbnails, warm3D, warmFilms, webglAvailable, type GameRenderer, type Tier } from "./render.js";
import { fetchRelease, type ReleaseInfo } from "./pwa.js";
import { countBoot, wipeSettings } from "./save.js";
import { DEFAULT_PROGRESS, PROGRESS_EPOCH, type Progress, type ProgressMode, type SaveStore, type Settings } from "./save.js";
import type { TelemetryQueue } from "./telemetry.js";
import { formatTicks, levelText } from "./text.js";
import { TitleBackdrop } from "./title.js";
import { FILM_VERSIONS, REPLAY_FILMS, cinematicFor, filmDue, playCinematic, type CinematicId } from "./cinematics.js";
import { preloadCharacters } from "./preload.js";
import { fallFilms } from "./storypreload.js";
import { TITLE_VIDEO_HOLD_MS, createGate, type Gate } from "./gate.js";
import { KilnCloud, StoryStage, directorFor, type StoryDirector } from "./story/index.js";
import { KilnIntro, kilnLines } from "./kilnintro.js";
import { Reporter, deviceFacts, navigationType, randomId, type AttemptEnd, type GpuRow } from "./report.js";
import { PresentLog } from "./story/presentlog.js";
import { TEST_BUILD, nextSpeed, runToWave, startWaveParam } from "./testbuild.js";
import type { LivePortrait } from "./story/view.js";

// App shell: screens (title, level select, intro, play, result, settings), the game loop
// and the glue between sim, renderer, input, saves, telemetry and feedback.

type Screen = "title" | "levels" | "intro" | "menu" | "playing" | "result" | "settings" | "help" | "error" | "unsupported";

interface Session {
  meta: LevelMeta;
  /** The mode this attempt plays and the level version it loaded (telemetry). */
  mode: Mode;
  version: string;
  /** Mission Control offers to drop the level to this mode after this attempt (the result card asks). */
  stepOffer?: Mode;
  manifest: Manifest;
  sim: Sim;
  renderer: GameRenderer;
  cam: Camera;
  stepper: FixedStepper;
  coach: Coach;
  /** Story presentation for this level; null on levels without story data. Never touches the sim. */
  director: StoryDirector | null;
  /** What was drawn when each story cue fired (test builds only). */
  presentLog?: PresentLog;
  stage?: StoryStage | null;
  ended: boolean;
  /** A won level_end whose fanfare and confetti wait for the story to finish (see handleEvent). */
  lateEnd?: SimEvent | null;
  /** The player has been told the main goal is out of reach (asked once a level, R5 #21). */
  deadEndAsked?: boolean;
  /** Currency gained over the attempt (collected from the register and picked up). */
  earned: number;
  lastCurrency: number;
  wavesCleared: number;
  /** Lowest lifeline over the attempt (the star margin on levels with no timer or Colony HP). */
  lifeMin: number;
  /** Seconds played this attempt (drives the "auto" quality probe). */
  played: number;
  /** Guide arrows (levels 1-5, or Settings): loaded lazily, null when off. */
  guide: Guide | null;
  guideOn: boolean;
  guideTarget: GuideTarget | null;
  /** No-progress timer: shows the arrow on any level when the player seems lost. */
  stuck: StuckTimer;
  /**
   * Level-start overview (playtest): the camera shows the whole base and the sim waits until the
   * player touches the screen, then it zooms in on the hero. 1 = fully out, easing to 0; null = off.
   */
  overview: { k: number; go: boolean; x: number; y: number; zoom: number } | null;
  /** Milestones of this attempt for the Help sheet (R5 #12). */
  log: LogLine[];
}

/** Optional reasons after a thumbs-down (docs/review/CONTRACT.md §1); their text lives in the skin. */
const RATE_CHIPS = ["too_hard", "too_easy", "boring", "confusing", "looked_wrong", "laggy"] as const;
/** The build that made this bundle (vite.config.ts), stamped on play data. */
const BUILD_ID: string = typeof __BUILD__ === "string" ? __BUILD__ : "dev";

/** Milliseconds between buzzes while an urgent alert is on. */
const ALERT_BUZZ_MS = 1000;

/** The first levels of the progression always show guide arrows. */
const GUIDE_LEVELS = 5;

export interface AppDeps {
  source: LevelSource;
  store: SaveStore;
  telemetry: TelemetryQueue;
  /** Apply a waiting service-worker update; returns false if none is waiting. */
  applyUpdate?: () => boolean;
  platform?: Platform;
  /** The app was just updated (set by main.ts from a flag written before the reload). */
  justUpdated?: boolean;
  /** Look for packs again (new batches from the level supply); main.ts passes allLevels. */
  findLevels?: () => Promise<LevelSource>;
}

/** While the app is open and online, look for new level batches this often. */
const LEVEL_CHECK_MS = 15 * 60 * 1000;

const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};

const COUNTS_AS_POP = new Set(["ok", "injured", "healing"]);
/** How long the tap-to-inspect card stays up (ms). */
const INSPECT_MS = 2200;
/** Seconds the overview takes to zoom in on the hero once the player touches the screen. */
const OVERVIEW_ZOOM_S = 0.8;
/** Pads closer than this pull the camera toward them (world units). */
const LEAD_RANGE = 150;


// Level family glyphs for the level grid: shape tells the family apart, colour comes from CSS.
const FAMILY_ICONS: Record<string, string> = {
  // a flame: keep the reactor hot
  shelter: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.4 1.2-3.9 2.4-5 .1 1.6.8 2.7 1.9 3.3C11 9 11.2 6 12 3z"/>',
  // a lifebuoy: bring people home
  rescue: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M6.3 6.3l3.2 3.2M17.7 6.3l-3.2 3.2M6.3 17.7l3.2-3.2M17.7 17.7l-3.2-3.2"/>',
  // a sprout: grow and trade
  harvest: '<path d="M12 21v-9"/><path d="M12 12c0-4 3-6.5 7-6.5 0 4-3 6.5-7 6.5z"/><path d="M12 14.5c0-3-2.4-5-5.5-5 0 3 2.4 5 5.5 5z"/>',
  // a gear: build supply chains
  industrialize: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/><circle cx="12" cy="12" r="6"/>',
  // a shield: hold the walls
  defend: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M12 7v10"/>',
};

function familyIcon(family: string, label: string): string {
  const g = FAMILY_ICONS[family];
  if (!g) return "";
  return `<span class="fam fam-${esc(family)}" title="${esc(label)}" aria-label="${esc(label)}"><svg viewBox="0 0 24 24" aria-hidden="true">${g}</svg></span>`;
}

export class App {
  private skin: Skin = getSkin(null);
  private settings!: Settings;
  private progress!: Progress;
  private levels: LevelMeta[] = [];
  private screen: Screen = "title";
  private session: Session | null = null;
  private readonly input: InputController;
  private readonly haptics: Haptics;
  private readonly synth = new Synth();
  private readonly hud: GoalHud;
  /** Intro: which goal is being introduced (they appear in the HUD one at a time). */
  private introStep = 0;
  /** KILN's first-time coaching while it shows (regular levels only). */
  private kiln: KilnIntro | null = null;
  private alert: Alert = { kind: "none" };
  private alertKey = "none";
  private buzzAt = 0;
  private retryArmed: ReturnType<typeof setTimeout> | null = null;
  /** Test builds only (testbuild.ts): game speed, kept across levels until the page reloads. */
  private testSpeed = 1;
  private readonly platform: Platform;
  private title: TitleBackdrop | null = null;
  private readonly titleGate: Gate = createGate(TITLE_VIDEO_HOLD_MS);
  private last = 0;
  private hidden = false;
  private fps = 60;
  /** Main-thread time a frame takes, smoothed like fps (the debug overlay). */
  private jsMs = 0;
  private gpuLine = { left: 0, text: "" };
  /** Play data (report.ts): null until start() has the settings that hold the install id. */
  private reporter: Reporter | null = null;
  private hashCache = { tick: -1, hash: "" };
  private resultTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private ftoastTimer: ReturnType<typeof setTimeout> | null = null;
  private inspectTimer: ReturnType<typeof setTimeout> | null = null;
  private settingsTab: "settings" | "guide" = "settings";
  private thumbs = new Map<string, string>();
  private beatAt = 0;
  /** KILN's pull-back line: when it may speak again (ms), and whether the last fight is over so it may. */
  private pullAt = 0;
  private pullArmed = true;
  /** Pad the player last stepped onto, so the "no free settlers" hint shows on arrival, not after the pay dwell. */
  private arrivedPad: string | null = null;
  private resetArmed = false;
  private settingsFrom: Screen = "title";
  private offline = -1;
  updateReady = false;
  /** The waiting build's release notes; null when release.json could not be read. */
  private release: ReleaseInfo | null = null;
  /** The update notice has been shown (or dismissed) this app open. */
  private updateNoticed = false;

  private readonly el: {
    app: HTMLElement; lvlName: HTMLButtonElement; retryBtn: HTMLButtonElement; gearBtn: HTMLButtonElement; helpBtn: HTMLButtonElement; goals: HTMLElement;
    stage: HTMLElement; world: HTMLElement; debug: HTMLElement; ov: Record<string, HTMLElement>; rotate: HTMLElement; loading: HTMLElement; toast: HTMLElement;
    ftoast: HTMLElement; tapstart: HTMLElement; inspect: HTMLElement;
  };

  /** Where levels come from; replaced when a newer set of packs is found (refreshLevels). */
  private source: LevelSource;
  constructor(root: HTMLElement, private readonly deps: AppDeps) {
    this.source = deps.source;
    root.innerHTML = TEMPLATE;
    const ov: Record<string, HTMLElement> = {};
    for (const k of ["title", "levels", "intro", "menu", "result", "settings", "help", "error", "unsupported"]) ov[k] = $(root, `#ov-${k}`);
    this.el = {
      app: $(root, ".app"), lvlName: $<HTMLButtonElement>(root, "#lvlName"), goals: $(root, "#goals"),
      retryBtn: $<HTMLButtonElement>(root, "#retryBtn"), gearBtn: $<HTMLButtonElement>(root, "#gearBtn"), helpBtn: $<HTMLButtonElement>(root, "#helpBtn"), stage: $(root, "#stage"), world: $(root, "#world"),
      debug: $(root, "#debug"), ov, rotate: $(root, ".rotate"), loading: $(root, "#loading"), toast: $(root, "#toast"),
      ftoast: $(root, "#ftoast"), tapstart: $(root, "#tapstart"), inspect: $(root, "#inspect"),
    };
    this.platform = deps.platform ?? webPlatform();
    this.haptics = new Haptics((ms) => this.platform.haptic(ms));
    this.input = new InputController(this.el.stage);
    this.input.onTap = (x, y) => this.inspectAt(x, y);
    this.input.onDrag = (on) => this.reporter?.drag(on);
    // the first touch on the level-start overview starts play
    this.el.stage.addEventListener("pointerdown", () => { const o = this.session?.overview; if (o && !o.go && this.screen === "playing") { o.go = true; this.el.tapstart.hidden = true; } }, { passive: true });
    this.hud = new GoalHud({ heat: $(root, "#heatRail"), walls: $(root, "#wallRail"), goals: this.el.goals, cash: $(root, "#cash"), cashN: $(root, "#cash b"), scrap: $(root, "#scrapChip"), scrapN: $(root, "#scrapChip b"), bubble: $(root, "#gbubble"), frost: $(root, "#frost") });
    this.bindChrome();
  }

  async start(): Promise<void> {
    this.settings = await this.deps.store.getSettings();
    this.progress = await this.deps.store.getProgress();
    this.settings = countBoot(this.settings, navigationType(), !!this.deps.justUpdated);
    this.settings.installId ??= randomId();
    void this.deps.store.setSettings(this.settings);
    this.reporter = new Reporter(this.deps.telemetry, () => ({ install: this.settings.installId ?? "", np: this.settings.newPlayer }), BUILD_ID);
    this.skin = getSkin(this.settings.skin);
    this.applySettings();
    this.applyTheme();
    try { this.levels = await this.source.list(); } catch { this.levels = []; }
    this.last = performance.now();
    requestAnimationFrame(this.frame);
    if (!webglAvailable(this.el.app.ownerDocument)) { this.show("unsupported"); return; }
    // the one-time Beta reset: a pre-Beta save starts over as a first-time player, then one welcome line
    if (await this.deps.store.progressWipePending()) {
      this.progress = await this.deps.store.getProgress();
      await this.deps.store.setProgress(this.progress);
      this.settings = wipeSettings(this.settings);
      await this.deps.store.setSettings(this.settings);
      this.reporter.emit("lifecycle", { what: "beta_reset", screen: "title" });
      await this.showBetaWelcome();
    }
    // first boot after an update that changed the levels: nothing is written until the player picks
    if (await this.deps.store.progressChoicePending()) {
      this.progress = await this.deps.store.getProgress(await this.askProgressChoice());
      await this.deps.store.setProgress(this.progress);
    }
    if (this.settings.newPlayer === null) {
      this.settings.newPlayer = await this.askNewPlayer();
      void this.deps.store.setSettings(this.settings);
      this.reporter.emit("new_player", { answer: this.settings.newPlayer });
    }
    this.reporter.emit("session", { coldStartMs: Math.round(performance.now()), tier: this.qualityTier(), probeFps: this.settings.probeFps, boots: this.settings.boots, reloads: this.settings.reloads, ...deviceFacts(navigator, window) });
    if (this.deps.justUpdated) this.reporter.emit("lifecycle", { what: "updated", screen: "title" });
    this.show("title");
    if (this.deps.justUpdated) void this.continueToast();
    warm3D();
    // the character downloads wait for the title video to play (or 8 s) so they do not compete with it on a first visit
    this.titleGate.run(preloadCharacters);
    this.titleGate.run(() => this.dropBootPoster());
    void this.prefetch();
  }

  // ------------------------------------------------------------------ chrome

  private bindChrome(): void {
    const doc = this.el.app.ownerDocument;
    doc.addEventListener("pointerdown", () => this.synth.unlock(), { once: false, passive: true });
    // visibility on the web, the App plugin's pause/resume natively
    this.platform.onPause(() => this.setHidden(true));
    this.platform.onResume(() => this.setHidden(false));
    if (this.platform.native) doc.addEventListener("visibilitychange", () => this.setHidden(doc.visibilityState === "hidden"));
    // the level name opens the menu (goals in words, all levels, resume); play pauses meanwhile
    this.el.lvlName.addEventListener("click", () => {
      if (this.screen === "menu") this.show("playing");
      else if (this.session && !this.session.ended && (this.screen === "playing" || this.screen === "intro")) { this.renderMenu(); this.show("menu"); }
    });
    // in-play Retry: a first tap asks, a second within a few seconds restarts (a stray thumb never wipes a run)
    this.el.retryBtn.addEventListener("click", () => {
      const m = this.session?.meta;
      if (!m || this.screen === "settings") return;
      if (this.retryArmed) { this.disarmRetry(); void this.openLevel(m); return; }
      this.el.retryBtn.classList.add("armed");
      this.retryArmed = setTimeout(() => this.disarmRetry(), 2500);
    });
    // a goal icon shows its sentence until the next tap anywhere
    this.el.goals.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>(".gdisc");
      if (!b || this.screen !== "playing") return;
      const i = Number(b.dataset["i"]);
      if (this.hud.bubbleOpen) this.hud.closeBubble(); else this.hud.showBubble(i);
      e.stopPropagation();
    });
    doc.addEventListener("pointerdown", (e) => {
      if (this.hud.bubbleOpen && !(e.target as HTMLElement).closest(".gdisc")) this.hud.closeBubble();
    }, { capture: true, passive: true });
    // the in-level gear opens Settings over any level screen and pauses play; Back resumes
    this.el.gearBtn.addEventListener("click", (e) => {
      e.preventDefault();
      if (this.screen === "settings") this.leaveSettings();
      else if (this.session) this.show("settings");
    });
    // Help (R5 #12): level log, the guide's next step, Restart and Skip; play pauses while it is open
    this.el.helpBtn.addEventListener("click", () => {
      if (this.screen !== "playing" || !this.session || this.session.ended) return;
      this.renderHelp();
      this.show("help");
    });
    doc.addEventListener("keydown", (e) => {
      if (e.key === "`") this.toggleDebug();
      if (e.key === "Escape" && this.screen === "playing") this.quitToLevels();
    });
    // long-press the level name to toggle the debug overlay (no keyboard on phones)
    let lp: ReturnType<typeof setTimeout> | null = null;
    const title = this.el.lvlName;
    title.addEventListener("pointerdown", () => { lp = setTimeout(() => this.toggleDebug(), 600); });
    for (const t of ["pointerup", "pointerleave", "pointercancel"]) title.addEventListener(t, () => { if (lp) clearTimeout(lp); lp = null; });
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.el.stage);
    window.addEventListener("online", () => void this.prefetch());
    setInterval(() => { if (document.visibilityState === "visible") void this.prefetch(); }, LEVEL_CHECK_MS);
  }

  /** Background/foreground: pause the loop, input and audio (the sim never runs hidden). */
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.reporter?.emit("lifecycle", { what: hidden ? "hidden" : "visible", screen: this.screen });
    this.reporter?.visibility(hidden);
    if (hidden) { this.input.release(); this.synth.suspend(); this.title?.stop(); }
    else { this.last = performance.now(); this.session?.stepper.reset(); this.synth.resume(); if (this.screen === "title") this.title?.start(); }
  }

  private resize(): void {
    const r = this.el.stage.getBoundingClientRect();
    this.session?.renderer.resize(r.width, r.height);
  }

  private applyTheme(): void {
    const p = this.skin.palette, st = this.el.app.ownerDocument.documentElement.style;
    this.el.helpBtn.textContent = uiText(this.skin, "helpTitle");
    st.setProperty("--bg", p.ui.bg);
    st.setProperty("--panel", p.ui.panel);
    st.setProperty("--panel-alt", p.ui.panelAlt);
    st.setProperty("--ink", p.ui.ink);
    st.setProperty("--muted", p.ui.muted);
    st.setProperty("--go", p.ui.go);
    st.setProperty("--go-shade", p.ui.goShade);
    st.setProperty("--bad", p.ui.bad);
    st.setProperty("--overlay", p.ui.overlay);
    st.setProperty("--accent", p.accent);
    st.setProperty("--interactive", p.interactive);
    st.setProperty("--ground", p.ground);
    st.setProperty("--gold", p.res["res.currency"] ?? "#ffcb3d");
    const meta = this.el.app.ownerDocument.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", this.skin.themeColor);
    this.platform.statusBar(true, p.ui.bg);
    this.el.retryBtn.setAttribute("aria-label", uiText(this.skin, "retry"));
    this.el.retryBtn.dataset["ask"] = uiText(this.skin, "restartAsk");
    this.el.gearBtn.setAttribute("aria-label", uiText(this.skin, "settings"));
    $(this.el.rotate, "p").textContent = uiText(this.skin, "rotate");
    this.title?.setSkin(this.skin);
  }

  private applySettings(): void {
    this.haptics.enabled = this.settings.haptics;
    this.synth.enabled = this.settings.sound;
    this.el.debug.hidden = !this.settings.debug || !this.session;
    this.session?.renderer.setQuality(this.qualityTier());
    if (this.session) this.startGuide(this.session);
  }

  /** Quality tier for the renderer; "auto" uses the in-play frame-rate probe, else the core count. */
  private qualityTier(): Tier {
    const q = this.settings.quality;
    if (q !== "auto") return q;
    const cores = (navigator as { hardwareConcurrency?: number }).hardwareConcurrency ?? 4;
    return autoTier(this.settings.probeFps, cores);
  }

  /**
   * "Auto" quality: the first PROBE_SEC seconds of real play on the core-count tier measure the
   * renderer's own fps once; the result picks the tier from then on (Settings can override).
   */
  private probe(s: Session, dt: number): void {
    if (this.settings.quality !== "auto" || this.settings.probeFps !== null) return;
    s.played += dt / 1000;
    if (s.played < PROBE_SEC) return;
    this.settings.probeFps = Math.max(1, Math.round(s.renderer.fps()));
    void this.deps.store.setSettings(this.settings);
    this.applySettings();
  }

  private toggleDebug(): void {
    this.settings.debug = !this.settings.debug;
    this.applySettings();
    void this.deps.store.setSettings(this.settings);
  }

  private saveProgressSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.deps.store.setProgress(this.progress); }, 800);
  }

  private toast(html: string, actions: Record<string, () => void> = {}, ms = 6000): void {
    const t = this.el.toast;
    t.innerHTML = html;
    t.hidden = false;
    this.wire(t, Object.fromEntries(Object.entries(actions).map(([k, fn]) => [k, () => { t.hidden = true; fn(); }])));
    if (this.toastTimer) clearTimeout(this.toastTimer);
    // ms 0: stays until one of its buttons is tapped
    this.toastTimer = ms > 0 ? setTimeout(() => { t.hidden = true; }, ms) : null;
  }

  /** A new build is waiting: its notes, a line when it changes the levels, Update now or Later. */
  private updateNotice(): void {
    this.updateNoticed = true;
    const s = this.skin, notes = this.release?.notes ?? [];
    const levelsChange = this.release !== null && this.release.epoch !== PROGRESS_EPOCH;
    this.toast(`<span>${esc(uiText(s, "updateReady"))}</span>`
      + notes.map((n) => `<span class="note">${esc(n)}</span>`).join("")
      + (levelsChange ? `<span class="note">${esc(uiText(s, "updateLevelsChange"))}</span>` : "")
      + `<button class="go small" data-a="go">${esc(uiText(s, "updateNow"))}</button><button class="small" data-a="x">${esc(uiText(s, "updateLater"))}</button>`, {
      go: () => { this.reporter?.emit("lifecycle", { what: "update_now", screen: this.screen }); this.deps.applyUpdate?.(); },
      // Later: the title keeps an Update button; a cold start installs it anyway
      x: () => { this.reporter?.emit("lifecycle", { what: "update_later", screen: this.screen }); },
    }, 0);
  }

  /** First launch: is the player new to the game? Their answer tags play data so newcomers can be told apart. */
  private askNewPlayer(): Promise<"new" | "returning" | "skip"> {
    const ov = this.el.ov["title"]!, s = this.skin;
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== "title";
    ov.innerHTML = `<div class="title-wrap">
        <div class="card center choice"><h2>${esc(uiText(s, "newPlayerTitle"))}</h2><p>${esc(uiText(s, "newPlayerBody"))}</p>
          <button class="go wide-btn" data-a="yes">${esc(uiText(s, "newPlayerYes"))}</button>
          <button class="wide-btn" data-a="no">${esc(uiText(s, "newPlayerNo"))}</button>
          <button class="small" data-a="skip">${esc(uiText(s, "newPlayerSkip"))}</button></div>
      </div>`;
    return new Promise((done) => this.wire(ov, { yes: () => done("new"), no: () => done("returning"), skip: () => done("skip") }));
  }

  /** Level 11: pick a difficulty mode (Levels 1-10 were Cadet). Changeable later in Settings. */
  private askMode(): Promise<Mode> {
    const ov = this.el.ov["title"]!;
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== "title";
    ov.innerHTML = `<div class="title-wrap">
        <div class="card center choice"><h2>Choose your mode</h2><p>You have been flying as a Cadet. Pick how hard the raids hit from here. You can change it later in Settings.</p>
          ${MODES.map((m) => `<button class="wide-btn${m === "cadet" ? " go" : ""}" data-a="${m}">${MODE_LABEL[m]}<br><small>${esc(MODE_BLURB[m])}</small></button>`).join("")}</div>
      </div>`;
    return new Promise((done) => this.wire(ov, Object.fromEntries(MODES.map((m) => [m, () => done(m)]))));
  }

  /** The player answered the step-down offer: save, log, and hide the offer. */
  private stepAnswer(s: Session, answer: "accept" | "refuse"): void {
    this.reporter?.emit("lifecycle", { what: "step_" + answer, levelId: s.meta.id, from: s.mode, to: s.stepOffer });
    delete s.stepOffer;
    void this.deps.store.setProgress(this.progress);
    this.el.ov["result"]?.querySelector(".stepoffer")?.remove();
  }

  /** Captain on a flagged level: a notice before the goal card. Resolves true to take it on, false to play Pilot this attempt only. */
  private askVeteran(levelId: string): Promise<boolean> {
    const ov = this.el.ov["title"]!;
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== "title";
    ov.innerHTML = `<div class="title-wrap">
        <div class="card center choice"><h2>Veteran trial</h2><p>Only the most experienced Captains can clear this level. Test your mettle, or play on Pilot difficulty?</p>
          <button class="wide-btn go" data-a="take">Take it on</button><button class="wide-btn" data-a="pilot">Play on Pilot</button></div>
      </div>`;
    return new Promise((done) => this.wire(ov, { take: () => { this.reporter?.emit("lifecycle", { what: "veteran_take", levelId }); done(true); }, pilot: () => { this.reporter?.emit("lifecycle", { what: "veteran_pilot", levelId }); done(false); } }));
  }

  /** One line after the Beta reset; one button. */
  private showBetaWelcome(): Promise<void> {
    const ov = this.el.ov["title"]!, s = this.skin;
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== "title";
    ov.innerHTML = `<div class="title-wrap">
        <div class="card center choice"><h2>${esc(uiText(s, "betaTitle"))}</h2><p>${esc(uiText(s, "betaBody"))}</p>
          <button class="go wide-btn" data-a="ok">${esc(uiText(s, "betaGo"))}</button></div>
      </div>`;
    return new Promise((done) => this.wire(ov, { ok: () => done() }));
  }

  /** Keep level progress from the older pack, or start the levels over. */
  private askProgressChoice(): Promise<ProgressMode> {
    const ov = this.el.ov["title"]!, s = this.skin;
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== "title";
    ov.innerHTML = `<div class="title-wrap">
        <div class="card center choice"><h2>${esc(uiText(s, "progressChoiceTitle"))}</h2><p>${esc(uiText(s, "progressChoiceBody"))}</p>
          <button class="go wide-btn" data-a="keep">${esc(uiText(s, "keepProgress"))}</button>
          <button class="wide-btn" data-a="reset">${esc(uiText(s, "startOver"))}</button></div>
      </div>`;
    return new Promise((done) => this.wire(ov, { keep: () => done("keep"), reset: () => done("reset") }));
  }

  /** After a service-worker update: what it brought, and an offer to jump back into the next level. */
  private async continueToast(): Promise<void> {
    // a launch-time update applies before the title paints (main.ts), so this is where its notes show
    const notes = (await fetchRelease(import.meta.env.BASE_URL))?.notes ?? [];
    if (this.screen !== "title") return;
    const next = nextLevel(this.levels, this.progress);
    const s = this.skin;
    this.toast(`<span>${esc(uiText(s, "updated"))}</span>${notes.map((n) => `<span class="note">${esc(n)}</span>`).join("")}${next ? `<button class="go small" data-a="go">${esc(uiText(s, "continueLevel", { n: next.index + 1 }))}</button>` : ""}<button class="small" data-a="x">${esc(uiText(s, "dismiss"))}</button>`, {
      go: () => { if (next) void this.openLevel(next); },
      x: () => undefined,
    }, notes.length ? 0 : 9000); // notes stay until dismissed so there is time to read them
  }

  // ------------------------------------------------------------------ renderer

  /** The 3D renderer, or null (and the unsupported screen) when it cannot start. */
  private async makeRenderer(): Promise<GameRenderer | null> {
    this.el.loading.textContent = uiText(this.skin, "rendererLoading");
    this.el.loading.hidden = false;
    try {
      return await createRenderer(this.qualityTier());
    } catch {
      this.show("unsupported");
      return null;
    } finally {
      this.el.loading.hidden = true;
    }
  }

  private attachRenderer(s: Session, r: GameRenderer): void {
    try {
      r.init(s.sim.compiled.manifest, this.skin, this.el.world);
    } catch {
      // a context that fails at init (lost GPU, blocklisted driver) is an unsupported device
      try { r.dispose(); } catch { /* ignore */ }
      this.session = null;
      this.show("unsupported");
      return;
    }
    r.hudAnchor = (res) => this.coinTarget(res);
    r.onContext = (what, n, ms) => this.reporter?.gl(what, n, ms, this.gpuRow(s));
    r.onCoinLanded = (res) => this.hud.pulse(res);
    r.setQuality(this.qualityTier());
    s.renderer = r;
    this.resize();
    r.snapCamera();
    this.updateCoach(s);
    r.sync(s.sim.state, 0, s.cam);
  }

  // ------------------------------------------------------------------ discovery

  /** Mark types as used; the first touch of a labelled type gets a small toast. */
  private discover(ids: readonly string[]): void {
    let fresh: string | null = null;
    for (const id of ids) {
      if (this.progress.discovered[id]) continue;
      this.progress.discovered[id] = true;
      if (!fresh && isNew({})(id)) fresh = id;
      this.saveProgressSoon();
    }
    if (fresh) this.firstTouch(fresh);
  }

  private firstTouch(id: string): void {
    const s = this.skin, t = this.el.ftoast;
    const purpose = purposeOf(s, id);
    t.innerHTML = `<b>${esc(uiText(s, "newType", { name: nameOf(s, id) }))}</b>${purpose ? `<span>${esc(purpose)}</span>` : ""}`;
    t.hidden = false;
    t.classList.remove("in");
    void t.offsetWidth;
    t.classList.add("in");
    if (this.ftoastTimer) clearTimeout(this.ftoastTimer);
    this.ftoastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  /** Tap to inspect: name and purpose of what is under the finger, for a couple of seconds. */
  private inspectAt(x: number, y: number): void {
    const s = this.session;
    if (!s || this.screen !== "playing") return;
    const hit = s.renderer.inspect(x, y);
    const card = this.el.inspect;
    if (!hit) { card.hidden = true; return; }
    const { name, purpose } = hit;
    card.innerHTML = `<b>${esc(name)}</b>${purpose ? `<span>${esc(purpose)}</span>` : ""}`;
    card.hidden = false;
    const r = this.el.stage.getBoundingClientRect();
    const w = Math.min(250, r.width - 24);
    card.style.width = `${w}px`;
    card.style.left = `${Math.max(12, Math.min(r.width - w - 12, x - w / 2))}px`;
    card.style.top = `${y > r.height * 0.45 ? Math.max(8, y - 96) : y + 28}px`;
    card.classList.remove("in");
    void card.offsetWidth;
    card.classList.add("in");
    if (this.inspectTimer) clearTimeout(this.inspectTimer);
    this.inspectTimer = setTimeout(() => { card.hidden = true; }, INSPECT_MS);
  }

  // ------------------------------------------------------------------ offline levels

  /** When online, cache every level of every pack (the whole set is well under 1 MB); refresh the count. */
  private async prefetch(): Promise<void> {
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      await this.refreshLevels();
      await prefetchLevels(this.levels);
      void this.reportSupply();
    }
    this.offline = await offlineReady(this.levels);
    if (this.screen === "levels" || this.screen === "settings") this.paintOffline();
  }

  /** Pick up level batches published since launch; play order and earlier indices are unchanged. */
  private async refreshLevels(): Promise<void> {
    if (!this.deps.findLevels) return;
    try {
      const src = await this.deps.findLevels();
      const metas = await src.list();
      const added = metas.length - this.levels.length;
      if (added <= 0) return;
      this.source = src;
      this.levels = metas;
      if (this.screen === "levels") this.renderLevels();
      if (this.screen !== "playing") this.toast(esc(uiText(this.skin, "newLevels", { n: added })));
    } catch { /* offline or a bad pack: keep what we have */ }
  }

  /** Attempts to first clear: every finished attempt counts until the level is cleared. */
  private countTry(id: string): void {
    if (!this.progress.cleared[id]) this.progress.tries[id] = (this.progress.tries[id] ?? 0) + 1;
  }

  /** Ask for the next level batch when the published levels run low (shipped builds only). */
  private async reportSupply(): Promise<void> {
    const url = import.meta.env.VITE_PROGRESS_URL ?? (import.meta.env.PROD ? "/api/progress" : "off");
    if (url === "off" || typeof location === "undefined" || !/^https?:$/.test(location.protocol)) return;
    const published = this.levels.length; // in-game count: story levels plus pack levels, as the server counts
    const report = progressReport(this.levels, this.progress.cleared, (id) => this.starCount(id), this.progress.tries);
    await reportProgress(url, report, published, { engine: ENGINE_VERSION, content: CONTENT_VERSION });
  }

  private offlineLine(): string {
    if (this.offline < 0) return "";
    const s = this.skin, n = this.offline, total = this.levels.length;
    if (n <= 0) return uiText(s, "offlineNone");
    return n >= total ? uiText(s, "offlineAll", { n }) : uiText(s, "offlineSome", { n, total });
  }

  private paintOffline(): void {
    for (const el of this.el.app.querySelectorAll<HTMLElement>("[data-offline]")) el.textContent = this.offlineLine();
  }

  // ------------------------------------------------------------------ screens

  /** A new build is waiting: offer it now when no level is in progress, else at the next menu. */
  offerUpdate(info: ReleaseInfo | null = null): void {
    this.updateReady = true;
    this.release = info ?? this.release;
    if ((this.screen === "title" || this.screen === "levels") && !this.session) {
      this.updateNotice();
      if (this.screen === "title") this.renderTitle();
    }
  }

  /** The inline first-paint poster (index.html): fades out once the title video plays, at 8 s, or as soon as another screen shows. */
  private dropBootPoster(): void {
    const el = this.el.app.ownerDocument.getElementById("boot-poster");
    if (!el) return;
    el.classList.add("off");
    setTimeout(() => el.remove(), 600);
  }

  private show(screen: Screen): void {
    const prev = this.screen;
    this.screen = screen;
    if (screen !== "title") this.dropBootPoster();
    for (const [k, el] of Object.entries(this.el.ov)) el.hidden = k !== screen;
    this.input.enabled = screen === "playing";
    if (screen !== "playing") this.input.release();
    this.el.debug.hidden = !this.settings.debug || !this.session;
    this.el.app.classList.toggle("nohud", !this.session || screen === "title" || screen === "levels" || screen === "unsupported");
    this.el.app.classList.toggle("introducing", screen === "intro");
    if (screen !== "playing") this.hud.closeBubble();
    if (screen !== "playing") this.el.inspect.hidden = true;
    if ((screen === "title" || screen === "levels") && this.updateReady && !this.updateNoticed) this.updateNotice();
    if (screen === "title") this.renderTitle();
    else this.title?.stop();
    if (screen === "levels") { this.renderLevels(); void this.refreshLevels(); }
    if (screen === "settings") { this.settingsFrom = prev === "settings" ? this.settingsFrom : prev; this.renderSettings(); }
    if (screen === "unsupported") this.renderUnsupported();
    if (screen === "playing") { this.session?.stepper.reset(); this.last = performance.now(); }
  }

  private renderTitle(): void {
    const ov = this.el.ov["title"]!, s = this.skin;
    const words = uiText(s, "wordmark").split(" ");
    const cleared = this.levels.filter((l) => this.progress.cleared[l.id]).length;
    const next = nextLevel(this.levels, this.progress);
    ov.innerHTML = `
      <div class="title-wrap">
        <div class="wordmark" aria-label="${esc(uiText(s, "wordmark"))}">
          <span class="wm-top">${esc(words[0] ?? "")}</span>
          <span class="wm-bot">${esc(words.slice(1).join(" "))}</span>
        </div>
        <div class="skin-name">${esc(s.name)}</div>
        <p class="tagline">${esc(s.tagline)}</p>
        <div class="stack">
          <button class="go big play" data-a="play"><span>${esc(uiText(s, "play"))}</span>${next ? `<small>${esc(uiText(s, "levelWord"))} ${next.index + 1}</small>` : ""}</button>
          <div class="row"><button data-a="levels">${esc(uiText(s, "levels"))}${this.levels.length ? ` <small class="count">${cleared}/${this.levels.length}</small>` : ""}</button><button data-a="settings">${esc(uiText(s, "settings"))}</button></div>
        </div>
        ${this.updateReady ? `<button class="small" data-a="update">${esc(uiText(s, "updateNow"))}</button>` : ""}
      </div>`;
    if (!this.title) this.title = new TitleBackdrop(ov, this.skin, (code, retried) => this.reporter?.emit("lifecycle", { what: "title_video_error", code, retried, screen: "title" }), () => { this.titleGate.open(); this.dropBootPoster(); });
    else this.title.attach();
    this.title.start();
    this.wire(ov, {
      play: () => { const m = nextLevel(this.levels, this.progress); if (m) void this.openLevel(m); else this.show("levels"); },
      levels: () => this.show("levels"),
      settings: () => this.show("settings"),
      update: () => { this.deps.applyUpdate?.(); },
    });
  }

  private titleOf(l: LevelMeta): { name: string; own: boolean } {
    const s = this.skin;
    const own = levelTitle(s, { id: l.id, goal: l.goalType, modules: l.modules, text: l.text });
    return own ? { name: own, own: true } : { name: l.title || nameOf(s, `goal.${l.goalType}`), own: !!l.title };
  }

  private renderLevels(): void {
    const ov = this.el.ov["levels"]!, s = this.skin;
    const next = nextLevel(this.levels, this.progress)?.id;
    const tile = (l: LevelMeta): string => {
      const cleared = !!this.progress.cleared[l.id];
      const open = isUnlocked(this.levels, l, this.progress, this.settings.debug);
      const best = this.progress.best[l.id];
      const stars = this.starCount(l.id);
      const skipped = !cleared && !!this.progress.skipped[l.id];
      const sub = skipped ? esc(uiText(s, "skipped"))
        : cleared
        ? `<span class="stars" aria-label="${esc(uiText(s, "stars", { n: stars || 1 }))}">${starText(stars || 1, starTotalOf(l))}</span>${best !== undefined ? `<span class="t">${esc(formatTicks(best))}</span>` : ""}`
        : open ? esc(uiText(s, "notPlayed")) : `<span class="lock" aria-hidden="true"></span>${esc(uiText(s, "locked"))}`;
      return `<button class="lvtile${cleared ? " cleared" : ""}${skipped ? " skipped" : ""}${open ? "" : " locked"}${l.id === next ? " next" : ""}" data-id="${esc(l.id)}" ${open ? "" : "disabled"}>
        <span class="num">${l.index + 1}</span>${l.family ? `<span class="fams">${[l.family, l.secondary].filter((f): f is string => !!f).map((f) => familyIcon(f, uiText(s, `family_${f}`))).join("")}</span>` : ""}
        <span class="name">${esc(this.titleOf(l).name)}</span>
        <span class="sub">${sub}</span>
      </button>`;
    };
    const body = chapters(this.levels, 10).map((c) => `<h3 class="chapter">${esc(uiText(s, "chapter", { n: c.n }))}</h3><div class="lvgrid">${c.levels.map(tile).join("")}</div>`).join("");
    ov.innerHTML = `<div class="card wide levels-card">
      <div class="card-head"><h2>${esc(uiText(s, "levels"))}</h2><button data-a="back" class="small">${esc(uiText(s, "back"))}</button></div>
      <p class="note offline" data-offline>${esc(this.offlineLine())}</p>
      <div class="lvscroll">${body || `<p>No levels found.</p>`}</div>
    </div>`;
    this.wire(ov, { back: () => this.show("title") });
    for (const b of ov.querySelectorAll<HTMLButtonElement>(".lvtile")) {
      b.addEventListener("click", () => { const m = this.levels.find((l) => l.id === b.dataset["id"]); if (m) void this.openLevel(m); });
    }
    ov.querySelector<HTMLElement>(".lvtile.next")?.scrollIntoView?.({ block: "center" });
  }

  /** Stars earned on a level: the best-ever set of objectives, or a legacy count. */
  private starCount(id: string): number {
    const total = starTotalOf(this.levels.find((l) => l.id === id));
    return Math.min(total, Math.max(this.progress.starSet[id]?.length ?? 0, this.progress.stars[id] ?? 0));
  }

  /** Leave Settings for where it was opened from: back into the paused level, else the title. */
  private leaveSettings(): void {
    const s = this.session, from = this.settingsFrom;
    if (s && !s.ended) this.show(from === "intro" ? "intro" : "playing");
    else if (s && from === "result") this.show("result");
    else this.show("title");
  }

  private renderSettings(): void {
    const ov = this.el.ov["settings"]!, s = this.skin;
    this.resetArmed = false;
    const paused = !!this.session && !this.session.ended && this.settingsFrom === "playing";
    const tab = this.settingsTab;
    const tabs = `<div class="tabs" role="tablist">${(["settings", "guide"] as const).map((k) => `<button role="tab" aria-selected="${tab === k}" class="${tab === k ? "on" : ""}" data-tab="${k}">${esc(uiText(s, k === "settings" ? "tabSettings" : "tabGuide"))}</button>`).join("")}</div>`;
    const head = `<div class="card-head"><h2>${esc(uiText(s, paused ? "paused" : "settings"))}</h2><button data-a="back" class="small${paused ? " go" : ""}">${esc(uiText(s, paused ? "resume" : "back"))}</button></div>`;
    ov.innerHTML = `<div class="card settings-card">${head}${tabs}<div class="tabbody">${tab === "guide" ? this.guideHtml() : this.settingsHtml()}</div></div>`;
    this.wire(ov, {
      back: () => this.leaveSettings(),
      export: () => { void this.deps.telemetry.exportFile(); },
      resetId: () => {
        this.settings.installId = randomId();
        void this.deps.store.setSettings(this.settings);
        const b = ov.querySelector<HTMLButtonElement>('[data-a="resetId"]');
        if (b) { b.textContent = uiText(s, "resetPlayDataIdDone"); b.disabled = true; }
      },
      reset: () => {
        const resetBtn = ov.querySelector<HTMLButtonElement>('[data-a="reset"]');
        if (!resetBtn) return;
        if (!this.resetArmed) { this.resetArmed = true; resetBtn.textContent = uiText(s, "resetConfirm"); resetBtn.classList.add("armed"); return; }
        this.progress = structuredClone(DEFAULT_PROGRESS);
        void this.deps.store.setProgress(this.progress);
        this.resetArmed = false;
        resetBtn.textContent = uiText(s, "resetDone");
        resetBtn.classList.remove("armed");
        resetBtn.disabled = true;
      },
    });
    for (const b of ov.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
      b.addEventListener("click", () => { this.settingsTab = b.dataset["tab"] as "settings" | "guide"; this.renderSettings(); });
    }
    for (const inp of ov.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-k]")) {
      inp.addEventListener("change", () => {
        const k = inp.dataset["k"] as keyof Settings;
        const val = inp instanceof HTMLInputElement && inp.type === "checkbox" ? inp.checked : inp.value;
        (this.settings as unknown as Record<string, unknown>)[k] = k === "timeTargetPct" ? normalizeTimeTargetPct(val) : val;
        this.applySettings();
        void this.deps.store.setSettings(this.settings);
        if (k === "newPlayer") this.reporter?.emit("new_player", { answer: val });
        if (k === "haptics" && val) this.haptics.play({ t: "built" } as SimEvent);
        if (k === "sound" && val) { this.synth.unlock(); this.synth.play("coin"); }
      });
    }
    if (tab === "guide") void this.paintThumbs(ov);
  }

  private settingsHtml(): string {
    const s = this.skin, st = this.settings;
    const toggle = (k: "haptics" | "sound" | "guide" | "stuckArrow", label: string): string =>
      `<label class="set"><span>${esc(label)}</span><input type="checkbox" data-k="${k}" ${st[k] ? "checked" : ""}></label>`;
    return `${toggle("haptics", uiText(s, "settingsHaptics"))}
      ${toggle("sound", uiText(s, "settingsSound"))}
      ${toggle("guide", uiText(s, "settingsGuide"))}
      ${toggle("stuckArrow", uiText(s, "settingsStuckArrow"))}
      <label class="set"><span>${esc(uiText(s, "settingsTimeTarget"))}</span>
        <select data-k="timeTargetPct">${TIME_TARGET_STEPS.map((p) => `<option value="${p}" ${st.timeTargetPct === p ? "selected" : ""}>${p}%</option>`).join("")}</select></label>
      <label class="set"><span>${esc(uiText(s, "settingsQuality"))}</span>
        <select data-k="quality">${(["auto", "low", "medium", "high"] as const).map((q) => `<option value="${q}" ${st.quality === q ? "selected" : ""}>${esc(uiText(s, `quality_${q}`))}</option>`).join("")}</select></label>
      <label class="set"><span>Mode (from Level 11)</span>
        <select data-k="mode">${MODES.map((m) => `<option value="${m}" ${(st.mode ?? "cadet") === m ? "selected" : ""}>${MODE_LABEL[m]}</option>`).join("")}</select></label>
      <label class="set"><span>${esc(uiText(s, "settingsNewPlayer"))}</span>
        <select data-k="newPlayer">${(["new", "returning", "skip"] as const).map((v) => `<option value="${v}" ${st.newPlayer === v ? "selected" : ""}>${esc(uiText(s, `newPlayer_${v}`))}</option>`).join("")}</select></label>
      <p class="note offline" data-offline>${esc(this.offlineLine())}</p>
      <p class="note">${esc(uiText(s, "playDataNote"))}</p>
      ${this.session && !this.session.ended ? "" : `<button data-a="export" class="wide-btn">${esc(uiText(s, "exportTelemetry"))}</button>
      <button data-a="resetId" class="wide-btn">${esc(uiText(s, "resetPlayDataId"))}</button>
      <button data-a="reset" class="wide-btn danger">${esc(uiText(s, "resetProgress"))}</button>`}
      <p class="note">v${ENGINE_VERSION} · content ${CONTENT_VERSION}${this.deps.store.persistent ? " · storage persistent" : ""}${st.probeFps !== null ? ` · ${st.probeFps} fps probe` : ""}</p>`;
  }

  /** Field guide: every discovered type with its icon, name and purpose. */
  private guideHtml(): string {
    const s = this.skin;
    const ids = Object.keys(this.progress.discovered)
      .filter((id) => s.names[id] && purposeOf(s, id))
      .sort((a, b) => guideOrder(a) - guideOrder(b) || nameOf(s, a).localeCompare(nameOf(s, b)));
    if (!ids.length) return `<p class="guide-empty">${esc(uiText(s, "guideEmpty"))}</p>`;
    return `<p class="note">${esc(uiText(s, "guideCount", { n: ids.length }))}</p><ul class="guide">${ids.map((id) => {
      const th = this.thumbs.get(id);
      return `<li data-id="${esc(id)}"><span class="gicon" style="--c:${guideColor(s, id)}">${th ? `<img src="${th}" alt="">` : `<i>${esc(nameOf(s, id).charAt(0))}</i>`}</span><span class="gtext"><b>${esc(nameOf(s, id))}</b><small>${esc(purposeOf(s, id))}</small></span></li>`;
    }).join("")}</ul>`;
  }

  /** The scrap chip shows a rendered scrap bale (the same model as the pickups), made once. */
  private async paintScrapChip(): Promise<void> {
    const id = "res.salvage";
    if (!this.thumbs.has(id)) { const got = await thumbnails([id], this.skin, 52); this.thumbs.set(id, got.get(id) ?? ""); }
    const url = this.thumbs.get(id);
    if (url) this.hud.setScrapIcon(url);
  }

  /** Small 3D renders for the field guide, made once per type and swapped in when ready. */
  private async paintThumbs(ov: HTMLElement): Promise<void> {
    const want = Object.keys(this.progress.discovered).filter((id) => !this.thumbs.has(id));
    if (want.length) {
      const got = await thumbnails(want, this.skin, 96);
      for (const id of want) this.thumbs.set(id, got.get(id) ?? "");
    }
    for (const li of ov.querySelectorAll<HTMLElement>(".guide li[data-id]")) {
      const url = this.thumbs.get(li.dataset["id"]!);
      const icon = li.querySelector(".gicon");
      if (url && icon && !icon.querySelector("img")) icon.innerHTML = `<img src="${url}" alt="">`;
    }
  }

  /** No WebGL: a friendly card in the skin's look instead of the game. */
  private renderUnsupported(): void {
    const ov = this.el.ov["unsupported"]!, s = this.skin;
    const words = uiText(s, "wordmark").split(" ");
    ov.innerHTML = `<div class="title-wrap">
        <div class="wordmark" aria-label="${esc(uiText(s, "wordmark"))}">
          <span class="wm-top">${esc(words[0] ?? "")}</span>
          <span class="wm-bot">${esc(words.slice(1).join(" "))}</span>
        </div>
        <div class="card center unsupported"><h2>${esc(uiText(s, "unsupportedTitle"))}</h2><p>${esc(uiText(s, "unsupportedBody"))}</p></div>
      </div>`;
    new TitleBackdrop(ov, this.skin).start();
  }

  private wire(root: HTMLElement, actions: Record<string, () => void>): void {
    for (const b of root.querySelectorAll<HTMLElement>("[data-a]")) {
      const fn = actions[b.dataset["a"]!];
      if (fn) b.addEventListener("click", fn);
    }
  }

  // ------------------------------------------------------------------ levels

  /** Modules seen in levels before this one, so intro tips cover only what is new. */
  private seenBefore(meta: LevelMeta): Set<string> {
    const seen = new Set<string>();
    for (const l of this.levels) if (l.index < meta.index) for (const m of l.modules) seen.add(m);
    return seen;
  }

  /** `retrying`: from the story's Try again prompt, which may restart closer in (StoryLevel.retryFrom). */
  private async openLevel(meta: LevelMeta, retrying = false): Promise<void> {
    this.endSession();
    if (needsPicker(meta.index, this.settings.mode)) {
      this.settings.mode = await this.askMode();
      void this.deps.store.setSettings(this.settings);
      this.reporter?.emit("lifecycle", { what: "mode_pick", mode: this.settings.mode, levelId: meta.id });
    }
    let mode = effectiveMode(meta.id, meta.index, this.settings.mode, this.progress);
    const isStory = !!this.skin.story?.levels[meta.id];
    let version = "base";
    const retryFrom = retrying ? this.skin.story?.levels[meta.id]?.retryFrom : undefined;
    let manifest: Manifest, sim: Sim;
    try {
      manifest = await this.source.load(meta.id);
      if (!isStory && isVeteranTrial(manifest, mode) && !(await this.askVeteran(meta.id))) mode = "pilot";
      if (!isStory) ({ manifest, version } = levelForMode(manifest, mode));
      manifest = applyTimeTarget(manifest, this.settings.timeTargetPct);
      if (retryFrom) manifest = { ...manifest, start: [retryFrom[0], retryFrom[1]] };
      sim = createSim(manifest);
    } catch (err) {
      this.showError(meta, err);
      return;
    }
    const renderer = await this.makeRenderer();
    if (!renderer) return;
    const coach = new Coach(sim.compiled.manifest.modules, this.progress.coach, undefined, !!sim.compiled.gate);
    this.session = {
      meta, mode, version, manifest: sim.compiled.manifest, sim, renderer, cam: createCamera(), stepper: new FixedStepper(), coach, director: null, ended: false,
      earned: 0, lastCurrency: sim.state.currency, wavesCleared: 0, lifeMin: sim.state.meters.lifeline, played: 0,
      guide: null, guideOn: false, guideTarget: null, stuck: new StuckTimer(), overview: null, log: [],
    };
    this.attachRenderer(this.session, renderer);
    if (!this.session) return;
    const attempt = (this.progress.tries[meta.id] ?? 0) + 1;
    this.reporter?.levelStart(meta.id, attempt, { mode, version });
    this.reporter?.startRecords(meta.id, sim, { attempt, mode, version, timeTarget: this.settings.timeTargetPct, ...(retryFrom ? { startAt: [retryFrom[0], retryFrom[1]] as [number, number] } : {}) });
    if (TEST_BUILD) {
      this.session.stepper.speed = this.testSpeed;
      // ?wave=N: a defend level opens with the bot's build-up played, at the tick wave N starts (story levels keep their beats)
      const want = startWaveParam(location.search);
      if (want !== null && !this.skin.story?.levels[meta.id]) this.skipToWave(this.session, want);
    }
    this.startGuide(this.session);
    this.progress.current = meta.id;
    void this.deps.store.setProgress(this.progress);
    const t = levelText(this.session.manifest, this.skin, meta.index, this.seenBefore(meta));
    const named = !!levelTitle(this.skin, this.session.manifest);
    // the number fits beside the goals on every phone; the name lives on the intro card and in the menu
    this.el.lvlName.textContent = uiText(this.skin, "levelShort", { n: meta.index + 1 });
    this.el.lvlName.setAttribute("aria-label", named ? `${uiText(this.skin, "levelWord")} ${meta.index + 1} · ${t.title}` : t.title);
    this.hud.reset(sim.state.currency, this.scrapLevel(this.session.manifest));
    if (this.scrapLevel(this.session.manifest)) void this.paintScrapChip();
    const sess = this.session;
    sess.director = this.storyDirector(sess, !!retryFrom);
    sess.stage = this.storyStage(sess);
    // a film played over this level's own set loads its models now, not as one long frame when it first plays
    warmFilms(fallFilms(this.skin.story?.levels[meta.id]));
    const openAt = retryFrom ? undefined : this.skin.story?.levels[meta.id]?.openAt;
    if (openAt) { sess.cam.x = openAt[0]; sess.cam.y = openAt[1]; sess.cam.follow = false; sess.renderer.sync(sim.state, 0, sess.cam); }
    this.introStep = 0;
    const straightIn = !!sess.director && !sess.director.keepsIntro;
    if (straightIn) this.el.ov["intro"]!.textContent = ""; else this.renderIntro(t);
    this.show("intro");
    // the level-start cinematic covers the intro card and cross-fades out into it (first play only)
    const pre = cinematicFor(meta.id, "before", this.progress.cinematics);
    if (pre) await this.cinematic(pre);
    if (straightIn && this.session === sess && this.screen === "intro") this.show("playing");
    void this.prefetch();
  }

  private storyStage(s: Session): StoryStage | null {
    const story = this.skin.story, present = s.renderer.story();
    if (!s.director || !story || !present) return null;
    return new StoryStage(story, s.director, present, (p, h) => s.renderer.worldToScreen(p, h), this.el.ftoast.parentElement!, this.skin.palette.guideLight, this.skin.palette.ridgeRed, () => this.groundW(s), (k) => s.renderer.characterHead(k));
  }

  /** A world point on screen (inside the stage rectangle grown by `margin` of its size; a negative margin shrinks it). */
  private inFrame(s: Session, p: { x: number; y: number }, margin: number): boolean {
    const r = this.el.stage.getBoundingClientRect(), q = s.renderer.worldToScreen(p);
    const mx = r.width * margin, my = r.height * margin;
    return q.x >= -mx && q.x <= r.width + mx && q.y >= -my && q.y <= r.height + my;
  }

  /** Ground width across the screen now: the family's view width over the camera zoom (KILN's size, S40). */
  private groundW(s: Session): number { return viewWFor(s.manifest.family) / (s.cam.zoom || 1); }

  private storyDirector(s: Session, fromRetrySpot: boolean): StoryDirector | null {
    const id = s.meta.id;
    if (TEST_BUILD) s.presentLog = new PresentLog({
      shown: (k) => s.renderer.shown(k),
      castKey: (w, st) => s.director?.castKey(w, st) ?? null,
      customerOf: (w) => s.director?.customerOf(w) ?? null,
    }, () => performance.now());
    return directorFor(this.skin, id, this.el.ftoast.parentElement!, {
      cam: s.cam,
      entityAt: (eid) => {
        const ents = s.manifest.entities as unknown as { id?: string; type: string; at?: number[]; rect?: number[] }[];
        const e = ents.find((x) => x.id === eid);
        // a capture is where the sim has it (a boss may have carried it off; ids follow the manifest's capture order)
        if (e?.type.startsWith("capture.")) {
          const c = s.sim.state.captures.find((x) => x.id === ents.filter((y) => y.type.startsWith("capture.")).indexOf(e));
          if (c) return { x: c.pos.x / FP, y: c.pos.y / FP };
        }
        if (e?.at) return { x: e.at[0]!, y: e.at[1]! };
        return e?.rect ? { x: e.rect[0]! + e.rect[2]! / 2, y: e.rect[1]! + e.rect[3]! / 2 } : null;
      },
      padCost: (pid, st) => { const e = s.sim.compiled.entityById[pid]; return e && (e.type === "pad.hire" || e.type === "pad.build") ? padCost(st, s.sim.compiled, e) : null; },
      entityGone: (eid) => {
        const ents = s.manifest.entities as unknown as { id?: string; type: string }[];
        const e = ents.find((x) => x.id === eid);
        if (!e?.type.startsWith("capture.")) return false;
        const c = s.sim.state.captures.find((x) => x.id === ents.filter((y) => y.type.startsWith("capture.")).indexOf(e));
        return !c || c.state === "towed" || c.state === "releasing";
      },
      film: async (f) => { if (filmDue(f, this.progress.cinematics)) await this.cinematic(f); },
      // filmed in the level, every time (it is play, not a film); the film stands in when the models are missing
      fall: async (o) => {
        const ok = (await s.renderer.story()?.fall(o)) ?? false;
        if (!ok && o.film && filmDue(o.film, this.progress.cinematics)) await this.cinematic(o.film as CinematicId);
      },
      ...(s.presentLog ? { note: (n) => { if ("fired" in n) s.presentLog!.cue(n.fired, s.sim.state); } } : {}),
      kneel: async (at) => { await s.renderer.story()?.kneel({ at }); },
      inFrame: (p, margin) => this.inFrame(s, p, margin ?? 0.04),
      drawnAt: (k) => { const a = s.renderer.story()?.actorAt(k); return a ? { x: a.x, y: a.z } : null; },
      entryFrom: (to, from) => {
        // walk the ray from the spot toward the figure's home out to just past the screen edge
        const far = Math.hypot(from.x - to.x, from.y - to.y);
        if (far < 1) return null;
        const at = (d: number): { x: number; y: number } => ({ x: to.x + ((from.x - to.x) * d) / far, y: to.y + ((from.y - to.y) * d) / far });
        let lo = 0, hi = far;
        for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (this.inFrame(s, at(mid), 0.06)) lo = mid; else hi = mid; }
        return at(Math.min(far, hi));
      },
      inset: (f) => { void playCinematic(this.el.app, f as CinematicId, { scene: this.skin.story?.scenes?.[f], inset: true }); },
      retry: () => void this.openLevel(s.meta, true),
      goalSettled: (label, done) => {
        this.synth.play(done ? "star" : "miss");
        if (done) this.starToast(uiText(this.skin, "starEarned"), label);
      },
    // only a level already cleared is a replay: a retry after a loss keeps its beats and every line.
    // While REPLAY_FILMS is on, a cleared level keeps its beats too, so its films and camera moves play again.
    }, !!this.progress.cleared[id] && !REPLAY_FILMS, fromRetrySpot, (key) => {
      const spirit = Object.values(this.skin.story?.speakers ?? {}).some((sp) => sp.portrait === key && sp.spirit);
      return spirit ? s.renderer.spiritPortrait(this.el.ftoast.ownerDocument.createElement("canvas")) : null;
    });
  }

  /** Play a cinematic full-screen once: ended or skipped saves it as seen; an error or stall just continues. */
  private async cinematic(id: CinematicId, force = false): Promise<void> {
    const t0 = performance.now();
    const r = await playCinematic(this.el.app, id, { skipLabel: uiText(this.skin, "skip"), scene: this.skin.story?.scenes?.[id], look: this.session?.renderer.liveLook() ?? null });
    if (!force) this.reporter?.emit("film", { film: id, watchedS: Math.round((performance.now() - t0) / 100) / 10, result: r, skipped: r === "skipped" });
    if (r === "failed" || force) return;
    this.progress.cinematics[id] = FILM_VERSIONS[id];
    void this.deps.store.setProgress(this.progress);
  }

  /** Dev hook: play a cinematic now whether or not it was seen, without saving it as seen. */
  debugCinematic(id: CinematicId): Promise<void> { return this.cinematic(id, true); }

  /**
   * The level intro: its goals one at a time, each as a large icon with its full sentence while its
   * place in the HUD is outlined (Doug, 2026-10-25). A tap shows the next; after the last, play
   * starts. Each tap first slides the icon into that slot (R5 #24). The first card also names the level. A mechanic new to
   * the player is coached by KILN as play begins (kilnintro.ts), so the cards carry no tips.
   */
  private renderIntro(t: { title: string; goal: string; tips: string[] }): void {
    const ov = this.el.ov["intro"]!, s = this.skin, sess = this.session!, meta = sess.meta;
    const tokens = goalTokens(sess.sim.state, sess.manifest, sess.sim.compiled, s);
    const steps = tokens.length ? tokens.map((k) => ({ icon: goalIcon({ ...k, state: "open" }, 96), say: k.label })) : [{ icon: "", say: t.goal }];
    const i = Math.min(this.introStep, steps.length - 1), step = steps[i]!, last = i === steps.length - 1;
    const best = this.progress.best[meta.id];
    const stars = this.starCount(meta.id);
    const head = i === 0 ? `<div class="lbl">${esc(uiText(s, "levelWord"))} ${meta.index + 1} / ${this.levels.length}${best !== undefined ? ` · ${esc(uiText(s, "best"))} ${formatTicks(best)}` : ""}${stars ? ` · <span class="stars">${starText(stars, starTotalOf(meta))}</span>` : ""}</div><h2>${esc(t.title)}</h2>` : "";
    const tips = i === 0 && meta.index === 0 ? `<p class="how">${esc(uiText(s, "howTo"))}</p>` : "";
    ov.innerHTML = `<div class="gintro">${head}<div class="gicon">${step.icon}</div><p class="gsay">${esc(step.say)}</p>${tips}
      <p class="gtap"><span class="dots">${steps.map((_, k) => `<i class="${k === i ? "on" : ""}"></i>`).join("")}</span>${esc(uiText(s, last ? "introPlay" : "introNext"))}</p></div>`;
    const advance = (): void => {
      if (!this.session || this.screen !== "intro") return;
      if (!last) { this.introStep = i + 1; this.renderIntro(t); return; }
      this.introStep = steps.length;
      this.show("playing");
      this.startKiln(this.session, () => { if (this.session === sess) this.startOverview(sess); });
    };
    this.updateHud(sess); // the card's slot must be there at once: its icon flies to it
    let skipSlide: (() => void) | null = null;
    ov.onclick = () => {
      if (skipSlide) { skipSlide(); return; } // a tap during the slide goes straight on
      skipSlide = this.slideGoalIcon(ov, i, advance);
    };
  }

  /** A goal card's icon flies to its slot in the HUD, then `done` runs. Returns a call that ends it early (null: no slide, already done). */
  private slideGoalIcon(ov: HTMLElement, slot: number, done: () => void): (() => void) | null {
    const icon = ov.querySelector<HTMLElement>(".gicon");
    const target = this.el.goals.children[slot];
    const still = ov.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!icon || !target || still || typeof icon.animate !== "function") { done(); return null; }
    const from = icon.getBoundingClientRect(), to = target.getBoundingClientRect();
    if (!from.width || !to.width) { done(); return null; }
    const fly = icon.cloneNode(true) as HTMLElement;
    fly.classList.add("gfly");
    Object.assign(fly.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    this.el.app.append(fly);
    icon.style.visibility = "hidden";
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const a = fly.animate([{ transform: "none" }, { transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})` }],
      { duration: 420, easing: "cubic-bezier(0.45, 0, 0.2, 1)", fill: "forwards" });
    let over = false;
    const end = (): void => {
      if (over) return;
      over = true;
      a.cancel();
      fly.remove();
      done();
    };
    a.onfinish = end;
    return end;
  }

  /** The menu under the level name: the goals in words with their state, all levels, resume. */
  private renderMenu(): void {
    const ov = this.el.ov["menu"]!, s = this.skin, sess = this.session!, meta = sess.meta;
    const t = levelText(sess.manifest, s, meta.index, this.seenBefore(meta));
    const tokens = goalTokens(sess.sim.state, sess.manifest, sess.sim.compiled, s);
    ov.innerHTML = `<div class="gmenu"><div class="lbl">${esc(uiText(s, "levelWord"))} ${meta.index + 1}</div><h2>${esc(t.title)}</h2>
      <ul class="mgoals">${tokens.map((k) => `<li class="${k.state}"><span class="mic">${goalIcon(k, 34)}</span><span>${esc(k.label)}</span></li>`).join("")}</ul>
      ${TEST_BUILD ? this.testRow(sess) : ""}
      <div class="row"><button data-a="levels">${esc(uiText(s, "allLevels"))}</button><button class="go" data-a="resume">${esc(uiText(s, "resume"))}</button></div></div>`;
    this.wire(ov, {
      levels: () => this.quitToLevels(true), resume: () => this.show("playing"),
      speed: () => { this.testSpeed = nextSpeed(this.testSpeed); sess.stepper.speed = this.testSpeed; this.renderMenu(); },
      lastwave: () => { this.skipToWave(sess, sess.sim.compiled.waves.length); this.show("playing"); },
    });
    ov.onclick = (e) => { if (e.target === ov) this.show("playing"); };
  }

  /** Test builds only: the menu's speed button and, on a level with waves still to come, a skip to the last wave. */
  private testRow(sess: Session): string {
    const cp = sess.sim.compiled, st = sess.sim.state;
    const skip = cp.waves.length > st.waves.idx && !sess.director ? `<button data-a="lastwave">Test: to wave ${cp.waves.length}</button>` : "";
    return `<div class="row"><button data-a="speed">Test: speed ${this.testSpeed}x</button>${skip}</div>`;
  }

  /** Test builds only: the reference bot plays until wave `n` starts, through the app's own tick (events, goals, end). */
  private skipToWave(s: Session, n: number): void {
    if (s.ended) return;
    runToWave(s.sim, n, (input) => this.stepOnce(s, input));
    s.stepper.reset();
    this.renderNow(s);
  }

  private disarmRetry(): void {
    if (this.retryArmed) clearTimeout(this.retryArmed);
    this.retryArmed = null;
    this.el.retryBtn.classList.remove("armed");
  }

  /** Defence levels pay with scrap the player carries: the HUD counts that instead of coins. */
  private scrapLevel(m: Manifest): boolean {
    return m.entities.some((e) => !!(e as { cost?: Record<string, number> }).cost?.["res.salvage"]);
  }

  private showError(meta: LevelMeta, err: unknown): void {
    const ov = this.el.ov["error"]!;
    const msg = err instanceof Error ? err.message : String(err);
    ov.innerHTML = `<div class="card"><h2>Level ${meta.index + 1} can't load</h2>
      <p>${esc(msg)}</p><p class="note">Engine ${ENGINE_VERSION}, content ${CONTENT_VERSION}; level pinned to ${esc(meta.engineVersion)} / ${esc(meta.contentVersion)}.</p>
      <button data-a="back">${esc(uiText(this.skin, "levels"))}</button></div>`;
    this.wire(ov, { back: () => this.show("levels") });
    this.show("error");
  }

  private quitToLevels(fromMenu = false): void {
    const s = this.session;
    if (s && !s.ended && (this.screen === "playing" || fromMenu)) {
      const quits = (this.progress.quits[s.meta.id] ?? 0) + 1;
      this.progress.quits[s.meta.id] = quits;
      this.countTry(s.meta.id);
      void this.deps.store.setProgress(this.progress);
      this.recordEnd(s, { outcome: "quit", reason: "quit", quits: quits - 1, stars: 0 });
    }
    this.endSession();
    this.show("levels");
  }

  /** KILN coaches each mechanic new to the player, one line at a time, before play starts; then `then` runs. */
  private startKiln(s: Session, then: () => void): void {
    const lines = kilnLines(s.manifest, this.skin, this.seenBefore(s.meta));
    if (!lines.length) { then(); return; }
    const kiln = this.skin.story?.speakers?.["kiln"];
    const portrait = (): LivePortrait | null => s.renderer.spiritPortrait(this.el.ftoast.ownerDocument.createElement("canvas"));
    const present = s.renderer.story();
    const cloud = kiln?.spirit && present ? new KilnCloud(present, () => this.groundW(s), () => heatOf(s.sim.state, s.sim.compiled)) : undefined;
    this.kiln = new KilnIntro(this.el.ftoast.parentElement!, lines, kiln?.name ?? "KILN", this.skin.story?.ui.tapToContinue ?? uiText(this.skin, "introNext"), kiln?.spirit ? portrait : undefined, () => { this.kiln = null; then(); }, cloud);
  }

  private endSession(): void {
    if (this.session) this.reporter?.abandon(this.session.sim.state.tick, this.gpuRow(this.session));
    this.kiln?.dispose();
    this.kiln = null;
    this.el.tapstart.hidden = true;
    this.disarmRetry();
    if (this.resultTimer) { clearTimeout(this.resultTimer); this.resultTimer = null; }
    this.session?.stage?.dispose();
    this.session?.director?.dispose();
    this.session?.renderer.dispose();
    this.session = null;
  }

  /** Play data for a finished attempt: its end, play shape and frame times (report.ts). */
  private recordEnd(s: Session, end: Omit<AttemptEnd, "ticks">): void {
    this.reporter?.levelEnd({ ...end, ticks: s.sim.state.tick }, this.gpuRow(s));
  }

  /** Canvas, pixel ratio and GPU counts for the play data; never lets a failed read lose the row. */
  private gpuRow(s: Session): GpuRow | null {
    try { const g = s.renderer.gpuFacts(); return g && { ...g }; } catch { return null; }
  }

  private finish(won: boolean, reason: string): void {
    const s = this.session;
    if (!s || s.ended) return;
    s.ended = true;
    s.renderer.setCoach(null);
    const id = s.meta.id, ticks = s.sim.state.tick;
    const prevBest = this.progress.best[id];
    let stars = 0;
    this.countTry(id);
    if (!won) { const step = recordFail(id, s.meta.index, this.settings.mode, this.progress); if (step) { s.stepOffer = step; this.reporter?.emit("lifecycle", { what: "step_offer", levelId: id, from: s.mode, to: step, fails: this.progress.fails[id] }); } }
    if (won) {
      recordWin(id, this.progress);
      this.progress.cleared[id] = true;
      delete this.progress.skipped[id];
      if (prevBest === undefined || ticks < prevBest) this.progress.best[id] = ticks;
      // stars are the sim's objectives done at level end; the saved set is the best-ever union
      stars = starsOf(s.sim.state);
      const set = new Set(this.progress.starSet[id] ?? []);
      for (const o of s.sim.state.objectives) if (o.done) set.add(o.id);
      this.progress.starSet[id] = [...set];
      this.progress.stars[id] = Math.max(this.progress.stars[id] ?? 0, set.size);
      const next = this.levels[s.meta.index + 1];
      if (next) this.progress.current = next.id;
    }
    void this.deps.store.setProgress(this.progress);
    this.recordEnd(s, { outcome: won ? "win" : "lose", reason, quits: this.progress.quits[id] ?? 0, stars });
    // let the confetti land before the card covers the stage
    const newBest = won && prevBest !== undefined && ticks < prevBest;
    const post = won ? cinematicFor(id, "afterWin", this.progress.cinematics) : null;
    const showResult = async (): Promise<void> => {
      if (post) await this.cinematic(post);
      if (this.session !== s) return;
      if (s.lateEnd) {
        const le = s.lateEnd;
        s.lateEnd = null;
        this.celebrate(s, le);
        await new Promise((r) => setTimeout(r, 1500)); // let the confetti land before the card covers the stage
        if (this.session !== s) return;
      }
      this.renderResult(won, reason, ticks, newBest, stars);
      this.show("result");
    };
    this.resultTimer = setTimeout(() => {
      this.resultTimer = null;
      if (!s.director?.holdResult(() => void showResult())) void showResult();
    }, won ? 1500 : 1000);
    if (won) void this.prefetch();
  }

  private renderResult(won: boolean, reason: string, ticks: number, newBest: boolean, stars: number): void {
    const ov = this.el.ov["result"]!, sk = this.skin, s = this.session!;
    const st = s.sim.state;
    const next = this.levels[s.meta.index + 1];
    const text = sk.text.reasons[won ? "goal" : reason] ?? sk.text.reasons["meter.lifeline"] ?? reason;
    const tip = won ? "" : sk.text.loseTips?.[reason] ?? "";
    const best = this.progress.best[s.meta.id];
    const pop = st.residents.filter((r) => COUNTS_AS_POP.has(r.status)).length;
    const stats: [string, string][] = [[uiText(sk, "statTime"), formatTicks(ticks)], [uiText(sk, "statEarned"), String(s.earned)], [uiText(sk, "statColonists"), String(pop)]];
    if (st.stats.sold > 0) stats.push([uiText(sk, "statSold"), String(st.stats.sold)]);
    if (s.sim.compiled.waves.length) stats.push([uiText(sk, "statRaids"), `${s.wavesCleared}/${s.sim.compiled.waves.length}`]);
    const rows = liveObjectives(st, s.manifest, sk);
    const objList = won && rows.length ? `<ul class="objlist">${rows.map((o) => `<li class="${o.done ? "on" : "missed"}">${iconSvg(o.icon)}<span class="otxt">${esc(s.director?.goalLabel(o.id) ?? o.label)}</span><span class="omark">${o.done ? "\u2713" : esc(uiText(sk, "starMissed"))}</span><span class="ost">\u2605</span></li>`).join("")}</ul>` : "";
    const starRow = won ? `<div class="starrow" aria-label="${esc(uiText(sk, "stars", { n: stars }))}">${Array.from({ length: starTotalOf(s.meta) }, (_, k) => k + 1).map((i, _k, all) => `<span class="star${i <= stars ? " on" : ""}${all.length > 3 ? " many" : ""}" style="animation-delay:${0.2 + i * 0.18}s">★</span>`).join("")}</div>` : "";
    ov.innerHTML = `<div class="card center result ${won ? "won" : "lost"}">
      ${won ? starRow : `<div class="badge">!</div>`}
      <h2>${esc(uiText(sk, won ? "win" : "lose"))}</h2>
      <p>${esc(text)}</p>
      ${objList}
      <div class="stats">${stats.map(([k, v], i) => `<div class="stat-cell" style="animation-delay:${0.15 + i * 0.08}s"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("")}</div>
      ${won && best !== undefined ? `<p class="bestline">${newBest ? `<span class="newbest">${esc(uiText(sk, "newBest"))}</span> ` : ""}${esc(uiText(sk, "best"))} ${formatTicks(best)}</p>` : ""}
      ${s.stepOffer ? `<div class="stepoffer"><h3>Want to try an easier difficulty?</h3><p>You have had ${MISSION_CONTROL_FAILS} tries here. Drop to ${esc(MODE_LABEL[s.stepOffer])} for this level? You keep your progress.</p>
        <div class="row"><button data-a="stepno">Keep ${esc(MODE_LABEL[s.mode])}</button><button data-a="stepyes" class="go">Drop to ${esc(MODE_LABEL[s.stepOffer])}</button></div></div>` : ""}
      ${tip ? `<p class="tip"><b>${esc(uiText(sk, "tipLabel"))}:</b> ${esc(tip)}</p>` : ""}
      <div class="rate"><span>${esc(uiText(sk, "rateQuestion"))}</span>
        <button class="thumb" data-a="up" aria-label="${esc(uiText(sk, "rateYes"))}">${esc(uiText(sk, "rateUp"))}</button>
        <button class="thumb" data-a="down" aria-label="${esc(uiText(sk, "rateNo"))}">${esc(uiText(sk, "rateDown"))}</button></div>
      <div class="chips" hidden>${RATE_CHIPS.map((c) => `<button class="chip" data-chip="${c}">${esc(uiText(sk, `chip_${c}`))}</button>`).join("")}</div>
      <div class="row">
        <button data-a="levels">${esc(uiText(sk, "levels"))}</button>
        <button data-a="retry" class="${won && next ? "" : "go"}">${esc(uiText(sk, "retry"))}</button>
        ${won && next ? `<button data-a="next" class="go">${esc(uiText(sk, "next"))}</button>` : ""}
      </div>
    </div>`;
    this.wire(ov, {
      levels: () => { this.endSession(); this.show("levels"); },
      stepyes: () => { if (!s.stepOffer) return; acceptStep(s.meta.id, s.stepOffer, this.progress); this.stepAnswer(s, "accept"); },
      stepno: () => { refuseStep(s.meta.id, this.progress); this.stepAnswer(s, "refuse"); },
      retry: () => void this.openLevel(s.meta),
      next: () => { if (next) void this.openLevel(next); },
    });
    this.wireRating(ov);
  }

  /** "Good level?" on the result card: one tap, never in the way; a thumbs-down offers optional reasons. */
  private wireRating(ov: HTMLElement): void {
    const chipsEl = ov.querySelector<HTMLElement>(".chips"), picked = new Set<string>();
    let thumb: "up" | "down" | null = null;
    const send = (): void => { if (thumb) this.reporter?.rate(thumb, [...picked]); };
    const set = (t: "up" | "down"): void => {
      thumb = t;
      for (const b of ov.querySelectorAll<HTMLElement>(".thumb")) b.classList.toggle("on", b.dataset["a"] === t);
      if (chipsEl) chipsEl.hidden = t !== "down";
      if (t === "up") picked.clear();
      send();
    };
    this.wire(ov, { up: () => set("up"), down: () => set("down") });
    for (const c of ov.querySelectorAll<HTMLButtonElement>(".chip")) {
      c.addEventListener("click", () => {
        const id = c.dataset["chip"]!;
        if (picked.has(id)) picked.delete(id); else picked.add(id);
        c.classList.toggle("on", picked.has(id));
        send();
      });
    }
  }

  /** Called by main.ts for uncaught errors and rejections. */
  reportError(msg: string): void { this.reporter?.error(msg, this.screen); }

  /** R5 #21: the main goal is out of reach. The level stays open: the player may still want to look around. */
  private askDeadEnd(s: Session): void {
    s.deadEndAsked = true;
    const ov = this.el.ov["result"]!, sk = this.skin;
    ov.innerHTML = `<div class="card center result lost"><h2>${esc(uiText(sk, "deadEndTitle"))}</h2><p>${esc(uiText(sk, "deadEndBody"))}</p>
      <div class="row"><button data-a="keep">${esc(uiText(sk, "keepPlaying"))}</button><button data-a="retry" class="go">${esc(uiText(sk, "restart"))}</button></div></div>`;
    this.wire(ov, { keep: () => this.show("playing"), retry: () => void this.openLevel(s.meta) });
    this.show("result");
  }

  /** R5 #12: the Help sheet over a paused level. Skip is for generated pack levels the player has not cleared, never story levels. */
  private renderHelp(): void {
    const s = this.session!, sk = this.skin, ov = this.el.ov["help"]!, id = s.meta.id;
    if (!s.guide) void Guide.create(s.manifest, s.sim.compiled).then((g) => { if (this.session === s) { s.guide = g; if (this.screen === "help") this.renderHelp(); } });
    const step = s.guide?.update(s.sim.state, sk)?.text;
    const lines = [...s.log].reverse();
    const canSkip = s.manifest.guide !== "always" && !this.progress.cleared[id];
    ov.innerHTML = `<div class="card help-card">
      <div class="card-head"><h2>${esc(uiText(sk, "helpTitle"))}</h2><button data-a="resume" class="small go">${esc(uiText(sk, "resume"))}</button></div>
      <h3>${esc(uiText(sk, "helpStep"))}</h3>
      <p class="helpstep">${esc(step ?? uiText(sk, "helpStepNone"))}</p>
      <h3>${esc(uiText(sk, "helpLog"))}</h3>
      <ul class="helplog">${lines.length ? lines.map((l) => `<li><time>${esc(formatTicks(l.tick))}</time>${esc(l.text)}</li>`).join("") : `<li class="empty">${esc(uiText(sk, "helpLogEmpty"))}</li>`}</ul>
      <div class="row"><button data-a="restart">${esc(uiText(sk, "restart"))}</button>${canSkip ? `<button data-a="skip">${esc(uiText(sk, "skipLevel"))}</button>` : ""}</div>
    </div>`;
    this.wire(ov, {
      resume: () => this.show("playing"),
      restart: () => void this.openLevel(s.meta),
      skip: () => {
        const b = ov.querySelector<HTMLButtonElement>('[data-a="skip"]');
        // a first tap asks, a second skips: a stray thumb never throws a level away
        if (b && !b.classList.contains("armed")) { b.classList.add("armed"); b.textContent = uiText(sk, "skipConfirm"); return; }
        this.skipLevel(s);
      },
    });
    ov.onclick = (e) => { if (e.target === ov) this.show("playing"); };
  }

  /** R5 #12: 0 stars, flagged skipped (never cleared, so tuning and the level supply ignore it), on to the next level. */
  private skipLevel(s: Session): void {
    const id = s.meta.id, next = this.levels[s.meta.index + 1];
    this.progress.skipped[id] = true;
    this.progress.current = next?.id ?? id;
    void this.deps.store.setProgress(this.progress);
    this.recordEnd(s, { outcome: "skip", reason: "skip", quits: this.progress.quits[id] ?? 0, stars: 0 });
    if (next) void this.openLevel(next);
    else { this.endSession(); this.show("levels"); }
  }

  /** Dev hook: step the running level by hand (hidden panes and tests get no rAF). */
  debugAdvance(ticks: number, input = { dx: 0, dy: 0 }): number {
    const s = this.session;
    if (!s || this.screen !== "playing") return -1;
    for (let i = 0; i < ticks && !s.ended; i++) this.stepOnce(s, input);
    this.renderNow(s);
    return s.sim.state.tick;
  }

  /** Dev hook: run a scripted policy one tick at a time, rendering once at the end. */
  debugRun(policy: (state: Sim["state"]) => { dx: number; dy: number } | null, maxTicks = 30 * 60): number {
    const s = this.session;
    if (!s || this.screen !== "playing") return -1;
    for (let i = 0; i < maxTicks && !s.ended; i++) {
      const input = policy(s.sim.state);
      if (!input) break;
      this.stepOnce(s, input);
    }
    this.renderNow(s);
    return s.sim.state.tick;
  }

  private renderNow(s: Session): void {
    this.updateCoach(s);
    s.cam.lead = this.leadPoint(s);
    s.renderer.snapCamera();
    s.renderer.sync(s.sim.state, 0, s.cam);
    this.updateHud(s);
  }

  /** Dev hook: open a level by id and start playing it at once. */
  async debugPlay(id: string): Promise<boolean> {
    const m = this.levels.find((l) => l.id === id);
    if (!m) return false;
    await this.openLevel(m);
    if (!this.session) return false;
    this.show("playing");
    return true;
  }

  /** Dev hook: the running sim (read-only use). */
  get debugSim(): Sim | null { return this.session?.sim ?? null; }

  /** Dev hook (review probes, dev/review.ts): what the running level draws with and which screen is up; read-only use. */
  get debugView(): { screen: string; levelId: string; renderer: GameRenderer; director: StoryDirector | null; cam: Camera; ended: boolean; guide: GuideTarget | null; presentLog: PresentLog | null } | null {
    const s = this.session;
    return s ? { screen: this.screen, levelId: s.meta.id, renderer: s.renderer, director: s.director, cam: s.cam, ended: s.ended, guide: s.guideTarget, presentLog: s.presentLog ?? null } : null;
  }

  /** Dev hook: the screen that is up (title, levels, intro, playing, ...), also when no level is open. */
  get debugScreen(): string { return this.screen; }

  /** Dev hook: the running renderer's projection, for checking overlays. */
  debugProject(x: number, y: number): { x: number; y: number } | null { return this.session?.renderer.worldToScreen({ x, y }) ?? null; }

  // ------------------------------------------------------------------ loop

  private stepOnce(s: Session, input: { dx: number; dy: number }): void {
    const events = s.sim.step(input);
    this.reporter?.tick(s.sim.state, events, input);
    for (const e of events) this.handleEvent(s, e);
    s.director?.afterTick(s.sim.state);
    if (!s.ended && !s.deadEndAsked && mainGoalDead(s.sim.state, s.sim.compiled)) this.askDeadEnd(s);
    const cur = s.sim.state.currency;
    if (cur > s.lastCurrency) s.earned += cur - s.lastCurrency;
    s.lastCurrency = cur;
    const life = s.sim.state.meters.lifeline;
    if (life < s.lifeMin) s.lifeMin = life;
  }

  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const from = performance.now();
    this.drawFrame(now);
    this.jsMs += (performance.now() - from - this.jsMs) * 0.05;
  };

  private drawFrame(now: number): void {
    const dt = now - this.last;
    this.last = now;
    if (dt > 0) this.fps += (1000 / dt - this.fps) * 0.05;
    const s = this.session;
    if (!s) return;
    this.kiln?.frame(now / 1000);
    // KILN's coaching holds play like the overview does
    const waiting = this.stepOverview(s, dt / 1000) || !!this.kiln;
    if (this.screen === "playing" && !this.hidden && !waiting) s.director?.update(dt, s.sim.state);
    const playing = this.screen === "playing" && !this.hidden && !s.ended && !waiting && !s.director?.frozen;
    if (playing) {
      const n = s.stepper.advance(dt);
      for (let i = 0; i < n && !s.ended; i++) {
        this.stepOnce(s, this.input.read());
        // a cue froze play: stop here, and drop the time owed so it cannot overshoot
        if (s.director?.frozen) { s.stepper.reset(); break; }
      }
      this.updateCoach(s);
      this.heartbeat(s, now);
      this.pullBack(s, now);
      this.padArrival(s);
      this.probe(s, dt);
      this.reporter?.frame(dt);
      if (s.sim.state.tick % 15 === 0) this.discover(nearbyPassive(s.sim.state));
    }
    else if (s.director?.busy) {
      s.renderer.setCoach(null);
      // a cue that points the arrows while a line holds play (level 1 start) takes effect on this frame, not after the tap
      if (s.director.frozen) this.updateCoach(s);
    }
    if (this.hidden) return;
    s.cam.lead = this.leadPoint(s);
    if (s.stage) {
      const r = this.el.stage.getBoundingClientRect();
      s.stage.frame(s.sim.state, heatOf(s.sim.state, s.sim.compiled), now / 1000, r.width, r.height);
    }
    s.renderer.sync(s.sim.state, playing ? s.stepper.alpha : 0, s.cam);
    s.presentLog?.frame(s.sim.state);
    this.updateHud(s);
    this.hud.tick(Math.min(0.1, dt / 1000));
    this.updateAlert(s, playing, now);
    if (this.settings.debug) this.updateDebug(s);
  }

  /** Frame the whole base: the bounding box of everything placed, as the turned camera sees it, fit to the stage. */
  private startOverview(s: Session): void {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
    const add = (p: readonly number[]) => {
      x0 = Math.min(x0, p[0]!); y0 = Math.min(y0, p[1]!); x1 = Math.max(x1, p[0]!); y1 = Math.max(y1, p[1]!);
      const q = worldToScreenPlane(p[0]!, p[1]!);
      sx0 = Math.min(sx0, q.x); sy0 = Math.min(sy0, q.y); sx1 = Math.max(sx1, q.x); sy1 = Math.max(sy1, q.y);
    };
    add(s.manifest.start);
    for (const e of s.manifest.entities as unknown as { at?: number[]; points?: number[][]; rect?: number[] }[]) {
      if (e.at) add(e.at);
      for (const q of e.points ?? []) add(q);
      if (e.rect) { add(e.rect); add([e.rect[0]! + e.rect[2]!, e.rect[1]! + e.rect[3]!]); }
    }
    const pad = 50, r = this.el.stage.getBoundingClientRect();
    const bw = sx1 - sx0 + 2 * pad, bh = sy1 - sy0 + 2 * pad;
    const aspect = r.width > 0 ? r.height / r.width : 2;
    const vw = viewWFor(s.manifest.family), zoom = Math.min(1, vw / bw, (vw * aspect) / bh);
    if (zoom >= 0.95) return;
    s.overview = { k: 1, go: false, x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom };
    s.cam.follow = false;
    this.el.tapstart.textContent = uiText(this.skin, "tapToStart");
    this.el.tapstart.hidden = false;
  }

  /** Drive the overview camera; true while play has not started. */
  private stepOverview(s: Session, dt: number): boolean {
    const o = s.overview;
    if (!o) return false;
    if (o.go) o.k = Math.max(0, o.k - dt / OVERVIEW_ZOOM_S);
    const e = o.k * o.k * (3 - 2 * o.k);
    const p = s.sim.state.player.pos;
    s.cam.zoom = 1 + (o.zoom - 1) * e;
    s.cam.x = p.x / FP + (o.x - p.x / FP) * e;
    s.cam.y = p.y / FP + (o.y - p.y / FP) * e;
    if (o.k <= 0) { s.overview = null; s.cam.zoom = 1; s.cam.follow = true; }
    return !o.go;
  }

  /**
   * Where the camera leans: the nearest open pad within reach, so pads on the map edge come
   * fully on screen as the hero walks toward them (both renderers weigh it the same).
   * Doug, 2026-11-13: a scene starts focused on the buggy. If someone or something has to be in frame, move it,
   * not the camera; do not add a lean toward objectives here (one was shipped and reverted, outpost-ops#35).
   */
  private leadPoint(s: Session): { x: number; y: number } | null {
    const st = s.sim.state, p = st.player.pos;
    let best: { x: number; y: number } | null = null, bd = (LEAD_RANGE * FP) ** 2;
    for (const pad of st.pads) {
      if (pad.done || !pad.visible) continue;
      const d = (pad.pos.x - p.x) ** 2 + (pad.pos.y - p.y) ** 2;
      if (d < bd) { bd = d; best = { x: pad.pos.x / FP, y: pad.pos.y / FP }; }
    }
    return best;
  }

  /** Load the guide (and with it the bot controller chunk) only where arrows will show. */
  private startGuide(s: Session): void {
    // story levels (manifest guide "always") point the way from the first tick, whatever the setting
    s.guideOn = s.manifest.guide === "always" || s.meta.index < GUIDE_LEVELS || this.settings.guide;
    if ((!s.guideOn && !this.settings.stuckArrow) || s.guide) return;
    void Guide.create(s.manifest, s.sim.compiled).then((g) => { if (this.session === s) s.guide = g; });
  }

  /** The walk a story arrow draws: straight to the place, and once around a pod lying there, as the default guide does (outpost-ops#441). */
  private storyPath(s: Session, to: { x: number; y: number }): { x: number; y: number }[] {
    const pl = s.sim.state.player.pos, hero = { x: pl.x / FP, y: pl.y / FP };
    const idle = s.sim.state.captures.filter((c) => c.state === "idle" && !c.pickup).map((c) => ({ x: c.pos.x / FP, y: c.pos.y / FP }));
    const pod = idle.find((q) => Math.hypot(q.x - to.x, q.y - to.y) < 4);
    return pod ? towLoopPath([hero, to], hero, pod, towGroup(idle, pod)) : [hero, to];
  }

  private updateCoach(s: Session): void {
    const mark = s.coach.update(s.sim.state, s.sim.compiled);
    if (s.coach.dirty) { s.coach.dirty = false; this.saveProgressSoon(); }
    const stuck = this.settings.stuckArrow && s.stuck.stuck(s.sim.state);
    // a story can send the arrows to a place of its own (level 1: the light), with no coach marks meanwhile
    const to = s.director && !s.director.world.guideOff ? s.director.world.guideTo : null;
    const pl = s.sim.state.player.pos;
    s.guideTarget = to && !s.ended ? { key: "story.to", at: to, text: "", kind: "walk", path: this.storyPath(s, to) }
      : (s.guideOn || stuck) && s.guide && !s.ended && !s.director?.world.guideOff ? s.guide.update(s.sim.state, this.skin) : null;
    s.renderer.setGuide(s.guideTarget);
    if (!mark || to || s.director?.world.guideOff || s.director?.busy) { s.renderer.setCoach(null); return; }
    const at = toWorld(mark.at), g = s.guideTarget;
    // the guide arrow already points here: its line speaks for the coach mark
    if (g && (g.at.x - at.x) ** 2 + (g.at.y - at.y) ** 2 < 50 * 50) { s.renderer.setCoach(null); return; }
    s.renderer.setCoach({ key: mark.id, at, text: this.skin.text.coach?.[mark.id] ?? mark.id });
  }

  /** The sim only hints once the pay dwell has passed; a hire pad with nobody to hire says so the moment the player steps on. */
  private padArrival(s: Session): void {
    const st = s.sim.state, id = st.player.padId;
    if (id === this.arrivedPad) return;
    this.arrivedPad = id;
    if (id === null || s.sim.compiled.entityById[id]?.type !== "pad.hire") return;
    if (st.residents.some((r) => r.status === "ok" && r.role === "idle")) return;
    s.renderer.onEvent({ t: "hint", key: "no_idle_resident" } as SimEvent);
  }

  /** Low lifeline: a soft double-thump in sound and haptics, in time with the vignette. */
  private heartbeat(s: Session, now: number): void {
    const st = s.sim.state;
    const k = st.meters.lifeline / METER_MAX;
    if ((k >= 0.35 && st.core.fuel > 0) || s.director?.calm(st)) return;
    if (now < this.beatAt) return;
    this.beatAt = now + 1100;
    this.synth.play("beat");
    this.haptics.pulse([18, 90, 12]);
  }

  /** KILN tells the commander to get back from attackers at 3 hp or less: once per fight, and again after a cooldown (text lives in the skin). */
  private pullBack(s: Session, now: number): void {
    const st = s.sim.state;
    if (!st.hostiles.length) { this.pullArmed = true; return; }
    if (!this.pullArmed || st.player.hp > 3 || st.player.hp <= 0 || now < this.pullAt || s.director?.busy) return;
    this.sayPullBack(s, now);
  }

  private sayPullBack(s: Session, now: number): void {
    this.pullArmed = false;
    this.pullAt = now + 20000;
    // medic levels: the cure is Rhee (or any medic), so say that instead of "fall back"
    s.renderer.onEvent({ t: "hint", key: s.sim.compiled.player.mode === "medic" ? "kiln_see_rhee" : "kiln_pull_back" } as unknown as SimEvent);
  }

  private warnSeen = new WeakMap<Session, DefendWarn>();
  /** Defend warning (S4): the first leak, and again below half base health, raise an alarm: the red edge flash and the alarm sound (the HUD base-health chip turns red below half). Same trigger as the rater's fairFailure (sim defendWarn). */
  private defendAlarm(s: Session): void {
    const st = s.sim.state, w = defendWarn(st.meters.baseHealth, st.meters.baseHealthMax);
    const rank = (x: DefendWarn): number => (x === "none" ? 0 : x === "leak" ? 1 : 2);
    if (rank(w) <= rank(this.warnSeen.get(s) ?? "none")) return;
    this.warnSeen.set(s, w);
    this.synth.play("alarm");
    this.haptics.pulse(w === "half" ? [80, 40, 80, 40, 160] : [80, 40, 80]);
    const f = this.el.stage.querySelector<HTMLElement>("#downFlash");
    if (f) { f.classList.remove("on"); void f.offsetWidth; f.classList.add("on"); }
  }

  private handleEvent(s: Session, e: SimEvent): void {
    s.director?.onEvent(e, s.sim.state);
    // coach hints ("Your pack is full of that") never talk over a line or a story beat
    if (e.t === "hint" && s.director?.busy) return;
    // a won level whose story still has lines or a film to play saves its fanfare and confetti for the result card
    if (e.t === "level_end" && e.won && s.director?.pendingStory) s.lateEnd = e;
    else this.celebrate(s, e);
    if (s.coach.onEvent(e, s.sim.compiled).length) this.saveProgressSoon();
    const touched = touchedBy(e, s.sim.state);
    if (touched.length) this.discover(touched);
    if (e.t === "hit" && e.target === "base") {
      this.hud.hit();
      this.defendAlarm(s);
    }
    // the commander is knocked down on a level with a med bay: a red flash round the screen edge and a long buzz (the big "!" is the renderer's)
    if (e.t === "downed") {
      const f = this.el.stage.querySelector<HTMLElement>("#downFlash");
      if (f) { f.classList.remove("on"); void f.offsetWidth; f.classList.add("on"); }
      this.haptics.pulse([120, 60, 120, 60, 240]);
      if (!s.director?.busy) this.sayPullBack(s, performance.now());
    }
    if (e.t === "wave_cleared") s.wavesCleared++;
    if (e.t === "objective") this.objectiveEvent(s, e);
    this.logEvent(s, e);
    if (e.t === "level_end") this.finish(e.won, e.reason);
  }

  private celebrate(s: Session, e: SimEvent): void {
    s.renderer.onEvent(e);
    this.haptics.play(e);
    this.synth.playEvent(e, this.skin);
  }

  private logEvent(s: Session, e: SimEvent): void {
    let goal = "";
    if (e.t === "objective") {
      const i = s.sim.state.objectives.findIndex((o) => o.id === e.id);
      goal = liveObjectives(s.sim.state, s.manifest, this.skin)[i]?.label ?? "";
    }
    pushLog(s.log, s.sim.state.tick, logText(e, this.skin, s.sim.compiled, goal));
  }

  /** A star objective became done or failed: flash its chip and chime (the level-end settle stays quiet). */
  private objectiveEvent(s: Session, e: { id: string; done: boolean; failed: boolean }): void {
    if (s.sim.state.over || s.director?.ownsGoals) return;
    const idx = s.sim.state.objectives.findIndex((o) => o.id === e.id);
    this.synth.play(e.done ? "star" : "miss");
    // every goal won is a star: "Star achieved:" and the goal (Doug, 2026-10-25)
    const views = liveObjectives(s.sim.state, s.manifest, this.skin);
    if (e.done && views[idx]) this.starToast(uiText(this.skin, "starEarned"), views[idx]!.label);
  }

  private starToast(title: string, line: string): void {
    const t = this.el.ftoast;
    t.innerHTML = `<b>${esc(title)}</b><span>${esc(line)}</span>`;
    t.hidden = false;
    t.classList.remove("in");
    void t.offsetWidth;
    t.classList.add("in");
    if (this.ftoastTimer) clearTimeout(this.ftoastTimer);
    this.ftoastTimer = setTimeout(() => { t.hidden = true; }, 2400);
  }

  private updateHud(s: Session): void {
    const st = s.sim.state;
    // scrap levels keep two chips: the scrap the commander carries, and the credits
    const scrap = this.scrapLevel(s.manifest) ? st.player.stack.filter((r) => r === "res.salvage").length : -1;
    // during the intro the goals arrive one by one: earlier ones shown, the current one's slot outlined
    const intro = this.screen === "intro";
    const tokens = this.hud.render(st, s.manifest, s.sim.compiled, this.skin, st.currency, intro ? this.introStep : Infinity, intro ? this.introStep : -1, scrap);
    s.director?.syncGoals(tokens);
  }

  /**
   * Urgent trouble (Alert A, Doug 2026-10-25): the screen edges frost and the one thing in danger
   * pulses and shakes, the heat rail when the colony is about to freeze, else the walls, else a goal
   * about to be missed; the phone buzzes once a second in step with it.
   */
  private updateAlert(s: Session, playing: boolean, now: number): void {
    const st = s.sim.state;
    const alarmed = playing && !s.director?.calm(st);
    const all = alarmed ? goalTokens(st, s.manifest, s.sim.compiled, this.skin) : [];
    const tokens = s.director?.visibleTokens(all) ?? all;
    const a = alarmed ? alertOf(st, s.manifest, s.sim.compiled, tokens) : { kind: "none" as const };
    // the pulse and shake belong to a raid in progress; between waves the glow is steady and nothing moves
    const attack = !!st.waves?.active;
    const key = (a.kind === "goal" ? `goal:${a.id}` : a.kind) + (attack ? ":raid" : "");
    if (key !== this.alertKey) { this.alertKey = key; this.alert = a; this.hud.setAlert(a, attack); this.buzzAt = 0; }
    // every danger, not just the one the top icon shows, is marked in the world (backlog R5 #16); re-picked each frame, as the coldest colonist changes
    s.renderer.setAlertMarks(alarmed ? alertMarks(st, s.manifest, s.sim.compiled, tokens) : []);
    if (this.alert.kind === "none" || now - this.buzzAt < ALERT_BUZZ_MS) return;
    this.buzzAt = now;
    this.haptics.pulse(this.alert.kind === "goal" ? [25] : [60, 60, 60]);
  }

  /** Where coins fly: the cash count, in stage px (both renderers use this). */
  /** Where coins fly to (stage px) and the on-screen size of the counter's coin icon, which they shrink to. */
  private coinTarget(res?: string): { x: number; y: number; size?: number } {
    const chip = this.hud.anchor(res);
    const st = this.el.stage.getBoundingClientRect();
    const r = chip.getBoundingClientRect();
    if (!r.width) return { x: st.width - 40, y: 20 };
    const icon = chip.querySelector("img, svg, canvas, i")?.getBoundingClientRect();
    return { x: r.left + 14 - st.left, y: r.top + r.height / 2 - st.top, size: icon?.height ? icon.height : r.height * 0.75 };
  }

  private updateDebug(s: Session): void {
    const st = s.sim.state;
    if (st.tick - this.hashCache.tick >= 30 || st.tick < this.hashCache.tick) this.hashCache = { tick: st.tick, hash: s.sim.hash().slice(0, 12) };
    const mods = s.manifest.modules.map((m) => `<span class="${IMPLEMENTED_MODULES.has(m) ? "on" : "off"}">${esc(nameOf(this.skin, `module.${m}`))}</span>`).join(" ");
    const rfps = s.renderer.fps();
    // walking the scene for the estimate every frame would slow the frames it is shown beside
    if (this.gpuLine.left-- <= 0) this.gpuLine = { left: 30, text: gpuText(s.renderer.gpuFacts(), s.renderer.gpuBytes(), s.renderer.liveContexts()) };
    this.el.debug.innerHTML = `${Math.round(this.fps)} fps (3D ${rfps}) · ${this.qualityTier()} · tick ${st.tick} · drop ${s.stepper.dropped}<br>frame ${(1000 / Math.max(1, this.fps)).toFixed(1)} ms · JS ${this.jsMs.toFixed(1)} ms<br>${this.gpuLine.text}<br>hash ${this.hashCache.hash}<br>${esc(s.meta.id)} · ${mods}`;
  }
}

/** The debug overlay's graphics line: the estimate by kind, what the picture is drawn at, and how many WebGL contexts are open. */
export function gpuText(f: GpuFacts | null, b: GpuBytes | null, contexts: number): string {
  if (!f || !b) return "GPU: no level";
  const mb = (n: number): string => (n / 1e6).toFixed(0);
  return `GPU ~${mb(b.total)} MB (targets ${mb(b.target)}, textures ${mb(b.texture)}, geometry ${mb(b.geometry)}) · canvas ${f.cw}x${f.ch}${f.lookDpr === null ? "" : ` · ratio ${f.lookDpr}`} · contexts ${contexts}${f.lost ? ` · lost ${f.lost}` : ""}`;
}

/** Field guide order: resources, sources, sinks and converters, buildings, people, threats. */
const GUIDE_ORDER = ["res", "node", "sink", "conv", "pad", "struct", "store", "barrier", "zone", "capture", "role", "unit", "hostile"];
const guideOrder = (id: string): number => { const i = GUIDE_ORDER.indexOf(id.split(".")[0]!); return i < 0 ? 99 : i; };
const guideColor = (s: Skin, id: string): string => s.palette.res[id] ?? s.palette.role[id] ?? (id.startsWith("hostile.") ? s.palette.danger : id.startsWith("struct.") || id.startsWith("sink.") ? s.palette.accent : s.palette.interactive);

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const TEMPLATE = `
<div class="app nohud">
  <main class="stage" id="stage">
    <div class="world" id="world"></div>
    <div class="frost" id="frost"></div>
    <div class="downflash" id="downFlash"></div>
    <div class="fhud">
      <div class="rail" id="heatRail"><i></i></div>
      <div class="rail walls" id="wallRail" hidden><i></i></div>
      <div class="frow">
        <div class="fchips"><span class="fcash fscrap" id="scrapChip" hidden><span class="cic"></span><b></b></span><span class="fcash" id="cash"><span class="cic"></span><b></b></span></div>
        <div class="fgoals" id="goals"></div>
        <button class="fname" id="lvlName" type="button"></button>
      </div>
      <div class="gbubble" id="gbubble" hidden></div>
      <button class="fhelp" id="helpBtn" type="button"></button>
      <button class="fcorner l" id="retryBtn" type="button" aria-label="Retry"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12a7 7 0 1 0 2.1-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M4 3.5v5h5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <button class="fcorner r" id="gearBtn" type="button" aria-label="Settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1L15 3.5h-4L10.7 6a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 1.7 1l.3 2.5h4l.3-2.5a7.6 7.6 0 0 0 1.7-1l2.4 1 2-3.4zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/></svg></button>
    </div>
    <div class="overlay" id="ov-title" hidden></div>
    <div class="overlay" id="ov-levels" hidden></div>
    <div class="overlay" id="ov-intro" hidden></div>
    <div class="overlay" id="ov-menu" hidden></div>
    <div class="overlay" id="ov-result" hidden></div>
    <div class="overlay" id="ov-settings" hidden></div>
    <div class="overlay" id="ov-help" hidden></div>
    <div class="overlay" id="ov-error" hidden></div>
    <div class="overlay" id="ov-unsupported" hidden></div>
    <div class="tapstart" id="tapstart" hidden></div>
    <div class="ftoast" id="ftoast" hidden></div>
    <div class="inspect" id="inspect" hidden></div>
    <div class="loading" id="loading" hidden></div>
    <div class="toast" id="toast" hidden></div>
    <div class="debug" id="debug" hidden></div>
  </main>
  <div class="rotate"><div class="phone"></div><p>Rotate your phone</p></div>
</div>`;
