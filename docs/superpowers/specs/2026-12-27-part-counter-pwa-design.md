# Part Counter PWA Design Spec

**Date:** 2026-12-27
**Project:** Countapp (Bolt, Wire Ferrule, Nut Counter Web App)
**Status:** Draft for Review

---

## 1. Purpose & Requirements

Build a lightweight, zero-cost Progressive Web App (PWA) that counts small metallic or dark hardware parts (bolts, wire ferrules, nuts, etc.) from a single smartphone photo on both iOS and Android without requiring App Store / Xcode 7-day certificate renewal.

### Core Constraints
- **Platform:** Single codebase PWA installable on both iOS (Safari → Add to Home Screen) and Android (Chrome → Install App), working offline after initial load.
- **No Cloud / No Cost:** 100% client-side computer vision inside the browser; no backend server, no external API keys, and no image uploads.
- **No Photo Storage:** Captured images are processed strictly in volatile memory (`ImageBitmap` / `Canvas` / `TypedArray`) and immediately discarded on retake or page close. Nothing is written to `localStorage`, `IndexedDB`, gallery, or server.
- **Accuracy First (No Manual Editing):** No tap-to-add/remove manual correction UI. The primary goal is high-accuracy automatic counting across isolated and touching parts of uniform type per photo.
- **Background Polarity:** Optimized by default for bright metallic parts on a dark matte background (`dark-bg`), with a simple toggle for dark parts on a bright background (`light-bg`).

---

## 2. User Flow & UI Architecture

The app has two minimal views: **Capture View** and **Result View**.

### 2.1 Capture View (Default)
- **Live Camera Preview:** Full-viewport rear camera stream (`facingMode: { ideal: 'environment' }`, preferring high resolution up to 1920×1080 or device native aspect).
- **ROI Guide Overlay:** Centered rectangular guide box (e.g., 84% width × 72% height, dark semi-transparent mask outside) instructing the user to keep parts inside the mat area and excluding desk/background borders.
- **Top Bar Controls:**
  - Polarity toggle: `어두운 배경` (default) / `밝은 배경`.
  - Torch/Flash toggle (shown only when `MediaTrackCapabilities.torch` is supported).
  - Photo upload button (`앨범 / 파일`) for testing existing photos or desktop use.
- **Bottom Bar:** Large shutter button (`촬영`).
- **Camera Fallback:** If `getUserMedia` is unavailable or permission is denied, automatically render a prominent native camera input button (`<input type="file" accept="image/*" capture="environment">`) so iOS/Android users can still shoot seamlessly.

### 2.2 Result View
- **Header:** Large, high-contrast count readout (e.g., `124 개`) + subtle processing time badge (e.g., `0.18s`).
- **Interactive Inspection Canvas:** Displays the captured ROI image with numbered circular dot markers drawn at every detected part center. Supports pinch-to-zoom and pan so the user can visually verify dense clusters.
- **Bottom Controls:**
  - **Sensitivity Slider** (`-30` to `+30`, default `0`): Allows instant re-counting in memory without retaking if lighting is unusual.
  - **Polarity Toggle** (mirrors Capture View and immediately re-runs counting on the in-memory image).
  - **Primary CTA:** `다시 찍기` — clears all in-memory image buffers and returns to Capture View.
- **Empty / Low-Contrast Warning:** If `count === 0` or foreground contrast is too low, displays a clear Korean hint ("부품이 감지되지 않았습니다. 배경 모드를 확인하거나 조금 더 가까이 촬영해 주세요.").

---

## 3. Computer Vision Pipeline (`src/cv/`)

All image processing is implemented in pure TypeScript with typed arrays (`Uint8Array`, `Int32Array`, `Float32Array`) and zero DOM dependencies so it runs identically inside a Web Worker (browser) and Node.js (Vitest).

### Module Breakdown

