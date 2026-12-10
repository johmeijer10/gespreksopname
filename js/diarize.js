// Sprekerherkenning ("wie sprak wanneer") voor opnames met één microfoon.
// Stap 1 (worker): pyannote-segmentatie per venster van 10 s -> wie spreekt wanneer, met lokale nummers per venster.
// Stap 2 (worker): per lokale spreker per venster één stemkenmerk (WeSpeaker, 256 getallen).
// Stap 3 (hier): stemkenmerken over het hele gesprek groeperen tot sprekers. Bij twijfel: spreker -1 ("Spreker ?").
// Dit bestand bevat alleen rekenwerk zonder browser-afhankelijkheden, zodat het te testen is.

export const WINDOW_SEC = 10;
const MIN_EMBED_SEC = 0.8; // korter geeft geen betrouwbaar stemkenmerk
const TINY_SEC = 0.6; // kortere beurtjes ("ja") worden bij de buurbeurt gevoegd
const LEADER_SIM = 0.75; // voorgroepering: zeker dezelfde stem
const MERGE_SIM = 0.42; // groeperen zonder opgegeven aantal sprekers: tot deze gelijkenis samenvoegen
const MIN_SIM = 0.25; // minder lijkend op de eigen spreker = onzeker
const MIN_MARGIN = 0.04; // verschil met de op één na beste spreker; kleiner = onzeker

/**
 * Zet de uitkomst van pyannote voor één venster om in beurten.
 * pyannote-segmentation-3.0 geeft per stukje een klasse: 0 = stilte, 1..3 = één spreker, 4..6 = twee tegelijk.
 * @param segs [{id, start, end}] in seconden binnen het venster
 * @returns [{start, end, key}] absolute tijden; key = "venster:spreker", of null bij door elkaar praten
 */
export function windowTurns(segs, winIndex, offsetSec) {
  const out = [];
  for (const s of segs) {
    if (!s.id || s.end - s.start < 0.05) continue;
    const key = s.id <= 3 ? `${winIndex}:${s.id}` : null;
    const start = offsetSec + s.start, end = offsetSec + s.end;
    const last = out[out.length - 1];
    if (last && last.key === key && start - last.end < 0.3) last.end = end;
    else out.push({ start, end, key });
  }
  return out;
}

/** Welke stukken audio horen bij elke lokale spreker (om één stemkenmerk per spreker per venster te maken). */
export function anchorsFrom(turns) {
  const map = new Map();
  for (const t of turns) {
    if (!t.key) continue;
    const a = map.get(t.key) || { key: t.key, parts: [], dur: 0 };
    a.parts.push([t.start, t.end]); a.dur += t.end - t.start;
    map.set(t.key, a);
  }
  return [...map.values()].filter((a) => a.dur >= MIN_EMBED_SEC);
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function unit(v) { const n = Math.sqrt(dot(v, v)) || 1; return Float32Array.from(v, (x) => x / n); }
function addInto(acc, v, w) { for (let i = 0; i < acc.length; i++) acc[i] += v[i] * w; }

/**
 * Groepeert stemkenmerken tot sprekers.
 * @param embs Float32Array[] (één per anchor), weights = spreektijd per anchor
 * @param k gewenst aantal sprekers (aantal deelnemers) of 0 = zelf bepalen
 * @returns labels per anchor (0..n-1, of -1 = onzeker)
 */
export function clusterSpeakers(embs, weights, k = 0) {
  const n = embs.length;
  if (!n) return [];
  const E = embs.map(unit);
  // 1) voorgroepering (snel): elk kenmerk bij de eerste groep waar het sterk op lijkt
  let groups = [];
  E.forEach((e, i) => {
    let best = -1, bs = LEADER_SIM;
    groups.forEach((g, j) => { const s = dot(e, g.c); if (s > bs) { bs = s; best = j; } });
    if (best < 0) groups.push({ sum: Float32Array.from(e, (x) => x * weights[i]), w: weights[i], members: [i], c: e });
    else { const g = groups[best]; addInto(g.sum, e, weights[i]); g.w += weights[i]; g.members.push(i); g.c = unit(g.sum); }
  });
  // 2) samenvoegen (gemiddelde gelijkenis, gewogen naar spreektijd) tot k groepen of tot ze niet meer genoeg lijken
  const target = k >= 1 ? k : 1;
  while (groups.length > target) {
    let bi = -1, bj = -1, bs = -Infinity;
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
      const s = dot(groups[i].c, groups[j].c);
      if (s > bs) { bs = s; bi = i; bj = j; }
    }
    if (!k && bs < MERGE_SIM) break;
    const a = groups[bi], b = groups[bj];
    addInto(a.sum, b.sum, 1); a.w += b.w; a.members.push(...b.members); a.c = unit(a.sum);
    groups.splice(bj, 1);
  }
  // Groepjes met heel weinig spreektijd zijn meestal ruis of een verkeerd gegroepeerd stuk: niet als aparte spreker tonen.
  const total = groups.reduce((s, g) => s + g.w, 0);
  groups = groups.filter((g) => g.w >= total * 0.03 || groups.length <= (k || 1));
  // 3) toewijzen, met twijfelcontrole. Vergelijk met het groepsgemiddelde zónder het kenmerk zelf,
  //    anders trekt een twijfelgeval zijn eigen groep naar zich toe en lijkt het zekerder dan het is.
  const groupOf = new Map();
  groups.forEach((g, j) => g.members.forEach((i) => groupOf.set(i, j)));
  return E.map((e, i) => {
    const sims = groups.map((g, j) => {
      if (groupOf.get(i) !== j || g.members.length < 2) return dot(e, g.c);
      const rest = Float32Array.from(g.sum); addInto(rest, e, -weights[i]);
      return dot(e, unit(rest));
    });
    let best = -1, bs = -Infinity, second = -Infinity;
    sims.forEach((s, j) => { if (s > bs) { second = bs; bs = s; best = j; } else if (s > second) second = s; });
    if (best < 0 || bs < MIN_SIM || (groups.length > 1 && bs - second < MIN_MARGIN)) return -1;
    return best;
  });
}

