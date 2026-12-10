// Draait Whisper in een web worker (WebGPU, met WebAssembly als terugval).
import { pipeline, env } from '../vendor/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true; // model blijft na de eerste keer op het apparaat staan
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/', import.meta.url).href;
if (self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = Math.min(4, self.navigator.hardwareConcurrency || 2);

let asr = null;
const post = (m) => self.postMessage(m);

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      let lastErr;
      const files = {};
      const progress_callback = (p) => {
        if (p.status === 'progress' && p.total) {
          files[p.file] = { loaded: p.loaded, total: p.total };
          let loaded = 0, total = 0;
          for (const f of Object.values(files)) { loaded += f.loaded; total += f.total; }
          post({ type: 'download', loaded, total });
        }
      };
      for (const a of m.attempts) {
        try {
          asr = await pipeline('automatic-speech-recognition', m.model, { device: a.device, dtype: a.dtype, progress_callback });
          post({ type: 'ready', device: a.device });
          return;
        } catch (e) {
          lastErr = e;
          post({ type: 'warn', message: `${a.device}: ${e?.message || e}` });
        }
      }
      throw lastErr || new Error('Model kon niet geladen worden');
    }

    if (m.type === 'run') {
      const out = await asr(m.audio, {
        language: 'dutch', // Fries wordt zo als Nederlands uitgeschreven
        task: 'transcribe',
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
        ...(m.opts || {}), // o.a. max_new_tokens, repetition_penalty, no_repeat_ngram_size (tegen herhalingslussen)
      });
      const chunks = (out.chunks || [{ text: out.text, timestamp: [0, m.seconds] }]).map((c) => ({
        start: c.timestamp?.[0] ?? 0,
        end: c.timestamp?.[1] ?? c.timestamp?.[0] ?? 0,
        text: (c.text || '').trim(),
      }));
      post({ type: 'result', id: m.id, chunks });
    }
  } catch (e) {
    post({ type: 'error', id: m.id, message: String(e?.message || e) });
  }
};
