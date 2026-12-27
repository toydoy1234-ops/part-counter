import { buildBackgroundModel, gaussianBlurAdaptive } from './background.ts';
import { extractBlobs } from './components.ts';
import { rgbaToGrayRoi } from './preprocess.ts';
import { fillSmallHoles, segmentForeground } from './segment.ts';
import { splitBlobsIntoMarkers } from './splitClusters.ts';
import type { BlobInfo, CountOptions, CountResult, GrayImage } from './types.ts';

/**
 * Rejects blobs sitting on a completely different surface outside the mat
 * (e.g. a bright colored wooden desk at the edge of a dark mat).
 * Uses the percentile background model so dense piles on the mat are NEVER dropped.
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
  const medBg = medianOf(bg);
  const medChroma = bgChroma ? medianOf(bgChroma) : 0;

  return blobs.filter((b) => {
    const lum = at(bg, b);
    const lumOk = mode === 'dark-bg' ? lum <= medBg * 1.7 + 35 : lum >= medBg / 1.7 - 35;
    const chromaOk = !bgChroma || Math.abs(at(bgChroma, b) - medChroma) <= 35;
    return lumOk && chromaOk;
  });
}

/**
 * Drops faint mat-sparkle blobs whose peak OR mean Z-score is much weaker than
 * the real metallic parts (referenced from the largest 20 blobs so thousands of
 * tiny specks can never drag the reference down).
 */
function filterWeakPeaks(blobs: BlobInfo[]): BlobInfo[] {
  if (blobs.length < 4) return blobs;
  const byArea = [...blobs].sort((a, b) => b.area - a.area);
  const top = byArea.slice(0, Math.min(20, Math.max(4, Math.ceil(blobs.length * 0.15))));
  const peaks = top.map((b) => b.maxZ).sort((a, b) => a - b);
  const means = top.map((b) => b.meanZ).sort((a, b) => a - b);
  const refPeak = peaks[peaks.length >> 1];
  const refMean = means[means.length >> 1];
  const minPeak = refPeak * 0.56;
  const minMean = refMean * 0.62;
  return blobs.filter((b) => b.maxZ >= minPeak && b.meanZ >= minMean);
}

export function countPartsFromGray(
  gray: GrayImage,
  options: Pick<CountOptions, 'mode' | 'sensitivity'>,
): CountResult {
  const t0 = performance.now();
  const { width, height } = gray;

  const smooth = gaussianBlurAdaptive(gray);
  const { bg, bgChroma, zMap } = buildBackgroundModel(smooth, options.mode);
  const { mask } = segmentForeground(zMap, width, height, options.sensitivity);
  fillSmallHoles(mask, width, height, Math.max(64, Math.round(width * height * 0.0002)));

  const rawBlobs = extractBlobs(mask, width, height, zMap);
  const matBlobs = filterOffMat(rawBlobs, bg, bgChroma, width, options.mode);
  const blobs = filterWeakPeaks(matBlobs);
  const { markers, singlePartArea } = splitBlobsIntoMarkers(blobs, width, height);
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
