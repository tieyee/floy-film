// Hands kept takes to Floy through its Google script, one after another, while the next one is being lined up.
// It waits during filming, carries on after a lost connection, and picks up where it was after a reload.
const PIECE = 8 * 1024 * 1024, RELAY_PIECE = 4 * 1024 * 1024;   // Google wants multiples of 256 KB
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const GONE = /old link|bad link/;

// to: the script's id · shots() → how many · takes: the page's own list · busy(): filming now · changed(): draw again
export function sender({ base, key, id, count, takes, busy, changed }) {
  const memory = `floy-send:${id}`, kept = (() => { try { return JSON.parse(localStorage.getItem(memory)) || {}; } catch { return {}; } })();
  const save = () => { try { localStorage.setItem(memory, JSON.stringify(kept)); } catch { /* only costs a second upload after a reload */ } };
  const state = { sent: 0, of: 0, part: 0, stuck: "", dead: "", done: false };
  let running = false, relay = Boolean(kept.relay), nudge = () => {};

  async function ask(q) {
    const res = await fetch(base, { method: "POST", body: JSON.stringify({ k: key, ...q }) }), d = await res.json();
    if (d.error) throw Object.assign(new Error(d.error), { gone: GONE.test(d.error) });
    return d;
  }
  // a piece straight to Google Drive -> its answer: 308 = go on, 200 = the clip is whole, 0 = no answer
  const put = (to, piece, from, total, onPart) => new Promise((ok) => {
    const x = new XMLHttpRequest();
    x.open("PUT", to);
    x.setRequestHeader("Content-Range", `bytes ${from}-${from + piece.size - 1}/${total}`);
    x.upload.onprogress = (e) => onPart(from + e.loaded);
    x.onload = () => ok(x.status);
    x.onerror = x.ontimeout = x.onabort = () => ok(0);
    x.timeout = 180000;
    x.send(piece);
  });
  const text = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });

  // which takes are waiting. A take filmed again has a new time, so it is sent again.
  const mine = (i) => (kept[i]?.when === takes[i]?.when ? kept[i] : null);
  const waiting = () => takes.findIndex((t, i) => t?.blob && !mine(i)?.sent);
  const tally = () => { const all = takes.filter((t) => t?.blob); state.of = all.length; state.sent = takes.filter((t, i) => t?.blob && mine(i)?.sent).length; };

  async function one(i) {
    const t = takes[i], size = t.blob.size;
    let s = mine(i);
    if (!s?.to) { s = kept[i] = { when: t.when, to: (await ask({ a: "start", shot: i + 1, size, type: t.type, heard: t.heard || "" })).to, at: 0 }; save(); }
    while (s.at < size) {
      while (busy()) await wait(400);
      if (takes[i] !== t) return;   // filmed again meanwhile
      const piece = t.blob.slice(s.at, s.at + (relay ? RELAY_PIECE : PIECE), "application/octet-stream");
      let code;
      if (relay) { code = (await ask({ a: "relay", to: s.to, from: s.at, total: size, data: await text(piece) })).code; state.part = (s.at + piece.size) / size; changed(); }
      else code = await put(s.to, piece, s.at, size, (n) => { state.part = n / size; changed(); });
      if (code === 200 || code === 201) break;
      if (code === 308) { s.at += piece.size; save(); continue; }
      // no readable answer: the clip may have arrived all the same
      if (s.at + piece.size >= size && (await ask({ a: "check", shot: i + 1, size })).arrived) break;
      const reached = code === 0 && navigator.onLine !== false && !s.at && await ask({ a: "check", shot: i + 1, size }).then(() => true, () => false);
      delete kept[i]; 
      if (reached) { kept.relay = relay = true; }   // the internet is fine, only the direct way is closed: go through the script
      save();
      throw new Error(code ? `Google answered ${code}` : "no connection");
    }
    kept[i] = { when: t.when, sent: true };
    save();
  }
  async function pump() {
    if (running || state.dead) return;
    running = true;
    let tries = 0;
    try {
      for (;;) {
        tally(); state.part = 0; changed();
        const i = waiting(), whole = takes.length >= count && Array.from({ length: count }, (_, n) => takes[n]).every(Boolean);
        const set = JSON.stringify(takes.map((t) => t?.when || (t?.skipped ? "-" : 0)));
        if (i < 0 && !whole) return;
        if (i < 0 && (kept.done === set || !state.of)) { state.done = Boolean(state.of); state.stuck = ""; changed(); return; }
        try {
          if (i >= 0) { state.done = false; await one(i); }
          else { await ask({ a: "done", shots: count, skipped: takes.flatMap((t, n) => (t.skipped ? [n + 1] : [])) }); kept.done = set; save(); }
          tries = 0; state.stuck = "";
        } catch (err) {
          console.error("send:", err);
          if (err.gone) { state.dead = err.message; changed(); return; }
          state.stuck = err.message; changed();
          tries++;
          await Promise.race([wait(Math.min(30000, 1500 * 2 ** tries)), new Promise((r) => { nudge = r; })]);
        }
      }
    } finally { running = false; }
  }
  addEventListener("online", () => nudge());
  return { state, pump: () => { nudge(); pump(); }, clear() { for (const k of Object.keys(kept)) if (k !== "relay") delete kept[k]; save(); state.done = false; } };
}
