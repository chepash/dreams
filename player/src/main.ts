import "./style.css";
import { AudioEngine } from "./audio";
import { Clock } from "./clock";
import { DATA, image, json, type AudioInfo, type Dream, type DreamSummary, type Font, type Preset, type SeBank } from "./data";
import { DreamFilter } from "./filter";
import { downloadAll } from "./loader";
import { Renderer, type Assets } from "./renderer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

const menu = $("menu"), list = $("dream-list"), stage = $("stage"), canvas = $<HTMLCanvasElement>("view");
const controls = $("controls"), openControls = $("open-controls"), status = $("status");
const loading = $("loading"), loadingBar = $("loading-bar"), loadingText = $("loading-text");
const seek = $<HTMLInputElement>("seek"), time = $("time");
const debugBox = $<HTMLInputElement>("debug");

let session: { clock: Clock; renderer: Renderer; audio: AudioEngine; id: string } | null = null;
let presets: Record<string, Preset> | null = null;
let seeking = false;
/** One run of the swipe animation (style.css: swipe-hand) and a moment to take it in. */
const SWIPE_HINT_MS = 1900;
/**
 * Phones and tablets: dreams open in fullscreen. Taps count only on the prompt of a finished page (it is
 * too easy to touch the screen while reading); a swipe to the left finishes or turns the page, a swipe
 * up shows the controls, down hides them.
 */
const touch = matchMedia("(hover: none) and (pointer: coarse)").matches;
let opening: AbortController | null = null;
const summaries = new Map<string, DreamSummary>();
let filter: Promise<DreamFilter | null> | null = null;
let filterOn = !params.has("nofilter");

function format(t: number): string {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

async function loadAssets(dream: Dream, files: Map<string, Blob>): Promise<Assets> {
  presets ??= await json<Record<string, Preset>>("presets.json");
  const fonts = new Map<string, Font>(), fontPages = new Map<string, HTMLImageElement>();
  for (const name of new Set(dream.texts.map((t) => t.font))) {
    try {
      const font = await json<Font>(`fonts/${name}.json`);
      fonts.set(name, font);
      for (const page of font.pages) if (!fontPages.has(page)) fontPages.set(page, await image(`fonts/${page}.webp`));
    } catch { console.warn(`font ${name} missing`); }
  }
  const textures = new Map<string, HTMLImageElement>();
  await Promise.all(Object.keys(dream.textures).map(async (name) => {
    const path = `dreams/${dream.id}/tex/${name}.webp`;
    textures.set(name, await image(path, files.get(path)));
  }));
  return { textures, fonts, fontPages, presets };
}

function showLoading(id: string): void {
  const summary = summaries.get(id);
  $("loading-title").textContent = summary?.title ?? "";
  $("loading-cover").style.backgroundImage = summary?.cover ? `url("${DATA}/dreams/${id}/cover.jpg")` : "";
  loadingBar.style.width = "0";
  loadingText.textContent = "";
  loading.hidden = false;
}

/**
 * Phones: shows the swipe gesture on the loading screen once the screen has turned, and resolves when it
 * has played through. The dream waits for it, however fast the files come.
 */
async function playSwipeHint(turned: Promise<void>): Promise<void> {
  const hint = $("loading-hint");
  hint.classList.remove("play");
  await Promise.race([turned, new Promise((resolve) => setTimeout(resolve, 1500))]);
  await new Promise((resolve) => setTimeout(resolve, 150)); // the layout settles after the turn
  hint.classList.add("play");
  await new Promise((resolve) => setTimeout(resolve, SWIPE_HINT_MS));
}

/** Downloads everything the dream uses, then starts it: nothing loads while it plays. */
async function open(id: string, startAt = 0): Promise<void> {
  close();
  const { signal } = opening = new AbortController();
  menu.hidden = true;
  stage.hidden = false;
  status.hidden = true;
  // Before any await: the browser allows fullscreen only right after a tap.
  const turned = touch ? enterFullscreen() : null;
  showLoading(id);
  const hintSeen = turned && playSwipeHint(turned);
  let audio: AudioEngine | null = null;
  try {
    const dream = await json<Dream>(`dreams/${id}/timeline.json`);
    filter ??= DreamFilter.create();
    const [files, bgm, se, screenFilter] = await Promise.all([
      downloadAll(dream.files, signal, (received, total) => {
        if (signal.aborted) return;
        loadingBar.style.width = `${Math.min(100, 100 * received / total)}%`;
        loadingText.textContent = `${(received / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`;
      }),
      json<Record<string, AudioInfo | null>>("audio/bgm.json").catch(() => ({})),
      json<Record<string, SeBank | null>>("audio/se.json").catch(() => ({})),
      filter,
    ]);
    signal.throwIfAborted();
    audio = new AudioEngine(dream, bgm, se);
    const [assets] = await Promise.all([loadAssets(dream, files), audio.load(files), hintSeen]);
    signal.throwIfAborted();
    const clock = new Clock(dream.pages, dream.length);
    const renderer = new Renderer(canvas, dream, assets);
    renderer.debug = debugBox.checked;
    renderer.touchPrompt = touch;
    renderer.filter = filterOn ? screenFilter : null;
    session = { clock, renderer, audio, id };
    opening = null;
    loading.hidden = true;
    seek.max = String(dream.length);
    if (startAt > 0) clock.seek(startAt);
    setPlaying(!params.has("paused"));
    history.replaceState(history.state, "", `?dream=${id}`);
  } catch (error) {
    void audio?.ctx.close();
    if (signal.aborted) return; // another dream or the menu was opened meanwhile
    console.error(error);
    loadingText.textContent = touch ? "Loading failed. Tap to try again, go back for the list."
      : "Loading failed. Click to try again, Esc for the list.";
    loading.addEventListener("click", () => void open(id, startAt), { once: true, signal });
  }
}

function close(): void {
  opening?.abort();
  opening = null;
  loading.hidden = true;
  if (!session) return;
  session.audio.stopAll();
  void session.audio.ctx.close();
  session = null;
}

/**
 * Fullscreen, turned to landscape where the browser can (Android; iPhone Safari has neither). It is the
 * whole page that goes fullscreen, and phones stay in it on the list: Chrome covers the picture with its
 * "to exit full screen" notice on every entry, and a site cannot turn that off.
 */
async function enterFullscreen(): Promise<void> {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: "hide" });
    await (screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> }).lock?.("landscape");
  } catch { /* not supported, or no gesture behind the call */ }
}

