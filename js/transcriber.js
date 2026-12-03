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
};

export async function detectGpu() {
  try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { return false; }
}

export const pickModel = (choice, hasGpu) => {
  if (choice && choice !== 'auto' && MODELS[choice] && (hasGpu || !MODELS[choice].gpuOnly)) return choice;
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

export class Transcriber {
  constructor() { this.worker = null; this.pending = new Map(); this.nextId = 1; }

  _spawn() {
    this.worker = new Worker(new URL('./transcribe-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data: m }) => {
      if (m.type === 'download') this.onDownload?.(m.loaded, m.total);
      else if (m.type === 'warn') this.onWarn?.(m.message);
      else if (m.type === 'ready') { this._ready?.resolve(m.device); }
      else if (m.type === 'result') this.pending.get(m.id)?.resolve(m.chunks);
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
    if (this.worker && this.loadedKey === modelKey) return this.device;
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    this._spawn();
    const ready = new Promise((resolve, reject) => { this._ready = { resolve, reject }; });
    this.worker.postMessage({ type: 'load', model: MODELS[modelKey].id, attempts: attemptsFor(modelKey, hasGpu) });
    this.device = await ready; // 'webgpu' of 'wasm'
    this.loadedKey = modelKey;
    return this.device;
  }

  _run(audio, seconds) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'run', id, audio, seconds }, [audio.buffer]);
    }).finally(() => this.pending.delete(id));
  }

  /**
   * @param audio Float32Array 16 kHz mono (hele opname)
   * @param startSec vanaf welke seconde (hervatten)
   * @param onSegment (chunks met absolute tijden, doneUntilSec) wordt na elk stuk aangeroepen
   */
  async transcribe(audio, startSec, onSegment, onProgress) {
    this.cancelled = false;
    const SR = 16000, WIN = 300 * SR, SEARCH = 15 * SR;
    const total = audio.length;
    let pos = Math.floor(startSec * SR);
    const t0 = performance.now(); const startPos = pos;
    while (pos < total) {
      let end = Math.min(pos + WIN, total);
      if (total - end < 45 * SR) end = total; // geen piepklein reststuk
      else end = quietestPoint(audio, end - SEARCH, end);
      const slice = audio.slice(pos, end);
      const offset = pos / SR;
      const chunks = await this._run(slice, slice.length / SR);
      const mapped = chunks
        .map((c) => ({ start: c.start + offset, end: c.end + offset, text: c.text }))
        .filter((c) => c.text && !isJunk(c.text));
      pos = end;
      onSegment(mapped, pos / SR);
      const done = pos - startPos, elapsed = (performance.now() - t0) / 1000;
      onProgress?.({ doneSec: pos / SR, totalSec: total / SR, speed: done / SR / elapsed });
    }
  }

  // Variant voor één kanaal van een stereo-telefoongesprek: alleen de spraakstukken, elk met exacte starttijd.
  async transcribeSpeech(audio, startSec, onSegment, onProgress, other = null) {
    const SR = 16000, total = audio.length / SR;
    const regs = speechRegions(audio, other).filter((r) => r.e / SR > startSec + 0.01);
    const t0 = performance.now();
    for (const r of regs) {
      const slice = audio.slice(r.s, r.e);
      const chunks = await this._run(slice, slice.length / SR);
      const text = chunks.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
      onSegment(text && !isJunk(text) ? [{ start: r.s / SR, end: r.e / SR, text }] : [], r.e / SR);
      onProgress?.({ doneSec: r.e / SR, totalSec: total, speed: (r.e / SR - startSec) / ((performance.now() - t0) / 1000) });
    }
    onSegment([], total);
  }

  dispose() { this.cancel(); }
}

// Segmenten samenvoegen tot alinea's van max. ~35 s en ~500 tekens (alleen bij dezelfde spreker).
export function appendParagraphs(paragraphs, chunks) {
  for (const c of chunks) {
    const last = paragraphs[paragraphs.length - 1];
    if (last && last.speaker === c.speaker && c.start - last.start < 35 && last.text.length + c.text.length < 500 && c.start - last.end < 4) {
      last.text += ' ' + c.text; last.end = c.end;
    } else {
      const p = { start: c.start, end: c.end, text: c.text };
      if (c.speaker != null) p.speaker = c.speaker;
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
