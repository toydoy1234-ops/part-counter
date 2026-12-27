import type { BlobInfo, PartMarker } from './types.ts';

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Estimates the global single-part area (A1) using a pixel-mass-weighted
 * (linear area) log-space KDE mode with two complementary guards:
 * 1. Lower area floor derived from the largest 20 blobs (>= 12% of their median)
 *    so even 2,000 tiny mat-grain specks can NEVER compete for A1.
 * 2. Fixed minimum blob-count support (>= 4 blobs within ±35% when >= 6 candidates
 *    exist) — independent of total noise blob count — so 2-3 giant merged clumps
 *    can NEVER hijack A1 from dozens of isolated parts.
 */
export function estimateSinglePartArea(blobs: BlobInfo[]): number {
  if (blobs.length === 0) return 0;
  if (blobs.length === 1) return blobs[0].area;

  // Compute reference scale & Z-score strictly from the largest blobs (always real parts)
  const byAreaDesc = [...blobs].sort((a, b) => b.area - a.area);
  const topSample = byAreaDesc.slice(0, Math.min(20, Math.max(3, blobs.length)));
  const topAreas = topSample.map((b) => b.area).sort((a, b) => a - b);
  const topPeaks = topSample.map((b) => b.maxZ).sort((a, b) => a - b);
  const topMeans = topSample.map((b) => b.meanZ).sort((a, b) => a - b);

  const refTopArea = topAreas[topAreas.length >> 1];
  const refPeakZ = topPeaks[topPeaks.length >> 1];
  const refMeanZ = topMeans[topMeans.length >> 1];

  // Disqualify tiny specks (<12% of top-20 median area) and dim mat grain BEFORE KDE
  const minCandidateArea = Math.max(12, refTopArea * 0.12);
  const candidates = blobs.filter(
    (b) =>
      b.area >= minCandidateArea &&
      b.maxZ >= refPeakZ * 0.55 &&
      b.meanZ >= refMeanZ * 0.58,
  );
  const valid = candidates.length >= 2 ? candidates : blobs;

  const sorted = valid.map((b) => b.area).sort((a, b) => a - b);
  const logs = sorted.map((a) => Math.log(a));
  const sigma = 0.17;
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);
  // Fixed count guard: prevents 2-3 giant clumps from winning without ever
  // letting noise count disqualify the real parts!
  const minSupport = sorted.length >= 6 ? 4 : 1;

  const massDensityAt = (x: number) => {
    let mass = 0;
    let support = 0;
    for (let j = 0; j < logs.length; j++) {
      const d = x - logs[j];
      const k = Math.exp(-d * d * invTwoSigmaSq);
      mass += sorted[j] * k;
      if (Math.abs(d) <= 0.35) support++;
    }
    return { mass, support };
  };

  let bestMass = -1;
  let bestLog = logs[sorted.length >> 1];
  let foundSupported = false;

  for (let i = 0; i < logs.length; i++) {
    const { mass, support } = massDensityAt(logs[i]);
    if (support >= minSupport) {
      if (!foundSupported || mass > bestMass) {
        foundSupported = true;
        bestMass = mass;
        bestLog = logs[i];
      }
    } else if (!foundSupported && mass > bestMass) {
      bestMass = mass;
      bestLog = logs[i];
    }
  }

  // Harmonic safeguard: if many parts touch in pairs, step down to the fundamental
  // single-part peak at ~0.5x the mode when it has clear support.
  const halfLog = bestLog - Math.LN2;
  const half = massDensityAt(halfLog);
  if (half.support >= Math.max(4, minSupport) && half.mass >= bestMass * 0.3) {
    const nearHalf = sorted.filter(
      (a) => a >= Math.exp(halfLog) * 0.65 && a <= Math.exp(halfLog) * 1.35,
    );
    if (nearHalf.length >= 4) {
      return median(nearHalf);
    }
  }

  const modeArea = Math.exp(bestLog);
  const inliers = sorted.filter((a) => a >= modeArea * 0.65 && a <= modeArea * 1.35);
  return inliers.length > 0 ? median(inliers) : modeArea;
}

/**
 * Fits a smooth 2D perspective-tilt area plane A1(x, y) = c0 + cx*x + cy*y
 * across isolated single-part blobs so handheld camera tilt (closer parts at
 * bottom appearing larger than farther parts at top) does not cause over- or
 * under-splitting.
 */
