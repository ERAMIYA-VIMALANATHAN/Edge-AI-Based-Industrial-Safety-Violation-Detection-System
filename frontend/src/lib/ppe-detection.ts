/**
 * PPE Detection Engine — Three-Box Adaptive
 *
 * Per detected person, outputs THREE bounding boxes:
 *   1. Person bbox     (COCO-SSD full body)
 *   2. Helmet bbox     (tight cluster of helmet-colored pixels in head zone)
 *   3. Vest bbox       (tight cluster of vest-colored pixels in torso zone)
 *
 * Adaptive detection: instead of fixed percentage zones, scans the region
 * and finds the actual pixel cluster matching PPE colors. Tight box drawn
 * around only those matched pixels. More accurate under varied backgrounds.
 */
import { getDetectionModel } from "./detection-model";

export type PersonDetection = {
  bbox:             [number, number, number, number]; // full person [x,y,w,h]
  helmetBbox:       [number, number, number, number]; // helmet region [x,y,w,h]
  vestBbox:         [number, number, number, number]; // vest region [x,y,w,h]
  personConfidence: number;   // 0–1 COCO-SSD score
  hasHelmet:        boolean;
  helmetConf:       number;   // 0–99 %
  hasVest:          boolean;
  vestConf:         number;   // 0–99 %
  assignedRfid:     string;
  assignedName:     string;
  gender:           "male" | "female";
  personIndex:      number;
};

export type WorkerRef = {
  rfidId: string;
  name:   string;
  gender?: "male" | "female";
};

export const WORKER_GENDER_MAP: Record<string, "male" | "female"> = {
  "RFID-101": "male",
  "RFID-102": "female",
  "RFID-103": "male",
  "RFID-104": "female",
  "RFID-105": "male",
  "RFID-106": "male",
  "RFID-107": "female",
  "RFID-108": "male",
};

// ─── Per-pixel colour classifiers ─────────────────────────────────────────

function isHelmetPixel(r: number, g: number, b: number): boolean {
  // Only specific hard-hat colours — broad isBrightSat catch-all removed because
  // it matched yellow walls, orange equipment, and any bright clothing.
  const isWhite      = r > 200 && g > 200 && b > 200;            // bright white hard hat
  const isYellow     = r > 170 && g > 150 && b < 85
                    && !(r > 185 && g > 170);                     // exclude vest-yellow overlap
  const isLimeYellow = r > 185 && g > 210 && b < 70;
  const isOrange     = r > 190 && g > 75  && g < 150 && b < 70;  // tightened to avoid skin
  const isRed        = r > 160 && g < 70  && b < 70;
  const isBlue       = b > r + 40 && b > g + 30 && b > 110;
  const isGreen      = g > r + 40 && g > b + 30 && g > 110;
  return isWhite || isYellow || isLimeYellow || isOrange || isRed || isBlue || isGreen;
}

function isVestPixel(r: number, g: number, b: number): boolean {
  const isOrange      = r > 190 && g > 80  && g < 175 && b < 70;
  const isYellow      = r > 185 && g > 170 && b < 80;
  const isYellowGreen = g > 175 && r > 145 && b < 80;
  const isNeon        = g > 185 && r < 130  && b < 90;
  const isReflective  = r > 200 && g > 200 && b > 150;
  return isOrange || isYellow || isYellowGreen || isNeon || isReflective;
}

// ─── Adaptive cluster finder ───────────────────────────────────────────────

/**
 * Scan a rectangular region on the canvas, find matching pixels, and return:
 *   - score: fraction of matching pixels (for confidence)
 *   - tight: tight bounding box [x,y,w,h] around the matched pixel cluster
 *            (padded by `pad` pixels; falls back to full scan zone if no cluster)
 *   - hitCount: raw number of matching pixels
 */