/** Opens a dream from the list as a history entry, so the browser's Back returns to the list. */
function openFromMenu(id: string): void {
  history.pushState({ fromMenu: true }, "", `?dream=${id}`);
  void open(id);
}

function showMenu(): void {
  if (history.state?.fromMenu) { history.back(); return; } // popstate does the rest
  history.replaceState(null, "", location.pathname);
  displayMenu();
}

/**
 * Moving between dreams and the list never reloads the page, so an open tab would keep an old version
 * for days. Called when the user comes back to the list, never on load: it cannot loop.
 */
async function updateIfStale(): Promise<void> {
  const script = document.querySelector("script[type=module][src]")?.getAttribute("src");
  if (!import.meta.env.PROD || !script) return;
  const html = await fetch(location.pathname, { cache: "no-store" }).then((r) => r.ok ? r.text() : "").catch(() => "");
  // Only our own page counts (not a login or error page), and only while the list is still shown.
  if (html.includes('id="dream-list"') && !html.includes(script) && !session && !opening) location.reload();
}

function displayMenu(): void {
  close();
  if (touch) try { screen.orientation.unlock(); } catch { /* not supported */ }
  else if (document.fullscreenElement) void document.exitFullscreen();
  void buildMenu();
  stage.hidden = true;
  menu.hidden = false;
  hideControls();
  void updateIfStale();
}

window.addEventListener("popstate", () => {
  const id = new URLSearchParams(location.search).get("dream");
  if (id) void open(id); else displayMenu();
});

/** Only for automation (captures, ?paused): the dream itself stops at every page. */
function setPlaying(playing: boolean): void {
  if (!session) return;
  session.clock.playing = playing;
  // resume() settles only after a user gesture, or rejects if the dream is closed before one.
  if (playing) session.audio.ctx.resume().catch(() => {}); else void session.audio.ctx.suspend();
}

function press(): void {
  if (!session) return;
  if (!session.clock.playing) { setPlaying(true); return; }
  // At "The End" a press goes back to the list, but not one still meant for the last page.
  if (session.clock.ended) { if (performance.now() - endedAt > 1000) showMenu(); return; }
  session.clock.press();
}

