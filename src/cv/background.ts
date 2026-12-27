import type { BackgroundMode, GrayImage } from './types.ts';

export function defaultRadius(width: number, height: number): number {
  return Math.max(32, Math.min(72, Math.round(Math.max(width, height) * 0.045)));
}

/**
 * Separable Gaussian blur to suppress foam-mat grain and mobile sharpening noise.
 * Uses a light 3x3 kernel ([1, 2, 1] / 4) on lower-resolution video frames so
 * tiny 10px parts don't smear together, and 5x5 ([1, 4, 6, 4, 1] / 16) on large frames.
 */
export function gaussianBlurAdaptive(gray: GrayImage): GrayImage {
  const { width, height, data } = gray;
  const use5x5 = Math.max(width, height) >= 1300;
  const tmp = new Float32Array(width * height);
  const out = new Uint8Array(width * height);

  if (!use5x5) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xm1 = x >= 1 ? x - 1 : 0;
        const xp1 = x + 1 < width ? x + 1 : width - 1;
        tmp[row + x] = (data[row + xm1] + 2 * data[row + x] + data[row + xp1]) * 0.25;
      }
    }
    for (let y = 0; y < height; y++) {
      const ym1 = (y >= 1 ? y - 1 : 0) * width;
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

/**
 * Local background mean via 2D integral images in O(W*H) for any radius.
 * When `exclude` is given, masked (foreground) pixels are left out of the mean so
 * dense clusters of parts do not brighten their own background estimate.
 */
export function estimateBackground(
  gray: GrayImage,
  radius: number,
  exclude?: Uint8Array,
): Float32Array {
  const { width, height, data } = gray;
  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  const cnt = exclude ? new Float64Array(stride * (height + 1)) : null;

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowCnt = 0;
    const src = y * width;
    const prev = y * stride;
    const cur = (y + 1) * stride;
    for (let x = 0; x < width; x++) {
      const i = src + x;
      if (!exclude || exclude[i] === 0) {
        rowSum += data[i];
        rowCnt++;
      }
      sum[cur + x + 1] = sum[prev + x + 1] + rowSum;
      if (cnt) cnt[cur + x + 1] = cnt[prev + x + 1] + rowCnt;
    }
  }

  const r = Math.max(4, Math.round(radius));
  const bg = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row0 = Math.max(0, y - r) * stride;
    const row1 = Math.min(height, y + r + 1) * stride;
    const dy = Math.min(height, y + r + 1) - Math.max(0, y - r);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width, x + r + 1);
      const s = sum[row1 + x1] - sum[row0 + x1] - sum[row1 + x0] + sum[row0 + x0];
      let n = dy * (x1 - x0);
      if (cnt) {
        n = cnt[row1 + x1] - cnt[row0 + x1] - cnt[row1 + x0] + cnt[row0 + x0];
      }
      bg[y * width + x] = n > 0 ? s / n : -1;
    }
  }

  // Fill windows that were fully excluded (very dense piles) with the unmasked mean
  if (exclude) {
    let fallback: Float32Array | null = null;
    for (let i = 0; i < bg.length; i++) {
      if (bg[i] < 0) {
        fallback ??= estimateBackground(gray, radius);
        bg[i] = fallback[i];
      }
    }
  }
  return bg;
}

/**
 * Multiplicative (ratio) contrast: parts in shadow and parts in glare get similar
 * scores because both the part and the mat scale with the same illumination.
 */
export function contrastFromBackground(
  gray: GrayImage,
  bg: Float32Array,
  mode: BackgroundMode,
): Uint8Array {
  const { data } = gray;
  const out = new Uint8Array(data.length);
  const darkBg = mode === 'dark-bg';
  for (let i = 0; i < data.length; i++) {
    const b = bg[i];
    const diff = darkBg ? data[i] - b : b - data[i];
    if (diff <= 0) continue;
    // Dampen dark-shadow amplification (b + 48) so mat grain in deep shadow
    // does not get boosted above the foreground threshold.
    const v = (diff / (b + 48)) * 220;
    out[i] = v >= 255 ? 255 : Math.round(v);
  }
  return out;
}

/** Single-pass convenience wrapper. */
export function computeContrastMap(
  gray: GrayImage,
  mode: BackgroundMode,
  radius?: number,
): Uint8Array {
  const r = radius ?? defaultRadius(gray.width, gray.height);
  return contrastFromBackground(gray, estimateBackground(gray, r), mode);
}