function findColorCluster(
  ctx: CanvasRenderingContext2D,
  startX: number, startY: number, regionW: number, regionH: number,
  isMatch: (r: number, g: number, b: number) => boolean,
  pad = 6
): { score: number; tight: [number, number, number, number]; hitCount: number; clusterCenterY: number } {
  if (regionW <= 0 || regionH <= 0) {
    return { score: 0, tight: [startX, startY, Math.max(1, regionW), Math.max(1, regionH)], hitCount: 0, clusterCenterY: 0.5 };
  }

  const data = ctx.getImageData(startX, startY, regionW, regionH).data;
  let hits = 0, total = 0, sumRow = 0;
  let minC = regionW, maxC = 0, minR = regionH, maxR = 0;

  for (let row = 0; row < regionH; row++) {
    for (let col = 0; col < regionW; col++) {
      const i = (row * regionW + col) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a < 80) continue;
      total++;
      if (isMatch(r, g, b)) {
        hits++;
        sumRow += row;
        if (col < minC) minC = col;
        if (col > maxC) maxC = col;
        if (row < minR) minR = row;
        if (row > maxR) maxR = row;
      }
    }
  }

  const score = total > 10 ? hits / total : 0;
  // clusterCenterY: 0 = cluster at top of zone, 1 = cluster at bottom
  const clusterCenterY = hits > 0 ? (sumRow / hits) / Math.max(1, regionH) : 0.5;

  let tight: [number, number, number, number];
  if (hits > 15 && maxC >= minC && maxR >= minR) {
    const tx = startX + Math.max(0, minC - pad);
    const ty = startY + Math.max(0, minR - pad);
    const tw = Math.min(regionW, (maxC - minC) + pad * 2 + 1);
    const th = Math.min(regionH, (maxR - minR) + pad * 2 + 1);
    tight = [tx, ty, tw, th];
  } else {
    tight = [startX, startY, regionW, regionH];
  }

  return { score, tight, hitCount: hits, clusterCenterY };
}

// ─── Adaptive per-person PPE analysis ─────────────────────────────────────

type PPEResult = {
  hasHelmet: boolean; helmetConf: number; helmetBbox: [number, number, number, number];
  hasVest:   boolean; vestConf:   number; vestBbox:   [number, number, number, number];
};

function analyzePPEAdaptive(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  sw: number, sh: number
): PPEResult {
  // ── Helmet zone: scan top 20% of person bbox ─────────────────────────────
  // 20% is a balanced zone: catches head in full-body and chest-up views.
  // The cluster-center check below filters out vest/shoulder intrusions.
  const hx = Math.max(0, Math.round(x));
  const hy = Math.max(0, Math.round(y));
  const hw = Math.min(Math.round(w), sw - hx);
  const hh = Math.min(Math.round(h * 0.20), sh - hy);

  const helmetCluster = findColorCluster(ctx, hx, hy, hw, Math.max(1, hh), isHelmetPixel);

  // Constraint 1: cluster must sit in the UPPER 65% of the scan zone.
  //   A cluster at the bottom of the zone = vest/shoulder colour, not a helmet.
  const helmetInUpperZone = helmetCluster.clusterCenterY < 0.65;

  // Constraint 2: minimum cluster coverage — at least 5% of zone area must match.
  //   Prevents a handful of matching pixels from triggering a false positive.
  const zoneArea     = hw * Math.max(1, hh);
  const helmetEnough = helmetCluster.hitCount > Math.max(8, zoneArea * 0.05);

  const hasHelmet = helmetCluster.score > 0.06 && helmetInUpperZone && helmetEnough;
  // Confidence: sigmoid-like curve — avoids jumping to 99% on borderline signals
  const helmetConf = Math.min(99, Math.round(
    hasHelmet ? 40 + helmetCluster.score * 380 * (helmetInUpperZone ? 1 : 0.4) : 30
  ));

  // ── Vest zone: scan torso 18–78% of person bbox ───────────────────────────
  const vx = Math.max(0, Math.round(x));
  const vy = Math.max(0, Math.round(y + h * 0.18));
  const vw = Math.min(Math.round(w), sw - vx);
  const vh = Math.min(Math.round(h * 0.60), sh - vy);

  const vestCluster = findColorCluster(ctx, vx, vy, vw, Math.max(1, vh), isVestPixel);

  // Constraint: vest cluster must cover at least 6% of torso zone.
  //   Small patches of vest-coloured clothing → not a safety vest.
  const vestZoneArea = vw * Math.max(1, vh);
  const vestEnough   = vestCluster.hitCount > Math.max(10, vestZoneArea * 0.06);

  const hasVest  = vestCluster.score > 0.04 && vestEnough;
  const vestConf = Math.min(99, Math.round(
    hasVest ? 40 + vestCluster.score * 380 : 30
  ));

  return {
    hasHelmet, helmetConf, helmetBbox: helmetCluster.tight,
    hasVest,   vestConf,   vestBbox:   vestCluster.tight,
  };
}