function jump(action: () => void): void {
  if (!session) return;
  action();
  seeking = true;
}

let endedAt = 0;
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (session) {
    const { clock, renderer, audio } = session;
    clock.tick(dt);
    audio.update(clock.pos, seeking);
    seeking = false;
    renderer.draw(clock.pos, { waiting: clock.waiting, page: clock.page, pages: clock.pageKeys.length }, now / 1000);
    if (document.activeElement !== seek) seek.value = String(clock.pos);
    time.textContent = `${format(clock.pos)} / ${format(clock.length)}`;
    noteProgress(session.id, clock.pos, clock.length, now);
    if (clock.ended && status.hidden) {
      status.textContent = "The End";
      endedAt = performance.now();
    }
    status.hidden = !clock.ended; // seeking back from the end hides it again
  }
  requestAnimationFrame(frame);
}

// Furthest point reached in each dream, as a fraction of its length (kept in this browser).
const PROGRESS_KEY = "lodreams.progress";
const progress: Record<string, number> = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "{}");
let progressSaved = 0;
function noteProgress(id: string, pos: number, length: number, now: number): void {
  const done = Math.min(1, pos / length);
  if (done <= (progress[id] ?? 0) || now - progressSaved < 2000 && done < 0.97) return;
  progress[id] = done;
  progressSaved = now;
  localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
}

function dreamItem(d: DreamSummary): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.className = "dream";
  const cover = document.createElement("span");
  cover.className = "cover";
  if (d.cover) cover.style.backgroundImage = `url("${DATA}/dreams/${d.id}/cover.jpg")`;
  const seen = progress[d.id] ?? 0;
  if (seen > 0) {
    const bar = document.createElement("span");
    bar.className = "seen";
    bar.style.width = `${Math.round(seen * 100)}%`;
    cover.append(bar);
  }
  const number = document.createElement("span");
  number.className = "number";
  number.textContent = d.number ? String(d.number) : "";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = d.title ?? d.id;
  const length = document.createElement("span");
  length.className = "length";
  length.textContent = format(d.length);
  const done = document.createElement("span");
  done.className = "done";
  if (seen >= 0.97) {
    done.textContent = "✓";
    done.title = "Read to the end";
  }
  button.append(cover, number, title, length, done);
  button.onclick = () => openFromMenu(d.id);
  item.append(button);
  return item;
}

async function buildMenu(): Promise<void> {
  const dreams = await json<DreamSummary[]>("dreams/index.json").catch(() => []);
  for (const d of dreams) summaries.set(d.id, d);
  list.replaceChildren(...dreams.map(dreamItem));
  if (!dreams.length) list.textContent = "No dreams extracted yet: run extract/extract.py.";
}

// --- input ---------------------------------------------------------------------------------------
// With a mouse the whole stage turns the page, black bars included.
stage.addEventListener("click", (e) => {
  if (controls.contains(e.target as Node) || openControls.contains(e.target as Node) || !session) return;
  const { clock, renderer } = session;
  if (!touch || clock.ended || clock.waiting && renderer.onPrompt(e.clientX, e.clientY)) press();
  else renderer.nudgePrompt();
});
$("prev").onclick = () => jump(() => session!.clock.stepPage(-1));
$("next").onclick = () => jump(() => session!.clock.stepPage(1));
$("back").onclick = showMenu;
$("fullscreen").onclick = () => void (document.fullscreenElement ? document.exitFullscreen() : touch ? enterFullscreen() : document.documentElement.requestFullscreen());
$("fullscreen").hidden = !document.fullscreenEnabled;
seek.oninput = () => jump(() => session!.clock.seek(Number(seek.value)));
debugBox.onchange = () => { if (session) session.renderer.debug = debugBox.checked; };

