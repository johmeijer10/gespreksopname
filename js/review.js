// Nalezen: woordenlijst, markeren van bedragen/percentages/data/namen en de lijst "Te controleren".

// Standaard woordenlijst: alleen openbare namen en begrippen. Eén per regel; "Fries / Nederlands" mag.
// Regels die met # beginnen zijn uitleg en worden overgeslagen.
export const DEFAULT_VOCAB = `# Banken en geldverstrekkers
ABN AMRO
ING
Rabobank
SNS
ASN Bank
RegioBank
Obvion
Florius
Aegon
Nationale-Nederlanden
a.s.r.
Allianz
Argenta
BLG Wonen
Centraal Beheer
Lloyds Bank
Munt Hypotheken
Tulp Hypotheken
Venn Hypotheken
Woonfonds
# Vaktermen
NHG (Nationale Hypotheek Garantie)
annuïteitenhypotheek
lineaire hypotheek
aflossingsvrij
overbruggingskrediet
rentevaste periode
rentemiddeling
boeterente
oversluiten
taxatierapport
bouwdepot
kosten koper
overdrachtsbelasting
startersvrijstelling
WOZ-waarde
energielabel
toetsrente
toetsinkomen
werkgeversverklaring
Perspectiefverklaring
BKR
hypotheekrenteaftrek
eigenwoningschuld
bijleenregeling
overlijdensrisicoverzekering
woonlastenverzekering
koopakte
hypotheekakte
financieringsvoorbehoud
bankgarantie
erfpacht
VvE
# Instellingen
Tresoar = het resort
Fryske Akademy
Belastingdienst
UWV
Kadaster
# Plaatsen (Fries / Nederlands)
Ljouwert / Leeuwarden
Snits / Sneek
Drachten
Harns / Harlingen
Frjentsjer / Franeker
Boalsert / Bolsward
It Hearrenfean / Heerenveen
De Jouwer / Joure
Dokkum
Burgum / Bergum
Grou
Wolvega
De Lemmer / Lemmer
De Gordyk / Gorredijk
Kollum
Sint-Anne / Sint Annaparochie
Damwâld / Damwoude
Surhústerfean / Surhuisterveen
Bûtenpost / Buitenpost
Easterwâlde / Oosterwolde
Balk
Makkum
Warkum / Workum
Drylts / IJlst
Hylpen / Hindeloopen
Starum / Stavoren
# Werkgevers: vul zelf aan, één per regel
`;

// ---------- woordenlijst lezen ----------
// Elke regel is één begrip. "Fries / Nederlands" geeft twee schrijfwijzen.
// "Juist = fout1, fout2" leert de app een bekende verkeerde herkenning, bijv. "Tresoar = het resort".
// Regels zonder "=" mogen ook met komma's gescheiden zijn. "#" = uitleg.
export function parseVocab(text) {
  const terms = [], fixes = [], seen = new Set();
  const add = (t) => { t = t.trim(); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); terms.push(t); } };
  for (const line of String(text || '').split(/\n+/)) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const eq = l.indexOf('=');
    if (eq > 0) {
      const right = l.slice(0, eq).trim();
      const wrong = l.slice(eq + 1).split(',').map((w) => w.trim()).filter(Boolean);
      if (right) { add(right); if (wrong.length) fixes.push({ right, wrong }); }
    } else l.split(/[,;]+/).forEach(add);
  }
  return { terms, fixes };
}

const defaultTerms = new Set(parseVocab(DEFAULT_VOCAB).terms);
/**
 * Woorden waar de spraakherkenning van de Windows-app extra op let: eerst die van het gesprek zelf,
 * dan wat de gebruiker aan de woordenlijst heeft toegevoegd. De standaardlijst is daarvoor te lang.
 */
export function hotwords(vocabText, extra = []) {
  return [...extra, ...parseVocab(vocabText).terms.filter((t) => !defaultTerms.has(t))].slice(0, 40);
}

