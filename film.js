// The filming page. The script arrives in the link after "#" (Floy: shared/shots.mjs)
// and never leaves the phone. One shot at a time: line up, film, keep or redo.
import { listener, judgeTake, noisyRoom } from "./sound.js";
import { sender } from "./send.js";
const $ = (id) => document.getElementById(id);
const PAGES = ["intro", "stage", "end", "trouble"];
const page = (id) => { for (const p of PAGES) $(p).hidden = p !== id; if (id !== "stage") scrollTo(0, 0); };
const show = (...ids) => ids.forEach((i) => { $(i).hidden = false; }), hide = (...ids) => ids.forEach((i) => { $(i).hidden = true; });
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = ["video/mp4;codecs=avc1.64002A,mp4a.40.2", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];

let id = "", shots = [], title = "", why = "", takes = [], back = null, post = null;   // takes[i] = { blob, seconds, type, when, heard } or { skipped }
const ear = listener();
let at = 0, state = "", side = "user", stream = null, recorder = null, latest = null, url = "", started = 0, ticker = 0, awake = null;

// ---------- the script in the link ----------
async function unpack(code) {
  const m = /^1\.([\w-]+)$/.exec(code);
  if (!m) throw new Error("no script");
  const bytes = Uint8Array.from(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const d = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text());
  return { back: Array.isArray(d.u) && /^[\w-]{20,}$/.test(d.u[0]) ? { base: `https://script.google.com/macros/s/${d.u[0]}/exec`, key: String(d.u[1]) } : null, title: String(d.t || "Your video"), why: String(d.w || "").slice(0, 200), shots: (d.s || []).map((s) => (s[0] === "b" ? { broll: true, text: String(s[1]), seconds: Number(s[2]) || 5, me: Boolean(s[3]) } : { text: String(s[1]) })).filter((s) => s.text) };
}

// ---------- kept takes, on this phone until they are saved ----------
const store = {
  db: null,
  async open() {
    this.db ||= await new Promise((ok, no) => { const r = indexedDB.open("floy-film", 1); r.onupgradeneeded = () => r.result.createObjectStore("takes"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    return this.db;
  },
  async run(mode, act) {
    const db = await this.open();
    return new Promise((ok, no) => { const t = db.transaction("takes", mode), r = act(t.objectStore("takes")); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error || new Error("not saved")); });
  },
  put: (i, take) => store.run("readwrite", (s) => s.put({ ...take, at: Date.now() }, `${id}:${i}`)),
  get: (i) => store.run("readonly", (s) => s.get(`${id}:${i}`)),
  clear: () => store.run("readwrite", (s) => s.delete(IDBKeyRange.bound(`${id}:`, `${id}:\uffff`))),
  // clips of other videos go once they were saved to Photos more than a week ago; unsaved ones are never touched
  async tidy() {
    const db = await this.open(), t = db.transaction("takes", "readwrite"), r = t.objectStore("takes").openCursor();
    r.onsuccess = () => { const c = r.result; if (!c) return; if (c.value.saved && Date.now() - c.value.saved > 7 * 864e5) c.delete(); c.continue(); };
  },
};

// ---------- the camera ----------
function stopCamera() { ear.off(); stream?.getTracks().forEach((t) => t.stop()); stream = null; $("live").srcObject = null; }
let asked = 0;
async function startCamera() {
  const mine = ++asked;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Object.assign(new Error("Open this link in Safari. This app can’t use the camera."), { head: "Open it in Safari" });
  let s;
  try {
    s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: side, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } }, audio: { echoCancellation: false } });
  } catch (err) {
    throw Object.assign(new Error(err.name === "NotAllowedError" ? "Allow the camera and microphone for this page, then try again. On an iPhone, tap the page settings button beside the address." : `The phone said: ${err.message || err.name}`), { head: err.name === "NotAllowedError" ? "The camera is blocked" : "The camera didn’t start" });
  }
  if (mine !== asked) { s.getTracks().forEach((t) => t.stop()); return false; }
  stopCamera();
  stream = s;
  s.getVideoTracks()[0].onended = () => { if (stream === s && state === "ready") line(); };
  $("live").classList.toggle("mirror", side === "user");
  $("live").srcObject = s;
  try { ear.attach(s); } catch (err) { console.error("sound:", err); }
  await $("live").play().catch(() => {});
  return true;
}
const stayAwake = async () => { try { awake = await navigator.wakeLock?.request("screen"); } catch { /* low battery: the screen may dim */ } };

