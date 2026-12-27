import {
  contrastFromBackground,
  defaultRadius,
  estimateBackground,
  gaussianBlurAdaptive,
} from './background.ts';
import { extractBlobs } from './components.ts';
import { rgbaToGrayRoi } from './preprocess.ts';
import { dilate, fillSmallHoles, segmentForeground } from './segment.ts';
import { splitBlobsIntoMarkers } from './splitClusters.ts';
import type { BlobInfo, CountOptions, CountResult, GrayImage } from './types.ts';

/**
 * Drops blobs sitting on a surface that is clearly not the mat (e.g. a bright
 * wooden desk at the photo edge when counting on a dark mat): their local
 * background differs strongly from the typical background under the parts.
 */
function filterOffMat(
  blobs: BlobInfo[],
  bg: Float32Array,
  bgChroma: Float32Array | null,
  width: number,
  mode: CountOptions['mode'],
): BlobInfo[] {
  if (blobs.length < 3) return blobs;
  const at = (arr: Float32Array, b: BlobInfo) => arr[Math.round(b.cy) * width + Math.round(b.cx)];
  const medianOf = (arr: Float32Array) => {
    const v = blobs.map((b) => at(arr, b)).sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  const med = medianOf(bg);
  const medC = bgChroma ? medianOf(bgChroma) : 0;
  return blobs.filter((b) => {
    const v = at(bg, b);
    const lumOk = mode === 'dark-bg' ? v <= med * 1.6 + 25 : v >= med / 1.6 - 25;
    const chromaOk = !bgChroma || Math.abs(at(bgChroma, b) - medC) <= 35;
    return lumOk && chromaOk;
  });
}

/**
 * Drops weak mat-texture blobs whose mean contrast is far below the real parts
 * in the same photo (e.g. faint foam ridges barely crossing the threshold).
 */
function filterWeakContrast(blobs: BlobInfo[]): BlobInfo[] {
  if (blobs.length < 4) return blobs;
  // Reference contrast from the largest blobs (guaranteed to be real parts, not tiny specks)
  const byArea = [...blobs].sort((a, b) => b.area - a.area);
  const topN = byArea.slice(0, Math.min(30, Math.max(4, Math.ceil(byArea.length * 0.2))));
  const topContrasts = topN.map((b) => b.meanContrast).sort((a, b) => a - b);
  const refContrast = topContrasts[topContrasts.length >> 1];
  const minContrast = refContrast * 0.52;
  return blobs.filter((b) => b.meanContrast >= minContrast);
}

export function countPartsFromGray(
  gray: GrayImage,
  options: Pick<CountOptions, 'mode' | 'sensitivity'>,
): CountResult {
  const t0 = performance.now();
  const { width, height } = gray;
  const smooth = gaussianBlurAdaptive(gray);
  const radius = defaultRadius(width, height);

  // Pass 1: rough foreground to exclude from the background estimate
  const bg1 = estimateBackground(smooth, radius);
  const c1 = contrastFromBackground(smooth, bg1, options.mode);
  const rough = segmentForeground(c1, width, height, options.sensitivity).mask;

  // Pass 2: background from mat pixels only
  const bgMask = dilate(rough, width, height, 3);
  const bg2 = estimateBackground(smooth, radius, bgMask);
  const c2 = contrastFromBackground(smooth, bg2, options.mode);
  const { mask } = segmentForeground(c2, width, height, options.sensitivity);
  fillSmallHoles(mask, width, height, Math.max(64, Math.round(width * height * 0.00015)));

  const bgChroma = gray.chroma
    ? estimateBackground({ width, height, data: gray.chroma }, radius, bgMask)
    : null;
  const rawBlobs = extractBlobs(mask, width, height, c2);
  const matBlobs = filterOffMat(rawBlobs, bg2, bgChroma, width, options.mode);
  const blobs = filterWeakContrast(matBlobs);
  const { markers, singlePartArea } = splitBlobsIntoMarkers(blobs, width);
  const processingMs = Math.round(performance.now() - t0);

  let warning: string | undefined;
  if (markers.length === 0) {
    warning = '부품이 감지되지 않았습니다. 배경 모드(어두운/밝은)를 확인하거나 조금 더 가까이 촬영해 주세요.';
  }

  return {
    count: markers.length,
    markers,
    width,
    height,
    singlePartArea: Math.round(singlePartArea),
    processingMs,
    warning,
  };
}

export function countPartsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: CountOptions,
): CountResult {
  const gray = rgbaToGrayRoi(rgba, width, height, options.roi);
  return countPartsFromGray(gray, {
    mode: options.mode,
    sensitivity: options.sensitivity,
  });
}
