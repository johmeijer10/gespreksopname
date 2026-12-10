// Tests voor de samenvattingsopdracht. Alle namen en bedragen zijn verzonnen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryText, fixedRules, transcriptText, vocabList, speakerName, DEFAULT_PROMPTS } from '../js/export.js';

const fake = () => ({
  id: 't1', type: 'hypotheek', title: 'Testgesprek', createdAt: Date.UTC(2026, 11, 1, 9), durationMs: 5400000,
  employee: 'Test Adviseur', participants: 'Piet Testklant – klant\nTest Adviseur – adviseur', vocab: 'Werkgever BV',
  transcript: { done: true, diarized: true, paragraphs: [
    { start: 5, end: 9, speaker: 0, text: 'Goedemorgen.' },
    { start: 754, end: 760, speaker: -1, text: 'Het resort heeft dat bevestigd.' },
    { start: 1870, end: 1900, speaker: 1, text: 'ja klopt', flag: 'loop' },
  ] },
});

test('vaste regels staan altijd onder de opdracht, ook bij een eigen opdracht', () => {
  const t = summaryText(fake(), 'Mijn eigen opdracht.', { vocab: 'Tresoar' });
  assert.match(t, /^Mijn eigen opdracht\./);
  assert.match(t, /VASTE REGELS/);
  assert.match(t, /Gok niet wie iets zei/);
  assert.match(t, /"Controleren".*tijdstip/);
  assert.match(t, /koopsom, kosten koper, eigen inbreng, hypotheekbedrag, rente en maandlast/);
  assert.match(t, /gezondheidsgegevens, informatie over derden/);
  assert.match(t, /stel mij eerst maximaal 5/);
});

test('controle op bedragen alleen bij hypotheek', () => {
  assert.match(fixedRules('hypotheek'), /koopsom/);
  assert.doesNotMatch(fixedRules('schade'), /koopsom/);
});

test('transcript gaat mee met tijdstippen, sprekers en waarschuwingen', () => {
  const t = summaryText(fake(), DEFAULT_PROMPTS.hypotheek, {});
  assert.match(t, /\[00:12:34\] Spreker \?: Het resort/);
  assert.match(t, /\[00:00:05\] Spreker 1: Goedemorgen/);
  assert.match(t, /⚠ Herhaling: audio 00:31:10–00:31:40 nalezen/);
});

test('deelnemers en woordenlijst komen in het gegevensblok', () => {
  const t = summaryText(fake(), 'x', { vocab: '# uitleg\nTresoar\nNHG, BKR\ntresoar' });
  assert.match(t, /Deelnemers .*Piet Testklant – klant; Test Adviseur – adviseur/);
  assert.match(t, /Woordenlijst .*: Tresoar, NHG, BKR, Werkgever BV/);
  assert.doesNotMatch(t, /uitleg/);
});

test('woordenlijst: dubbelen en uitlegregels eruit', () => {
  assert.deepEqual(vocabList({ vocab: 'a\nA' }, '# x\nb'), ['b', 'a']);
});

test('sprekernamen: stereo, stemherkenning en gekoppelde namen', () => {
  assert.equal(speakerName({}, 0), 'Medewerker');
  assert.equal(speakerName({ transcript: { diarized: true } }, 2), 'Spreker 3');
  assert.equal(speakerName({ transcript: { diarized: true }, speakerNames: ['Piet'] }, 0), 'Piet');
  assert.equal(speakerName({}, -1), 'Spreker ?');
  assert.equal(transcriptText({ transcript: { paragraphs: [{ start: 0, end: 1, text: 'a' }] } }), '[00:00:00] a');
});
