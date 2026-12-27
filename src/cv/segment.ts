import { Z_SCALE } from './background.ts';

/**
 * Computes an Otsu threshold on the upper tail of the local Z-score map
 * (ignoring flat background pixels below `floorIgnore`), with a dynamic noise
 * floor derived from the 85th percentile of the frame.
 */
export function computeOtsuThreshold(
  zMap: Uint8Array,
  minFloor: number = Math.round(3.6 * Z_SCALE), // ~58 (3.6 sigma)
  floorIgnore: number = Math.round(2.0 * Z_SCALE), // 32 (2.0 sigma)
): number {
  const fullHist = new Uint32Array(256);
  for (let i = 0; i < zMap.length; i++) {
    fullHist[zMap[i]]++;
  }

  // 85th percentile sits comfortably inside the mat-texture tail (parts occupy <15%).
  // Allow dynamicFloor to rise up to 104 (~6.5 sigma) on strongly sparkling/glared mats
  // so foam-mat pores cannot flood the binary mask, while staying ~58-72 on normal mats.
  const target85 = Math.floor(zMap.length * 0.85);
  let acc = 0;
  let p85 = 0;
  for (let v = 0; v < 256; v++) {
    acc += fullHist[v];
    if (acc >= target85) {
      p85 = v;
      break;
    }
  }
  const dynamicFloor = Math.max(minFloor, Math.min(104, Math.round(p85 * 1.75 + 14)));
  const ignoreBelow = Math.max(floorIgnore, Math.round(p85 * 1.1));

  const hist = new Uint32Array(256);
  let total = 0;
  for (let v = ignoreBelow; v < 256; v++) {
    hist[v] = fullHist[v];
    total += fullHist[v];
  }

  if (total < 16) return dynamicFloor;

  let sumAll = 0;
  for (let v = ignoreBelow; v < 256; v++) sumAll += v * hist[v];

  let sumB = 0;
  let wB = 0;
  let maxBetween = -1;
  let bestT = dynamicFloor;

  for (let t = ignoreBelow; t < 255; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const diff = mB - mF;
    const between = wB * wF * diff * diff;
    if (between > maxBetween) {
      maxBetween = between;
      bestT = t;
    }
  }

  // Cap Otsu above-noise threshold at max(dynamicFloor, 94) so extreme specular peaks
  // in dark shadow cannot push tHigh above glare-clipped parts, while still respecting
  // dynamicFloor when the mat itself is heavily sparkling.
  return Math.max(dynamicFloor, Math.min(94, bestT));
}

/**
 * Fills enclosed background holes smaller than `maxHoleArea` (e.g. the bore of an
 * end-on wire ferrule or hex nut) in place.
 */
export function fillSmallHoles(
  mask: Uint8Array,
  width: number,
  height: number,
  maxHoleArea: number,
): void {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);

  for (let start = 0; start < mask.length; start++) {
    if (mask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let touchesBorder = false;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / width) | 0;
      const x = idx - y * width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      if (x > 0 && !mask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; queue[tail++] = idx - 1; }
      if (x < width - 1 && !mask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; queue[tail++] = idx + 1; }
      if (y > 0 && !mask[idx - width] && !visited[idx - width]) { visited[idx - width] = 1; queue[tail++] = idx - width; }
      if (y < height - 1 && !mask[idx + width] && !visited[idx + width]) { visited[idx + width] = 1; queue[tail++] = idx + width; }
    }

    if (!touchesBorder && tail <= maxHoleArea) {
      for (let i = 0; i < tail; i++) mask[queue[i]] = 1;
    }
  }
}

/**
 * Dual-threshold hysteresis segmentation:
 * 1. Strong foreground seeds (z >= tHigh) guarantee mat-grain peaks never trigger false blobs.
 * 2. Region growing into connected pixels (z >= tLow) preserves full part silhouettes
 *    (thin bolt shafts, shadowed seams, and hollow end-on rims) without destructive erosion.
 */
export function segmentForeground(
  zMap: Uint8Array,
  width: number,
  height: number,
  sensitivity: number = 0,
): { mask: Uint8Array; threshold: number } {
  const baseHigh = computeOtsuThreshold(zMap);
  const tHigh = Math.max(38, Math.min(180, Math.round(baseHigh - sensitivity * 1.1)));
  // Tighter tLow (0.80 * tHigh) prevents puffy background halos around isolated
  // parts from inflating single-part area A1 relative to touching clusters.
  const tLow = Math.max(30, Math.round(tHigh * 0.80));

  const len = width * height;
  const mask = new Uint8Array(len);
  const queue = new Int32Array(len);
  let head = 0;
  let tail = 0;

  // Seed with pixels >= tHigh that have at least 2 strong 8-neighbors
  // (rejects 1px isolated specks while preserving thin diagonal shafts and standing rims).
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      if (zMap[i] < tHigh) continue;
      const n =
        (zMap[i - width - 1] >= tHigh ? 1 : 0) +
        (zMap[i - width] >= tHigh ? 1 : 0) +
        (zMap[i - width + 1] >= tHigh ? 1 : 0) +
        (zMap[i - 1] >= tHigh ? 1 : 0) +
        (zMap[i + 1] >= tHigh ? 1 : 0) +
        (zMap[i + width - 1] >= tHigh ? 1 : 0) +
        (zMap[i + width] >= tHigh ? 1 : 0) +
        (zMap[i + width + 1] >= tHigh ? 1 : 0);
      if (n >= 2) {
        mask[i] = 1;
        queue[tail++] = i;
      }
    }
  }

  // Grow seeds into 8-connected pixels >= tLow
  while (head < tail) {
    const idx = queue[head++];
    const y = (idx / width) | 0;
    const x = idx - y * width;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      const nRow = ny * width;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const nIdx = nRow + nx;
        if (mask[nIdx] === 0 && zMap[nIdx] >= tLow) {
          mask[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    }
  }

  return { mask, threshold: tHigh };
}