document.addEventListener("keydown", (e) => {
  if (opening && e.code === "Escape" && !document.fullscreenElement) { showMenu(); return; }
  if (!session || e.repeat || e.target instanceof HTMLInputElement && e.target.type !== "checkbox") return;
  const { clock } = session;
  switch (e.code) {
    case "Space": case "Enter": case "NumpadEnter": press(); break;
    case "ArrowRight": jump(() => e.shiftKey ? clock.seek(clock.pos + 5) : clock.stepPage(1)); break;
    case "ArrowLeft": jump(() => e.shiftKey ? clock.seek(clock.pos - 5) : clock.stepPage(-1)); break;
    case "ArrowUp": showControls(5000); break;
    case "ArrowDown": hideControls(); break;
    case "KeyD": debugBox.checked = !debugBox.checked; debugBox.onchange?.(new Event("change")); break;
    case "KeyF": $("fullscreen").click(); break;
    case "KeyG":
      filterOn = !filterOn;
      void filter?.then((f) => { if (session) session.renderer.filter = filterOn ? f : null; });
      break;
    case "Escape": if (!document.fullscreenElement) showMenu(); break;
    default: return;
  }
  e.preventDefault();
});

let hideTimer = 0;
function showControls(ms: number): void {
  controls.classList.add("visible");
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    // With a mouse they stay while it is over them or drags the progress bar.
    if (!touch && controls.matches(":hover, :active")) showControls(ms); else hideControls();
  }, ms);
}
function hideControls(): void {
  clearTimeout(hideTimer);
  controls.classList.remove("visible");
}

/** With a mouse: moving it only hints at the controls with a faint arrow, a click on the arrow opens them. */
let hintTimer = 0;
function hintControls(): void {
  openControls.classList.add("visible");
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => openControls.classList.remove("visible"), 1500);
}
openControls.onclick = () => showControls(2500);

let swipeFrom: { x: number; y: number } | null = null;
stage.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") hintControls(); });
stage.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse") return;
  const onControls = controls.contains(e.target as Node);
  if (onControls) showControls(5000);
  swipeFrom = e.isPrimary && !onControls ? { x: e.clientX, y: e.clientY } : null;
});
stage.addEventListener("pointerup", (e) => {
  if (!swipeFrom || !e.isPrimary) return;
  const left = swipeFrom.x - e.clientX, up = swipeFrom.y - e.clientY, dx = Math.abs(left), dy = Math.abs(up);
  swipeFrom = null;
  if (left >= 40 && dx > dy * 1.5) { press(); return; } // shows the whole page, then turns it; right does nothing
  if (dy < 40 || dy < dx * 1.5) return;
  if (up > 0) showControls(5000); else hideControls();
});
stage.addEventListener("pointercancel", () => { swipeFrom = null; });
// The system's Back leaves fullscreen first: offer the way to the list or back to fullscreen.
document.addEventListener("fullscreenchange", () => {
  if (touch && !document.fullscreenElement && !stage.hidden) showControls(5000);
});

// Frames stop while the page is hidden (another tab, a locked phone): silence the music with them.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !menu.hidden) void updateIfStale();
  if (!session) return;
  if (document.hidden) void session.audio.ctx.suspend();
  else if (session.clock.playing) session.audio.ctx.resume().catch(() => {});
});

// Automation hooks (dev): open a dream, stop at a time and save the frame at 1280x720 to out/player-shots.
Object.assign(window, {
  lodreams: {
    open: (id: string, t = 0) => open(id, t),
    state: () => session && { id: session.id, pos: session.clock.pos, waiting: session.clock.waiting },
    filter: () => filter,
    async capture(name: string, t?: number): Promise<string> {
      if (!session) throw new Error("no dream open");
      const { clock, renderer } = session;
      setPlaying(false);
      if (t !== undefined) { clock.seek(t); seeking = true; }
      renderer.fixedSize = [1280, 720];
      renderer.draw(clock.pos, { waiting: clock.waiting, page: clock.page, pages: clock.pageKeys.length });
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
      renderer.fixedSize = null;
      const response = await fetch(`/__shot?name=${encodeURIComponent(name)}`, { method: "POST", body: blob });
      return response.ok ? `saved ${name} at t=${clock.pos.toFixed(2)}` : `failed ${response.status}`;
    },
  },
});

debugBox.checked = params.has("debug");
void buildMenu();
requestAnimationFrame(frame);
const initial = params.get("dream");
if (initial) {
  // Browsers start audio only after a gesture: wait for one click when opened from a link.
  status.textContent = touch ? "Tap to start" : "Click to start";
  status.hidden = false;
  stage.hidden = false;
  menu.hidden = true;
  stage.addEventListener("click", () => void open(initial, Number(params.get("t") ?? 0)), { once: true });
}
