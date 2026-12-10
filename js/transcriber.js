// Aansturing van de transcriptie: audio decoderen, in stukken van ~5 min knippen op een stil moment,
// per stuk door het model halen en tussentijds resultaat teruggeven (zodat pauzeren/hervatten kan).

const GPU_DTYPE = { encoder_model: 'fp32', decoder_model_merged: 'q4' };

export const MODELS = {
  turbo: {
    id: 'onnx-community/whisper-large-v3-turbo',
    label: 'Nauwkeurig: large-v3-turbo (eenmalig ± 1,6 GB downloaden, alleen met WebGPU)',
    gpuOnly: true,
    gpu: [{ encoder_model: 'fp16', decoder_model_merged: 'q4' }, GPU_DTYPE],
  },
  small: {
    id: 'onnx-community/whisper-small',
    label: 'Standaard: small (eenmalig ± 350 MB)',
    gpu: [GPU_DTYPE],
    wasm: 'q8',
  },
  base: {
    id: 'onnx-community/whisper-base',
    label: 'Snel en eenvoudig: base (eenmalig ± 150 MB, minder nauwkeurig)',
    gpu: [GPU_DTYPE],
    wasm: 'q8',
  },
  // Whisper-small, door Rijgersberg getraind op Fries (Common Voice fy-NL, Apache-2.0), omgezet voor de browser.
  // Getraind met Whispers Engelse taalkenmerk, daarom language 'english'. Het adres (Hugging Face-naam) staat
  // onder Instellingen, want het model moet eerst op een eigen Hugging Face-account worden gezet.
  fries: {
    id: '',
    label: 'Fries (experimenteel): whisper-small-fy-NL (eenmalig ± 330 MB)',
    language: 'english',
    gpu: [{ encoder_model: 'fp32', decoder_model_merged: 'q4' }],
    wasm: { encoder_model: 'q8', decoder_model_merged: 'q4' },
  },
};
export const modelAvailable = (key, hasGpu) => !!MODELS[key] && !!MODELS[key].id && (hasGpu || !MODELS[key].gpuOnly);

export async function detectGpu() {
  try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { return false; }
}

export const pickModel = (choice, hasGpu) => {
  if (choice && choice !== 'auto' && modelAvailable(choice, hasGpu)) return choice;
  return hasGpu ? 'turbo' : 'small';
};

function attemptsFor(key, hasGpu) {
  const m = MODELS[key];
  const list = [];
  if (hasGpu) m.gpu.forEach((dtype) => list.push({ device: 'webgpu', dtype }));
  if (!m.gpuOnly) list.push({ device: 'wasm', dtype: m.wasm });
  return list;
}

// Bekende "spook-zinnen" die Whisper verzint bij stilte of achtergrondgeluid.
const HALLUCINATIONS = [/^ondertitel(s|ing)?\b/i, /amara\.org/i, /^bedankt voor het (kijken|luisteren)/i, /^tot de volgende keer/i, /^\W*$/];
const isJunk = (t) => HALLUCINATIONS.some((r) => r.test(t.trim()));

// Decodeert naar 16 kHz. Geeft een mono-mix terug en, bij een echte stereo-opname
// (elke spreker op een eigen kanaal, zoals veel telefooncentrales opnemen), ook de losse kanalen.
export async function decodeAudio(blob) {
  const buf = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 16000 });
  let ab;
  try { ab = await ctx.decodeAudioData(buf); }
  catch (e) {
    const err = new Error('Dit audioformaat kan de browser niet lezen. Zet het bestand eerst om naar mp3 of wav (bijvoorbeeld met Audacity of VLC).');
    err.name = 'UnsupportedAudio'; throw err;
  } finally { ctx.close().catch(() => {}); }
  if (ab.sampleRate !== 16000) { // oudere Safari: handmatig omrekenen
    const off = new OfflineAudioContext(ab.numberOfChannels, Math.ceil(ab.duration * 16000), 16000);
    const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
    ab = await off.startRendering();
  }
  if (ab.numberOfChannels === 1) return { mono: ab.getChannelData(0).slice(), channels: null, dual: false };
  const L = ab.getChannelData(0), R = ab.getChannelData(1);
  const mono = new Float32Array(ab.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (L[i] + R[i]) / 2;
  const dual = isDualSpeaker(L, R);
  return { mono, channels: dual ? [L.slice(), R.slice()] : null, dual };
}

