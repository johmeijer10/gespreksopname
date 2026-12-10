import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wer, words } from '../js/testbench.js';

test('woorden: leestekens en hoofdletters tellen niet', () => {
  assert.deepEqual(words("Douwe wurket yn 'e soarch."), ['douwe', 'wurket', 'yn', 'e', 'soarch']);
});
test('WER: 1 vervanging op 4 woorden = 25%', () => {
  assert.equal(wer('de rente is laag', 'de rente was laag').wer, 0.25);
  assert.equal(wer('a b c', 'a b c').wer, 0);
  assert.equal(wer('a b', '').wer, 1);
});