function fitPerspectiveAreaModel(
  blobs: BlobInfo[],
  globalA1: number,
  imgWidth: number,
  imgHeight: number,
): (x: number, y: number) => number {
  const singles = blobs.filter(
    (b) => b.area >= globalA1 * 0.68 && b.area <= globalA1 * 1.34,
  );
  if (singles.length < 12) {
    return () => globalA1;
  }

  // Check spatial spread: only fit perspective plane if singles span >= 22% of frame
  let minX = imgWidth, maxX = 0, minY = imgHeight, maxY = 0;
  for (const b of singles) {
    if (b.cx < minX) minX = b.cx;
    if (b.cx > maxX) maxX = b.cx;
    if (b.cy < minY) minY = b.cy;
    if (b.cy > maxY) maxY = b.cy;
  }
  const spanY = (maxY - minY) / imgHeight;
  const spanX = (maxX - minX) / imgWidth;
  if (spanY < 0.2 && spanX < 0.2) {
    return () => globalA1;
  }

  // Fit 1D slopes independently along normalized centered coordinates u, v in [-0.5, 0.5]
  // using robust median-of-pairwise-slopes (Theil-Sen) so any remaining 2x outlier can't tilt it.
  const meanU = singles.reduce((s, b) => s + b.cx / imgWidth, 0) / singles.length;
  const meanV = singles.reduce((s, b) => s + b.cy / imgHeight, 0) / singles.length;

  const slopeY = spanY >= 0.2 ? theilSenSlope(singles.map((b) => b.cy / imgHeight - meanV), singles.map((b) => b.area)) : 0;
  const slopeX = spanX >= 0.2 ? theilSenSlope(singles.map((b) => b.cx / imgWidth - meanU), singles.map((b) => b.area)) : 0;

  // Clamp maximum perspective slope to ±55% of A1 across full frame height/width
  const maxSlope = globalA1 * 0.55;
  const cx = Math.max(-maxSlope, Math.min(maxSlope, slopeX));
  const cy = Math.max(-maxSlope, Math.min(maxSlope, slopeY));

  const residuals = singles
    .map((b) => b.area - (cx * (b.cx / imgWidth - meanU) + cy * (b.cy / imgHeight - meanV)))
    .sort((a, b) => a - b);
  const c0 = median(residuals);

  const lo = globalA1 * 0.68;
  const hi = globalA1 * 1.42;
  return (x: number, y: number) => {
    const val = c0 + cx * (x / imgWidth - meanU) + cy * (y / imgHeight - meanV);
    return Math.max(lo, Math.min(hi, val));
  };
}

function theilSenSlope(xs: number[], ys: number[]): number {
  const n = xs.length;
  const slopes: number[] = [];
  // Subsample stride if many points so this stays < 0.5ms
  const step = Math.max(1, Math.floor(n / 40));
  for (let i = 0; i < n; i += step) {
    for (let j = i + step; j < n; j += step) {
      const dx = xs[j] - xs[i];
      if (Math.abs(dx) < 0.08) continue;
      slopes.push((ys[j] - ys[i]) / dx);
    }
  }
  if (slopes.length < 5) return 0;
  slopes.sort((a, b) => a - b);
  return median(slopes);
}

/**
 * Places `k` markers inside a multi-part touching cluster using a local
 * 2-pass Chamfer distance transform + farthest-point seeding + k-means refinement.
 */