// Echte stereo-opname met twee sprekers: in actieve stukjes is de ene keer links duidelijk luider, de andere keer rechts.
// Twee gelijke kanalen (gewone stereo) of één stil kanaal tellen niet.
export function isDualSpeaker(L, R) {
  const step = 8000; // 0,5 s
  const frames = [];
  for (let s = 0; s + step <= L.length; s += step) {
    let el = 0, er = 0;
    for (let i = s; i < s + step; i += 2) { el += L[i] * L[i]; er += R[i] * R[i]; }
    frames.push([el, er]);
  }
  if (frames.length < 10) return false;
  const energies = frames.map(([a, b]) => a + b).sort((a, b) => a - b);
  const thresh = Math.max(energies[Math.floor(energies.length * 0.9)] * 0.02, 1e-6); // stilte overslaan
  let left = 0, right = 0, active = 0;
  for (const [a, b] of frames) {
    if (a + b < thresh) continue;
    active++;
    const db = 10 * Math.log10((a + 1e-12) / (b + 1e-12));
    if (db > 6) left++; else if (db < -6) right++;
  }
  return active >= 6 && left >= Math.max(3, active * 0.1) && right >= Math.max(3, active * 0.1);
}

// Zoek de stilste 100 ms in [from, to) (in samples) om daar te knippen.
function quietestPoint(a, from, to) {
  const step = 1600; let best = to, bestE = Infinity;
  for (let s = from; s + step <= to; s += step) {
    let e = 0; for (let i = s; i < s + step; i += 4) e += a[i] * a[i];
    if (e < bestE) { bestE = e; best = s + step / 2; }
  }
  return best;
}

// Spraakstukken in één kanaal vinden (voor stereo-telefoongesprekken: het kanaal is vaak lang stil).
// Geeft [{s, e}] in samples: stukjes van max. 28 s, met wat marge, stiltes ertussen overgeslagen.
export function speechRegions(a, other = null) {
  const SR = 16000, step = 480; // 30 ms
  const n = Math.floor(a.length / step);
  if (!n) return [];
  const e = new Float32Array(n);
  for (let k = 0; k < n; k++) { let sum = 0; const o = k * step; for (let i = o; i < o + step; i += 2) sum += a[i] * a[i]; e[k] = sum; }
  const ref = Float32Array.from(e).sort()[Math.floor(n * 0.95)] || 0;
  const th = Math.max(ref * 0.03, 1e-6); // ruim 15 dB onder luide spraak = stilte of overspraak
  const runs = [];
  for (let k = 0; k < n; k++) {
    if (e[k] <= th) continue;
    const last = runs[runs.length - 1];
    if (last && k - last[1] <= 27) last[1] = k; // pauzes < 0,8 s horen bij hetzelfde stuk
    else runs.push([k, k]);
  }
  const pad = 8, maxF = Math.floor((28 * SR) / step), out = [];
  for (let [a0, b0] of runs) {
    if (b0 - a0 < 8) continue; // korter dan 0,25 s: tik of klik
    a0 = Math.max(0, a0 - pad); b0 = Math.min(n - 1, b0 + pad);
    while (b0 - a0 > maxF) { // te lang: knippen op het stilste moment in de laatste 5 s
      let cut = a0 + maxF, best = Infinity;
      for (let k = a0 + maxF - 166; k <= a0 + maxF; k++) if (e[k] < best) { best = e[k]; cut = k; }
      out.push({ s: a0 * step, e: cut * step }); a0 = cut;
    }
    out.push({ s: a0 * step, e: Math.min(a.length, (b0 + 1) * step) });
  }
  if (!other) return out;
  // Overspraak: is het andere kanaal in dit stuk duidelijk luider (> 6 dB), dan is dit doorgelekte spraak van de ander.
  const energy = (x, r) => { let sum = 0; for (let i = r.s; i < r.e; i += 2) sum += x[i] * x[i]; return sum; };
  return out.filter((r) => energy(other, r) < energy(a, r) * 4);
}


