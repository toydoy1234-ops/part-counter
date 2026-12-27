import { describe, expect, it } from 'vitest';
import { extractBlobs } from '../components.ts';
import { segmentForeground } from '../segment.ts';

describe('segmentation & connected components', () => {
  it('segments bright squares and removes 1px noise specks', () => {
    const width = 120;
    const height = 100;
    const contrast = new Uint8Array(width * height);

    // Background noise (values 0..18)
    for (let i = 0; i < contrast.length; i++) {
      contrast[i] = i % 15;
    }
    // Single-pixel hot specks that should be removed by opening
    contrast[10 * width + 10] = 140;
    contrast[15 * width + 50] = 160;

    // Two 10x10 bright parts
    for (let y = 30; y < 40; y++) {
      for (let x = 25; x < 35; x++) contrast[y * width + x] = 150;
      for (let x = 70; x < 80; x++) contrast[y * width + x] = 150;
    }

    const { mask } = segmentForeground(contrast, width, height, 0);
    const blobs = extractBlobs(mask, width, height);

    expect(blobs).toHaveLength(2);
    expect(Math.round(blobs[0].cx)).toBeCloseTo(30, 0);
    expect(Math.round(blobs[1].cx)).toBeCloseTo(75, 0);
  });

  it('rejects large border-touching background strips', () => {
    const width = 200;
    const height = 150;
    const mask = new Uint8Array(width * height);

    // Bright wooden desk strip on the right border (15px wide, full height)
    for (let y = 1; y < height - 1; y++) {
      for (let x = width - 16; x < width - 1; x++) {
        mask[y * width + x] = 1;
      }
    }

    // 3 real parts inside the mat
    const centers = [
      [40, 40],
      [80, 70],
      [110, 110],
    ];
    for (const [cx, cy] of centers) {
      for (let y = cy - 4; y <= cy + 4; y++) {
        for (let x = cx - 4; x <= cx + 4; x++) {
          mask[y * width + x] = 1;
        }
      }
    }

    const blobs = extractBlobs(mask, width, height);
    expect(blobs).toHaveLength(3);
  });
});
