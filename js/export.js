// Soorten gesprekken, samenvattingsopdrachten, opmaak, export (txt/docx), kopiëren en delen.

export const TYPES = {
  algemeen: { label: 'Algemeen', hint: 'Noem aan het begin met wie je spreekt en waarover het gaat.' },
  schade: { label: 'Schade', hint: 'Noem aan het begin hardop met wie je spreekt, de klantnaam en het schadenummer.' },
  hypotheek: { label: 'Hypotheek', hint: 'Vraag toestemming voor de opname en noem de klantnaam hardop.' },
};
export const typeOf = (m) => (TYPES[m?.type] ? m.type : 'algemeen');

const COMMON_END = `Verzin niets. Wat niet in het gesprek staat, laat je weg of zet je onder "Controleren".`;
const FILENAME = (i) => `${i}. Voorgestelde bestandsnaam in de vorm "JJJJ-MM-DD omschrijving" met de datum van het gesprek, bijvoorbeeld "2026-12-02 TEM Expertise Dekra en herstelafspraak"`;

export const DEFAULT_PROMPTS = {
  schade: `Je helpt een medewerker schade van een assurantiekantoor. Hieronder staat een automatisch uitgeschreven (telefoon)gesprek over een schadedossier.

Haal uit het gesprek wat erin staat en maak een verslag met deze kopjes:
1. Gesprekspartner (met wie werd gesproken en in welke rol: klant, verzekeraar/maatschappij, volmacht, schade-expert, hersteller, tegenpartij of anders)
2. Dossiergegevens (klantnaam, schadenummer, polisnummer, maatschappij, schadedatum; alleen wat genoemd wordt)
3. Toedracht en schade (wat is er gebeurd, welke schade, genoemde bedragen)
4. Besproken punten en standpunten
5. Afspraken
6. Actiepunten (wie, wat, wanneer)
7. Dossiernotitie (3 tot 5 zakelijke zinnen, geschikt om zo in het schadedossier te zetten)
${FILENAME(8)}
9. Controleren (onduidelijke of mogelijk verkeerd uitgeschreven namen, nummers, bedragen en data)

${COMMON_END}`,

  hypotheek: `Je helpt een hypotheekadviseur van een assurantiekantoor. Hieronder staat een automatisch uitgeschreven adviesgesprek met een klant.

Maak een beknopt gespreksverslag met deze kopjes:
1. Klantsituatie (inkomen, werk, huidige woonsituatie, bestaande hypotheek)
2. Wensen en doelen
3. Besproken opties en adviezen
4. Gemaakte afspraken
5. Actiepunten en vervolgstappen (wie, wat, wanneer)
6. Dossiernotitie (3 tot 5 zakelijke zinnen, geschikt om zo in het klantdossier te zetten)
${FILENAME(7)}
8. Controleren (onduidelijke of mogelijk verkeerd uitgeschreven punten, zoals bedragen, namen en data)

${COMMON_END}`,

  algemeen: `Je helpt een medewerker van een assurantiekantoor. Hieronder staat een automatisch uitgeschreven (telefoon)gesprek.

Maak een beknopt verslag met deze kopjes:
1. Gesprekspartner (met wie werd gesproken en in welke rol)
2. Onderwerp
3. Kernpunten
4. Afspraken
5. Actiepunten (wie, wat, wanneer)
6. Dossiernotitie (3 tot 5 zakelijke zinnen)
${FILENAME(7)}
8. Controleren (onduidelijke of mogelijk verkeerd uitgeschreven namen, nummers, bedragen en data)

${COMMON_END}`,
};

