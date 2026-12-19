'use client';

import { useState } from 'react';
import { ArrowRight, BookOpen, HardDrive, FolderInput, LoaderCircle } from 'lucide-react';
import { Card, SectionTitle } from '@/components/common';
import { AuthFrame } from '@/components/auleno-entry';
import { aulenoBrand } from '@/lib/brand';
import type { DesktopSetup, DesktopWorkspace } from '@/lib/desktop';

export function DesktopWelcome({ theme, onToggleTheme, onSetup, onSample }: {
  theme: 'light' | 'dark'; onToggleTheme: () => void; onSetup: () => Promise<void>; onSample?: () => Promise<void>;
}) {
  const [pending, setPending] = useState<DesktopWorkspace | null>(null);
  const [error, setError] = useState('');

  const begin = async (workspace: DesktopWorkspace, action: () => Promise<void>) => {
    setPending(workspace);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Setup could not finish. Try again.'); }
    finally { setPending(null); }
  };

  return <AuthFrame theme={theme} screen="welcome" onToggleTheme={onToggleTheme}>
    <span className="eyebrow">Welcome to Auleno</span>
    <h1>Make room<br className="entry-heading-break"/> for knowledge.</h1>
    <p className="auth-lead">Choose how to begin. Your desktop workspace is available offline.</p>
    <div className="auth-choices">
      <button type="button" className="btn primary auth-choice-card auleno-feature" disabled={!!pending} onClick={()=>void begin('personal',onSetup)}>
        <span className="entry-feature-icon">
          {pending==='personal'?<LoaderCircle size={19} className="spin" aria-hidden="true"/>:<FolderInput size={19} aria-hidden="true"/>}
        </span>
        <span><strong>Create your workspace</strong><small>Start blank with your own courses and materials.</small></span>
        <ArrowRight size={16} aria-hidden="true"/>
      </button>
      {onSample&&<button type="button" className="btn secondary auth-choice-card" disabled={!!pending} onClick={()=>void begin('sample',onSample)}>
        <span className="entry-feature-icon">
          {pending==='sample'?<LoaderCircle size={19} className="spin" aria-hidden="true"/>:<BookOpen size={19} aria-hidden="true"/>}
        </span>
        <span><strong>Explore a sample workspace</strong><small>Try existing features with sample courses and PDFs.</small></span>
        <ArrowRight size={16} aria-hidden="true"/>
      </button>}
    </div>
    <div className="auth-feedback" tabIndex={error?0:undefined} role={error?'region':undefined} aria-label={error?'Workspace setup feedback':undefined}>
      {pending&&<p role="status">{pending==='personal'?'Creating your workspace…':'Opening the sample workspace…'}</p>}
      {error&&<p role="alert" className="alert">{error}</p>}
    </div>
  </AuthFrame>;
}


export function DesktopSettings({ setup, busy, onSwitch, onMove }: {
  setup: DesktopSetup; busy: boolean;
  onSwitch: (workspace: DesktopWorkspace) => Promise<void>; onMove: () => Promise<void>;
}) {
  const [pending, setPending] = useState<'switch' | 'move' | null>(null);
  const [error, setError] = useState('');
  const sample = setup.workspace === 'sample';
  const workspaceName = sample ? 'Sample workspace' : 'Personal workspace';
  const next = sample ? 'personal' : 'sample';

  const change = async (action: 'switch' | 'move') => {
    setPending(action);
    setError('');
    try {
      if (action === 'switch') await onSwitch(next);
      else await onMove();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the workspace.');
    } finally {
      setPending(null);
    }
  };

  return <div className="stack desktop-settings">
    <div className="page-heading"><div><h1>Settings</h1><p>{aulenoBrand.name} {aulenoBrand.version} · {setup.beta ? 'Beta' : 'Desktop'} · {process.env.NEXT_PUBLIC_DESKTOP_REVISION || 'local'}</p></div></div>
    {setup.beta && <Card className="desktop-settings-panel auleno-feature">
      <SectionTitle title="Workspace" icon={BookOpen}/>
      <div className="desktop-data-location">
        <div><strong>{workspaceName}</strong><span>Sample and personal study data are stored separately.</span></div>
        <button type="button" className="btn secondary" disabled={busy || !!pending} onClick={() => void change('switch')}>
          {sample ? 'Switch to personal' : 'Switch to sample'}
        </button>
      </div>
    </Card>}
    <Card className="desktop-settings-panel auleno-feature">
      <SectionTitle title="Storage" icon={HardDrive}/>
      <div className="desktop-data-location">
        <div><strong>Personal workspace location</strong><span>{setup.personal_directory}</span></div>
        <button type="button" className="btn secondary" disabled={busy || !!pending} onClick={() => void change('move')}>
          <FolderInput size={16} aria-hidden="true"/> Move personal workspace…
        </button>
      </div>
      <p className="muted">Auleno creates a workspace folder in the location you choose. Imported PDFs move with your workspace. Linked originals stay in place.</p>
    </Card>
    {pending && <p role="status" className="muted">{pending === 'move' ? 'Updating workspace location…' : 'Switching workspace…'}</p>}
    {error && <p role="alert" className="exam-attempt-error">{error}</p>}
  </div>;
}
