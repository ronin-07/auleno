import {test} from 'node:test';
import assert from 'node:assert/strict';
import {suggestDestination} from '../lib/drive-suggestion.ts';

test('Drive suggestions require unambiguous courses and explicit bounded weeks',()=>{
  const courses=[{id:'a',code:'MAT101',title:'Algèbre linéaire',week_count:12},
    {id:'b',code:'BIO202',title:'Biology',week_count:8}];
  const guess=(...names)=>suggestDestination(names,courses);
  assert.equal(guess('MAT-101_wk03.pdf','Algebre lineaire Semaine 3.pdf').week,3);
  assert.equal(guess('MAT101 lecture 7.pdf').week,0);
  assert.equal(guess('MAT101 W13.pdf').week,0);
  assert.equal(guess('MAT101 W3','MAT101 W4').week,0);
  assert.equal(guess('MAT101','BIO202'),undefined);
  assert.equal(guess('MAT1010.pdf'),undefined);
  assert.equal(guess('MAT101 BIO202.pdf'),undefined);
  assert.equal(suggestDestination(['MAT101'],[...courses,courses[0]]),undefined);
});
