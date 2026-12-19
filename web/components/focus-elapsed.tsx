'use client';

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { type FocusSession, duration } from '@/lib/types';
import {
  type FocusClockAnchor, recoverFocusClock, focusClockDisplaySeconds, focusClockProgress, formatFocusDialTime,
} from '@/lib/focus-timing';

function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

type FocusTick = {wallMs:number; monoMs:number};
const serverTick: FocusTick = {wallMs:0, monoMs:0};
let tick: FocusTick = {wallMs:Date.now(), monoMs:monotonicNow()};
const listeners = new Set<() => void>();
let interval: number | null = null;

function publishTick() {
  tick = {wallMs:Date.now(), monoMs:monotonicNow()};
  listeners.forEach(listener => listener());
}

/** One shared 100ms ticker for both readouts, independent of the main Page. */
function subscribeToTick(listener: () => void) {
  listeners.add(listener);
  if (interval === null) {
    interval = window.setInterval(publishTick, 100);
    document.addEventListener('visibilitychange', publishTick);
    publishTick();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && interval !== null) {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', publishTick);
      interval = null;
    }
  };
}
const noSubscription = () => () => {};
const getTick = () => tick;
const getServerTick = () => serverTick;

/** Only the timer children subscribe: nothing else rerenders every 100ms. */
function useClockSample(session: FocusSession, anchor: FocusClockAnchor | null) {
  const recovered = useMemo(
    () => recoverFocusClock(session, Date.now(), monotonicNow()),
    [session.id, session.status, session.started_at, session.pause_started_at,
      session.accumulated_pause_seconds, session.ended_at],
  );
  const clock = anchor?.sessionId === session.id && anchor.status === session.status ? anchor : recovered;
  const sample = useSyncExternalStore(clock.status==='running'?subscribeToTick:noSubscription,
    getTick, getServerTick);
  return { clock, wallMs:sample.wallMs, monoMs:sample.monoMs };
}

export const FocusElapsed = memo(function FocusElapsed({session, anchor}: {
  session: FocusSession; anchor: FocusClockAnchor | null;
}) {
  const {clock, wallMs, monoMs} = useClockSample(session, anchor);
  return <>{duration(focusClockDisplaySeconds(clock, session.mode, wallMs, monoMs))}</>;
});

export function ReaderClock({session, anchor, compact=false}: {
  session: FocusSession; anchor: FocusClockAnchor | null; compact?: boolean;
}) {
  const {clock,wallMs,monoMs}=useClockSample(session,anchor);
  const time=formatFocusDialTime(focusClockDisplaySeconds(clock,session.mode,wallMs,monoMs));
  const progress=focusClockProgress(clock,session.mode,wallMs,monoMs);
  if(compact)return <b className="reader-clock">{session.status==='paused'?'Ⅱ ':''}{time}</b>;
  return <>
    <strong className="reader-clock" role="timer">{time}</strong>
    {session.mode!=='free'&&<progress aria-label="Focus target" value={progress} max={1}/>}
    {progress>=1&&<small role="status">Target reached · Finish when ready</small>}
  </>;
}

export function FocusFace({ time, label, detail, progress = 0, running = false, motion = false, description }: {
  time: string; label: string; detail: string; progress?: number; running?: boolean; motion?: boolean; description?: string;
}) {
  return <div className="timer-dial au-focus-dial" data-running={running} data-motion={motion}
    role={description ? 'timer' : undefined} aria-label={description}>
    <span className="au-focus-pulse" aria-hidden="true"/>
    <svg className="au-focus-ring" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <circle className="au-ring-track" cx="50" cy="50" r="44.375"/>
      {progress > 0 && <circle className="au-ring-progress" cx="50" cy="50" r="44.375" pathLength="100"
        style={{'--au-ring-offset': 100 * (1 - progress)} as CSSProperties}/>}
    </svg>
    <div className="au-focus-inner">
      <span className="au-focus-label au-focus-eyebrow">{label}</span>
      <strong className="au-focus-time">{time}</strong>
      <span className="au-focus-label">{detail}</span>
    </div>
  </div>;
}

export const FocusDial = memo(function FocusDial({session, anchor, motion}: {
  session: FocusSession; anchor: FocusClockAnchor | null; motion: boolean;
}) {
  const {clock, wallMs, monoMs} = useClockSample(session, anchor);
  const stopwatch = session.mode === 'free';
  const progress = focusClockProgress(clock, session.mode, wallMs, monoMs);
  const targetReached = !stopwatch && progress >= 1;
  const time = formatFocusDialTime(focusClockDisplaySeconds(clock, session.mode, wallMs, monoMs));
  const previousTarget = useRef({sessionId:session.id, reached:targetReached});
  const [showCompletion, setShowCompletion] = useState(false);
  useEffect(() => {
    const previous = previousTarget.current;
    previousTarget.current = {sessionId:session.id, reached:targetReached};
    if (previous.sessionId !== session.id) {setShowCompletion(false);return;}
    if (previous.reached || !targetReached) return;
    setShowCompletion(true);
    const timeout = window.setTimeout(() => setShowCompletion(false), 2100);
    return () => window.clearTimeout(timeout);
  }, [session.id, targetReached]);

  return <>
    <FocusFace time={time}
      label={stopwatch ? 'Stopwatch' : 'Focus target'}
      detail={targetReached ? 'Target reached · Finish when you’re ready' : clock.status === 'paused' ? 'Paused' : stopwatch ? 'Elapsed time' : 'Time remaining'}
      progress={progress} running={clock.status==='running'&&!targetReached} motion={motion&&!stopwatch}
      description={`Focus timer ${clock.status}, ${time} ${stopwatch?'elapsed':'remaining'}`}/>
    {showCompletion && <div className="workspace-sr-only" role="status">Focus target reached</div>}
  </>;
});
