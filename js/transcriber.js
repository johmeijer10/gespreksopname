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

export async function decodeAudio(blob) {
  const buf = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 16000 });
  let ab;
  try { ab = await ctx.decodeAudioData(buf); } finally { ctx.close().catch(() => {}); }
  if (ab.sampleRate !== 16000) { // oudere Safari: handmatig omrekenen
    const off = new OfflineAudioContext(1, Math.ceil(ab.duration * 16000), 16000);
    const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
    ab = await off.startRendering();
  }
  if (ab.numberOfChannels === 1) return ab.getChannelData(0).slice();
  const out = new Float32Array(ab.length);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] / ab.numberOfChannels; }
  return out;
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
    this.worker?.terminate(); this.worker = null;
    const err = new Error('afgebroken'); err.name = 'AbortError';
    this._ready?.reject(err);
    this.pending.forEach((p) => p.reject(err)); this.pending.clear();
  }

  async load(modelKey, hasGpu) {
    if (!this.worker) this._spawn();
    const ready = new Promise((resolve, reject) => { this._ready = { resolve, reject }; });
    this.worker.postMessage({ type: 'load', model: MODELS[modelKey].id, attempts: attemptsFor(modelKey, hasGpu) });
    return ready; // geeft het gebruikte apparaat terug: 'webgpu' of 'wasm'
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

  dispose() { this.cancel(); }
}

// Segmenten samenvoegen tot alinea's van max. ~35 s en ~500 tekens.
export function appendParagraphs(paragraphs, chunks) {
  for (const c of chunks) {
    const last = paragraphs[paragraphs.length - 1];
    if (last && c.start - last.start < 35 && last.text.length + c.text.length < 500 && c.start - last.end < 4) {
      last.text += ' ' + c.text; last.end = c.end;
    } else paragraphs.push({ start: c.start, end: c.end, text: c.text });
  }
}