// ---------- framing and light ----------
let check = null, checkFailed = false, lastHead = "", shown = "";
import("./check.js").then(async (m) => { await m.loadChecker(); check = m; }).catch((err) => { console.error("check:", err); checkFailed = true; if (state === "ready" && !shots[at]?.broll) talkNote(); });
function note(head, sub = "", tone = "") {
  $("note").querySelector("b").textContent = head;
  $("note").querySelector("span").textContent = sub;
  $("stage").classList.toggle("good", tone === "good");
  $("stage").classList.toggle("bad", tone === "bad");
  $("note").hidden = !head;
}
const talkNote = () => (checkFailed ? note("Put your face in the oval", "The light check didn’t load. You can still film.") : note("Put your face in the oval"));
setInterval(() => {
  const v = $("live");
  if (state !== "ready" || shots[at].broll || !check || !v.videoWidth || v.paused) return;
  let j;
  try { j = check.judge(check.measure(v, v.videoWidth, v.videoHeight)); } catch (err) { console.error("check:", err); check = null; checkFailed = true; return talkNote(); }
  if (j.ok && noisyRoom(ear.room())) j = { ok: false, head: "It’s noisy here", sub: "Turn off the fan or find a quieter spot" };
  if (j.head === lastHead && j.head !== shown) { shown = j.head; note(j.head, j.sub, j.ok ? "good" : "bad"); }   // the same answer twice, so it doesn't flicker
  lastHead = j.head;
}, 300);

// ---------- one shot ----------
function heading() {
  const s = shots[at], w = $("words");
  w.textContent = s.text;
  w.className = s.text.length > 125 ? "small" : s.text.length > 75 ? "mid" : "";
  $("steps").setAttribute("aria-label", `Shot ${at + 1} of ${shots.length}`);
  $("steps").innerHTML = shots.map((_, i) => `<i class="${i === at ? "now" : takes[i] ? "done" : ""}"></i>`).join("");
}
// line up: the camera is on, nothing is recorded
async function line(newSide = null) {
  const s = shots[at];
  state = "starting";
  side = newSide || (s.broll && !s.me ? "environment" : "user");
  page("stage");
  $("stage").classList.remove("filming");
  heading();
  hide("take", "play", "choose", "clock", "count");
  show("live", "controls");
  $("take").pause();
  $("rec").disabled = true;
  $("rec").setAttribute("aria-label", "Film");
  $("oval").hidden = Boolean(s.broll);
  $("thirds").hidden = !s.broll;
  $("skip").hidden = !s.broll; $("gap").hidden = s.broll;
  $("flip").hidden = !s.broll;
  lastHead = shown = "";
  if (s.broll) note(s.me ? "Phone on a stand" : "Hold it steady", `Stops by itself after ${s.seconds} seconds`); else talkNote();
  try { if (!(await startCamera())) return; } catch (err) { return trouble(err, () => line(newSide)); }
  state = "ready";
  $("rec").disabled = false;
}
async function film() {
  const s = shots[at];
  if (state === "filming") return recorder.state === "recording" ? recorder.stop() : null;
  if (state !== "ready") return;
  state = "counting";
  note("");
  hide("oval", "thirds", "skip", "flip"); show("gap");
  if (!s.broll || s.me) {
    show("count");
    for (const n of s.me ? [5, 4, 3, 2, 1] : [3, 2, 1]) { $("count").textContent = n; await wait(800); if (state !== "counting") return hide("count"); }
    hide("count");
  }
  const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t)), parts = [];
  try {
    recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), videoBitsPerSecond: 40e6, audioBitsPerSecond: 192000 });
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    recorder.onerror = (e) => { console.error(e.error); };
    recorder.onstop = () => review(parts, (performance.now() - started) / 1000);
    recorder.start(1000);
  } catch (err) { return trouble(Object.assign(err, { head: "Filming didn’t start" }), () => line()); }
  started = performance.now();
  state = "filming";
  ear.start();
  $("stage").classList.add("filming");
  $("rec").setAttribute("aria-label", "Stop");
  $("clock").textContent = "0:00";
  show("clock");
  const mine = recorder;
  ticker = setInterval(() => {
    const t = (performance.now() - started) / 1000;
    $("clock").textContent = clock(t);
    if (s.broll && t >= s.seconds && mine.state === "recording") mine.stop();
  }, 200);
}
function review(parts, seconds) {
  clearInterval(ticker);
  $("stage").classList.remove("filming");
  const type = (recorder.mimeType || parts[0]?.type || "video/mp4").split(";")[0], blob = new Blob(parts, { type });
  const heard = ear.stop(), sound = shots[at].broll ? null : judgeTake(heard);
  stopCamera();   // sound plays back properly only once the microphone is off
  if (!blob.size) return trouble(Object.assign(new Error("Nothing was recorded. Film that one again."), { head: "That take is empty" }), () => line());
  state = "review";
  latest = { blob, seconds, type, when: Date.now(), heard: heard ? `voice ${Math.round(heard.voice)} room ${Math.round(heard.room)}` : "" };
  URL.revokeObjectURL(url);
  url = URL.createObjectURL(blob);
  $("take").src = `${url}#t=0.05`;
  hide("live", "controls", "clock");
  show("take", "play", "choose");
  if (sound) note(sound.head, sound.sub, "bad"); else note("");
}
async function keep() {
  if (state !== "review") return;
  state = "saving";
  takes[at] = latest;
  try { await store.put(at, latest); } catch (err) { console.error("store:", err); $("end").dataset.loose = "1"; }
  $("take").removeAttribute("src"); $("take").load();
  post?.pump();
  next();
}
function next() {
  const left = shots.findIndex((_, i) => !takes[i]);
  if (left < 0) return finish();
  at = left;
  line();
}

