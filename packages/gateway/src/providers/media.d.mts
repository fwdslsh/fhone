import type { Endpoint } from '../config';

export function providerRequest(endpoint: Endpoint, path: string, body: object | FormData, signal?: AbortSignal): Promise<Response>;
export function waveFile(samples: Int16Array, rate: number): ArrayBuffer;
export function transcriptionRequest(endpoint: Endpoint, samples: Int16Array, rate: number, signal?: AbortSignal): Promise<Response>;
export function speechRequest(endpoint: Endpoint, text: string, voice: string, signal?: AbortSignal): Promise<Response>;
