// Can the person be heard? Listens to the microphone on the phone; nothing is kept but two numbers per take.
// Levels are in decibels below the loudest the phone can record: 0 is the top, a quiet room is about -55.
export const LIMITS = {
  noisy: -36,    // a steady sound this loud before a take: a fan, traffic, an air-con
  steady: 6,     // steady = moves less than this. Talking moves far more
  faint: -44,    // the voice in a take
  apart: 10,     // how far the voice must stand above the room; clean clips measured 13 to 27, a loud fan 6 to 9
  loud: 0.02,    // part of a take that may hit the top
};
const EVERY = 100;
const at = (list, part) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * part))] : null; };

export function listener() {
  let ctx = null, source = null, ear = null, timer = 0, recent = [], take = null, before = [];
  const hear = () => {
    const d = new Float32Array(ear.fftSize);
    ear.getFloatTimeDomainData(d);
    let sum = 0, top = 0;
    for (const x of d) { sum += x * x; if (Math.abs(x) > top) top = Math.abs(x); }
    const db = Math.max(-90, 10 * Math.log10(sum / d.length + 1e-9));
    recent.push(db);
    if (recent.length > 3000 / EVERY) recent.shift();
    if (take) take.push({ db, top });
  };
  return {
    // from a tap: phones only let sound start then
    wake() { try { ctx ||= new (window.AudioContext || window.webkitAudioContext)(); ctx.resume?.().catch(() => {}); } catch (err) { console.error("sound:", err); } },
    attach(stream) {
      this.off();
      if (!ctx || !stream.getAudioTracks().length) return;
      source = ctx.createMediaStreamSource(stream);
      ear = ctx.createAnalyser();
      ear.fftSize = 2048;
      source.connect(ear);
      recent = [];
      timer = setInterval(hear, EVERY);
    },
    off() { clearInterval(timer); source?.disconnect(); source = ear = null; },
    // the last three seconds before a take -> { level, moves }; null until there is enough to go by
    room: () => (ctx?.state === "running" && recent.length >= 20 ? { level: at(recent, 0.5), moves: at(recent, 0.85) - at(recent, 0.15) } : null),
    start() { before = [...recent]; take = ctx?.state === "running" && ear ? [] : null; },
    // -> { voice, room, loud }, or null when the phone gave no sound to measure
    stop() {
      const t = take; take = null;
      if (!t || t.length < 8) return null;
      const all = t.map((x) => x.db);
      // the room is what is left between words, in the take and just before it
      return { voice: at(all, 0.85), room: at([...before, ...all], 0.05), loud: t.filter((x) => x.top > 0.985).length / t.length };
    },
  };
}
export function judgeTake(m, L = LIMITS) {
  if (!m) return null;
  if (m.voice < L.faint) return { head: "I can hardly hear you", sub: "Come closer to the phone and redo it" };
  if (m.loud > L.loud) return { head: "That was too loud", sub: "Move back a little and redo it" };
  if (m.voice - m.room < L.apart) return { head: "It’s noisy there", sub: "Try a quieter spot and redo it" };
  return null;
}
export const noisyRoom = (r, L = LIMITS) => r != null && r.level > L.noisy && r.moves < L.steady;
