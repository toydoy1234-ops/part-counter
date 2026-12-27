# Part Counter PWA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-cost, offline-capable PWA that accurately counts hardware parts (bolts, wire ferrules, nuts) on iOS and Android from a single photo without saving images or requiring manual editing.

**Architecture:** A Vite + React + TypeScript static PWA (`vite-plugin-pwa`) running a pure TypeScript computer vision pipeline inside a Web Worker (`src/cv/`). The CV engine uses integral-image local background subtraction, Otsu thresholding with light morphological opening, 8-connected component analysis with border-artifact rejection, and isolated-part area auto-calibration with distance-transform-guided cluster splitting.

**Tech Stack:** Vite 6, React 18, TypeScript 5, `vite-plugin-pwa`, Vitest, HTML5 Canvas, Web Worker, WebRTC `getUserMedia`.

**Spec:** `docs/superpowers/specs/2026-12-27-part-counter-pwa-design.md`

## Global Constraints

- 100% client-side execution: zero backend servers, zero external API calls, zero image uploads.
- Zero photo persistence: never write captured images to `localStorage`, `IndexedDB`, cookies, cache, or disk; release buffers on retake.
- No manual add/delete marker editing UI; prioritize automatic counting accuracy.
- Support both `dark-bg` (default: bright parts on dark mat) and `light-bg` (dark parts on bright surface).
- Pure TypeScript CV modules in `src/cv/` must have zero DOM dependencies so they run identically in Web Worker and Vitest (Node.js).
- Installable PWA for iOS Safari and Android Chrome with offline Service Worker precaching.

---

### Task 1: Project Scaffold, PWA Config & Shared CV Types

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vite.config.ts`
- Create: `index.html`
- Create: `public/icon.svg`
- Create: `src/main.tsx`
- Create: `src/cv/types.ts`

**Interfaces:**
- Produces:
  - `BackgroundMode = 'dark-bg' | 'light-bg'`
  - `RoiRect = { x: number; y: number; width: number; height: number }` (normalized `0..1`)
  - `GrayImage = { width: number; height: number; data: Uint8Array }`
  - `BlobInfo = { id: number; area: number; minX: number; minY: number; maxX: number; maxY: number; cx: number; cy: number; touchesBorder: boolean; pixels: Int32Array }`
  - `PartMarker = { x: number; y: number; clusterSize: number }`
  - `CountOptions = { mode: BackgroundMode; sensitivity: number; roi?: RoiRect }`
  - `CountResult = { count: number; markers: PartMarker[]; width: number; height: number; singlePartArea: number; processingMs: number; warning?: string }`

- [ ] **Step 1: Create `package.json` with Vite, React, TypeScript, `vite-plugin-pwa`, and Vitest**

```json
{
  "name": "part-counter-pwa",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite --host",
    "build": "tsc -b && vite build",
    "preview": "vite preview --host",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@vitejs/plugin-react": "^4.3.4",
    "typescript": "^5.7.2",
    "vite": "^6.0.6",
    "vite-plugin-pwa": "^0.21.1",
    "vitest": "^2.1.8"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`, `vite.config.ts`, `index.html`, and `public/icon.svg`**

Configure `vite-plugin-pwa` with `registerType: 'autoUpdate'`, standalone portrait manifest (`부품 카운터`), and Workbox precaching for all static assets and worker bundles. Include iOS PWA meta tags (`apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `viewport-fit=cover`) in `index.html`.

- [ ] **Step 3: Create `src/cv/types.ts`**

```ts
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
```

- [ ] **Step 4: Install dependencies and verify Vitest runs**

Run: `npm install && npx tsc --noEmit`
Expected: Clean install and zero TypeScript errors.

---

### Task 2: Preprocessing & Local Background Normalization

**Files:**
- Create: `src/cv/preprocess.ts`
- Create: `src/cv/background.ts`
- Test: `src/cv/__tests__/background.test.ts`

**Interfaces:**
- Consumes: `GrayImage`, `BackgroundMode`, `RoiRect` from `src/cv/types.ts`
- Produces:
  - `rgbaToGrayRoi(rgba: Uint8ClampedArray, srcWidth: number, srcHeight: number, roi?: RoiRect, maxDim?: number): GrayImage`
  - `computeContrastMap(gray: GrayImage, mode: BackgroundMode, radius?: number): Uint8Array`

- [ ] **Step 1: Write failing unit tests in `src/cv/__tests__/background.test.ts`**

