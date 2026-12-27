import { describe, expect, it } from 'vitest';
import { computeContrastMap } from '../background.ts';
import { rgbaToGrayRoi } from '../preprocess.ts';

describe('preprocess & background normalization', () => {
  it('crops ROI and downscales RGBA to grayscale + chroma', () => {
    const w = 100;
    const h = 100;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const v = x >= 20 && x < 80 && y >= 20 && y < 80 ? 200 : 30;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }

    const gray = rgbaToGrayRoi(rgba, w, h, { x: 0.2, y: 0.2, width: 0.6, height: 0.6 }, 30);
    expect(gray.width).toBe(30);
    expect(gray.height).toBe(30);
    expect(gray.data[0]).toBe(200);
    expect(gray.chroma?.[0]).toBe(0);
  });

  it('gives parts in glare and in shadow comparable contrast (dark-bg)', () => {
    const width = 200;
    const height = 100;
    const data = new Uint8Array(width * height);

    // Illumination ramps 45 (shadow, left) -> 125 (glare, right)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[y * width + x] = Math.round(45 + (x / width) * 80);
      }
    }
    // Parts reflect ~2x the mat under the same light
    for (let y = 45; y < 55; y++) {
      for (let x = 30; x < 40; x++) data[y * width + x] *= 2;
      for (let x = 160; x < 170; x++) data[y * width + x] *= 2;
    }

    const contrast = computeContrastMap({ width, height, data }, 'dark-bg', 25);
    const leftPart = contrast[50 * width + 35];
    const rightPart = contrast[50 * width + 165];

    expect(leftPart).toBeGreaterThan(90);
    expect(rightPart).toBeGreaterThan(90);
    expect(Math.abs(leftPart - rightPart) / Math.max(leftPart, rightPart)).toBeLessThan(0.25);
    expect(contrast[10 * width + 35]).toBeLessThan(10);
    expect(contrast[10 * width + 165]).toBeLessThan(10);
  });

  it('extracts dark parts on bright uneven background in light-bg mode', () => {
    const width = 160;
    const height = 80;
    const data = new Uint8Array(width * height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[y * width + x] = Math.round(180 + (x / width) * 50);
      }
    }
    for (let y = 35; y < 45; y++) {
      for (let x = 75; x < 85; x++) data[y * width + x] -= 100;
    }

    const contrast = computeContrastMap({ width, height, data }, 'light-bg', 20);
    expect(contrast[40 * width + 80]).toBeGreaterThan(60);
    expect(contrast[10 * width + 10]).toBeLessThan(10);
  });
});
