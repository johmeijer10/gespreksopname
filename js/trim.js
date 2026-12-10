// Begin en einde van een opname wegknippen: audio opnieuw opslaan (WAV) en het transcript laten meeschuiven.

// "12:30", "1:02:03", "95" of "95,5" → seconden (NaN als het niet te lezen is)
export function parseTime(s) {
  const t = String(s ?? '').trim().replace(',', '.');
  if (!t) return NaN;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const parts = t.split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

// PCM 16-bit WAV van één of twee kanalen (Float32Array, zelfde lengte).
export function encodeWav(channels, sampleRate) {
  const nch = channels.length, n = channels[0].length;
  const buf = new ArrayBuffer(44 + n * nch * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nch * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nch, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nch * 2, true); v.setUint16(32, nch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * nch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/**
 * Transcript aanpassen aan een knip [from, to) in seconden: alles daarbuiten verdwijnt, tijden schuiven op.
 * Een alinea die over de knip heen loopt, blijft alleen staan als het grootste deel binnen het fragment valt.
 */
export function trimTranscript(T, from, to) {
  if (!T) return T;
  const keep = (p) => { const s = Math.max(p.start, from), e = Math.min(p.end ?? p.start, to); return e - s >= ((p.end ?? p.start) - p.start) / 2 && p.start < to && (p.end ?? p.start) > from; };
  const shift = (p) => ({ ...p, start: Math.max(0, p.start - from), end: Math.max(0, Math.min(p.end ?? p.start, to) - from) });
  const out = { ...T };
  if (T.paragraphs) out.paragraphs = T.paragraphs.filter(keep).map(shift);
  if (T.segments) out.segments = T.segments.filter(keep).map(shift);
  const len = to - from;
  if (T.doneUntil != null) out.doneUntil = Math.min(len, Math.max(0, T.doneUntil - from));
  if (T.doneCh) out.doneCh = T.doneCh.map((d) => Math.min(len, Math.max(0, d - from)));
  if (T.turns) out.turns = T.turns.filter(keep).map(shift);
  out.loops = (out.paragraphs || []).filter((p) => p.flag).length;
  return out;
}
