import { useEffect, useRef, useState } from 'react';
import type { BackgroundMode } from '../cv/types.ts';

interface Props {
  mode: BackgroundMode;
  onModeChange: (m: BackgroundMode) => void;
  onCapture: (frame: ImageData) => void;
}

/** Normalized guide box shown on the live preview; also used as the analysis ROI. */
export const GUIDE_ROI = { x: 0.06, y: 0.1, width: 0.88, height: 0.8 };

const MAX_CAPTURE = 2400;

function drawToImageData(source: CanvasImageSource, w: number, h: number): ImageData {
  const scale = Math.min(1, MAX_CAPTURE / Math.max(w, h));
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, cw, ch);
  return ctx.getImageData(0, 0, cw, ch);
}

/** Crops the frame to the area visible inside the guide box (object-fit: cover aware). */
function cropToGuide(full: ImageData, viewW: number, viewH: number): ImageData {
  // Video is rendered with object-fit: cover; map guide box from view to frame coords
  const scale = Math.max(viewW / full.width, viewH / full.height);
  const visW = viewW / scale;
  const visH = viewH / scale;
  const offX = (full.width - visW) / 2;
  const offY = (full.height - visH) / 2;
  const x = Math.round(offX + GUIDE_ROI.x * visW);
  const y = Math.round(offY + GUIDE_ROI.y * visH);
  const w = Math.round(GUIDE_ROI.width * visW);
  const h = Math.round(GUIDE_ROI.height * visH);
  const canvas = document.createElement('canvas');
  canvas.width = full.width;
  canvas.height = full.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.putImageData(full, 0, 0);
  return ctx.getImageData(x, y, w, h);
}

export function CameraView({ mode, onModeChange, onCapture }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  useEffect(() => {
    let active: MediaStream | null = null;
    let cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('이 브라우저에서는 실시간 카메라를 사용할 수 없습니다.');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
        audio: false,
      })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        active = s;
        setStream(s);
        const track = s.getVideoTracks()[0];
        const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
        setTorchSupported(!!caps.torch);
      })
      .catch(() => setCameraError('카메라 권한이 없거나 사용할 수 없습니다.'));
    return () => {
      cancelled = true;
      active?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  const toggleTorch = async () => {
    const track = stream?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const shoot = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const full = drawToImageData(v, v.videoWidth, v.videoHeight);
    onCapture(cropToGuide(full, v.clientWidth, v.clientHeight));
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const data = drawToImageData(bitmap, bitmap.width, bitmap.height);
    bitmap.close();
    onCapture(data); // gallery/native photos: analyse the full frame
  };

  return (
    <div className="camera">
      {stream ? (
        <video ref={videoRef} className="camera-video" playsInline muted autoPlay />
      ) : (
        <div className="camera-fallback">
          <p>{cameraError ?? '카메라 준비 중…'}</p>
          {cameraError && (
            <button className="btn primary big" onClick={() => nativeRef.current?.click()}>
              카메라로 촬영하기
            </button>
          )}
        </div>
      )}

      {stream && (
        <div className="guide-mask" aria-hidden>
          <div
            className="guide-box"
            style={{
              left: `${GUIDE_ROI.x * 100}%`,
              top: `${GUIDE_ROI.y * 100}%`,
              width: `${GUIDE_ROI.width * 100}%`,
              height: `${GUIDE_ROI.height * 100}%`,
            }}
          >
            <span>부품이 모두 이 안에 들어오게 찍어주세요 · v6</span>
          </div>
        </div>
      )}

      <div className="topbar">
        <div className="segmented" role="radiogroup" aria-label="배경 종류">
          <button role="radio" aria-checked={mode === 'dark-bg'} className={mode === 'dark-bg' ? 'on' : ''} onClick={() => onModeChange('dark-bg')}>
            어두운 배경
          </button>
          <button role="radio" aria-checked={mode === 'light-bg'} className={mode === 'light-bg' ? 'on' : ''} onClick={() => onModeChange('light-bg')}>
            밝은 배경
          </button>
        </div>
        {torchSupported && (
          <button className={`btn icon ${torchOn ? 'on' : ''}`} onClick={toggleTorch} aria-label="플래시">
            ⚡
          </button>
        )}
      </div>

      <div className="bottombar">
        <button className="btn ghost" onClick={() => fileRef.current?.click()}>
          사진 불러오기
        </button>
        <button className="shutter" onClick={stream ? shoot : () => nativeRef.current?.click()} aria-label="촬영" />
        <span className="spacer" />
      </div>

      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />
      <input ref={nativeRef} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
    </div>
  );
}
