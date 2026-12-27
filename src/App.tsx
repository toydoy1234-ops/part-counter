import { useEffect, useState } from 'react';
import { CameraView } from './components/CameraView.tsx';
import { ResultView } from './components/ResultView.tsx';
import type { BackgroundMode, CountResult } from './cv/types.ts';
import { usePartCounter } from './hooks/usePartCounter.ts';

export function App() {
  const count = usePartCounter();
  const [mode, setMode] = useState<BackgroundMode>('dark-bg');
  const [sensitivity, setSensitivity] = useState(0);
  // The captured frame lives only in memory and is dropped on retake.
  const [frame, setFrame] = useState<ImageData | null>(null);
  const [result, setResult] = useState<CountResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!frame) return;
    let stale = false;
    setBusy(true);
    setError(null);
    const t = setTimeout(() => {
      count(frame, { mode, sensitivity })
        .then((r) => {
          if (!stale && r) setResult(r);
        })
        .catch((e: Error) => !stale && setError(e.message))
        .finally(() => !stale && setBusy(false));
    }, 60);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [frame, mode, sensitivity, count]);

  const retake = () => {
    setFrame(null);
    setResult(null);
    setError(null);
    setSensitivity(0);
  };

  return frame ? (
    <ResultView
      frame={frame}
      result={result}
      busy={busy}
      error={error}
      mode={mode}
      sensitivity={sensitivity}
      onModeChange={setMode}
      onSensitivityChange={setSensitivity}
      onRetake={retake}
    />
  ) : (
    <CameraView
      mode={mode}
      onModeChange={setMode}
      onCapture={(f) => {
        setResult(null);
        setFrame(f);
      }}
    />
  );
}