Test:
1. `rgbaToGrayRoi` correctly crops to normalized ROI, downscales when exceeding `maxDim`, and computes luminance.
2. `computeContrastMap` removes a strong left-to-right linear glare gradient (e.g., background rising from 40 to 130) so bright parts (`bg + 70`) on both left and right sides yield nearly identical high contrast values in `dark-bg` mode.
3. `computeContrastMap` in `light-bg` mode extracts dark parts (`bg - 70`) on a bright uneven background.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cv/__tests__/background.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/cv/preprocess.ts` and `src/cv/background.ts`**

- `preprocess.ts`: Computes pixel ROI bounds, scales down with area/bilinear sampling if `max(roiW, roiH) > maxDim` (default `1600`), and converts RGBA to `Uint8Array` grayscale.
- `background.ts`: Builds a `(width + 1) * (height + 1)` `Float64Array` 2D integral image (Summed-Area Table), computes local box mean in $O(1)$ per pixel for `radius = clamp(round(max(w, h) * 0.04), 32, 72)`, and outputs `clamp(gray - mean, 0, 255)` for `dark-bg` or `clamp(mean - gray, 0, 255)` for `light-bg`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/cv/__tests__/background.test.ts`
Expected: PASS.

---

### Task 3: Automatic Segmentation & Connected Components

**Files:**
- Create: `src/cv/segment.ts`
- Create: `src/cv/components.ts`
- Test: `src/cv/__tests__/segment-components.test.ts`

**Interfaces:**
- Consumes: `BlobInfo` from `src/cv/types.ts`
- Produces:
  - `computeOtsuThreshold(contrast: Uint8Array, minFloor?: number): number`
  - `segmentForeground(contrast: Uint8Array, width: number, height: number, sensitivity?: number): { mask: Uint8Array; threshold: number }`
  - `extractBlobs(mask: Uint8Array, width: number, height: number): BlobInfo[]`

- [ ] **Step 1: Write failing unit tests in `src/cv/__tests__/segment-components.test.ts`**

Test:
1. `segmentForeground` cleanly separates bright foreground squares from noisy background and removes isolated 1px noise specks via 3×3 cross morphological opening.
2. `extractBlobs` finds exact count, area, and centroids of 8-connected components.
3. `extractBlobs` rejects micro-noise (`area < 12`) and rejects a large border-touching background strip (simulating the bright wooden desk on the edge of the mat).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cv/__tests__/segment-components.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/cv/segment.ts` and `src/cv/components.ts`**

- `segment.ts`:
  - Computes Otsu threshold over contrast values `> 8` (ignoring flat zero background so sparse small parts don't pull the threshold down to noise), clamps with a minimum floor (e.g., `18`), and applies sensitivity offset (`threshold - sensitivity * 0.6`).
  - Applies 3×3 cross-kernel erode → dilate (opening) to eliminate single-pixel mat grain while preserving thin bolt shafts.
- `components.ts`:
  - 8-connectivity BFS using preallocated `Int32Array` queue and `Uint8Array` visited buffer.
  - Marks `touchesBorder` when `minX === 0 || minY === 0 || maxX === width - 1 || maxY === height - 1`.
  - Filters out tiny noise (`area < minNoiseArea`) and large border-touching artifacts (`touchesBorder && (area > totalPixels * 0.008 || span > max(width, height) * 0.18)`).

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/cv/__tests__/segment-components.test.ts`
Expected: PASS.

---

### Task 4: Single-Part Area Calibration, Cluster Splitting, Pipeline & Web Worker

**Files:**
- Create: `src/cv/splitClusters.ts`
- Create: `src/cv/countParts.ts`
- Create: `src/cv/worker.ts`
- Test: `src/cv/__tests__/countParts.test.ts`

**Interfaces:**
- Consumes: `rgbaToGrayRoi`, `computeContrastMap`, `segmentForeground`, `extractBlobs`
- Produces:
  - `estimateSinglePartArea(blobs: BlobInfo[]): number`
  - `splitBlobsIntoMarkers(blobs: BlobInfo[], width: number, height: number): { markers: PartMarker[]; singlePartArea: number }`
  - `countPartsFromGray(gray: GrayImage, options: Pick<CountOptions, 'mode' | 'sensitivity'>): CountResult`
  - `countPartsFromRgba(rgba: Uint8ClampedArray, width: number, height: number, options: CountOptions): CountResult`

- [ ] **Step 1: Write failing unit tests in `src/cv/__tests__/countParts.test.ts`**

Test:
1. Synthetic image with 10 isolated rectangles + 2 pairs of touching rectangles + 1 triple cluster on an uneven dark gradient → returns exact count `17` and 17 distinct markers.
2. Synthetic image with 12 elongated bolt-like shapes (18×4 px) including 2 touching in an L-shape → returns exact count `12` (no over-splitting of elongated shafts).
3. Synthetic empty low-contrast image → returns `count: 0` with a Korean `warning` message.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cv/__tests__/countParts.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/cv/splitClusters.ts`, `src/cv/countParts.ts`, and `src/cv/worker.ts`**

- `estimateSinglePartArea`:
  - Filters out tiny fragments below 25% of the median area.
  - Finds the primary mode / robust lower-median of blob areas (since isolated single parts form the densest peak in the area histogram, while multi-part clusters sit at $2\times, 3\times, \dots$).
- `splitBlobsIntoMarkers`:
  - Discards residual specks with `area < 0.35 * A1`.
  - If `area < 1.55 * A1`, emits 1 marker at `(blob.cx, blob.cy)`.
  - If `area >= 1.55 * A1`, computes `k = Math.max(2, Math.round(blob.area / A1))`, runs a local 2-pass Chamfer/Euclidean distance transform inside the blob's bounding box, selects `k` distance-weighted farthest-point seeds, and refines with 8 iterations of k-means over the blob's foreground pixels to place `k` markers cleanly on each part.
- `countParts.ts`: Orchestrates all stages and records `processingMs`.
- `worker.ts`: Receives `{ id, rgbaBuffer, width, height, options }`, runs `countPartsFromRgba`, and posts `{ id, result }`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run`
Expected: All CV unit tests PASS.

