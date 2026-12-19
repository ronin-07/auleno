import type { User } from 'firebase/auth';
import type { CachedPdf } from './pdf-preview';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly requestId: string | null;

  constructor(message: string, status: number, requestId: string | null = null) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.requestId = requestId;
  }
}

const desktop = process.env.NEXT_PUBLIC_STUDY_HUB_DESKTOP_BUILD === '1';
// '/' means same-origin requests: Vercel Services routes /api/* to FastAPI.
const BASE = desktop ? 'http://127.0.0.1:8766' :
  (process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? '/' : 'http://127.0.0.1:8000')).replace(/\/$/, '');

async function requestApi(route: string, init: RequestInit) {
  if (!desktop) return fetch(BASE + route, init);

  const [{ invoke }, { fetch: desktopFetch }] = await Promise.all([
    import('@tauri-apps/api/core'), import('@tauri-apps/plugin-http'),
  ]);
  init.signal?.throwIfAborted();
  let session: string;
  try {
    session = await invoke<string>('desktop_backend');
  } catch (error) {
    throw new Error(typeof error === 'string' ? error : 'Auleno could not start its local workspace.');
  }
  init.signal?.throwIfAborted();
  const headers = new Headers(init.headers);
  headers.set('X-Study-Hub-Desktop', 'prototype-5.5a');
  headers.set('X-Study-Hub-Session', session);
  return desktopFetch(BASE + route, { ...init, headers, connectTimeout: 3000, maxRedirections: 0 });
}
export async function api<T>(route: string, user: User | null, options?: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
  const token = user ? await user.getIdToken() : null;
  const controller = options?.timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), options!.timeoutMs) : null;
  const externalSignal = options?.signal;
  const abort = () => controller?.abort(externalSignal?.reason);
  if (controller && externalSignal?.aborted) abort();
  if (controller) externalSignal?.addEventListener('abort', abort, { once: true });
  try {
    const res = await requestApi(route, {
      method: options?.method || 'GET',
      headers: { ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: controller?.signal ?? externalSignal,
    });
    // Keep cancellation and the deadline active until JSON parsing completes.
    if (!res.ok) {
      let details = `${res.status} ${res.statusText}`;
      try { const e = await res.json(); if (typeof e.detail === 'string') details = e.detail; } catch {}
      throw new ApiRequestError(details, res.status, res.headers.get('x-vercel-id') || res.headers.get('x-request-id'));
    }
    if (res.status === 204) return undefined as T;
    return await res.json() as T;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (controller) externalSignal?.removeEventListener('abort', abort);
  }
}
/** Authorize the PDF even when a validated copy may already be in memory. */
export async function pdfBlob(route: string, user: User | null, signal?: AbortSignal, cached?: CachedPdf,
  onProgress?: (fraction: number) => void, availableBytes = Infinity): Promise<{ blob: Blob; etag: string | null }> {
  const token = user ? await user.getIdToken() : null;
  signal?.throwIfAborted();
  const res = await requestApi(route, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cached ? { 'If-None-Match': cached.etag } : {}),
    },
    cache: 'no-store', signal,
  });
  signal?.throwIfAborted();
  const etag = res.headers.get('etag');
  if (res.status === 304 && cached && etag === cached.etag) return cached;
  if (!res.ok) throw new ApiRequestError(`PDF retrieval failed (${res.status})`, res.status);
  const length = Number(res.headers.get('content-length'));
  const encoding = res.headers.get('content-encoding');
  const overBudget = 'Close a PDF tab to make room for this document.';
  if (Number.isSafeInteger(length) && length > availableBytes && (!encoding || encoding === 'identity')) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(overBudget);
  }
  let download = res;
  if (!desktop && onProgress && res.body && Number.isSafeInteger(length) && length > 0 &&
      (!encoding || encoding === 'identity')) {
    let loaded = 0;
    let previous = -1;
    const body = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        const progress = Math.min(1, loaded / length);
        if (progress - previous >= .01 || progress === 1 && previous < 1) {
          previous = progress;
          onProgress(progress);
        }
        controller.enqueue(chunk);
      },
    }));
    download = new Response(body, { headers: res.headers });
  }
  const received = await download.blob();
  if (received.size > availableBytes) throw new Error(overBudget);
  signal?.throwIfAborted();
  // The native HTTP response exposes headers separately from its Blob body.
  const nativeType = desktop ? res.headers.get('content-type') : null;
  const body = nativeType ? received.slice(0, received.size, nativeType) : received;
  if (!body.type.toLowerCase().startsWith('application/pdf')) throw new Error('Unexpected file type');
  const verified = etag && /^"sha256-[a-f0-9]{64}"$/.test(etag) && Number(res.headers.get('content-length')) === body.size;
  return { blob: body, etag: verified ? etag : null };
}
