import type { BackgroundMode, BackgroundModel, GrayImage } from './types.ts';

/** Scale factor converting float Z-score (in sigmas) into 8-bit integer map (16 == 1.0 sigma). */
export const Z_SCALE = 16;

/**
 * Separable Gaussian blur to suppress foam-mat pores and camera sharpening noise.
 * Uses 5x5 ([1, 4, 6, 4, 1] / 16) on frames >= 850px and 3x3 ([1, 2, 1] / 4) below.
 */
export function gaussianBlurAdaptive(gray: GrayImage): GrayImage {
  const { width, height, data } = gray;
  const use5x5 = Math.max(width, height) >= 850;
  const tmp = new Float32Array(width * height);
  const out = new Uint8Array(width * height);

  if (!use5x5) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xm1 = x > 0 ? x - 1 : 0;
        const xp1 = x + 1 < width ? x + 1 : width - 1;
        tmp[row + x] = (data[row + xm1] + 2 * data[row + x] + data[row + xp1]) * 0.25;
      }
    }
    for (let y = 0; y < height; y++) {
      const ym1 = (y > 0 ? y - 1 : 0) * width;
      const y0 = y * width;
      const yp1 = (y + 1 < height ? y + 1 : height - 1) * width;
      for (let x = 0; x < width; x++) {
        out[y0 + x] = Math.round((tmp[ym1 + x] + 2 * tmp[y0 + x] + tmp[yp1 + x]) * 0.25);
      }
    }
    return { width, height, data: out, chroma: gray.chroma };
  }

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const xm2 = x >= 2 ? x - 2 : 0;
      const xm1 = x >= 1 ? x - 1 : 0;
      const xp1 = x + 1 < width ? x + 1 : width - 1;
      const xp2 = x + 2 < width ? x + 2 : width - 1;
      tmp[row + x] =
        (data[row + xm2] +
          4 * data[row + xm1] +
          6 * data[row + x] +
          4 * data[row + xp1] +
          data[row + xp2]) *
        0.0625;
    }
  }

  for (let y = 0; y < height; y++) {
    const ym2 = (y >= 2 ? y - 2 : 0) * width;
    const ym1 = (y >= 1 ? y - 1 : 0) * width;
    const y0 = y * width;
    const yp1 = (y + 1 < height ? y + 1 : height - 1) * width;
    const yp2 = (y + 2 < height ? y + 2 : height - 1) * width;
    for (let x = 0; x < width; x++) {
      out[y0 + x] = Math.round(
        (tmp[ym2 + x] +
          4 * tmp[ym1 + x] +
          6 * tmp[y0 + x] +
          4 * tmp[yp1 + x] +
          tmp[yp2 + x]) *
          0.0625,
      );
    }
  }

  return { width, height, data: out, chroma: gray.chroma };
}

function histPercentile(hist: Uint32Array, total: number, p: number): number {
  const target = Math.max(1, Math.floor(total * p));
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}

/** Solves a 6x6 symmetric linear system A*x = b via Gaussian elimination with partial pivoting. */
function solve6x6(A: Float64Array, b: Float64Array): Float64Array | null {
  const n = 6;
  const M = new Float64Array(n * (n + 1));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) M[r * (n + 1) + c] = A[r * n + c];
    M[r * (n + 1) + n] = b[r];
  }

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col * (n + 1) + col]);
    for (let r = col + 1; r < n; r++) {
      const a = Math.abs(M[r * (n + 1) + col]);
      if (a > maxAbs) {
        maxAbs = a;
        pivot = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivot !== col) {
      for (let c = col; c <= n; c++) {
        const tmp = M[col * (n + 1) + c];
        M[col * (n + 1) + c] = M[pivot * (n + 1) + c];
        M[pivot * (n + 1) + c] = tmp;
      }
    }
    const diag = M[col * (n + 1) + col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r * (n + 1) + col] / diag;
      for (let c = col; c <= n; c++) {
        M[r * (n + 1) + c] -= factor * M[col * (n + 1) + c];
      }
    }
  }

  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r * (n + 1) + n];
    for (let c = r + 1; c < n; c++) sum -= M[r * (n + 1) + c] * x[c];
    x[r] = sum / M[r * (n + 1) + r];
  }
  return x;
}

/**
 * Fits a smooth 2D quadratic illumination surface:
 *   B(u, v) = c0 + c1*u + c2*v + c3*u^2 + c4*u*v + c5*v^2   (u, v in [-0.5, 0.5])
 * using Asymmetric Iteratively Reweighted Least Squares (IRLS).
 *
 * Tiles covered wall-to-wall by a dense 200-500 part pile (or a bright desk border)
 * sit far above the fitted mat plane (dark-bg) and get zero weight, so the fitted
 * surface interpolates the TRUE mat illumination cleanly right through the center
 * of arbitrarily large piles!
 */
