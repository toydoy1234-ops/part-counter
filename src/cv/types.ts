export type BackgroundMode = 'dark-bg' | 'light-bg';

export interface RoiRect {
  /** Normalized 0..1 coordinates */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
  /** Optional per-pixel chroma (max(R,G,B) - min(R,G,B)) used to tell the mat from other surfaces */
  chroma?: Uint8Array;
}

export interface BlobInfo {
  id: number;
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  touchesBorder: boolean;
  /** Mean contrast of pixels inside this blob (0..255) */
  meanContrast: number;
  /** Flat pixel indices (y * width + x) */
  pixels: Int32Array;
}

export interface PartMarker {
  x: number;
  y: number;
  clusterSize: number;
}

export interface CountOptions {
  mode: BackgroundMode;
  /** -30 (less sensitive) to +30 (more sensitive), default 0 */
  sensitivity: number;
  roi?: RoiRect;
}

export interface CountResult {
  count: number;
  markers: PartMarker[];
  width: number;
  height: number;
  singlePartArea: number;
  processingMs: number;
  warning?: string;
}
