// Draait Whisper in een web worker (WebGPU, met WebAssembly als terugval).
import { pipeline, env, AutoProcessor, AutoModel, AutoModelForAudioFrameClassification } from '../vendor/transformers.min.js';
import { WINDOW_SEC, windowTurns, anchorsFrom, clusterSpeakers, finalTurns } from './diarize.js';

env.allowLocalModels = false;
env.useBrowserCache = true; // model blijft na de eerste keer op het apparaat staan
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/', import.meta.url).href;
if (self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = Math.min(4, self.navigator.hardwareConcurrency || 2);

let asr = null;
let dia = null; // modellen voor sprekerherkenning (klein, draaien op de processor)
const SEG_MODEL = 'onnx-community/pyannote-segmentation-3.0';
const EMB_MODEL = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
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

    if (m.type === 'diarize') {
      const SR = 16000, a = m.audio;
      if (!dia) {
        post({ type: 'dstatus', id: m.id, text: 'Sprekermodellen laden (eerste keer ± 32 MB downloaden)…' });
        const opt = { device: 'wasm', dtype: 'fp32' };
        dia = {
          segProc: await AutoProcessor.from_pretrained(SEG_MODEL),
          seg: await AutoModelForAudioFrameClassification.from_pretrained(SEG_MODEL, opt),
          embProc: await AutoProcessor.from_pretrained(EMB_MODEL),
          emb: await AutoModel.from_pretrained(EMB_MODEL, opt),
        };
      }
      // 1) wie spreekt wanneer, per venster van 10 s
      const W = WINDOW_SEC * SR, nWin = Math.ceil(a.length / W), turns = [];
      for (let w = 0; w < nWin; w++) {
        const slice = a.subarray(w * W, Math.min(a.length, (w + 1) * W));
        if (slice.length < SR) break;
        const { logits } = await dia.seg(await dia.segProc(slice));
        turns.push(...windowTurns(dia.segProc.post_process_speaker_diarization(logits, slice.length)[0], w, w * WINDOW_SEC));
        if (w % 20 === 0) post({ type: 'dprogress', id: m.id, done: (w / nWin) * 0.5 });
      }
      // 2) één stemkenmerk per spreker per venster
      const anchors = anchorsFrom(turns), embs = [], weights = [];
      for (let i = 0; i < anchors.length; i++) {
        const parts = anchors[i].parts.map(([s, e]) => a.subarray(Math.floor(s * SR), Math.floor(e * SR)));
        const buf = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
        const out = await dia.emb(await dia.embProc(buf));
        embs.push(Float32Array.from(out.last_hidden_state.data)); weights.push(anchors[i].dur);
        if (i % 20 === 0) post({ type: 'dprogress', id: m.id, done: 0.5 + (i / anchors.length) * 0.5 });
      }
      // 3) groeperen tot sprekers
      const labels = clusterSpeakers(embs, weights, m.speakers || 0);
      const labelOf = new Map(anchors.map((an, i) => [an.key, labels[i]]));
      post({ type: 'diarized', id: m.id, turns: finalTurns(turns, labelOf), audio: a }, [a.buffer]);
      return;
    }

    if (m.type === 'run') {
      const out = await asr(m.audio, {
        language: m.language || 'dutch', // standaardmodellen kennen geen Fries: dan als Nederlands uitgeschreven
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
