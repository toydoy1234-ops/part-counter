import { countPartsFromRgba } from './countParts.ts';
import type { CountOptions, CountResult } from './types.ts';

export interface WorkerRequest {
  id: number;
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  options: CountOptions;
}

export interface WorkerResponse {
  id: number;
  result?: CountResult;
  error?: string;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, rgbaBuffer, width, height, options } = event.data;
  try {
    const rgba = new Uint8ClampedArray(rgbaBuffer);
    const result = countPartsFromRgba(rgba, width, height, options);
    const response: WorkerResponse = { id, result };
    self.postMessage(response);
  } catch (err) {
    const response: WorkerResponse = {
      id,
      error: err instanceof Error ? err.message : '이미지 분석 중 오류가 발생했습니다.',
    };
    self.postMessage(response);
  }
};