// ─── Gender estimation (unchanged) ────────────────────────────────────────

function estimateGender(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  sw: number, sh: number
): "male" | "female" {
  const fx = Math.max(0, Math.round(x + w * 0.10));
  const fy = Math.max(0, Math.round(y + h * 0.12));
  const fw = Math.min(Math.round(w * 0.80), sw - fx);
  const fh = Math.min(Math.round(h * 0.30), sh - fy);
  if (fw <= 0 || fh <= 0) return "male";

  const faceData = ctx.getImageData(fx, fy, fw, fh).data;
  let minRow = fh, maxRow = 0, minCol = fw, maxCol = 0, skinCount = 0;

  for (let row = 0; row < fh; row++) {
    for (let col = 0; col < fw; col++) {
      const i = (row * fw + col) * 4;
      const r = faceData[i], g = faceData[i + 1], b = faceData[i + 2], a = faceData[i + 3];
      if (a < 80) continue;
      const isSkin = r > 110 && g > 70 && b > 50 && r > g && g >= b
                  && (r - b) > 15 && r < 245
                  && (Math.max(r, g, b) - Math.min(r, g, b)) < 120;
      if (isSkin) {
        skinCount++;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
      }
    }
  }

  if (skinCount < 30) return "male";
  const skinW = Math.max(1, maxCol - minCol);
  const skinH = Math.max(1, maxRow - minRow);
  const narrowOval = skinH > skinW * 1.15;
  if (!narrowOval) return "male";

  const hairY = Math.min(sh - 1, fy + fh);
  const hairH = Math.min(Math.round(h * 0.12), sh - hairY);
  const hairX = Math.max(0, Math.round(x));
  const hairW = Math.min(Math.round(w), sw - hairX);
  if (hairH <= 0 || hairW <= 0) return "male";

  const hairData = ctx.getImageData(hairX, hairY, hairW, hairH).data;
  const flankW = Math.round(hairW * 0.22);
  let leftHair = 0, leftTotal = 0, rightHair = 0, rightTotal = 0;

  for (let row = 0; row < hairH; row++) {
    for (let col = 0; col < hairW; col++) {
      const i = (row * hairW + col) * 4;
      const r = hairData[i], g = hairData[i + 1], b = hairData[i + 2], a = hairData[i + 3];
      if (a < 80) continue;
      const brightness = (r + g + b) / 3;
      const isHairColor = brightness < 120 || (r > 60 && r < 170 && g > 30 && g < 110 && b < 80);
      const isHelmetOrVest = (r > 200 && g > 200 && b < 100) || (r > 200 && g > 100 && b < 80)
                           || (r > 200 && g > 200 && b > 190) || (b > 150 && b > r + 40);
      if (col < flankW) { leftTotal++; if (isHairColor && !isHelmetOrVest) leftHair++; }
      else if (col > hairW - flankW) { rightTotal++; if (isHairColor && !isHelmetOrVest) rightHair++; }
    }
  }

  const leftRatio  = leftTotal  > 0 ? leftHair  / leftTotal  : 0;
  const rightRatio = rightTotal > 0 ? rightHair / rightTotal : 0;
  return (narrowOval && (leftRatio > 0.32 || rightRatio > 0.32)) ? "female" : "male";
}

// ─── Snapshot helper ──────────────────────────────────────────────────────

function snapshotSource(source: HTMLVideoElement | HTMLImageElement): {
  ctx: CanvasRenderingContext2D; w: number; h: number;
} | null {
  const w = source instanceof HTMLVideoElement ? source.videoWidth  : (source as HTMLImageElement).naturalWidth;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : (source as HTMLImageElement).naturalHeight;
  if (!w || !h) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0);
  return { ctx, w, h };
}

