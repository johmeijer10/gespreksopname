// Tests voor het opsporen van herhalingslussen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLoop, cleanupLoops, groupRegions, splitRegion, appendParagraphs } from '../js/transcriber.js';

test('"ja klopt" 40 keer is een lus en wordt één keer', () => {
  const d = detectLoop(Array(40).fill('ja klopt,').join(' '));
  assert.equal(d.loop, true);
  assert.equal(d.text, 'ja klopt,');
});

test('gewoon "ja ja ja" of "ja klopt" is geen lus', () => {
  assert.equal(detectLoop('Ja ja ja, dat klopt. Ja klopt, en de rente was drie procent.').loop, false);
  assert.equal(detectLoop('nee nee nee nee').loop, false);
});

test('lus midden in een zin: de rest van de tekst blijft staan', () => {
  const d = detectLoop('De hypotheek is bij de Rabobank ' + Array(8).fill('en dan gaan we verder').join(' ') + ' en dat was het.');
  assert.equal(d.loop, true);
  assert.equal(d.text, 'De hypotheek is bij de Rabobank en dan gaan we verder en dat was het.');
});

test('onnatuurlijk veel woorden per seconde wordt opgemerkt', () => {
  const words = Array.from({ length: 80 }, (_, i) => `woord${i}`).join(' ');
  assert.equal(detectLoop(words, 5).dense, true);
  assert.equal(detectLoop(words, 30).dense, false);
});

test('dezelfde zin in veel alinea\'s na elkaar wordt één gemarkeerde alinea met tijdstippen', () => {
  const paras = [{ start: 0, end: 5, text: 'Goedemorgen allemaal.' }];
  for (let i = 0; i < 12; i++) paras.push({ start: 10 + i * 30, end: 12 + i * 30, text: 'Ja, klopt.' });
  paras.push({ start: 400, end: 405, text: 'De koopsom is drie ton.' });
  const out = cleanupLoops(paras);
  assert.equal(out.length, 3);
  assert.equal(out[1].flag, 'loop');
  assert.equal(out[1].start, 10);
  assert.equal(out[1].end, 12 + 11 * 30);
});

test('drie keer "ja klopt" in losse beurten blijft gewoon staan', () => {
  const paras = [1, 2, 3].map((i) => ({ start: i * 10, end: i * 10 + 1, text: 'ja klopt' }));
  assert.equal(cleanupLoops(paras).length, 3);
});

test('door de medewerker gecorrigeerde tekst wordt niet aangepast', () => {
  const t = Array(10).fill('ja').join(' ');
  assert.equal(cleanupLoops([{ start: 0, end: 1, text: t, edited: true }])[0].text, t);
});

test('spraakstukken worden gebundeld tot max. 28 s, niet over sprekerwissels heen', () => {
  const SR = 16000;
  const regs = [{ s: 0, e: 5 * SR }, { s: 6 * SR, e: 20 * SR }, { s: 21 * SR, e: 35 * SR }, { s: 36 * SR, e: 38 * SR, speaker: 1 }];
  const g = groupRegions(regs);
  assert.deepEqual(g.map((r) => [r.s / SR, r.e / SR]), [[0, 20], [21, 35], [36, 38]]);
});

test('opnieuw proberen: lang stuk wordt in delen van max. ~10 s geknipt', () => {
  const SR = 16000, a = new Float32Array(30 * SR).map((_, i) => Math.sin(i / 7) * (i % 48000 < 8000 ? 0.01 : 0.5));
  const parts = splitRegion(a, { s: 0, e: a.length }, 10 * SR);
  assert.ok(parts.length >= 3);
  assert.equal(parts[0].s, 0); assert.equal(parts.at(-1).e, a.length);
  for (const p of parts) assert.ok(p.e - p.s <= 12.5 * SR);
});

test('gemarkeerde stukken worden niet met gewone tekst samengevoegd', () => {
  const out = [];
  appendParagraphs(out, [{ start: 0, end: 2, text: 'a' }, { start: 2, end: 4, text: 'b', flag: 'loop' }, { start: 4, end: 5, text: 'c' }]);
  assert.equal(out.length, 3);
  assert.equal(out[1].flag, 'loop');
});

test('aangrenzende markeringen met dezelfde tekst worden één markering', () => {
  const out = cleanupLoops([0, 10, 20].map((t) => ({ start: t, end: t + 10, text: 'ja klopt', flag: 'loop', speaker: 0 })));
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].start, out[0].end, out[0].speaker], [0, 30, 0]);
});