// ---------- herhalingslussen ----------
// Instellingen voor Whisper. Eerste poging: normaal, met een plafond aan tekst per stuk (een lus loopt anders
// door tot 448 tekens-tokens en kost veel tijd). Tweede poging: kleinere stukken met een rem op herhaling.
const FIRST_PASS = { max_new_tokens: 220 };
const RETRY_PASS = { max_new_tokens: 120, repetition_penalty: 1.15, no_repeat_ngram_size: 4 };
const RETRY_PIECE_SEC = 10;
const UNCLEAR_MIN_SEC = 15; // zo lang spraak zonder enige tekst: markeren als onverstaanbaar
const MAX_WORDS_PER_SEC = 6.5; // gewone spraak is 2 à 4 woorden per seconde

const normWord = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}%€]+/gu, '');
export const normText = (t) => String(t || '').split(/\s+/).map(normWord).filter(Boolean).join(' ');
// Hoe vaak moet een woordgroep van n woorden direct herhaald worden om een lus te zijn?
// "ja ja ja" (3×) is gewone spreektaal; 6× hetzelfde woord of 4× dezelfde woordgroep niet.
const needRepeats = (n) => (n === 1 ? 6 : n <= 3 ? 4 : 3);

/**
 * Zoekt directe herhalingen in een tekst en brengt ze terug tot één keer.
 * @returns {loop, dense, text} loop = er is een herhalingslus ingekort; dense = onnatuurlijk veel tekst per seconde
 */
export function detectLoop(text, seconds = 0) {
  const raw = String(text || '').split(/\s+/).filter((w) => normWord(w));
  const w = raw.map(normWord);
  const out = [];
  let loop = false;
  for (let i = 0; i < w.length;) {
    let best = null;
    for (let n = 1; n <= 12 && i + n * 2 <= w.length; n++) {
      let k = 1;
      while (i + (k + 1) * n <= w.length && sameRun(w, i, i + k * n, n)) k++;
      if (k >= needRepeats(n) && (!best || k * n > best.k * best.n)) best = { n, k };
    }
    if (best) { out.push(...raw.slice(i, i + best.n)); i += best.n * best.k; loop = true; }
    else { out.push(raw[i]); i++; }
  }
  const dense = seconds > 0 && w.length >= 25 && w.length / seconds > MAX_WORDS_PER_SEC;
  return { loop, dense, text: loop ? out.join(' ') : String(text || '').trim() };
}
function sameRun(w, a, b, n) { for (let j = 0; j < n; j++) if (w[a + j] !== w[b + j]) return false; return true; }

/**
 * Laatste controle over het hele transcript:
 * - een alinea met een herhaling binnenin wordt ingekort en gemarkeerd;
 * - dezelfde zin in veel alinea's na elkaar (Whisper herhaalt die over stilte of Fries heen) wordt één gemarkeerde alinea.
 * Een correctie door de medewerker (p.edited) wordt niet aangeraakt.
 */
export function cleanupLoops(paragraphs) {
  const out = [];
  for (const p0 of paragraphs) {
    const p = { ...p0 };
    if (!p.flag && !p.edited) {
      const d = detectLoop(p.text);
      if (d.loop) { p.text = d.text; p.flag = 'loop'; }
    }
    out.push(p);
  }
  const merged = [];
  for (let i = 0; i < out.length;) {
    const key = !out[i].edited && normText(out[i].text);
    let j = i + 1;
    while (key && j < out.length && !out[j].edited && normText(out[j].text) === key) j++;
    const run = j - i;
    if (key && run >= (key.split(' ').length < 3 ? 4 : 3)) {
      merged.push({ ...out[i], end: out[j - 1].end, flag: 'loop', ...(new Set(out.slice(i, j).map((p) => p.speaker)).size > 1 ? { speaker: -1 } : {}) });
    } else merged.push(...out.slice(i, j));
    i = j;
  }
  // Aangrenzende markeringen met dezelfde tekst worden één markering met één tijdvak.
  const final = [];
  for (const p of merged) {
    const last = final[final.length - 1];
    if (last && last.flag && p.flag === last.flag && normText(p.text) === normText(last.text) && p.start - last.end < 5) {
      last.end = Math.max(last.end, p.end);
      if (last.speaker !== p.speaker) last.speaker = -1;
    } else final.push(p);
  }
  return final;
}

