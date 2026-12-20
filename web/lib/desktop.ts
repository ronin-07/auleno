import type { Resource } from './types';

export const desktopBuild = process.env.NEXT_PUBLIC_STUDY_HUB_DESKTOP_BUILD === '1';
export const desktopLibraryId = 'desktop-library';

export async function enterDesktopFocusFullscreen() {
  if (!desktopBuild || !/Windows/i.test(navigator.userAgent)) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const current = getCurrentWindow();
  if (await current.isFullscreen()) return;
  await current.setFullscreen(true);
  return () => current.setFullscreen(false);
}

export type DesktopWorkspace = 'personal' | 'sample';
export type DesktopSetup = {
  api_version: number;
  drive_available: boolean;
  initialized: boolean;
  personal_directory: string;
  beta: boolean;
  workspace: DesktopWorkspace;
};
export type DesktopDestination = {
  courseId?: string; weekNumber?: number; kind?: Resource['kind']; examPaperId?: string;
};
export type DesktopPdfMode = 'link' | 'copy';
export type DesktopPdfSelection = { id: number; names: string[] };
export type DesktopPdfDrop = { type: 'enter' | 'leave'; target: number } | { type: 'drop'; id: number; target: number };
let nextPdfDropTarget = 0;

async function desktopCommand<T>(command: string, args: Record<string, unknown> = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new Error(typeof error === 'string' ? error : 'Auleno could not complete this action.');
  }
}

export type DesktopSourceState = {
  drive: boolean;
  folders: { id: string; name: string; warning: string; files: { id: string; name: string }[] }[];
};

export function desktopSource<T>(action: 'connect' | 'browse' | 'watch' | 'scan' | 'forget' | 'add' | 'drive' | 'pick' | 'reconnect' | 'link' | 'sync' | 'disconnect' | 'availability' | 'cancel' | 'progress', options: {
  query?: string; cursor?: string; folder?: string; files?: string[]; mode?: DesktopPdfMode; destination?: DesktopDestination;
} = {}) {
  return desktopCommand<T>('desktop_sources', { action, ...options });
}

export function selectDesktopPdfs(single: boolean) {
  return desktopCommand<DesktopPdfSelection | null>('desktop_select_pdfs', { single });
}

export async function listenDesktopPdfDrops(handle: (event: DesktopPdfDrop) => void, signal: AbortSignal) {
  const { listen } = await import('@tauri-apps/api/event');
  const target = ++nextPdfDropTarget;
  const unlisten = await listen<DesktopPdfDrop>('studyhub-pdf-drop', ({ payload }) => {
    if (!signal.aborted && payload.target === target) handle(payload);
  });
  const stopListening = async () => {
    try { await unlisten(); } catch { /* The webview may already be closing. */ }
  };
  if (signal.aborted) {
    await stopListening();
    return;
  }
  const disable = () => desktopCommand<void>('desktop_set_pdf_drop_target', { target, enabled: false }).catch(() => {});
  const stop = () => { void stopListening(); void disable(); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await desktopCommand<void>('desktop_set_pdf_drop_target', { target, enabled: true });
    if (signal.aborted) await disable();
  } catch (error) {
    signal.removeEventListener('abort', stop);
    if (!signal.aborted) await stopListening();
    throw error;
  }
}

export function takeDesktopPdfDrop(target: number, dropId: number, single: boolean) {
  return desktopCommand<DesktopPdfSelection>('desktop_take_pdf_drop', { target, dropId, single });
}

export function addDesktopPdfs(selectionId: number, fileIndices: number[], mode: DesktopPdfMode, destination: DesktopDestination) {
  return desktopCommand<{ added: number; skipped: number }>('desktop_add_pdfs', {
    selectionId, fileIndices, mode, destination: { kind: 'other', ...destination },
  });
}

export function relinkDesktopPdf(resourceId: string) {
  return desktopCommand<boolean>('desktop_relink_pdf', { resourceId });
}

export function switchDesktopWorkspace(workspace: DesktopWorkspace) {
  return desktopCommand<void>('desktop_switch_workspace', { workspace });
}

export function moveDesktopWorkspace() {
  return desktopCommand<boolean>('desktop_move_workspace');
}

export function applyDesktopTitleBar(dark: boolean) {
  return desktopCommand<void>('desktop_title_bar', { dark });
}
