import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowTurns, anchorsFrom, clusterSpeakers, finalTurns, turnsToRegions, fillGaps } from '../js/diarize.js';

// Neppe stemkenmerken: per spreker een vaste richting plus ruis (vaste "random" voor herhaalbaarheid).
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const voice = () => Float32Array.from({ length: 256 }, rnd);
const near = (v, noise) => Float32Array.from(v, (x) => x + rnd() * noise);

test('pyannote-uitkomst: stilte weg, overlap zonder sleutel, korte onderbreking samengevoegd', () => {
  const t = windowTurns([{ id: 0, start: 0, end: 1 }, { id: 1, start: 1, end: 3 }, { id: 1, start: 3.1, end: 4 }, { id: 4, start: 4, end: 5 }, { id: 2, start: 5, end: 9 }], 3, 30);
  assert.deepEqual(t, [{ start: 31, end: 34, key: '3:1' }, { start: 34, end: 35, key: null }, { start: 35, end: 39, key: '3:2' }]);
  assert.deepEqual(anchorsFrom(t).map((a) => [a.key, a.dur]), [['3:1', 3], ['3:2', 4]]);
});

test('drie stemmen worden drie sprekers, met opgegeven aantal en zonder', () => {
  const v = [voice(), voice(), voice()];
  const embs = [], who = [];
  for (let i = 0; i < 60; i++) { const s = i % 3; embs.push(near(v[s], 0.5)); who.push(s); }
  for (const k of [3, 0]) {
    const lab = clusterSpeakers(embs, embs.map(() => 5), k);
    const map = new Map();
    lab.forEach((l, i) => { assert.ok(l >= 0, 'niet onzeker'); if (!map.has(who[i])) map.set(who[i], l); assert.equal(map.get(who[i]), l); });
    assert.equal(new Set(lab).size, 3);
  }
});

test('een stem die tussen twee sprekers in ligt wordt "onzeker" (-1), niet gegokt', () => {
  const a = voice(), b = voice();
  const embs = [...Array.from({ length: 10 }, () => near(a, 0.2)), ...Array.from({ length: 10 }, () => near(b, 0.2)), Float32Array.from(a, (x, i) => x + b[i])];
  const lab = clusterSpeakers(embs, embs.map(() => 5), 2);
  assert.equal(lab[20], -1);
});

test('sprekers genummerd op volgorde van eerste keer spreken; "ja" gaat op in de buurbeurt', () => {
  const turns = [{ start: 0, end: 5, key: 'a' }, { start: 5.2, end: 5.5, key: 'b' }, { start: 6, end: 10, key: 'b' }, { start: 10.5, end: 14, key: 'a' }];
  const lab = new Map([['a', 1], ['b', 0]]);
  assert.deepEqual(finalTurns(turns, lab), [{ start: 0, end: 5.5, speaker: 0 }, { start: 6, end: 10, speaker: 1 }, { start: 10.5, end: 14, speaker: 0 }]);
});

test('beurten naar Whisper-stukken: zelfde spreker gebundeld tot 28 s, lange beurt geknipt', () => {
  const r = turnsToRegions([{ start: 0, end: 10, speaker: 0 }, { start: 11, end: 20, speaker: 0 }, { start: 20.5, end: 80, speaker: 1 }]);
  assert.deepEqual(r.map((x) => [Math.round(x.s / 1600) / 10, Math.round(x.e / 1600) / 10, x.speaker]), [[0, 20.2, 0], [20.4, 48.4, 1], [48.4, 76.4, 1], [76.4, 80.2, 1]]);
});

test('vangnet: gemiste spraak wordt "Spreker ?"', () => {
  const out = fillGaps([{ start: 0, end: 10, speaker: 0 }], [{ start: 0, end: 10 }, { start: 30, end: 45 }, { start: 50, end: 50.5 }]);
  assert.deepEqual(out, [{ start: 0, end: 10, speaker: 0 }, { start: 30, end: 45, speaker: -1 }]);
});