// ─── Trained-model helpers ─────────────────────────────────────────────────

export async function fetchModelResultsBatch(
  source: HTMLVideoElement | HTMLImageElement,
  bboxes: Array<[number, number, number, number]>
): Promise<Array<{ wearing: boolean; confidence: number } | null>> {
  if (bboxes.length === 0) return [];
  const snap = snapshotSource(source);
  if (!snap) return bboxes.map(() => null);

  const crops = bboxes.map(([x, y, w, h]) =>
    cropPersonBase64(snap.ctx, x, y, w, h, snap.w, snap.h)
  );
  const valid = crops.filter((c): c is string => c !== null);
  if (valid.length === 0) return bboxes.map(() => null);

  try {
    const batchCtrl = new AbortController();
    const batchTimer = setTimeout(() => batchCtrl.abort(), 5000);
    const res = await fetch("/api/model-inference-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ images: valid }),
      signal: batchCtrl.signal,
    }).finally(() => clearTimeout(batchTimer));
    if (!res.ok) return bboxes.map(() => null);
    const data = await res.json();
    const results: Array<{ wearing: boolean; confidence: number } | null> =
      (data.results ?? []).map((r: { wearing: boolean; confidence: number } | null) =>
        r && typeof r.wearing === "boolean"
          ? { wearing: r.wearing, confidence: r.confidence ?? 50 }
          : null
      );
    let ri = 0;
    return crops.map(c => (c === null ? null : (results[ri++] ?? null)));
  } catch {
    return bboxes.map(() => null);
  }
}

async function fetchModelInference(
  base64: string
): Promise<{ wearing: boolean; confidence: number } | null> {
  try {
    const singleCtrl = new AbortController();
    const singleTimer = setTimeout(() => singleCtrl.abort(), 4000);
    const res = await fetch("/api/model-inference", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: base64 }),
      signal: singleCtrl.signal,
    }).finally(() => clearTimeout(singleTimer));
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data.wearing !== "boolean") return null;
    return { wearing: data.wearing, confidence: data.confidence ?? 50 };
  } catch {
    return null;
  }
}

function cropPersonBase64(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  sw: number, sh: number
): string | null {
  const cx = Math.max(0, Math.round(x));
  const cy = Math.max(0, Math.round(y));
  const cw = Math.min(Math.round(w), sw - cx);
  const ch = Math.min(Math.round(h), sh - cy);
  if (cw <= 0 || ch <= 0) return null;

  const tmp = document.createElement("canvas");
  tmp.width = cw; tmp.height = ch;
  tmp.getContext("2d")!.putImageData(ctx.getImageData(cx, cy, cw, ch), 0, 0);

  const out = document.createElement("canvas");
  out.width = 224; out.height = 224;
  out.getContext("2d")!.drawImage(tmp, 0, 0, 224, 224);

  const dataUrl = out.toDataURL("image/jpeg", 0.85);
  return dataUrl.includes(",") ? dataUrl.split(",")[1] : null;
}

function combineWithModel(
  colorHasHelmet: boolean, colorHelmetConf: number,
  colorHasVest:   boolean, colorVestConf:   number,
  model: { wearing: boolean; confidence: number } | null
): { hasHelmet: boolean; helmetConf: number; hasVest: boolean; vestConf: number } {
  if (!model) {
    return { hasHelmet: colorHasHelmet, helmetConf: colorHelmetConf,
             hasVest: colorHasVest, vestConf: colorVestConf };
  }
  const mc = model.confidence / 100;
  if (model.wearing) {
    const hConf = Math.min(99, Math.round((0.6 * mc + 0.4 * colorHelmetConf / 100) * 100));
    const vConf = Math.min(99, Math.round((0.6 * mc + 0.4 * colorVestConf  / 100) * 100));
    return { hasHelmet: hConf > 45, helmetConf: hConf, hasVest: vConf > 45, vestConf: vConf };
  } else {
    const penalty = 0.55 * mc;
    const hConf = Math.min(99, Math.round(colorHasHelmet ? colorHelmetConf * (1 - penalty) : colorHelmetConf));
    const vConf = Math.min(99, Math.round(colorHasVest   ? colorVestConf   * (1 - penalty) : colorVestConf));
    return { hasHelmet: hConf > 50, helmetConf: hConf, hasVest: vConf > 50, vestConf: vConf };
  }
}

