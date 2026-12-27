import type { BlobInfo, PartMarker } from './types.ts';

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Estimates the pixel area of a single isolated part (A1) using a log-space
 * kernel density mode. In log-space, single parts form a tight primary peak
 * while 2x/3x touching clusters sit at +0.69 / +1.10 and do not bias A1 upward.
 */
/**
 * Estimates the pixel area of a single isolated part (A1) using an area-weighted
 * log-space kernel density mode. Weighting each blob by its area (capped at the
 * 90th percentile so huge merged piles don't dominate) ensures hundreds of tiny
 * mat-grain noise specks cannot hijack A1 from the real parts.
 */
export function estimateSinglePartArea(blobs: BlobInfo[]): number {
  if (blobs.length === 0) return 0;
  if (blobs.length === 1) return blobs[0].area;

  const sorted = blobs.map((b) => b.area).sort((a, b) => a - b);
  const logs = sorted.map((a) => Math.log(a));
  // Area^1.3 weighting lets real parts decisively beat hundreds of tiny mat-grain
  // specks without letting a few 2x-3x touching clusters overtake isolated parts.
  const weights = sorted.map((a) => Math.pow(a, 1.3));
  const sigma = 0.18;
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);

  let bestDensity = -1;
  let bestLog = logs[0];

  for (let i = 0; i < logs.length; i++) {
    const x = logs[i];
    let density = 0;
    for (let j = 0; j < logs.length; j++) {
      const d = x - logs[j];
      density += weights[j] * Math.exp(-d * d * invTwoSigmaSq);
    }
    if (density > bestDensity) {
      bestDensity = density;
      bestLog = x;
    }
  }

  const modeArea = Math.exp(bestLog);
  const inliers = sorted.filter((a) => a >= modeArea * 0.65 && a <= modeArea * 1.35);
  return inliers.length > 0 ? median(inliers) : modeArea;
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

  // Forward pass (Chamfer 3-4)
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

  // Backward pass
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

  // Collect high-interior candidate pixels for seeding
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
    // Seed 0: deepest interior pixel
    let firstIdx = 0;
    for (let i = 1; i < candD.length; i++) {
      if (candD[i] > candD[firstIdx]) firstIdx = i;
    }
    seedsX[0] = candX[firstIdx];
    seedsY[0] = candY[firstIdx];

    // Remaining seeds: farthest-point weighted by interior distance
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
    // Fallback: evenly spaced along blob pixels
    for (let s = 0; s < k; s++) {
      const idx = Math.floor(((s + 0.5) / k) * blob.area);
      seedsX[s] = pxCoordsX[idx];
      seedsY[s] = pxCoordsY[idx];
    }
  }

  // Refine centers with 8 iterations of k-means over cluster pixels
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
 * Classifies blobs into single parts or touching clusters using auto-calibrated
 * single-part area A1, returning individual marker coordinates.
 */
export function splitBlobsIntoMarkers(
  blobs: BlobInfo[],
  imgWidth: number,
): { markers: PartMarker[]; singlePartArea: number } {
  if (blobs.length === 0) {
    return { markers: [], singlePartArea: 0 };
  }

  const singlePartArea = estimateSinglePartArea(blobs);
  // Real photos show a clear gap between mat grain (<0.2 x A1) and partial
  // parts such as a bolt shaft whose head merged into a neighbour (~0.35 x A1).
  const minValidArea = Math.max(10, singlePartArea * 0.3);
  const clusterThreshold = singlePartArea * 1.5;

  const markers: PartMarker[] = [];

  for (const blob of blobs) {
    if (blob.area < minValidArea) continue;

    if (blob.area < clusterThreshold) {
      markers.push({ x: blob.cx, y: blob.cy, clusterSize: 1 });
    } else {
      const k = Math.max(2, Math.round(blob.area / singlePartArea));
      const subMarkers = placeClusterMarkers(blob, imgWidth, k);
      for (const m of subMarkers) {
        markers.push(m);
      }
    }
  }

  // Sort markers top-to-bottom, left-to-right for readable numbering
  markers.sort((a, b) => {
    const rowDiff = Math.round(a.y / 28) - Math.round(b.y / 28);
    return rowDiff !== 0 ? rowDiff : a.x - b.x;
  });

  return { markers, singlePartArea };
}