/**
 * Van beurten met lokale sleutels + labels per sleutel naar definitieve sprekerbeurten.
 * Sprekers worden genummerd in volgorde van eerste keer spreken. Korte beurtjes gaan op in de buurbeurt.
 * @returns [{start, end, speaker}] (speaker -1 = onzeker / door elkaar)
 */
export function finalTurns(turns, labelOf) {
  const order = new Map();
  const lab = (t) => {
    const l = t.key != null && labelOf.has(t.key) ? labelOf.get(t.key) : -1;
    if (l < 0) return -1;
    if (!order.has(l)) order.set(l, order.size);
    return order.get(l);
  };
  const all = [...turns].sort((a, b) => a.start - b.start).map((t) => ({ start: t.start, end: t.end, speaker: lab(t) }));
  // kort beurtje: bij de dichtstbijzijnde buur voegen (die bepaalt de spreker; een "ja" is te kort om te herkennen)
  const kept = [];
  for (let i = 0; i < all.length; i++) {
    const t = all[i];
    if (t.end - t.start >= TINY_SEC || all.length === 1) { kept.push(t); continue; }
    const prev = kept[kept.length - 1], next = all[i + 1];
    const gp = prev ? t.start - prev.end : Infinity, gn = next ? next.start - t.end : Infinity;
    if (gp <= gn && gp < 1.5) prev.end = Math.max(prev.end, t.end);
    else if (next && gn < 1.5) next.start = Math.min(next.start, t.start);
    else kept.push(t);
  }
  const out = [];
  for (const t of kept) {
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker && t.start - last.end < 0.8) last.end = Math.max(last.end, t.end);
    else out.push({ ...t });
  }
  return out;
}

/**
 * Sprekerbeurten omzetten naar stukken voor Whisper (in samples): opeenvolgende beurten van dezelfde spreker
 * worden gebundeld tot max. 28 s; te lange beurten worden geknipt.
 */
export function turnsToRegions(turns, sr = 16000, maxSec = 28) {
  const out = [];
  for (const t of turns) {
    const s = Math.max(0, Math.floor((t.start - 0.15) * sr)), e = Math.ceil((t.end + 0.15) * sr);
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker && e - last.s <= maxSec * sr && s - last.e <= 2 * sr) { last.e = e; continue; }
    for (let a = s; a < e; a += maxSec * sr) out.push({ s: a, e: Math.min(e, a + maxSec * sr), speaker: t.speaker });
  }
  for (let i = 1; i < out.length; i++) if (out[i].s < out[i - 1].e) out[i].s = out[i - 1].e; // geen overlap
  return out.filter((r) => r.e - r.s > 0.2 * sr);
}

/**
 * Vangnet: spraak die de energiemeting wel vindt maar de sprekerherkenning niet (bijv. een zachte stem ver van de
 * microfoon), wordt toegevoegd als "Spreker ?", zodat er geen inhoud ongemerkt wegvalt.
 * @param speech [{start, end}] in seconden (uit speechRegions)
 */
export function fillGaps(turns, speech, minSec = 1) {
  const sorted = [...turns].sort((a, b) => a.start - b.start);
  const extra = [];
  for (const r of speech) {
    let pos = r.start;
    for (const t of sorted) {
      if (t.end <= pos) continue;
      if (t.start >= r.end) break;
      if (t.start - pos >= minSec) extra.push({ start: pos, end: t.start, speaker: -1 });
      pos = Math.max(pos, t.end);
    }
    if (r.end - pos >= minSec) extra.push({ start: pos, end: r.end, speaker: -1 });
  }
  return [...sorted, ...extra].sort((a, b) => a.start - b.start);
}