// ─── Worker assignment helper ──────────────────────────────────────────────

function assignWorker(
  workers: WorkerRef[], gender: "male" | "female",
  maleWorkers: WorkerRef[], femaleWorkers: WorkerRef[],
  maleIdx: { v: number }, femaleIdx: { v: number }, fallbackIndex: number
): WorkerRef | null {
  if (gender === "female" && femaleWorkers.length > 0) return femaleWorkers[femaleIdx.v++ % femaleWorkers.length];
  if (gender === "male"   && maleWorkers.length   > 0) return maleWorkers[maleIdx.v++ % maleWorkers.length];
  return workers.length > 0 ? workers[fallbackIndex % workers.length] : null;
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Fast detection — COCO-SSD + adaptive colour analysis + cached model results.
 * No HTTP call. Used by the live-camera fast loop (runs every 500 ms).
 * minPersonScore defaults to 0.10 for live camera (sensitive to partial views).
 */
export async function detectPPEFast(
  source: HTMLVideoElement | HTMLImageElement,
  workers: WorkerRef[],
  modelCache?: Array<{ wearing: boolean; confidence: number } | null>,
  minPersonScore = 0.10
): Promise<PersonDetection[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = await getDetectionModel() as any;
  const preds  = await model.detect(source, 20, minPersonScore) as Array<{ class: string; score: number; bbox: [number, number, number, number] }>;
  const persons = preds.filter(p => p.class === "person" && p.score > minPersonScore);
  if (persons.length === 0) return [];

  const snap = snapshotSource(source);
  const maleWorkers   = workers.filter(w => (w.gender ?? "male") === "male");
  const femaleWorkers = workers.filter(w => w.gender === "female");
  const mIdx = { v: 0 }, fIdx = { v: 0 };

  return persons.map((p, i) => {
    const [x, y, w, h] = p.bbox;
    let ppe: PPEResult = {
      hasHelmet: false, helmetConf: 35, helmetBbox: [x, y, w, Math.round(h * 0.22)] as [number,number,number,number],
      hasVest:   false, vestConf:   35, vestBbox:   [x, y + Math.round(h * 0.15), w, Math.round(h * 0.60)] as [number,number,number,number],
    };
    let gender: "male" | "female" = "male";

    if (snap) {
      ppe    = analyzePPEAdaptive(snap.ctx, x, y, w, h, snap.w, snap.h);
      gender = estimateGender(snap.ctx, x, y, w, h, snap.w, snap.h);
    }

    const cached = modelCache?.[i] ?? null;
    const combined = combineWithModel(ppe.hasHelmet, ppe.helmetConf, ppe.hasVest, ppe.vestConf, cached);
    const worker = assignWorker(workers, gender, maleWorkers, femaleWorkers, mIdx, fIdx, i);

    return {
      bbox:             p.bbox as [number, number, number, number],
      helmetBbox:       ppe.helmetBbox,
      vestBbox:         ppe.vestBbox,
      personConfidence: p.score,
      hasHelmet:        combined.hasHelmet,
      helmetConf:       combined.helmetConf,
      hasVest:          combined.hasVest,
      vestConf:         combined.vestConf,
      assignedRfid:     worker?.rfidId ?? `RFID-${900 + i}`,
      assignedName:     worker?.name   ?? `Worker-${i + 1}`,
      gender,
      personIndex: i,
    };
  });
}

/**
 * Full detection — COCO-SSD + adaptive colour + MobileNetV2 per person.
 * Used for photo upload. minPersonScore defaults to 0.30 to suppress
 * background false positives in static scene images.
 */
export async function detectPPE(
  source: HTMLVideoElement | HTMLImageElement,
  workers: WorkerRef[],
  minPersonScore = 0.30
): Promise<PersonDetection[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = await getDetectionModel() as any;
  const preds  = await model.detect(source, 20, minPersonScore) as Array<{ class: string; score: number; bbox: [number, number, number, number] }>;
  const persons = preds.filter(p => p.class === "person" && p.score > minPersonScore);
  if (persons.length === 0) return [];

  const snap = snapshotSource(source);
  const maleWorkers   = workers.filter(w => (w.gender ?? "male") === "male");
  const femaleWorkers = workers.filter(w => w.gender === "female");
  const mIdx = { v: 0 }, fIdx = { v: 0 };

  // ── Step 1: Adaptive colour analysis (sync) ──────────────────────────────
  type Step1 = PPEResult & { gender: "male" | "female"; worker: WorkerRef | null };

  const step1: Step1[] = persons.map((p, i) => {
    const [x, y, w, h] = p.bbox;
    let ppe: PPEResult = {
      hasHelmet: false, helmetConf: 35, helmetBbox: [x, y, w, Math.round(h * 0.22)] as [number,number,number,number],
      hasVest:   false, vestConf:   35, vestBbox:   [x, y + Math.round(h * 0.15), w, Math.round(h * 0.60)] as [number,number,number,number],
    };
    let gender: "male" | "female" = "male";

    if (snap) {
      ppe    = analyzePPEAdaptive(snap.ctx, x, y, w, h, snap.w, snap.h);
      gender = estimateGender(snap.ctx, x, y, w, h, snap.w, snap.h);
    }
    return { ...ppe, gender, worker: assignWorker(workers, gender, maleWorkers, femaleWorkers, mIdx, fIdx, i) };
  });

  // ── Step 2: MobileNetV2 batch inference (async, all persons parallel) ────
  const modelResults = await Promise.all(
    persons.map((p) => {
      if (!snap) return Promise.resolve(null);
      const [x, y, w, h] = p.bbox;
      const b64 = cropPersonBase64(snap.ctx, x, y, w, h, snap.w, snap.h);
      return b64 ? fetchModelInference(b64) : Promise.resolve(null);
    })
  );

  // ── Step 3: Combine colour + model ───────────────────────────────────────
  return persons.map((p, i) => {
    const c = step1[i];
    const combined = combineWithModel(c.hasHelmet, c.helmetConf, c.hasVest, c.vestConf, modelResults[i]);

    return {
      bbox:             p.bbox as [number, number, number, number],
      helmetBbox:       c.helmetBbox,
      vestBbox:         c.vestBbox,
      personConfidence: p.score,
      hasHelmet:        combined.hasHelmet,
      helmetConf:       combined.helmetConf,
      hasVest:          combined.hasVest,
      vestConf:         combined.vestConf,
      assignedRfid:     c.worker?.rfidId ?? `RFID-${900 + i}`,
      assignedName:     c.worker?.name   ?? `Worker-${i + 1}`,
      gender:           c.gender,
      personIndex:      i,
    };
  });
}

// ─── Canvas drawing — THREE boxes per person ──────────────────────────────

/**
 * Draw three bounding boxes per detected person:
 *   Box 1 — Person   : white/amber YOLO-corner box + worker name label
 *   Box 2 — Helmet   : green (✓) or red (✗) solid box + confidence label
 *   Box 3 — Vest     : green (✓) or red (✗) solid box + confidence label
 */
export function drawDetections(
  ctx: CanvasRenderingContext2D,
  detections: PersonDetection[],
  cw: number,
  ch: number
) {
  ctx.clearRect(0, 0, cw, ch);

  detections.forEach(det => {
    const [px, py, pw, ph] = det.bbox;
    const violation = !det.hasHelmet || !det.hasVest;
    const personColor = violation ? "#f59e0b" : "#ffffff"; // amber violation / white compliant
    const cl = 14; // YOLO corner length

    // ── BOX 1: Person ─────────────────────────────────────────────────────
    ctx.fillStyle = violation ? "rgba(245,158,11,0.05)" : "rgba(255,255,255,0.03)";
    ctx.fillRect(px, py, pw, ph);

    ctx.strokeStyle = personColor;
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([]);
    ctx.strokeRect(px, py, pw, ph);

    // YOLO corners
    ctx.lineWidth   = 3;
    ctx.strokeStyle = personColor;
    ctx.beginPath();
    ctx.moveTo(px + cl, py);           ctx.lineTo(px, py);           ctx.lineTo(px, py + cl);
    ctx.moveTo(px + pw - cl, py);      ctx.lineTo(px + pw, py);      ctx.lineTo(px + pw, py + cl);
    ctx.moveTo(px, py + ph - cl);      ctx.lineTo(px, py + ph);      ctx.lineTo(px + cl, py + ph);
    ctx.moveTo(px + pw - cl, py + ph); ctx.lineTo(px + pw, py + ph); ctx.lineTo(px + pw, py + ph - cl);
    ctx.stroke();

    // Worker name label (above person box)
    ctx.font = "bold 12px monospace";
    const gIcon = det.gender === "female" ? "♀" : "♂";
    const nameLabel = `${gIcon} ${det.assignedName}  [${Math.round(det.personConfidence * 100)}%]`;
    const nlw = ctx.measureText(nameLabel).width + 10;
    ctx.fillStyle = personColor;
    ctx.fillRect(px - 1, py - 24, nlw, 24);
    ctx.fillStyle = "#000";
    ctx.fillText(nameLabel, px + 4, py - 7);

    // RFID badge (inside top-left of person box)
    ctx.font = "10px monospace";
    const rfLabel = det.assignedRfid;
    const rlw = ctx.measureText(rfLabel).width + 8;
    ctx.fillStyle = "rgba(15,23,42,0.85)";
    ctx.fillRect(px + 1, py + 1, rlw, 17);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(rfLabel, px + 5, py + 13);

    // ── BOX 2: Helmet ─────────────────────────────────────────────────────
    const [hbx, hby, hbw, hbh] = det.helmetBbox;
    const hColor = det.hasHelmet ? "#22c55e" : "#ef4444";

    ctx.fillStyle = det.hasHelmet ? "rgba(34,197,94,0.12)" : "rgba(239,68,68,0.12)";
    ctx.fillRect(hbx, hby, hbw, hbh);

    ctx.strokeStyle = hColor;
    ctx.lineWidth   = 2;
    ctx.setLineDash(det.hasHelmet ? [] : [4, 3]);
    ctx.strokeRect(hbx, hby, hbw, hbh);
    ctx.setLineDash([]);

    // Helmet label (below helmet box)
    ctx.font = "bold 10px monospace";
    const hLabel = `HELMET ${det.hasHelmet ? "✓" : "✗"} ${det.helmetConf}%`;
    const hlw = ctx.measureText(hLabel).width + 8;
    ctx.fillStyle = hColor;
    ctx.fillRect(hbx, hby + hbh + 1, hlw, 16);
    ctx.fillStyle = "#000";
    ctx.fillText(hLabel, hbx + 4, hby + hbh + 12);

    // ── BOX 3: Vest ───────────────────────────────────────────────────────
    const [vbx, vby, vbw, vbh] = det.vestBbox;
    const vColor = det.hasVest ? "#22c55e" : "#ef4444";

    ctx.fillStyle = det.hasVest ? "rgba(34,197,94,0.10)" : "rgba(239,68,68,0.10)";
    ctx.fillRect(vbx, vby, vbw, vbh);

    ctx.strokeStyle = vColor;
    ctx.lineWidth   = 2;
    ctx.setLineDash(det.hasVest ? [] : [4, 3]);
    ctx.strokeRect(vbx, vby, vbw, vbh);
    ctx.setLineDash([]);

    // Vest label (below vest box)
    const vLabel = `VEST ${det.hasVest ? "✓" : "✗"} ${det.vestConf}%`;
    const vlw = ctx.measureText(vLabel).width + 8;
    ctx.fillStyle = vColor;
    ctx.fillRect(vbx, vby + vbh + 1, vlw, 16);
    ctx.fillStyle = "#000";
    ctx.fillText(vLabel, vbx + 4, vby + vbh + 12);
  });
}
