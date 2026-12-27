import { useCallback, useEffect, useRef } from 'react';
import type { CountOptions, CountResult } from '../cv/types.ts';
import type { WorkerRequest, WorkerResponse } from '../cv/worker.ts';

/** Runs the counting pipeline in a Web Worker; only the latest request resolves. */
export function usePartCounter() {
  const workerRef = useRef<Worker | null>(null);
  const seqRef = useRef(0);
  const pendingRef = useRef<{ id: number; resolve: (r: CountResult | null) => void; reject: (e: Error) => void } | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL('../cv/worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = pendingRef.current;
      if (!p || p.id !== e.data.id) return;
      pendingRef.current = null;
      if (e.data.error || !e.data.result) p.reject(new Error(e.data.error ?? '분석 실패'));
      else p.resolve(e.data.result);
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  return useCallback((image: ImageData, options: CountOptions): Promise<CountResult | null> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('워커가 준비되지 않았습니다.'));
    pendingRef.current?.resolve(null); // superseded
    const id = ++seqRef.current;
    // Copy so the caller keeps its frame for re-counting with other settings
    const copy = image.data.slice().buffer;
    return new Promise((resolve, reject) => {
      pendingRef.current = { id, resolve, reject };
      const msg: WorkerRequest = { id, rgbaBuffer: copy, width: image.width, height: image.height, options };
      worker.postMessage(msg, [copy]);
    });
  }, []);
}