| Module | Responsibility | Input → Output |
|---|---|---|
| `src/cv/types.ts` | Shared types (`BackgroundMode`, `CountOptions`, `PartMarker`, `CountResult`, `GrayImage`) | Type definitions |
| `src/cv/preprocess.ts` | Downscale to max 1600px on longest edge, crop to ROI rectangle, convert RGBA to luminance grayscale (`0.299R + 0.587G + 0.114B`) | `ImageData`, ROI → `GrayImage` |
| `src/cv/background.ts` | Fast local background estimation via 2D Integral Image (Summed-Area Table) box blur (radius ~4% of image width, clamped 32–72px). Produces signed/clamped contrast map: `max(0, gray - bg)` for `dark-bg`, `max(0, bg - gray)` for `light-bg` | `GrayImage`, mode → `Uint8Array` contrast map |
| `src/cv/segment.ts` | Computes automatic threshold via Otsu's method on non-zero contrast histogram (with minimum noise floor + user sensitivity offset), applies binary thresholding, and runs a light morphological opening (3×3 cross-kernel erode → dilate) to remove mat speckle without breaking thin bolt shafts | contrast map, sensitivity → `Uint8Array` binary mask |
| `src/cv/components.ts` | 8-connectivity Connected-Component Labeling (BFS/queue). Computes pixel area, pixel index list, bounding box, centroid, and `touchesBorder` flag for each blob. Discards micro-noise (`area < minNoiseArea`) and large border-touching background artifacts (`touchesBorder && area > maxBorderArtifactRatio`) | binary mask → `Blob[]` |
| `src/cv/splitClusters.ts` | Estimates single-part reference area $A_1$ using robust lower-mode/median of non-noise blob areas (filtering out extreme outliers). Classifies blobs: `area < 1.55 * A_1` → 1 part at centroid; `area >= 1.55 * A_1` → cluster of $k = \max(2, \text{round}(\text{area} / A_1))$ parts. Uses local Euclidean Distance Transform inside the cluster's bounding box + farthest-point / peak-seeded k-means over cluster pixels to place $k$ well-separated markers | `Blob[]`, mask dimensions → `PartMarker[]` + `singlePartArea` |
| `src/cv/countParts.ts` | Orchestrates the full pipeline, validates contrast/sanity warnings, and returns `CountResult` | `GrayImage` / `ImageData`, `CountOptions` → `CountResult` |
| `src/cv/worker.ts` | Web Worker message handler receiving transferable `ArrayBuffer` RGBA image data and posting back `CountResult` | `postMessage` bridge |

### Key Algorithmic Safeguards for Real Photos
1. **Uneven Lighting Immunity:** Integral-image local background subtraction neutralizes left-to-right glare/shadow gradients on textured mats in $O(W \times H)$ time (~15–25ms).
2. **Border Artifact Rejection:** Blobs touching the ROI boundary with disproportionately large area or elongated border span (e.g., wooden desk or box edge) are excluded before single-part area calibration.
3. **Shape-Agnostic Calibration:** Calibrating $A_1$ per photo from isolated blobs works uniformly for cylindrical wire ferrules, elongated bolts, and hexagonal nuts without requiring the user to pick a part type or hold a fixed camera height.
4. **Touching Cluster Accuracy:** Combining area-ratio cluster cardinality ($k = \text{round}(A / A_1)$) with distance-transform-guided marker placement prevents both undercounting of clumped ferrules and over-splitting of elongated bolts.

---

## 4. PWA & Hosting Configuration

- **Framework:** Vite + React 18 + TypeScript.
- **PWA Plugin:** `vite-plugin-pwa` with `registerType: 'autoUpdate'`, generating:
  - `manifest.webmanifest` (`display: 'standalone'`, `orientation: 'portrait'`, Korean app name `부품 카운터`, icons 192×192 & 512×512).
  - Workbox Service Worker precaching all static assets (HTML, JS, CSS, Worker, icons) for full offline capability.
- **iOS Meta Tags:** `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-touch-icon`, `viewport-fit=cover`.
- **Deployment Target:** Pure static bundle (`dist/`), deployable to any free HTTPS static host (Vercel, Cloudflare Pages, GitHub Pages, Netlify).

---

## 5. Verification & Testing Strategy

1. **Unit Tests (Vitest):**
   - `background.ts`: Verifies glare/gradient removal on synthetic sloped backgrounds in both `dark-bg` and `light-bg` modes.
   - `segment.ts`: Verifies Otsu threshold separation and speckle removal.
   - `components.ts`: Verifies 8-connected blob extraction and border-artifact filtering.
   - `splitClusters.ts`: Verifies $A_1$ estimation and exact count recovery on synthetic isolated + 2/3/4-touching clusters and elongated bolt-like rectangles.
2. **Real-Photo Benchmark & Visual Verification:**
   - Run the CV pipeline via a Node test/verification script against the two user-provided sample photos (wire ferrules and bolts).
   - Render annotated output images with numbered markers overlaid and visually inspect every marker to tune thresholds, kernel sizes, and cluster-splitting parameters until accuracy is verified.
3. **Browser & Mobile Viewport Verification:**
   - Build production PWA (`npm run build`), verify zero TypeScript/build errors, and inspect the live app in mobile viewport (including file-upload test flow and result zoom/marker overlay).
