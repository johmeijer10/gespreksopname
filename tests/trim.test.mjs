import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTime, encodeWav, trimTranscript } from '../js/trim.js';

test('tijden lezen', () => {
  assert.equal(parseTime('12:30'), 750);
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime('95,5'), 95.5);
  assert.ok(Number.isNaN(parseTime('abc')));
  assert.ok(Number.isNaN(parseTime('')));
});

test('WAV heeft de juiste grootte en kop', async () => {
  const b = encodeWav([new Float32Array(16000), new Float32Array(16000)], 16000);
  assert.equal(b.size, 44 + 16000 * 2 * 2);
  const h = new DataView(await b.slice(0, 44).arrayBuffer());
  assert.equal(h.getUint16(22, true), 2);
  assert.equal(h.getUint32(24, true), 16000);
});

test('knippen: privépraat vooraf en achteraf verdwijnt, tijden schuiven op', () => {
  const T = { done: true, paragraphs: [
    { start: 0, end: 50, text: 'Privé: hoe was de vakantie?' },
    { start: 50, end: 65, text: 'Over de rand: vooral ervoor.' }, // 5 s binnen, 10 s buiten -> weg
    { start: 58, end: 70, text: 'Welkom, dan beginnen we.' }, // 2 s ervoor, rest binnen -> blijft
    { start: 3000, end: 3010, text: 'Afspraken.' },
    { start: 5300, end: 5390, text: 'Privé: tot zaterdag bij het voetbal.' },
  ] };
  const out = trimTranscript(T, 60, 5200);
  assert.deepEqual(out.paragraphs.map((p) => p.text), ['Welkom, dan beginnen we.', 'Afspraken.']);
  assert.equal(out.paragraphs[0].start, 0);
  assert.equal(out.paragraphs[0].end, 10);
  assert.equal(out.paragraphs[1].start, 2940);
  assert.equal(T.paragraphs.length, 5, 'origineel niet aangepast');
});

test('knippen tijdens half uitgeschreven gesprek: voortgang schuift mee', () => {
  assert.equal(trimTranscript({ paragraphs: [], doneUntil: 300 }, 100, 1000).doneUntil, 200);
  assert.deepEqual(trimTranscript({ segments: [], doneCh: [50, 2000] }, 100, 1000).doneCh, [0, 900]);
});