// ---------- before and after ----------
function intro() {
  state = "intro";
  const done = takes.filter(Boolean).length, words = shots.filter((s) => !s.broll).reduce((n, s) => n + s.text.split(/\s+/).length, 0);
  const about = Math.max(1, Math.round((words / 2.5 + shots.reduce((n, s) => n + (s.seconds || 0), 0)) / 60));
  $("title").textContent = title;
  $("why").textContent = why && `Why this video: ${why}`;
  $("why").hidden = !why;
  $("about").textContent = done ? `${done} of ${shots.length} shots filmed.` : `${shots.length} ${shots.length === 1 ? "shot" : "shots"}, about ${about} ${about === 1 ? "minute" : "minutes"} of video. Stand your phone up at eye level.`;
  $("plan").innerHTML = "";
  shots.forEach((s, i) => { const li = document.createElement("li"), b = document.createElement("b"), t = document.createElement("span"); if (takes[i]) { li.className = "done"; b.innerHTML = '<svg viewBox="0 0 24 24" role="img" aria-label="Filmed"><path d="M20 6 9 17l-5-5"/></svg>'; } else b.textContent = i + 1; t.textContent = s.text.replace(/\n/g, " "); li.append(b, t); $("plan").append(li); });
  $("begin").textContent = done ? "Carry on" : "Start";
  page("intro");
}
// what the last page says: with Floy waiting for the clips, how far they are; without, just the clips
function sending() {
  if (state !== "end") return;
  const real = takes.some((t) => t?.blob), s = post?.state, low = $("end").dataset.loose;
  let head = "All filmed", about = low ? "Your phone is low on space, so save these before closing the page. Tap one to film it again." : "Tap one to film it again.";
  if (!real) about = "Every shot was skipped.";
  else if (s?.done) { head = "All done"; about = "Your clips are with Floy. You can close this page."; }
  else if (s?.dead) about = "This link is too old to send clips. Save them to Photos instead.";
  else if (s) { head = `Sending ${Math.min(s.sent + 1, s.of || 1)} of ${s.of || 1}`; about = s.stuck ? "No connection right now. It carries on by itself, so keep this page open." : "Keep this page open until it’s done."; }
  $("end-head").textContent = head;
  $("end-about").textContent = about;
  const bar = Boolean(real && s && !s.done && !s.dead);
  $("sent").hidden = !bar;
  if (bar) $("sent").firstElementChild.style.width = `${Math.round(Math.min(1, (s.sent + s.part) / (s.of || 1)) * 100)}%`;
  const mainSave = !post || s.dead;
  $("save").classList.toggle("main", Boolean(mainSave));
}
let urls = [];
function finish() {
  state = "end";
  stopCamera();
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  const real = takes.filter((t) => t?.blob);
  sending();
  $("takes").innerHTML = "";
  takes.forEach((t, i) => {
    const b = document.createElement("button"), label = document.createElement("span");
    b.type = "button";
    b.setAttribute("aria-label", `Shot ${i + 1}: ${shots[i].text.replace(/\n/g, " ")}. Film it again`);
    if (t.blob) { const v = document.createElement("video"), u = URL.createObjectURL(t.blob); urls.push(u); v.muted = v.playsInline = true; v.preload = "metadata"; v.src = `${u}#t=0.05`; b.append(v); }
    label.textContent = t.blob ? `${i + 1}  ${clock(t.seconds)}` : `${i + 1}  Skipped`;
    b.append(label);
    b.onclick = () => { ear.wake(); at = i; stayAwake(); line(); };
    $("takes").append(b);
  });
  $("save").disabled = !real.length;
  page("end");
  if (post) { stayAwake(); post.pump(); } else { awake?.release?.().catch(() => {}); awake = null; }
}
const files = () => takes.flatMap((t, i) => (t?.blob ? [new File([t.blob], `${title.replace(/[^\w -]+/g, "").trim().slice(0, 40) || "video"} ${String(i + 1).padStart(2, "0")}.${t.type.includes("webm") ? "webm" : "mp4"}`, { type: t.type })] : []));
async function save() {
  const all = files();
  try {
    if (navigator.canShare?.({ files: all })) await navigator.share({ files: all });
    else for (const f of all) { const a = document.createElement("a"), u = URL.createObjectURL(f); a.href = u; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); await wait(400); }
    for (const [i, t] of takes.entries()) if (t?.blob) { t.saved = Date.now(); store.put(i, t).catch(() => {}); }
  } catch (err) { if (err.name !== "AbortError") $("end-about").textContent = `The phone didn’t save them (${err.message}). Try again.`; }
}
let retry = null;
function trouble(err, again) {
  console.error(err);
  state = "trouble";
  stopCamera();
  clearInterval(ticker);
  $("t-head").textContent = err.head || "Something went wrong";
  $("t-text").textContent = err.message;
  retry = again;
  $("t-again").hidden = !again;
  page("trouble");
}