function fitQuadraticSurfaceIRLS(
  us: Float64Array,
  vs: Float64Array,
  vals: Float64Array,
  darkBg: boolean,
): { coeffs: Float64Array; inlierMask: Uint8Array } {
  const m = vals.length;
  const w = new Float64Array(m).fill(1);
  const inlierMask = new Uint8Array(m).fill(1);

  // Initial constant estimate from the pure-background side of all tiles
  const sorted = Array.from(vals).sort((a, b) => a - b);
  let coeffs: Float64Array = new Float64Array([
    sorted[Math.floor(m * (darkBg ? 0.35 : 0.65))],
    0,
    0,
    0,
    0,
    0,
  ]);

  const evalAt = (c: Float64Array, u: number, v: number) =>
    c[0] + c[1] * u + c[2] * v + c[3] * u * u + c[4] * u * v + c[5] * v * v;

  const A = new Float64Array(36);
  const b = new Float64Array(6);
  const basis = new Float64Array(6);

  // 5 IRLS passes: progressively reject dense-pile tiles & off-mat borders
  const thresholds = [35, 22, 16, 13, 12];
  for (let iter = 0; iter < thresholds.length; iter++) {
    const tol = thresholds[iter];
    let inlierCount = 0;
    for (let i = 0; i < m; i++) {
      const pred = evalAt(coeffs, us[i], vs[i]);
      // Positive `err` means tile is shifted toward foreground (covered by parts or bright desk)
      const fgErr = darkBg ? vals[i] - pred : pred - vals[i];
      if (fgErr > tol) {
        w[i] = 0;
        inlierMask[i] = 0;
      } else if (fgErr < -tol * 2.2) {
        // Soft downweight for extreme dark shadows/cracks
        w[i] = 0.2;
        inlierMask[i] = 0;
      } else {
        const ratio = Math.abs(fgErr) / (tol * 1.5);
        w[i] = ratio < 1 ? (1 - ratio * ratio) * (1 - ratio * ratio) : 0.05;
        inlierMask[i] = 1;
        inlierCount++;
      }
    }

    if (inlierCount < 10) {
      // Fallback: keep all weights positive so system never goes singular
      w.fill(1);
      inlierMask.fill(1);
    }

    A.fill(0);
    b.fill(0);
    // Tiny ridge regularization on quadratic terms for edge stability
    A[3 * 6 + 3] = 1e-3;
    A[4 * 6 + 4] = 1e-3;
    A[5 * 6 + 5] = 1e-3;

    for (let i = 0; i < m; i++) {
      const wi = w[i];
      if (wi <= 0) continue;
      const u = us[i];
      const v = vs[i];
      basis[0] = 1;
      basis[1] = u;
      basis[2] = v;
      basis[3] = u * u;
      basis[4] = u * v;
      basis[5] = v * v;
      const yi = vals[i];
      for (let r = 0; r < 6; r++) {
        const wbr = wi * basis[r];
        b[r] += wbr * yi;
        for (let c = r; c < 6; c++) {
          A[r * 6 + c] += wbr * basis[c];
        }
      }
    }
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < r; c++) A[r * 6 + c] = A[c * 6 + r];
    }

    const solved = solve6x6(A, b);
    if (solved) coeffs = solved;
  }

  return { coeffs, inlierMask };
}

function bilinearUpsample(
  grid: Float32Array,
  gw: number,
  gh: number,
  width: number,
  height: number,
): Float32Array {
  const out = new Float32Array(width * height);
  const scaleX = gw / width;
  const scaleY = gh / height;

  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(gh - 1, Math.floor(gy)));
    const y1 = Math.min(gh - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, gy - y0));
    const r0 = y0 * gw;
    const r1 = y1 * gw;
    const dst = y * width;

    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(gw - 1, Math.floor(gx)));
      const x1 = Math.min(gw - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, gx - x0));

      const top = grid[r0 + x0] + (grid[r0 + x1] - grid[r0 + x0]) * fx;
      const bot = grid[r1 + x0] + (grid[r1 + x1] - grid[r1 + x0]) * fx;
      out[dst + x] = top + (bot - top) * fy;
    }
  }
  return out;
}

/**
 * Builds a pile-proof, angle-invariant background model:
 * 1. Samples tile medians + local spreads on a 16x20 grid.
 * 2. Fits a global 2D quadratic illumination surface via Asymmetric IRLS so
 *    even a 200-500 part pile covering 5x5 consecutive tiles has ZERO effect
 *    on the background estimate underneath the pile.
 * 3. Blends pure-mat tile residuals gently for sharp local shadows (e.g. hand
 *    shadow on empty mat), while strictly using the pure quadratic surface on
 *    every foreground/pile tile!
 */
