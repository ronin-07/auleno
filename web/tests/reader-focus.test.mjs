import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

test('Desktop PDF confirmation starts the shared session without minimizing the reader',()=>{
  const page=source('app/page.tsx');
  const controls=page.split('focus={desktopBuild?{')[1]?.split('}:undefined}')[0];
  assert.match(controls,/session:active,anchor:focusClock/);
  assert.match(controls,/startFocus\(pdf.courseId\|\|'',item,mode\)/);
  assert.match(controls,/finish:reviewFinish/);
  assert.doesNotMatch(controls,/minimizeReading|startFrom\(/);
  const panel=source('components/reader-focus.tsx');
  assert.match(panel,/onSubmit=[\s\S]*controls.start\(draft.item,draft.mode\)/);
  assert.match(panel,/event.stopPropagation\(\);setDraft\(null\)/);
});

test('Expanded and collapsed reader timers share Focus timing and manual completion',()=>{
  const reader=source('components/pdf-workspace.tsx');
  assert.match(reader,/!studyOpen&&focus\?\.session\?<ReaderClock compact/);
  assert.match(reader,/ReaderFocus key=\{pdf.key\}/);
  const clock=source('components/focus-elapsed.tsx').split('function ReaderClock')[1].split('export function')[0];
  assert.match(clock,/focusClockDisplaySeconds/);
  assert.match(clock,/session.mode!=='free'&&<progress/);
  assert.match(clock,/Finish when ready/);
  assert.doesNotMatch(clock,/setInterval|setTimeout/);
});
