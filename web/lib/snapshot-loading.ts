import type { SnapshotChanges, SnapshotCollection } from './snapshot-cache';

/** Recovery policy for the private workspace read. No user data is cached here. */
export type SnapshotLoadProblem = {
  kind: 'startup' | 'auth' | 'access' | 'connection' | 'service';
  title: string;
  description: string;
  diagnostics: string;
};

type HttpFailure = { status?: unknown; requestId?: unknown; message?: unknown; name?: unknown };
function responseStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as HttpFailure).status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

export function canRetrySnapshot(error: unknown): boolean {
  const status = responseStatus(error);
  if (status !== null) return [408, 429, 500, 502, 503, 504].includes(status);
  return error instanceof TypeError || (error instanceof Error && error.name === 'AbortError');
}

/** One bounded retry for transient cold starts or temporary network failures. */
export async function fetchSnapshotWithRetry<T>(
  request: () => Promise<T>,
  pause: (milliseconds: number) => Promise<void> = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  try {
    return await request();
  } catch (error) {
    signal?.throwIfAborted();
    if (!canRetrySnapshot(error)) throw error;
    await pause(500);
    signal?.throwIfAborted();
    return request();
  }
}

/** Coalesce reads for the same account and week, tracking writes during each read. */
export function createSnapshotCoordinator() {
  let active: {
    key: string;
    controller: AbortController;
    changes: SnapshotChanges;
    promise: Promise<boolean>;
  } | undefined;

  function cancel() {
    active?.controller.abort();
    active = undefined;
  }

  return {
    run(key: string, read: (signal: AbortSignal, changes: SnapshotChanges) => Promise<boolean>, fresh = false) {
      if (active?.key === key && !fresh) return active.promise;
      cancel();
      const controller = new AbortController();
      const changes: SnapshotChanges = {};
      const promise = Promise.resolve()
        .then(() => controller.signal.aborted ? false : read(controller.signal, changes))
        .finally(() => { if (active?.controller === controller) active = undefined; });
      active = { key, controller, changes, promise };
      return promise;
    },
    cancel,
    retain(collection: SnapshotCollection, id?: string) {
      if (!active || collection === 'sessions' || collection === 'focus_stats') return;
      const changed = active.changes[collection];
      if (changed === 'all') return;
      if (id === undefined) active.changes[collection] = 'all';
      else active.changes[collection] = new Set([...(changed ?? []), id]);
    },
  };
}

export function describeSnapshotFailure(error: unknown, desktop = false): SnapshotLoadProblem {
  const status = responseStatus(error);
  const http = error && typeof error === 'object' ? (error as HttpFailure) : {};
  if (desktop && typeof http.message === 'string') {
    if (/Workspace database (missing or empty|is incomplete)/.test(http.message)) return {
      kind: 'startup', title: 'Workspace database needs recovery',
      description: 'Your PDFs have been preserved. Reconnect the original storage or restore the matching workspace database from backup before retrying.',
      diagnostics: 'Local database missing or incomplete.',
    };
    if (http.message.startsWith('Desktop components do not match.')) return {
      kind: 'startup', title: 'Desktop components do not match',
      description: 'Reinstall the matching Auleno build before opening your workspace.',
      diagnostics: 'Unsupported local API version.',
    };
  }
  if (desktop) return {
    kind: 'startup',
    title: 'Could not open your local Auleno workspace',
    description: 'Choose Retry loading to reconnect to your workspace.',
    diagnostics: typeof http.message === 'string' ? http.message : 'The local backend did not respond.',
  };
  const requestId = typeof http.requestId === 'string' && /^[\w.-]{1,120}$/.test(http.requestId)
    ? ` · Request ${http.requestId}` : '';
  const diagnostics = status !== null ? `Snapshot API: HTTP ${status}${requestId}`
    : error instanceof Error ? `Snapshot API: ${error.name === 'AbortError' ? 'Request timed out' : 'Network or response error'}`
      : 'Snapshot API: Unknown error';
  if (status === 401) return {kind:'auth', title:'Your sign-in needs refreshing', description:'Retry loading your workspace. If sign-in is still required, sign out and continue with Google again.', diagnostics};
  if (status === 403) return {kind:'access', title:'This account cannot access Auleno', description:'You can sign out and try an account with access to this workspace.', diagnostics};
  if (status === 404) return {kind:'service', title:'Auleno API route is missing', description:'The workspace service could not be found. Try again when the service is available.', diagnostics};
  if (status !== null && status >= 500) return {kind:'service', title:'Auleno service is temporarily unavailable', description:'Auleno could not read your workspace. Try again in a moment.', diagnostics};
  if (status === 429) return {kind:'service', title:'Too many requests', description:'Auleno is temporarily rate-limited. Retry once the service is ready.', diagnostics};
  if (status !== null) return {kind:'startup', title:'Auleno could not load your workspace', description:'Try again. If the problem continues, use the technical details below for troubleshooting.', diagnostics};
  if (error instanceof Error && error.name === 'AbortError') return {kind:'connection', title:'Auleno is taking too long to respond', description:'Check your connection, then try loading your workspace again.', diagnostics};
  if (error instanceof TypeError) return {kind:'connection', title:'Could not reach the Auleno API', description:'Check your connection, then try loading your workspace again.', diagnostics};
  return {kind:'startup', title:'Auleno returned an unexpected response', description:'The app could not read the workspace response. Try loading it again.', diagnostics};
}