// Spraakstukken samenvoegen tot blokken van max. ~28 s (zoveel past in één Whisper-venster), korte pauzes overbruggen.
export function groupRegions(regs, maxSec = 28, maxGapSec = 2) {
  const SR = 16000, out = [];
  for (const r of regs) {
    const last = out[out.length - 1];
    if (last && last.speaker === r.speaker && r.e - last.s <= maxSec * SR && r.s - last.e <= maxGapSec * SR) last.e = r.e;
    else out.push({ ...r });
  }
  return out;
}

// Een stuk opdelen in delen van max. `max` samples, geknipt op het stilste moment.
export function splitRegion(a, r, max) {
  const out = [];
  let s = r.s;
  while (r.e - s > max * 1.25) {
    const cut = quietestPoint(a, s + Math.floor(max * 0.6), s + max);
    out.push({ s, e: cut }); s = cut;
  }
  out.push({ s, e: r.e });
  return out;
}

export class Transcriber {
  constructor() { this.worker = null; this.pending = new Map(); this.nextId = 1; }

  _spawn() {
    this.worker = new Worker(new URL('./transcribe-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data: m }) => {
      if (m.type === 'download') this.onDownload?.(m.loaded, m.total);
      else if (m.type === 'warn') this.onWarn?.(m.message);
      else if (m.type === 'ready') { this._ready?.resolve(m.device); }
      else if (m.type === 'result') this.pending.get(m.id)?.resolve(m.chunks);
      else if (m.type === 'diarized') this.pending.get(m.id)?.resolve({ turns: m.turns, audio: m.audio });
      else if (m.type === 'dprogress') this.onDiarizeProgress?.(m.done);
      else if (m.type === 'dstatus') this.onDiarizeStatus?.(m.text);
      else if (m.type === 'error') {
        if (m.id && this.pending.has(m.id)) this.pending.get(m.id).reject(new Error(m.message));
        else this._ready?.reject(new Error(m.message));
      }
    };
    this.worker.onerror = (e) => this._ready?.reject(new Error(e.message || 'Fout in transcriptie-proces'));
  }

  cancel() {
    this.cancelled = true;
    this.worker?.terminate(); this.worker = null; this.loadedKey = null;
    const err = new Error('afgebroken'); err.name = 'AbortError';
    this._ready?.reject(err);
    this.pending.forEach((p) => p.reject(err)); this.pending.clear();
  }

  // Laadt het model; is hetzelfde model al geladen (wachtrij), dan direct terug.
  async load(modelKey, hasGpu) {
    if (this.worker && this.loadedKey === modelKey && this.loadedId === MODELS[modelKey].id) return this.device;
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    this._spawn();
    const ready = new Promise((resolve, reject) => { this._ready = { resolve, reject }; });
    this.worker.postMessage({ type: 'load', model: MODELS[modelKey].id, attempts: attemptsFor(modelKey, hasGpu) });
    this.device = await ready; // 'webgpu' of 'wasm'
    this.loadedKey = modelKey;
    this.language = MODELS[modelKey].language || 'dutch';
    this.loadedId = MODELS[modelKey].id;
    return this.device;
  }

  _run(audio, seconds, opts = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'run', id, audio, seconds, opts, language: this.language }, [audio.buffer]);
    }).finally(() => this.pending.delete(id));
  }

  /**
   * Eén spraakstuk uitschrijven, met controle op herhalingslussen.
   * Blijft Whisper hangen, dan wordt het stuk in kleinere delen opnieuw gedaan met een rem op herhaling.
   * Lukt dat niet, dan blijft de tekst één keer staan met flag 'loop' (en tijdstippen om na te luisteren).
   * @returns chunks [{start, end, text, flag?}] met absolute tijden in seconden
   */
  async _decodeRegion(audio, r) {
    const SR = 16000, off = r.s / SR, len = (r.e - r.s) / SR;
    const first = await this._run(audio.slice(r.s, r.e), len, FIRST_PASS);
    const chunks = first
      .map((c) => ({ start: off + Math.max(0, c.start), end: off + Math.min(len, c.end > c.start ? c.end : len), text: c.text }))
      .filter((c) => c.text && !isJunk(c.text));
    const check = detectLoop(chunks.map((c) => c.text).join(' '), len);
    if (!check.loop && !check.dense) {
      return chunks.length || len < UNCLEAR_MIN_SEC ? chunks : [{ start: off, end: r.e / SR, text: '', flag: 'unclear' }];
    }
    this.onRetry?.(off, r.e / SR);
    const out = [];
    for (const p of splitRegion(audio, r, RETRY_PIECE_SEC * SR)) {
      const res = await this._run(audio.slice(p.s, p.e), (p.e - p.s) / SR, RETRY_PASS);
      const text = res.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!text || isJunk(text)) continue;
      const again = detectLoop(text, (p.e - p.s) / SR);
      out.push({ start: p.s / SR, end: p.e / SR, text: again.text, ...(again.loop ? { flag: 'loop' } : {}) });
    }
    return out;
  }

  /**
   * Uitschrijven per spraakstuk (stiltes worden overgeslagen: daar ontstaan de meeste lussen).
   * @param audio Float32Array 16 kHz mono
   * @param startSec vanaf welke seconde (hervatten)
   * @param onSegment (chunks met absolute tijden, doneUntilSec) wordt na elk stuk aangeroepen
   * @param regions optioneel: eigen stukken [{s, e, speaker?}] in samples (bijv. sprekerbeurten)
   * @param join true = per stuk één tekst (stereo-telefoongesprek), anders Whispers eigen tijdstippen
   */
  async transcribe(audio, startSec, onSegment, onProgress, { regions = null, join = false } = {}) {
    this.cancelled = false;
    const SR = 16000, total = audio.length / SR;
    const regs = (regions || groupRegions(speechRegions(audio))).filter((r) => r.e / SR > startSec + 0.01);
    const t0 = performance.now();
    for (const r of regs) {
      let chunks = await this._decodeRegion(audio, r);
      if (join && chunks.length > 1 && !chunks.some((c) => c.flag)) {
        chunks = [{ start: r.s / SR, end: r.e / SR, text: chunks.map((c) => c.text).join(' ') }];
      }
      if (r.speaker != null) chunks.forEach((c) => { c.speaker = r.speaker; });
      onSegment(chunks, r.e / SR);
      onProgress?.({ doneSec: r.e / SR, totalSec: total, speed: (r.e / SR - startSec) / ((performance.now() - t0) / 1000) });
    }
    onSegment([], total);
  }

  // Variant voor één kanaal van een stereo-telefoongesprek: alleen de spraakstukken van dat kanaal.
  transcribeSpeech(audio, startSec, onSegment, onProgress, other = null) {
    return this.transcribe(audio, startSec, onSegment, onProgress, { regions: speechRegions(audio, other), join: true });
  }

  /**
   * Sprekerherkenning voor een mono-opname. De audio gaat zonder kopie naar de worker en komt terug:
   * gebruik daarna de teruggegeven `audio` (het origineel is leeg).
   * @param speakers verwacht aantal sprekers (0 = zelf bepalen)
   * @returns {turns: [{start, end, speaker}], audio}
   */
  diarize(audio, speakers = 0) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'diarize', id, audio, speakers }, [audio.buffer]);
    }).finally(() => this.pending.delete(id));
  }

  dispose() { this.cancel(); }
}

// Segmenten samenvoegen tot alinea's van max. ~35 s en ~500 tekens (alleen bij dezelfde spreker).
export function appendParagraphs(paragraphs, chunks) {
  for (const c of chunks) {
    const last = paragraphs[paragraphs.length - 1];
    if (last && !last.flag && !c.flag && last.speaker === c.speaker && c.start - last.start < 35 && last.text.length + c.text.length < 500 && c.start - last.end < 4) {
      last.text += ' ' + c.text; last.end = c.end;
    } else {
      const p = { start: c.start, end: c.end, text: c.text };
      if (c.speaker != null) p.speaker = c.speaker;
      if (c.flag) p.flag = c.flag;
      paragraphs.push(p);
    }
  }
}

// Stereo: alle segmenten van beide kanalen op tijd sorteren en tot alinea's per spreker maken.
export function buildParagraphs(segments) {
  const out = [];
  appendParagraphs(out, [...segments].sort((a, b) => a.start - b.start));
  return out;
}
