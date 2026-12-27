/**
 * Computes an Otsu threshold on the non-trivial positive contrast distribution
 * (values >= floorIgnore) so sparse foreground parts on large textured mats
 * do not pull the threshold into background grain.
 */
export function computeOtsuThreshold(
  contrast: Uint8Array,
  minFloor: number = 28,
  floorIgnore: number = 10,
): number {
  const fullHist = new Uint32Array(256);
  for (let i = 0; i < contrast.length; i++) {
    fullHist[contrast[i]]++;
  }

  // Estimate mat-texture noise level from the 80th percentile of all pixels.
  // Parts occupy a small fraction of the frame (<15%), so p80 is guaranteed to
  // lie inside the background texture distribution; setting a dynamic floor at
  // p80 * 2.4 prevents ribbed/grainy mats from crossing the threshold.
  const target80 = Math.floor(contrast.length * 0.8);
  let acc = 0;
  let p80 = 0;
  for (let v = 0; v < 256; v++) {
    acc += fullHist[v];
    if (acc >= target80) {
      p80 = v;
      break;
    }
  }
  const dynamicFloor = Math.max(minFloor, Math.min(130, Math.round(p80 * 2.4)));

  const hist = new Uint32Array(256);
  let total = 0;
  const ignoreBelow = Math.max(floorIgnore, Math.round(p80 * 1.2));

  for (let v = ignoreBelow; v < 256; v++) {
    hist[v] = fullHist[v];
    total += fullHist[v];
  }

  if (total < 16) {
    return dynamicFloor;
  }

  let sumAll = 0;
  for (let v = ignoreBelow; v < 256; v++) {
    sumAll += v * hist[v];
  }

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

  return Math.max(dynamicFloor, Math.min(180, bestT));
}

/**
 * 3x3 cross-kernel morphological opening (erode then dilate).
 * Removes single-pixel mat grain while preserving thin bolt shafts.
 */
function morphOpenCross(mask: Uint8Array, width: number, height: number): Uint8Array {
  const len = width * height;
  const eroded = new Uint8Array(len);

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      if (
        mask[i] &&
        mask[i - 1] &&
        mask[i + 1] &&
        mask[i - width] &&
        mask[i + width]
      ) {
        eroded[i] = 1;
      }
    }
  }

  const opened = new Uint8Array(len);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      if (
        eroded[i] ||
        eroded[i - 1] ||
        eroded[i + 1] ||
        eroded[i - width] ||
        eroded[i + width]
      ) {
        opened[i] = 1;
      }
    }
  }

  return opened;
}

/** Square dilation by `r` pixels (separable max filter). */
export function dilate(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  const tmp = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let xx = x0; xx <= x1; xx++) tmp[row + xx] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!tmp[row + x]) continue;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height - 1, y + r);
      for (let yy = y0; yy <= y1; yy++) out[yy * width + x] = 1;
    }
  }
  return out;
}

/**
 * Fills enclosed background holes smaller than `maxHoleArea` (e.g. the bore of an
 * end-on ferrule or nut) so a ring-shaped part is one solid blob. In place.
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
 * Segments contrast map into a cleaned binary foreground mask (0 or 1).
 */
export function segmentForeground(
  contrast: Uint8Array,
  width: number,
  height: number,
  sensitivity: number = 0,
): { mask: Uint8Array; threshold: number } {
  const baseT = computeOtsuThreshold(contrast);
  const threshold = Math.max(12, Math.min(200, Math.round(baseT - sensitivity * 0.8)));

  const raw = new Uint8Array(width * height);
  for (let i = 0; i < contrast.length; i++) {
    if (contrast[i] >= threshold) {
      raw[i] = 1;
    }
  }

  const mask = morphOpenCross(raw, width, height);
  return { mask, threshold };
}
