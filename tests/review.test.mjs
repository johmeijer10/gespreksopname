// Tests voor woordenlijst en markeringen. Alle namen en bedragen zijn verzonnen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVocab, prepareLexicon, findMarks, replaceAll, hotwords, DEFAULT_VOCAB } from '../js/review.js';

const lex = prepareLexicon(`${DEFAULT_VOCAB}\nTresoar = het resort, de resort`, ['Piet Testklant']);
const kinds = (t) => findMarks(t, lex).map((m) => `${m.kind}:${m.text}${m.suggestion ? `>${m.suggestion}` : ''}`);

test('woordenlijst: uitleg, komma\'s, Fries/Nederlands en verbeteringen', () => {
  const v = parseVocab('# uitleg\nNHG, BKR\nLjouwert / Leeuwarden\nTresoar = het resort, de resort');
  assert.deepEqual(v.terms, ['NHG', 'BKR', 'Ljouwert / Leeuwarden', 'Tresoar']);
  assert.deepEqual(v.fixes, [{ right: 'Tresoar', wrong: ['het resort', 'de resort'] }]);
});

test('bekende verkeerde herkenning: "het resort" → Tresoar', () => {
  assert.deepEqual(kinds('Dat ligt bij het resort in Leeuwarden.'), ['fix:het resort>Tresoar']);
});

test('bedragen, percentages en data worden gevonden', () => {
  assert.deepEqual(kinds('De koopsom is € 325.000, de rente 3,8% vast tot 1 maart 2031.'),
    ['bedrag:€ 325.000', 'percentage:3,8%', 'datum:1 maart 2031']);
  assert.deepEqual(kinds('Zo\'n twee ton tegen drie komma vijf procent, 1450 euro per maand.'),
    ['bedrag:twee ton', 'percentage:drie komma vijf procent', 'bedrag:1450 euro']);
});

test('lijkt op een naam uit de lijst: Obfion → Obvion, maar bekende namen niet', () => {
  assert.deepEqual(kinds('Bij Obfion en bij Rabobank, zegt Piet.'), ['lijkt:Obfion>Obvion']);
});

test('gewone woorden geven geen naammelding', () => {
  assert.deepEqual(kinds('We trachten het huis te kopen en gaan verhuizen.'), []);
});

test('vervang overal: hele woorden, hoofdletterongevoelig, en gemarkeerd als gecorrigeerd', () => {
  const paras = [{ text: 'Het resort is dicht.' }, { text: 'Naar het resort, niet het resorts.' }];
  assert.equal(replaceAll(paras, 'het resort', 'Tresoar'), 2);
  assert.equal(paras[1].text, 'Naar Tresoar, niet het resorts.');
  assert.equal(paras[0].edited, true);
});

test('Friese bedragen, percentages en data worden ook gemarkeerd', () => {
  const l = findMarks('It kostet trijehûndert euro, fjouwer prosint op 8 desimber.', prepareLexicon(''));
  assert.deepEqual(l.map((k) => k.kind), ['bedrag', 'percentage', 'datum']);
});

test('extra woorden voor de herkenning: eerst die van het gesprek, dan eigen woorden, zonder de standaardlijst', () => {
  assert.deepEqual(hotwords(DEFAULT_VOCAB), []);
  assert.deepEqual(hotwords(`${DEFAULT_VOCAB}\nTestwoord = tekstwoord\nProefstra, NHG`, ['Testklant']), ['Testklant', 'Testwoord', 'Proefstra', 'NHG']);
  assert.equal(hotwords(Array.from({ length: 60 }, (_, i) => `Woord${i}`).join('\n'), ['Eerst']).length, 40);
});