function placeClusterMarkers(blob: BlobInfo, imgWidth: number, k: number): PartMarker[] {
  const bw = blob.maxX - blob.minX + 3;
  const bh = blob.maxY - blob.minY + 3;
  const ox = blob.minX - 1;
  const oy = blob.minY - 1;

  const INF = 1e6;
  const dist = new Float32Array(bw * bh);
  const inBlob = new Uint8Array(bw * bh);

  const pxCoordsX = new Float32Array(blob.area);
  const pxCoordsY = new Float32Array(blob.area);

  for (let i = 0; i < blob.area; i++) {
    const idx = blob.pixels[i];
    const y = (idx / imgWidth) | 0;
    const x = idx - y * imgWidth;
    pxCoordsX[i] = x;
    pxCoordsY[i] = y;
    const li = (y - oy) * bw + (x - ox);
    inBlob[li] = 1;
    dist[li] = INF;
  }

  for (let y = 1; y < bh - 1; y++) {
    const row = y * bw;
    for (let x = 1; x < bw - 1; x++) {
      const i = row + x;
      if (inBlob[i] === 0) continue;
      let d = dist[i];
      const d1 = dist[i - 1] + 3;
      const d2 = dist[i - bw] + 3;
      const d3 = dist[i - bw - 1] + 4;
      const d4 = dist[i - bw + 1] + 4;
      if (d1 < d) d = d1;
      if (d2 < d) d = d2;
      if (d3 < d) d = d3;
      if (d4 < d) d = d4;
      dist[i] = d;
    }
  }

  let maxDist = 0;
  for (let y = bh - 2; y >= 1; y--) {
    const row = y * bw;
    for (let x = bw - 2; x >= 1; x--) {
      const i = row + x;
      if (inBlob[i] === 0) continue;
      let d = dist[i];
      const d1 = dist[i + 1] + 3;
      const d2 = dist[i + bw] + 3;
      const d3 = dist[i + bw + 1] + 4;
      const d4 = dist[i + bw - 1] + 4;
      if (d1 < d) d = d1;
      if (d2 < d) d = d2;
      if (d3 < d) d = d3;
      if (d4 < d) d = d4;
      dist[i] = d;
      if (d > maxDist) maxDist = d;
    }
  }

  const minSeedDist = Math.max(3, maxDist * 0.45);
  const candX: number[] = [];
  const candY: number[] = [];
  const candD: number[] = [];

  for (let y = 1; y < bh - 1; y++) {
    const row = y * bw;
    for (let x = 1; x < bw - 1; x++) {
      const d = dist[row + x];
      if (d >= minSeedDist) {
        candX.push(x + ox);
        candY.push(y + oy);
        candD.push(d);
      }
    }
  }

  const seedsX = new Float64Array(k);
  const seedsY = new Float64Array(k);

  if (candX.length >= k) {
    let firstIdx = 0;
    for (let i = 1; i < candD.length; i++) {
      if (candD[i] > candD[firstIdx]) firstIdx = i;
    }
    seedsX[0] = candX[firstIdx];
    seedsY[0] = candY[firstIdx];

    for (let s = 1; s < k; s++) {
      let bestScore = -1;
      let bestIdx = 0;
      for (let i = 0; i < candX.length; i++) {
        let minSq = Infinity;
        for (let prev = 0; prev < s; prev++) {
          const dx = candX[i] - seedsX[prev];
          const dy = candY[i] - seedsY[prev];
          const sq = dx * dx + dy * dy;
          if (sq < minSq) minSq = sq;
        }
        const score = minSq * (0.5 + candD[i] / (maxDist || 1));
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      seedsX[s] = candX[bestIdx];
      seedsY[s] = candY[bestIdx];
    }
  } else {
    for (let s = 0; s < k; s++) {
      const idx = Math.floor(((s + 0.5) / k) * blob.area);
      seedsX[s] = pxCoordsX[idx];
      seedsY[s] = pxCoordsY[idx];
    }
  }

  const sumX = new Float64Array(k);
  const sumY = new Float64Array(k);
  const cnt = new Int32Array(k);

  for (let iter = 0; iter < 8; iter++) {
    sumX.fill(0);
    sumY.fill(0);
    cnt.fill(0);

    for (let i = 0; i < blob.area; i++) {
      const px = pxCoordsX[i];
      const py = pxCoordsY[i];
      let best = 0;
      let bestSq = Infinity;
      for (let c = 0; c < k; c++) {
        const dx = px - seedsX[c];
        const dy = py - seedsY[c];
        const sq = dx * dx + dy * dy;
        if (sq < bestSq) {
          bestSq = sq;
          best = c;
        }
      }
      sumX[best] += px;
      sumY[best] += py;
      cnt[best]++;
    }

    for (let c = 0; c < k; c++) {
      if (cnt[c] > 0) {
        seedsX[c] = sumX[c] / cnt[c];
        seedsY[c] = sumY[c] / cnt[c];
      }
    }
  }

  const markers: PartMarker[] = [];
  for (let c = 0; c < k; c++) {
    markers.push({ x: seedsX[c], y: seedsY[c], clusterSize: k });
  }
  return markers;
}

/**
 * Classifies blobs into single parts or touching clusters using unweighted
 * single-part calibration + perspective-tilt area compensation.
 */
export function splitBlobsIntoMarkers(
  blobs: BlobInfo[],
  imgWidth: number,
  imgHeight: number = imgWidth,
): { markers: PartMarker[]; singlePartArea: number } {
  if (blobs.length === 0) {
    return { markers: [], singlePartArea: 0 };
  }

  const singlePartArea = estimateSinglePartArea(blobs);
  const localAreaAt = fitPerspectiveAreaModel(blobs, singlePartArea, imgWidth, imgHeight);

  const markers: PartMarker[] = [];

  for (const blob of blobs) {
    const a0 = localAreaAt(blob.cx, blob.cy);
    if (blob.area < Math.max(10, a0 * 0.3)) continue;

    const ratio = blob.area / a0;
    if (ratio < 1.48) {
      markers.push({ x: blob.cx, y: blob.cy, clusterSize: 1 });
    } else {
      const k = Math.max(2, Math.round(ratio));
      const subMarkers = placeClusterMarkers(blob, imgWidth, k);
      for (const m of subMarkers) {
        markers.push(m);
      }
    }
  }

  markers.sort((a, b) => {
    const rowDiff = Math.round(a.y / 28) - Math.round(b.y / 28);
    return rowDiff !== 0 ? rowDiff : a.x - b.x;
  });

  return { markers, singlePartArea };
}
