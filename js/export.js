// Hulpfuncties voor opmaak, export (txt/docx), kopiëren en delen.

export const DEFAULT_PROMPT = `Je helpt een hypotheekadviseur. Hieronder staat een automatisch gemaakt transcript van een adviesgesprek met een klant.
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

export const fileBase = (m) => {
  const d = new Date(m.createdAt);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const name = (m.title || 'gesprek').replace(/[^\p{L}\p{N}\-_ ]/gu, '').trim().replace(/\s+/g, '_') || 'gesprek';
  return `${stamp}_${name}`;
};

const NOTE = 'Automatisch uitgeschreven. Friese passages zijn als Nederlands weergegeven. Kan fouten bevatten; controleer bedragen, namen en data.';

export function transcriptText(m, { timestamps = true } = {}) {
  const paras = m.transcript?.paragraphs || [];
  return paras.map((p) => (timestamps ? `[${fmtTime(p.start)}] ` : '') + p.text).join('\n\n');
}

export const summaryText = (m, prompt) => `${prompt}\n${transcriptText(m, { timestamps: false })}\n`;

function header(m) {
  return [m.title, `Datum: ${fmtDate(m.createdAt)}`, `Duur: ${fmtDur(m.durationMs)}`];
}

export function exportTxt(m) {
  const text = [...header(m), NOTE, '', transcriptText(m)].join('\n');
  return new Blob([text], { type: 'text/plain;charset=utf-8' });
}

export async function exportDocx(m) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = window.docx;
  const kids = [
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(m.title)] }),
    new Paragraph({ children: [new TextRun(`Datum: ${fmtDate(m.createdAt)}   |   Duur: ${fmtDur(m.durationMs)}`)] }),
    new Paragraph({ spacing: { after: 240 }, children: [new TextRun({ text: NOTE, italics: true, size: 18 })] }),
    ...(m.transcript?.paragraphs || []).map((p) => new Paragraph({
      spacing: { after: 160 },
      children: [new TextRun({ text: `[${fmtTime(p.start)}] `, color: '777777', size: 18 }), new TextRun(p.text)],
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

export const audioExt = (mime = '') => (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') ? 'mp3' : mime.includes('wav') ? 'wav' : 'webm');
