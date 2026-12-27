import { useEffect, useRef } from 'react';
import type { BackgroundMode, CountResult } from '../cv/types.ts';

interface Props {
  frame: ImageData;
  result: CountResult | null;
  busy: boolean;
  error: string | null;
  mode: BackgroundMode;
  sensitivity: number;
  onModeChange: (m: BackgroundMode) => void;
  onSensitivityChange: (v: number) => void;
  onRetake: () => void;
}

export function ResultView({
  frame,
  result,
  busy,
  error,
  mode,
  sensitivity,
  onModeChange,
  onSensitivityChange,
  onRetake,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const view = useRef({ scale: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; scale: number } | null>(null);

  const applyTransform = () => {
    const c = canvasRef.current;
    if (c) c.style.transform = `translate(${view.current.x}px, ${view.current.y}px) scale(${view.current.scale})`;
  };

  // Draw the photo + markers at the analysis resolution
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const w = result?.width ?? frame.width;
    const h = result?.height ?? frame.height;
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const tmp = document.createElement('canvas');
    tmp.width = frame.width;
    tmp.height = frame.height;
    tmp.getContext('2d')!.putImageData(frame, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);
    tmp.width = tmp.height = 0;

    if (!result) return;
    const r = Math.max(5, Math.round(Math.sqrt(result.singlePartArea || 100) * 0.32));
    ctx.font = `bold ${Math.round(r * 1.15)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    result.markers.forEach((m, i) => {
      ctx.beginPath();
      ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
      ctx.fillStyle = m.clusterSize > 1 ? 'rgba(245,158,11,0.92)' : 'rgba(34,197,94,0.92)';
      ctx.fill();
      ctx.lineWidth = Math.max(1, r * 0.18);
      ctx.strokeStyle = '#0b1220';
      ctx.stroke();
      if (r >= 7) {
        ctx.fillStyle = '#0b1220';
        ctx.fillText(String(i + 1), m.x, m.y + 0.5);
      }
    });
  }, [frame, result]);

  useEffect(() => {
    view.current = { scale: 1, x: 0, y: 0 };
    applyTransform();
  }, [frame]);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: view.current.scale };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      view.current.scale = Math.min(8, Math.max(1, (pinch.current.scale * d) / pinch.current.dist));
    } else if (pointers.current.size === 1 && view.current.scale > 1) {
      view.current.x += e.clientX - prev.x;
      view.current.y += e.clientY - prev.y;
    }
    if (view.current.scale === 1) view.current.x = view.current.y = 0;
    applyTransform();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };
  const onWheel = (e: React.WheelEvent) => {
    view.current.scale = Math.min(8, Math.max(1, view.current.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
    if (view.current.scale === 1) view.current.x = view.current.y = 0;
    applyTransform();
  };

  return (
    <div className="result">
      <header className="result-head">
        <div className="count" aria-live="polite">
          {busy && !result ? (
            <span className="counting">세는 중…</span>
          ) : (
            <>
              <strong>{result?.count ?? 0}</strong>
              <span>개</span>
            </>
          )}
        </div>
        {result && <div className="meta">{busy ? '다시 계산 중…' : `${(result.processingMs / 1000).toFixed(2)}초 · v6`}</div>}
      </header>

      {(error || result?.warning) && <div className="warning">{error ?? result?.warning}</div>}

      <div
        ref={wrapRef}
        className="stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <canvas ref={canvasRef} className="stage-canvas" />
      </div>

      <footer className="result-controls">
        <div className="row">
          <div className="segmented small" role="radiogroup" aria-label="배경 종류">
            <button role="radio" aria-checked={mode === 'dark-bg'} className={mode === 'dark-bg' ? 'on' : ''} onClick={() => onModeChange('dark-bg')}>
              어두운 배경
            </button>
            <button role="radio" aria-checked={mode === 'light-bg'} className={mode === 'light-bg' ? 'on' : ''} onClick={() => onModeChange('light-bg')}>
              밝은 배경
            </button>
          </div>
        </div>
        <label className="slider">
          <span>감도</span>
          <input
            type="range"
            min={-30}
            max={30}
            step={5}
            value={sensitivity}
            onChange={(e) => onSensitivityChange(Number(e.target.value))}
          />
          <span className="slider-val">{sensitivity > 0 ? `+${sensitivity}` : sensitivity}</span>
        </label>
        <button className="btn primary big" onClick={onRetake}>
          다시 찍기
        </button>
      </footer>
    </div>
  );
}
