import type { BackgroundMode, BackgroundModel, GrayImage } from './types.ts';

/** Scale factor converting float Z-score (in sigmas) into 8-bit integer map (16 == 1.0 sigma). */
export const Z_SCALE = 16;

/**
 * Separable Gaussian blur to suppress foam-mat pores and camera sharpening noise.
 * Uses 5x5 ([1, 4, 6, 4, 1] / 16) on frames >= 850px so 4-6px foam pores are
 * cleanly smoothed out, and 3x3 ([1, 2, 1] / 4) on smaller frames.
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

/**
 * Spatial outlier suppression on a coarse tile grid: replaces each tile with
 * the 2nd-lowest (dark-bg) or 2nd-highest (light-bg) value in its 3x3 neighborhood
 * if a tile was heavily covered by a dense pile of parts, then smooths gently.
 */
function smoothTileGrid(grid: Float32Array, gw: number, gh: number, suppressHigh: boolean): Float32Array {
  const clean = new Float32Array(gw * gh);
  const nbrs: number[] = [];

  for (let ty = 0; ty < gh; ty++) {
    for (let tx = 0; tx < gw; tx++) {
      nbrs.length = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = Math.max(0, Math.min(gh - 1, ty + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(gw - 1, tx + dx));
          nbrs.push(grid[ny * gw + nx]);
        }
      }
      nbrs.sort((a, b) => a - b);
      // Only clamp true pile outliers: if a tile sits >18 above the 4th-lowest
      // neighbor (dense pile covering >50% of the tile), pull it back to the
      // mat level without bleeding sharp shadows into adjacent lit mat.
      const cur = grid[ty * gw + tx];
      const ref = suppressHigh ? nbrs[3] : nbrs[5];
      clean[ty * gw + tx] = suppressHigh
        ? cur > ref + 18
          ? ref + 10
          : cur
        : cur < ref - 18
          ? ref - 10
          : cur;
    }
  }

  // Gentle 3x3 average for continuous gradients without tile seams
  const out = new Float32Array(gw * gh);
  for (let ty = 0; ty < gh; ty++) {
    for (let tx = 0; tx < gw; tx++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = Math.max(0, Math.min(gh - 1, ty + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(gw - 1, tx + dx));
          sum += clean[ny * gw + nx];
        }
      }
      out[ty * gw + tx] = sum / 9;
    }
  }
  return out;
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
 * Builds an angle- and pile-invariant background model using coarse tile percentiles:
 * - Background luminance B(x,y) from the 30th percentile (dark-bg) or 70th (light-bg),
 *   so even densely packed piles of parts never pollute the background estimate.
 * - Background texture noise sigma(x,y) from the background side of each tile's histogram.
 * - Local Z-score map normalizing glare regions and shadow regions onto one scale.
 */
export function buildBackgroundModel(
  gray: GrayImage,
  mode: BackgroundMode,
): BackgroundModel {
  const { width, height, data, chroma } = gray;
  const darkBg = mode === 'dark-bg';

  const tileSize = Math.max(24, Math.min(96, Math.round(Math.max(width, height) / 14)));
  const gw = Math.max(3, Math.round(width / tileSize));
  const gh = Math.max(3, Math.round(height / tileSize));

  const bgGrid = new Float32Array(gw * gh);
  const sigGrid = new Float32Array(gw * gh);
  const chromaGrid = chroma ? new Float32Array(gw * gh) : null;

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
      if (darkBg) {
        // p40 tracks the true mat surface median (avoiding dark foam pits at p20
        // that exaggerate bright foam bump tops) while staying below bright parts.
        const p10 = histPercentile(hist, total, 0.10);
        const p40 = histPercentile(hist, total, 0.40);
        bgGrid[gi] = p40;
        sigGrid[gi] = Math.max(10, (p40 - p10) / 1.03);
      } else {
        const p60 = histPercentile(hist, total, 0.60);
        const p90 = histPercentile(hist, total, 0.90);
        bgGrid[gi] = p60;
        sigGrid[gi] = Math.max(10, (p90 - p60) / 1.03);
      }

      if (chromaGrid && cHist) {
        chromaGrid[gi] = histPercentile(cHist, total, 0.30);
      }
    }
  }

  // Cap tile sigma at 1.6x the median tile sigma so dense piles can NEVER inflate sigma
  const sigSorted = Array.from(sigGrid).sort((a, b) => a - b);
  const medSig = sigSorted[sigSorted.length >> 1] || 12;
  const maxSig = Math.max(18, medSig * 1.6);
  for (let i = 0; i < sigGrid.length; i++) {
    if (sigGrid[i] > maxSig) sigGrid[i] = maxSig;
  }

  const smoothBgGrid = smoothTileGrid(bgGrid, gw, gh, darkBg);
  // Always suppress HIGH sigma outliers (piles inflate sigma; pure mat has low sigma)
  const smoothSigGrid = smoothTileGrid(sigGrid, gw, gh, true);
  // Do NOT min-suppress chroma across neighbors, otherwise neutral mat chroma bleeds
  // into adjacent colored surfaces (like a wooden desk at the photo border).
  const bg = bilinearUpsample(smoothBgGrid, gw, gh, width, height);
  const sigma = bilinearUpsample(smoothSigGrid, gw, gh, width, height);
  const bgChroma = chromaGrid
    ? bilinearUpsample(chromaGrid, gw, gh, width, height)
    : null;

  const zMap = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    const diff = darkBg ? data[i] - bg[i] : bg[i] - data[i];
    if (diff <= 0) continue;
    // Clamp sigma floor at 15 so deep-shadow mat texture bumps (diff ~40-50)
    // cannot mimic bright metallic parts (diff ~95-180).
    const s = Math.max(15, sigma[i]);
    const zScaled = (diff / s) * Z_SCALE;
    zMap[i] = zScaled >= 255 ? 255 : Math.round(zScaled);
  }

  return { bg, sigma, bgChroma, zMap };
}

/** Convenience wrapper returning the scaled Z-score contrast map directly. */
export function computeContrastMap(gray: GrayImage, mode: BackgroundMode): Uint8Array {
  return buildBackgroundModel(gray, mode).zMap;
}