export function buildBackgroundModel(
  gray: GrayImage,
  mode: BackgroundMode,
): BackgroundModel {
  const { width, height, data, chroma } = gray;
  const darkBg = mode === 'dark-bg';

  const gw = Math.max(6, Math.min(20, Math.round(width / 56)));
  const gh = Math.max(6, Math.min(20, Math.round(height / 56)));
  const count = gw * gh;

  const tileUs = new Float64Array(count);
  const tileVs = new Float64Array(count);
  const tileBg = new Float64Array(count);
  const tileSig = new Float32Array(count);
  const tileChroma = chroma ? new Float32Array(count) : null;

  const hist = new Uint32Array(256);
  const cHist = chroma ? new Uint32Array(256) : null;

  for (let ty = 0; ty < gh; ty++) {
    const y0 = Math.floor((ty * height) / gh);
    const y1 = Math.floor(((ty + 1) * height) / gh);
    for (let tx = 0; tx < gw; tx++) {
      const x0 = Math.floor((tx * width) / gw);
      const x1 = Math.floor(((tx + 1) * width) / gw);

      hist.fill(0);
      if (cHist) cHist.fill(0);
      let total = 0;

      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const i = row + x;
          hist[data[i]]++;
          if (cHist && chroma) cHist[chroma[i]]++;
          total++;
        }
      }

      const gi = ty * gw + tx;
      tileUs[gi] = (tx + 0.5) / gw - 0.5;
      tileVs[gi] = (ty + 0.5) / gh - 0.5;

      if (darkBg) {
        const p10 = histPercentile(hist, total, 0.10);
        const p40 = histPercentile(hist, total, 0.40);
        tileBg[gi] = p40;
        tileSig[gi] = Math.max(10, (p40 - p10) / 1.03);
      } else {
        const p60 = histPercentile(hist, total, 0.60);
        const p90 = histPercentile(hist, total, 0.90);
        tileBg[gi] = p60;
        tileSig[gi] = Math.max(10, (p90 - p60) / 1.03);
      }

      if (tileChroma && cHist) {
        tileChroma[gi] = histPercentile(cHist, total, 0.55);
      }
    }
  }

  // Fit pile-proof global 2D quadratic illumination surface
  const { coeffs, inlierMask } = fitQuadraticSurfaceIRLS(tileUs, tileVs, tileBg, darkBg);

  // Estimate clean mat texture sigma strictly from pure-mat inlier tiles
  const inlierSigs: number[] = [];
  for (let i = 0; i < count; i++) {
    if (inlierMask[i]) inlierSigs.push(tileSig[i]);
  }
  const sigPool = inlierSigs.length >= 4 ? inlierSigs : Array.from(tileSig);
  sigPool.sort((a, b) => a - b);
  const sigmaFloor = darkBg ? 15 : 9;
  const matSigma = Math.max(sigmaFloor, sigPool[Math.floor(sigPool.length * 0.65)] || sigmaFloor);

  // Build final background grid:
  // - Pure-mat inlier tiles keep their local tileBg (tracking sharp hand/phone shadows on empty mat)
  // - Pile/outlier tiles use the exact quadratic surface prediction (ZERO pile pollution!)
  const finalBgGrid = new Float32Array(count);
  const finalSigGrid = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const u = tileUs[i];
    const v = tileVs[i];
    const pred =
      coeffs[0] +
      coeffs[1] * u +
      coeffs[2] * v +
      coeffs[3] * u * u +
      coeffs[4] * u * v +
      coeffs[5] * v * v;
    const clampedPred = Math.max(0, Math.min(255, pred));
    if (inlierMask[i]) {
      finalBgGrid[i] = tileBg[i];
      finalSigGrid[i] = Math.max(sigmaFloor, Math.min(matSigma * 1.35, tileSig[i]));
    } else {
      finalBgGrid[i] = clampedPred;
      finalSigGrid[i] = matSigma;
    }
  }

  const bg = bilinearUpsample(finalBgGrid, gw, gh, width, height);
  const sigma = bilinearUpsample(finalSigGrid, gw, gh, width, height);
  const bgChroma = tileChroma
    ? bilinearUpsample(tileChroma, gw, gh, width, height)
    : null;

  const zMap = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    // In dark-bg mode, parts are strictly brighter than the mat.
    // In light-bg mode, matte dark parts are darker than the surface, AND shiny
    // silver parts have both dark sides AND bright specular highlights; capturing
    // both sides prevents shiny parts on white trays from splitting in two.
    const diff = darkBg
      ? data[i] - bg[i]
      : Math.max(bg[i] - data[i], (data[i] - bg[i]) * 1.15);
    if (diff <= 0) continue;
    const zScaled = (diff / sigma[i]) * Z_SCALE;
    zMap[i] = zScaled >= 255 ? 255 : Math.round(zScaled);
  }

  return { bg, sigma, bgChroma, zMap };
}

/** Convenience wrapper returning the scaled Z-score contrast map directly. */
export function computeContrastMap(gray: GrayImage, mode: BackgroundMode): Uint8Array {
  return buildBackgroundModel(gray, mode).zMap;
}
