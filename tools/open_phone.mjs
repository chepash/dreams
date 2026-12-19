// Shows the current build on the phone connected by adb: reuses an open tab of the site (reloaded to the
// dream list) or opens one. Run after every test on the phone: node tools/open_phone.mjs http://<LAN ip>:5180/
// With a dream and a time it opens that place and waits for the page end, to show a change where it is
// visible: node tools/open_phone.mjs http://<LAN ip>:5180/ dr_01 112
import { execFileSync } from "node:child_process";

const [url, dream, time = "0"] = process.argv.slice(2);
if (!url) throw new Error("usage: node tools/open_phone.mjs http://<LAN ip>:5180/ [dream [seconds]]");
const adb = (...args) => execFileSync("adb", args).toString();
const devtools = "http://127.0.0.1:9378/json";
const tabs = async () => (await (await fetch(devtools, { signal: AbortSignal.timeout(5000) })).json())
  .filter((t) => t.type === "page" && t.url.startsWith(url));
setTimeout(() => { console.error("timeout"); process.exit(2); }, 60000).unref();

adb("shell", "am start -n com.android.chrome/com.google.android.apps.chrome.Main");
adb("forward", "tcp:9378", "localabstract:chrome_devtools_remote");
try {
  let tab = await frontTab();
  if (tab) {
    await fetch(`${devtools}/activate/${tab.id}`);
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const answer = new Promise((resolve) => { ws.onmessage = resolve; });
    ws.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url } }));
    await answer;
    ws.send(JSON.stringify({ id: 2, method: "Page.bringToFront" }));
    ws.close();
  } else {
    adb("shell", `am start -a android.intent.action.VIEW -d '${url}' com.android.chrome`);
  }
  // Check what the page really runs.
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const id = tab?.id;
    const now = (await tabs()).filter((t) => t.url === url);
    tab = id ? now.find((t) => t.id === id) ?? { id } : now[0];
    if (!tab?.webSocketDebuggerUrl) continue;
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const reply = new Promise((resolve) => { ws.onmessage = (m) => resolve(JSON.parse(m.data)); });
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression:
      "document.querySelectorAll('.dream').length + ' dreams, ' + (document.hasFocus() ? 'in front' : 'NOT IN FRONT') + ', ' + document.querySelector('script[type=module]')?.getAttribute('src')" } }));
    const text = (await reply).result?.result?.value ?? "";
    ws.close();
    if (!text || text.startsWith("0 ")) continue;
    console.log("on the phone:", text);
    if (dream) await showDream(tab);
    break;
  }
} finally {
  adb("forward", "--remove", "tcp:9378");
}

/** The site's tab that is on the screen. Several tabs can call themselves visible, so ask for the focus. */
async function frontTab() {
  const all = await tabs();
  const scores = await Promise.all(all.map((t) => new Promise((resolve) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const done = (score) => { ws.close(); resolve(score); };
    setTimeout(() => done(0), 2000); // a sleeping tab does not answer
    ws.onerror = () => done(0);
    ws.onmessage = (m) => done(JSON.parse(m.data).result?.result?.value ?? 0);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression:
      "(document.hasFocus() ? 4 : 0) + (document.fullscreenElement ? 2 : 0) + (document.visibilityState === 'visible' ? 1 : 0)" } }));
  })));
  console.log("tabs:", all.map((t, i) => `${t.url} (${scores[i]})`).join(", "));
  return all[scores.indexOf(Math.max(...scores))];
}

/** Opens the dream with a real touch (sound and full screen need one) and goes to the given time. */
async function showDream(tab) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let last = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++last;
    ws.addEventListener("message", function listen(m) {
      const d = JSON.parse(m.data);
      if (d.id !== id) return;
      ws.removeEventListener("message", listen);
      if (d.error || d.result.exceptionDetails) reject(new Error(JSON.stringify(d.error ?? d.result.exceptionDetails)));
      else resolve(d.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const until = async (expression) => {
    while (!await run(expression)) await new Promise((resolve) => setTimeout(resolve, 100));
  };
  // The jump must not count as reading: this dream's progress mark stays until one reads on from there.
  await run(`(() => {
    const save = Storage.prototype.setItem, id = ${JSON.stringify(dream)};
    const old = JSON.parse(localStorage.getItem("lodreams.progress") ?? "{}")[id];
    Storage.prototype.setItem = function (key, value) {
      if (key === "lodreams.progress" && !(lodreams.state()?.pos > (window.shownAt ?? Infinity) + 0.5)) {
        const marks = JSON.parse(value);
        if (old === undefined) delete marks[id]; else marks[id] = old;
        value = JSON.stringify(marks);
      }
      save.call(this, key, value);
    };
  })()`);
  const point = await run(`(() => {
    const card = [...document.querySelectorAll(".dream")].find((d) => d.innerHTML.includes("/${dream}/"));
    if (!card) return null;
    card.scrollIntoView({ block: "center" });
    const b = card.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  if (!point) throw new Error(`no ${dream} in the list`);
  await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await until(`lodreams.state()?.id === ${JSON.stringify(dream)}`);
  await run(`(() => {
    const seek = document.getElementById("seek");
    seek.value = ${Number(time)};
    seek.dispatchEvent(new Event("input"));
  })()`);
  await until("lodreams.state().waiting");
  await run("window.shownAt = lodreams.state().pos");
  console.log("shown:", await run(`JSON.stringify({ ...lodreams.state(), fullscreen: !!document.fullscreenElement,
    landscape: innerWidth > innerHeight, inFront: document.hasFocus() })`));
  ws.close();
}
