import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Desktop panels share the Weekly focus goal feature treatment', () => {
  assert.match(source('app/page.tsx'), /focus-week-goal auleno-feature/);
  for (const [component, surface] of [
    ['desktop-library', 'desktop-import-card'],
    ['desktop-library', 'import-surface'],
    ['desktop-sources', 'import-surface'],
    ['desktop-settings', 'desktop-settings-panel'],
    ['reader-focus', 'reader-focus'],
  ]) {
    const markup = source('components/' + component + '.tsx');
    const panels = [...markup.matchAll(/className="([^"]+)"/g)]
      .map(match => match[1].split(' ')).filter(classes => classes.includes(surface));
    assert.ok(panels.length && panels.every(classes => classes.includes('auleno-feature') === (surface !== 'import-surface')), surface);
  }
  assert.match(source('app/auleno-fidelity.css'), /architectural-arches\.svg/);
});