// ---------- markeren ----------
const MONTHS = 'januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december|jan|feb|mrt|apr|jun|jul|aug|sep|sept|okt|nov|dec|jannewaris|febrewaris|maaie|juny|july|septimber|novimber|desimber';
const NUMWORD = '(?:een|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf|twintig|dertig|veertig|vijftig|zestig|zeventig|tachtig|negentig|honderd|anderhalf|half|ien|twa|trije|fjouwer|fiif|seis|sân|njoggen|tsien|alve|tolve|tweintich|tritich|fjirtich|fyftich|sechstich|santich|tachtich|njoggentich|hûndert)';
// Volgorde = voorrang bij overlap.
const NUM_PATTERNS = [
  ['bedrag', new RegExp(`€\\s?\\d(?:[\\d.,]*\\d)?(?:,-)?(?:\\s?(?:miljoen|duizend|k))?|\\b\\d(?:[\\d.,]*\\d)?\\s?(?:euro|miljoen|duizend|tûzen|mille|ton|k)\\b|\\b${NUMWORD}\\S*\\s+(?:ton|euro|miljoen)\\b|\\b\\S*(?:honderd|duizend|hûndert|tûzen)\\S*\\s+euro\\b`, 'giu')],
  ['percentage', new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s?(?:%|(?:procent|prosint)\\b)|\\b${NUMWORD}\\S*(?:\\s+komma\\s+\\S+)?\\s+(?:procent|prosint)\\b`, 'giu')],
  ['datum', new RegExp(`\\b\\d{1,2}[-/.]\\d{1,2}(?:[-/.]\\d{2,4})?\\b|\\b\\d{1,2}\\s+(?:${MONTHS})\\b(?:\\s+\\d{4})?|\\b(?:${MONTHS})\\s+\\d{4}\\b|\\b(?:19|20)\\d{2}\\b`, 'giu')],
  ['getal', /\b\d[\d.,]*\d\b|\b\d\b/gu],
];

const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
// Grove klankcode: zodat "Obfion" en "Obvion" of "Florijs" en "Florius" op elkaar lijken.
export function soundKey(s) {
  return strip(String(s).toLowerCase()).replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f').replace(/v/g, 'f').replace(/z/g, 's').replace(/c(?=[eiy])/g, 's').replace(/ck|c|q/g, 'k')
    .replace(/ij|y/g, 'ei').replace(/ou/g, 'au').replace(/dt\b|d\b/g, 't').replace(/ch/g, 'g').replace(/(.)\1+/g, '$1');
}

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Bereidt een woordenlijst voor op snel zoeken.
 * @param vocabText woordenlijst (Instellingen + gesprek)
 * @param names namen van deelnemers
 */
export function prepareLexicon(vocabText, names = []) {
  const { terms, fixes } = parseVocab(vocabText);
  const all = [...terms, ...names];
  const known = new Set(), tokens = new Map();
  for (const t of all) {
    for (const alt of t.split('/')) {
      known.add(alt.trim().toLowerCase());
      for (const w of alt.split(/[\s()]+/)) {
        // Alleen namen (hoofdletter) van 5+ letters: gewone woorden geven te veel valse meldingen.
        if (w.length >= 5 && /^\p{Lu}/u.test(w)) { known.add(w.toLowerCase()); tokens.set(soundKey(w), w); }
      }
    }
  }
  const fixRes = fixes.flatMap((f) => f.wrong.map((w) => ({ re: new RegExp(`(?<![\\p{L}\\p{N}])${escRe(w)}(?![\\p{L}\\p{N}])`, 'giu'), right: f.right })));
  return { known, tokens, fixRes };
}

/**
 * Zoekt in één tekst naar wat nagelezen moet worden.
 * @returns [{start, end, kind, text, suggestion?}] zonder overlap, op volgorde
 *   kind: bedrag | percentage | datum | getal | fix (bekende verkeerde herkenning) | lijkt (lijkt op een naam uit de lijst)
 */
export function findMarks(text, lex) {
  const found = [];
  const take = (start, end, kind, extra = {}) => {
    if (found.some((f) => start < f.end && end > f.start)) return;
    found.push({ start, end, kind, text: text.slice(start, end), ...extra });
  };
  for (const { re, right } of lex?.fixRes || []) for (const m of text.matchAll(re)) take(m.index, m.index + m[0].length, 'fix', { suggestion: right });
  for (const [kind, re] of NUM_PATTERNS) for (const m of text.matchAll(re)) take(m.index, m.index + m[0].length, kind);
  if (lex?.tokens.size) {
    for (const m of text.matchAll(/\p{Lu}[\p{L}'-]{3,}/gu)) {
      const w = m[0];
      if (lex.known.has(w.toLowerCase())) continue;
      const k = soundKey(w);
      for (const [tk, term] of lex.tokens) {
        if (tk[0] !== k[0] || lev(k, tk, 1) > 1) continue;
        take(m.index, m.index + w.length, 'lijkt', { suggestion: term });
        break;
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// Tekst met <mark>-elementen (voor in het transcript). esc = HTML-escape-functie.
export function markHtml(text, marks, esc) {
  let out = '', pos = 0;
  for (const mk of marks) {
    out += esc(text.slice(pos, mk.start));
    const tip = mk.suggestion ? `Bedoeld: ${mk.suggestion}?` : 'Nalezen';
    out += `<mark class="mk mk-${mk.kind}" title="${esc(tip)}">${esc(text.slice(mk.start, mk.end))}</mark>`;
    pos = mk.end;
  }
  return out + esc(text.slice(pos));
}

// Vervangt alle voorkomens van `wrong` (hele woorden, hoofdletterongevoelig) door `right` in de alinea's.
export function replaceAll(paragraphs, wrong, right) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escRe(wrong)}(?![\\p{L}\\p{N}])`, 'giu');
  let n = 0;
  for (const p of paragraphs) {
    const t = p.text.replace(re, () => { n++; return right; });
    if (t !== p.text) { p.text = t; p.edited = true; }
  }
  return n;
}