const pad = (n) => String(Math.floor(n)).padStart(2, '0');
export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  return `${pad(sec / 3600)}:${pad((sec % 3600) / 60)}:${pad(sec % 60)}`;
}
export function fmtDur(ms) {
  const s = Math.round((ms || 0) / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)} u ${pad((s % 3600) / 60)} min` : `${Math.floor(s / 60)}:${pad(s % 60)} min`;
}
export const fmtDate = (t) =>
  new Date(t).toLocaleString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const isoDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const clockTime = (t) => { const d = new Date(t); return `${pad(d.getHours())}.${pad(d.getMinutes())}`; };

// Bestandsnaam zoals in de dossiers: "2026-12-02 TEM Expertise Dekra en herstelafspraak"
export function fileBase(m) {
  const day = isoDay(m.createdAt);
  let title = (m.title || 'gesprek').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'gesprek';
  if (title.startsWith(day)) title = title.slice(day.length).trim() || 'gesprek';
  return `${day} ${title}`;
}

export const speakerName = (m, s) => (s == null ? '' : (m.speakerNames || ['Medewerker', 'Gesprekspartner'])[s]);

export function transcriptText(m, { timestamps = true } = {}) {
  const paras = m.transcript?.paragraphs || [];
  return paras.map((p) => {
    const who = p.speaker != null ? `${speakerName(m, p.speaker)}: ` : '';
    return (timestamps ? `[${fmtTime(p.start)}] ` : '') + who + p.text;
  }).join('\n\n');
}

function dataBlock(m) {
  const lines = [
    'GEGEVENS (automatisch ingevuld door de app)',
    `Soort gesprek: ${TYPES[typeOf(m)].label}`,
    `Titel: ${m.title}`,
    `Datum en tijd: ${fmtDate(m.createdAt)}`,
    `Duur: ${fmtDur(m.durationMs)}`,
  ];
  if (m.employee) lines.push(`Gesprek gevoerd door: ${m.employee}`);
  if (m.transcript?.split) lines.push(`Sprekers: aangeduid als "${speakerName(m, 0)}" en "${speakerName(m, 1)}" (op basis van de stereokanalen van de opname).`);
  lines.push('Let op: automatisch uitgeschreven opname, deels in het Fries gevoerd en als Nederlands weergegeven. Woorden, namen, nummers en bedragen kunnen fout zijn.');
  return lines.join('\n');
}

export const summaryText = (m, prompt) =>
  `${prompt.trim()}\n\n${dataBlock(m)}\n\nTRANSCRIPT:\n${transcriptText(m, { timestamps: false })}\n`;

const NOTE = 'Automatisch uitgeschreven. Friese passages zijn als Nederlands weergegeven. Kan fouten bevatten; controleer bedragen, namen en data.';

function headerLines(m) {
  const l = [`Soort: ${TYPES[typeOf(m)].label}`, `Datum: ${fmtDate(m.createdAt)}`, `Duur: ${fmtDur(m.durationMs)}`];
  if (m.employee) l.push(`Medewerker: ${m.employee}`);
  return l;
}

export function exportTxt(m) {
  const text = [m.title, ...headerLines(m), NOTE, '', transcriptText(m)].join('\n');
  return new Blob([text], { type: 'text/plain;charset=utf-8' });
}

export async function exportDocx(m) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = window.docx;
  const kids = [
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(m.title)] }),
    new Paragraph({ children: [new TextRun(headerLines(m).join('   |   '))] }),
    new Paragraph({ spacing: { after: 240 }, children: [new TextRun({ text: NOTE, italics: true, size: 18 })] }),
    ...(m.transcript?.paragraphs || []).map((p) => new Paragraph({
      spacing: { after: 160 },
      children: [
        new TextRun({ text: `[${fmtTime(p.start)}] `, color: '777777', size: 18 }),
        ...(p.speaker != null ? [new TextRun({ text: `${speakerName(m, p.speaker)}: `, bold: true })] : []),
        new TextRun(p.text),
      ],
    })),
  ];
  return Packer.toBlob(new Document({ sections: [{ children: kids }] }));
}

export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* terugval */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { /* niets */ }
  ta.remove(); return ok;
}

export const audioExt = (mime = '') => (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' : mime.includes('wav') ? 'wav' : mime.includes('flac') ? 'flac' : 'webm');

// De opdracht uit de eerste versie (één opdracht voor alles). Ongewijzigd = niet overnemen.
export const LEGACY_PROMPT = `Je helpt een hypotheekadviseur. Hieronder staat een automatisch gemaakt transcript van een adviesgesprek met een klant.
Let op: het gesprek is deels in het Fries gevoerd en door de spraakherkenning als Nederlands uitgeschreven; woorden, namen en bedragen kunnen dus fout zijn.

Maak een beknopt gespreksverslag met deze kopjes:
1. Klantsituatie (inkomen, werk, huidige woonsituatie, bestaande hypotheek)
2. Wensen en doelen
3. Besproken opties en adviezen
4. Gemaakte afspraken
5. Actiepunten en vervolgstappen (wie, wat, wanneer)
6. Controleren (onduidelijke of mogelijk verkeerd uitgeschreven punten, zoals bedragen, namen en data)

Verzin niets. Als iets niet in het transcript staat, laat het weg of zet het onder "Controleren".

TRANSCRIPT:
`;