$("begin").onclick = () => { ear.wake(); stayAwake(); next(); };
$("rec").onclick = film;
$("flip").onclick = () => { if (state === "ready") line(side === "user" ? "environment" : "user"); };
$("skip").onclick = () => { if (state !== "ready") return; takes[at] = { skipped: true }; store.put(at, takes[at]).catch(() => {}); next(); };
$("redo").onclick = () => { if (state === "review") { $("take").removeAttribute("src"); $("take").load(); line(); } };
$("keep").onclick = keep;
$("play").onclick = () => { $("take").currentTime = 0; $("take").play(); };
$("take").onplay = () => hide("play");
$("take").onpause = $("take").onended = () => { if (state === "review") show("play"); };
$("take").onclick = () => $("take").pause();
$("save").onclick = save;
$("fresh").onclick = async () => { if (!confirm("Delete these clips from this page and film everything again? Clips already in Photos stay there.")) return; await store.clear().catch(() => {}); takes.length = 0; post?.clear(); intro(); };
$("t-again").onclick = () => retry?.();
// the phone stops the camera while the page is away
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { if (state === "filming" && recorder.state === "recording") recorder.stop(); return; }
  if (state === "ready" || state === "counting") line(side);
  if (awake && ["ready", "review", "end"].includes(state)) stayAwake();
  post?.pump();
});
addEventListener("hashchange", () => location.reload());

async function open() {
  const code = location.hash.slice(1);
  try { ({ title, why, shots, back } = await unpack(code)); } catch { return trouble(Object.assign(new Error("Open the link or scan the code from Floy again. Part of it is missing."), { head: "This link has no script" }), null); }
  if (!shots.length) return trouble(Object.assign(new Error("The script behind this link has nothing to film."), { head: "Nothing to film" }), null);
  document.title = title;
  id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    navigator.storage?.persist?.().catch(() => {});
    takes = await Promise.all(shots.map((_, i) => store.get(i)));
    store.tidy().catch(() => {});
  } catch (err) { console.error("store:", err); takes = []; }
  if (back) { post = sender({ ...back, id, count: shots.length, takes, busy: () => state === "filming" || state === "counting", changed: sending }); post.pump(); }
  if (shots.every((_, i) => takes[i])) finish(); else intro();
}
open();