---

### Task 5: Real-Photo Accuracy Verification & Tuning

**Files:**
- Create: `scripts/verify-samples.mjs` (dev-only verification script using `sharp` or canvas/jpeg decoder if available, or lightweight PNG/JPEG reader)

- [ ] **Step 1: Run CV pipeline against the two user-uploaded real photos**

Decode:
- `media_1798331658573_045521a3.jpg` (wire ferrules)
- `media_1798331662630_66d96a40.jpg` (bolts, including right-edge desk border)

Output annotated verification images (with red/green numbered dots at every `PartMarker`) to the artifact directory and inspect them with `read_file`.

- [ ] **Step 2: Tune parameters if any misses, false positives, or cluster miscounts appear**

Verify:
- Zero markers on the matte foam texture or embossed mat logo.
- Zero markers on the right-edge wooden desk / box in Image 2.
- Accurate count on isolated AND touching wire ferrules in Image 1.
- Accurate count on isolated AND touching elongated bolts in Image 2.
- Re-run `npx vitest run` after any tuning so unit tests stay green.

---

### Task 6: Capture View, Result View & Main App UI

**Files:**
- Create: `src/styles/app.css`
- Create: `src/hooks/usePartCounter.ts`
- Create: `src/components/CameraView.tsx`
- Create: `src/components/ResultView.tsx`
- Create: `src/App.tsx`

**Interfaces:**
- Consumes: `CountOptions`, `CountResult`, `BackgroundMode`, `RoiRect` from `src/cv/types.ts` and `src/cv/worker.ts`
- Produces: Complete mobile-first React PWA UI.

- [ ] **Step 1: Create `src/hooks/usePartCounter.ts`**

Manages a singleton Web Worker instance (`new Worker(new URL('../cv/worker.ts', import.meta.url), { type: 'module' })`), transfers `ImageData.data.buffer`, tracks `isProcessing`, and provides a `count(imageData, options)` promise with request cancellation for rapid slider adjustments.

- [ ] **Step 2: Create `src/components/CameraView.tsx`**

- Requests rear camera via `navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })`.
- Renders centered ROI guide box overlay (`DEFAULT_ROI = { x: 0.08, y: 0.14, width: 0.84, height: 0.72 }`).
- Top controls: `어두운 배경` / `밝은 배경` pill toggle, Torch button (when supported), `사진 불러오기` file input trigger.
- Bottom large shutter button capturing current video frame to an offscreen `<canvas>` (never persisted).
- Automatic fallback view with `<input type="file" accept="image/*" capture="environment">` when camera stream is unavailable or denied.

- [ ] **Step 3: Create `src/components/ResultView.tsx`**

- Displays prominent count (`{result.count} 개`) and processing time (`{(result.processingMs / 1000).toFixed(2)}초`).
- Draws captured ROI image + high-contrast numbered dot markers on an interactive `<canvas>` supporting touch pinch-to-zoom, mouse wheel zoom, and pan drag.
- Bottom panel: Sensitivity slider (`-30`..`+30`), background mode toggle (re-runs counting immediately on the in-memory frame), and `다시 찍기` button (clears in-memory frame and returns to `CameraView`).
- Shows warning banner if `result.warning` is set.

- [ ] **Step 4: Wire `src/App.tsx`, `src/main.tsx`, and `src/styles/app.css`**

Dark industrial-clean mobile UI (`100dvh`, `safe-area-inset` padding for iOS notch/home indicator, high-contrast emerald/amber accents). Ensure `beforeunload` / retake clears all canvas/bitmap references.

---

### Task 7: Production PWA Build & End-to-End Verification

- [ ] **Step 1: Run full test suite & production build**

Run: `npm test && npm run build`
Expected: All Vitest tests pass, `tsc -b` passes with zero errors, `dist/` contains `manifest.webmanifest`, `sw.js`, and worker chunks.

- [ ] **Step 2: Verify live app in browser**

Start preview server (`npm run preview`) and verify:
- App loads cleanly with zero console errors.
- Uploading the real sample photos runs the Web Worker and renders accurate count + numbered markers.
- `다시 찍기` cleanly resets state with no persisted image data.
