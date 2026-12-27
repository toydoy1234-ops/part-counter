import type { BlobInfo } from './types.ts';

const DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const DY = [-1, -1, -1, 0, 0, 1, 1, 1];

/**
 * Extracts 8-connected foreground blobs while discarding tiny dust noise
 * and large border-touching background artifacts (e.g. desk edges outside the mat).
 */
export function extractBlobs(
  mask: Uint8Array,
  width: number,
  height: number,
  contrast?: Uint8Array,
): BlobInfo[] {
  const totalPixels = width * height;
  const minNoiseArea = Math.max(12, Math.round(totalPixels * 0.000012));
  const maxBorderArea = totalPixels * 0.006;
  const maxBorderSpan = Math.max(width, height) * 0.16;

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const blobs: BlobInfo[] = [];
  let nextId = 1;

  for (let start = 0; start < totalPixels; start++) {
    if (mask[start] === 0 || visited[start] === 1) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let sumX = 0;
    let sumY = 0;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / width) | 0;
      const x = idx - y * width;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sumX += x;
      sumY += y;

      for (let d = 0; d < 8; d++) {
        const nx = x + DX[d];
        const ny = y + DY[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (mask[nIdx] === 1 && visited[nIdx] === 0) {
          visited[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    }

    const area = tail;
    if (area < minNoiseArea) continue;

    // Morphological opening zeroes the 1px outer frame, so border-touching
    // artifacts appear at x<=1, y<=1, x>=width-2, or y>=height-2.
    const touchesBorder =
      minX <= 1 || minY <= 1 || maxX >= width - 2 || maxY >= height - 2;

    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;

    if (
      touchesBorder &&
      (area > maxBorderArea || spanX > maxBorderSpan || spanY > maxBorderSpan)
    ) {
      continue;
    }

    const pixels = new Int32Array(area);
    let contrastSum = 0;
    for (let i = 0; i < area; i++) {
      const p = queue[i];
      pixels[i] = p;
      if (contrast) contrastSum += contrast[p];
    }

    blobs.push({
      id: nextId++,
      area,
      minX,
      minY,
      maxX,
      maxY,
      cx: sumX / area,
      cy: sumY / area,
      touchesBorder,
      meanContrast: contrast ? contrastSum / area : 255,
      pixels,
    });
  }

  return blobs;
}
