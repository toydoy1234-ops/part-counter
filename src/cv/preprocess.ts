import type { GrayImage, RoiRect } from './types.ts';

export const DEFAULT_MAX_DIM = 1100;

/**
 * Crops an RGBA buffer to an optional normalized ROI, downscales (bilinear) so the
 * longest edge is at most `maxDim`, and returns luminance plus chroma planes.
 */
export function rgbaToGrayRoi(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  roi?: RoiRect,
  maxDim: number = DEFAULT_MAX_DIM,
): GrayImage {
  const rx = roi ? Math.max(0, Math.min(1, roi.x)) : 0;
  const ry = roi ? Math.max(0, Math.min(1, roi.y)) : 0;
  const rw = roi ? Math.max(0.05, Math.min(1 - rx, roi.width)) : 1;
  const rh = roi ? Math.max(0.05, Math.min(1 - ry, roi.height)) : 1;

  const cropX = Math.floor(rx * srcWidth);
  const cropY = Math.floor(ry * srcHeight);
  const cropW = Math.max(1, Math.min(srcWidth - cropX, Math.round(rw * srcWidth)));
  const cropH = Math.max(1, Math.min(srcHeight - cropY, Math.round(rh * srcHeight)));

  const longest = Math.max(cropW, cropH);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));
  const data = new Uint8Array(outW * outH);
  const chroma = new Uint8Array(outW * outH);

  const invX = cropW / outW;
  const invY = cropH / outH;
  const rgb = [0, 0, 0];

  for (let y = 0; y < outH; y++) {
    const sy = scale === 1 ? cropY + y : cropY + (y + 0.5) * invY - 0.5;
    const y0 = Math.max(cropY, Math.min(cropY + cropH - 1, Math.floor(sy)));
    const y1 = Math.min(cropY + cropH - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let x = 0; x < outW; x++) {
      const sx = scale === 1 ? cropX + x : cropX + (x + 0.5) * invX - 0.5;
      const x0 = Math.max(cropX, Math.min(cropX + cropW - 1, Math.floor(sx)));
      const x1 = Math.min(cropX + cropW - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * srcWidth + x0) * 4;
      const i10 = (y0 * srcWidth + x1) * 4;
      const i01 = (y1 * srcWidth + x0) * 4;
      const i11 = (y1 * srcWidth + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = rgba[i00 + c] + (rgba[i10 + c] - rgba[i00 + c]) * fx;
        const bot = rgba[i01 + c] + (rgba[i11 + c] - rgba[i01 + c]) * fx;
        rgb[c] = top + (bot - top) * fy;
      }

      const o = y * outW + x;
      data[o] = Math.round(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
      chroma[o] = Math.round(Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]));
    }
  }

  return { width: outW, height: outH, data, chroma };
}
