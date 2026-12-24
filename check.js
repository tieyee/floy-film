// Is the person in frame, and is the light right? Runs on the phone; no picture leaves it.
// Light rules (Taiyi, 24 Dec 2026): best = main light about 45 degrees from the side; fine = light behind the phone; never = light behind you.
const V = "1.0.1", CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21`;
const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export const LIMITS = {
  centre: 0.1,            // how far the face may sit from the middle, as a part of the width
  eyes: [0.24, 0.45],     // height of the eyes in the frame: a third from the top, with room
  face: [0.2, 0.52],      // forehead to chin, as a part of the height
  dark: 55,               // face brightness, 0 to 255
  behind: 1.45,           // background this much brighter than the face: the light is behind
  side: 1.18,             // one side of the face this much brighter: the light is from that side
  hard: 4.5,              // and this much is too hard (Taiyi’s good clips reach 3.2)
};

let finder = null;
export async function loadChecker() {
  if (finder) return finder;
  const { FilesetResolver, FaceLandmarker } = await import(`${CDN}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
  const make = (delegate) => FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: "IMAGE", numFaces: 1 });
  finder = await make("GPU").catch(() => make("CPU"));
  return finder;
}

const pad = document.createElement("canvas"), ctx = pad.getContext("2d", { willReadFrequently: true });
const bright = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

// The numbers, from a video or picture. -> null when there is no face
export function measure(source, w, h) {
  const W = 180, H = Math.round(W * h / w);
  pad.width = W; pad.height = H;
  ctx.drawImage(source, 0, 0, W, H);
  const marks = finder.detect(pad).faceLandmarks?.[0];
  if (!marks) return null;
  const at = (i) => marks[i], xs = marks.map((p) => p.x), ys = marks.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), mid = (at(168).x + at(4).x) / 2;
  const px = ctx.getImageData(0, 0, W, H).data;
  const mean = (inside) => { let s = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x / W, y / H)) { s += bright(px, (y * W + x) * 4); n++; } return n ? s / n : 0; };
  // skin only: from under the eyes to the mouth, either side of the nose
  const top = (at(145).y + at(374).y) / 2 + (y1 - y0) * 0.06, low = at(13).y, half = (x1 - x0) / 2;
  const left = mean((x, y) => y > top && y < low && x > x0 + half * 0.18 && x < mid - half * 0.16);
  const right = mean((x, y) => y > top && y < low && x < x1 - half * 0.18 && x > mid + half * 0.16);
  // the room: beside and above the head, never the hair or shoulders
  const room = mean((x, y) => y < y1 - (y1 - y0) * 0.15 && (x < x0 - half * 0.45 || x > x1 + half * 0.45 || y < y0 - (y1 - y0) * 0.42));
  const face = (left + right) / 2;
  return {
    x: (x0 + x1) / 2, eyes: (at(159).y + at(386).y) / 2, size: at(152).y - at(10).y,
    face, room, behind: room / Math.max(face, 1), side: Math.max(left, right) / Math.max(Math.min(left, right), 1),
    // the picture is not a mirror: its left is the person's right
    from: left > right ? "right" : "left",
  };
}

// What to tell the person: the worst thing first, one at a time. -> { ok, head, sub }
export function judge(m, L = LIMITS) {
  if (!m) return { ok: false, head: "I can’t see your face", sub: "Look at the phone" };
  if (m.behind > L.behind) return { ok: false, head: "The light is behind you", sub: "Turn until the light is behind the phone" };
  if (m.face < L.dark) return { ok: false, head: "Too dark", sub: "Move closer to a window or lamp" };
  if (m.size < L.face[0]) return { ok: false, head: "Come closer", sub: "" };
  if (m.size > L.face[1]) return { ok: false, head: "Step back a little", sub: "" };
  // too far to the picture's right means they are too far to their own left
  if (Math.abs(m.x - 0.5) > L.centre) return { ok: false, head: `Move to your ${m.x > 0.5 ? "right" : "left"}`, sub: "" };
  if (m.eyes > L.eyes[1]) return { ok: false, head: "Tilt the phone down a little", sub: "" };
  if (m.eyes < L.eyes[0]) return { ok: false, head: "Tilt the phone up a little", sub: "" };
  if (m.side > L.hard) return { ok: false, head: "One side is too dark", sub: `Turn a little to your ${m.from}` };
  return { ok: true, head: m.side > L.side ? `Good. Light from your ${m.from}.` : "Good. Light from the front.", sub: "" };
}
export const version = V;
