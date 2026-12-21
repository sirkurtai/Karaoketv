// Kelime okuma işçisi: Whisper base (77 MB, işlemcide) telefonun içinde çalışır.
// Model ve kitaplık TV box'tan gelir (TV onları bir kez internetten indirip saklar) ve telefonun
// kalıcı deposunda da tutulur.
import { pipeline, env } from '/cdn/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

const STORE = 'ktv2-whisper-1';
const OWN = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  'encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'];
const urlOf = k => String(k && k.url || k);
const nameOf = k => urlOf(k).split('?')[0].split('/').pop();
const local = name => '/m/whisper/' + (name.endsWith('.onnx') ? 'onnx/' : '') + name;

env.allowLocalModels = false;
env.useBrowserCache = false;
env.useCustomCache = true;
env.backends.onnx.wasm.wasmPaths = '/cdn/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/';
env.customCache = {
  async match(k) {
    const store = await caches.open(STORE);
    const name = nameOf(k);
    if (OWN.includes(name)) {
      const hit = await store.match(name);
      if (hit) return hit;
      // diske akış halinde yazılır (bellekte tutulmaz)
      const r = await fetch(local(name));
      if (!r.ok) throw new Error(name + ': ' + r.status);
      postMessage({ type: 'progress', file: name, loaded: 0, total: 0 });
      await store.put(name, r);
      return await store.match(name);
    }
    return (await store.match(urlOf(k))) || undefined;
  },
  async put(k, r) { try { await (await caches.open(STORE)).put(urlOf(k), r); } catch { } }
};

let asr = null;
onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      const t0 = performance.now();
      if (!asr) asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base_timestamped',
        { device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } });
      postMessage({ type: 'loaded', ms: performance.now() - t0 });
    } else if (m.type === 'run') {
      const t0 = performance.now();
      const out = await asr(m.audio, { language: m.language || 'turkish', task: 'transcribe', return_timestamps: 'word', max_new_tokens: 112 });
      const words = (out.chunks || []).map(c => [c.text.trim(), (c.timestamp[0] ?? 0) + m.offset, (c.timestamp[1] ?? c.timestamp[0] ?? 0) + m.offset]);
      postMessage({ type: 'done', words, text: out.text || '', ms: performance.now() - t0 });
    }
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
