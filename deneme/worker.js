// Kelime okuma işçisi: Whisper (transformers.js) telefonun kendi içinde çalışır.
// Model dosyaları bu sitenin kendi "whisper/" klasöründen BİR KEZ iner ve telefonun kalıcı
// deposunda (Cache Storage "ktv-whisper-1") kalır. Sonraki açılışlarda hiçbir şey inmez.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

const STORE = 'ktv-whisper-1';
const BASE = new URL('whisper/', self.location.href).href;
// Bu sitede duran dosyalar; büyük olan GitHub sınırı yüzünden parçalı
const OWN = {
  'config.json': 0, 'generation_config.json': 0, 'preprocessor_config.json': 0, 'tokenizer.json': 0, 'tokenizer_config.json': 0,
  'encoder_model_fp16.onnx': 0, 'decoder_model_merged_q4.onnx': 2,
  'encoder_model_quantized.onnx': 0, 'decoder_model_merged_quantized.onnx': 0
};
const urlOf = k => String(k && k.url || k);
const nameOf = k => urlOf(k).split('?')[0].split('/').pop();
const dl = {}; // dosya → [inen, toplam]
const report = () => { let a = 0, b = 0; for (const [x, y] of Object.values(dl)) { a += x; b += y; } postMessage({ type: 'dl', loaded: a, total: b }); };

async function fetchOwn(name) {
  const n = OWN[name];
  const parts = n ? Array.from({ length: n }, (_, i) => `${BASE}${name.endsWith('.onnx') ? 'onnx/' : ''}${name}.part${i}`)
    : [`${BASE}${name.endsWith('.onnx') ? 'onnx/' : ''}${name}`];
  const blobs = [];
  for (const u of parts) {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    const total = +r.headers.get('content-length') || 0;
    const rd = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      chunks.push(value); got += value.length;
      dl[u] = [got, Math.max(total, got)]; report();
    }
    blobs.push(new Blob(chunks));
  }
  return new Blob(blobs);
}

env.allowLocalModels = false;
env.useBrowserCache = false;
env.useCustomCache = true;
env.customCache = {
  async match(k) {
    const store = await caches.open(STORE);
    const name = nameOf(k);
    if (name in OWN) {
      let r = await store.match(name);
      if (r) { postMessage({ type: 'note', text: `${name}: telefondan` }); return r; }
      const blob = await fetchOwn(name);
      await store.put(name, new Response(blob, { headers: { 'content-length': String(blob.size) } }));
      postMessage({ type: 'note', text: `${name}: indi, telefona kaydedildi (${(blob.size / 1048576).toFixed(0)} MB)` });
      return await store.match(name);
    }
    // ONNX motoru (.wasm/.mjs) gibi başka dosyalar: internetten bir kez gelir, sonra buradan
    return (await store.match(urlOf(k))) || undefined;
  },
  async put(k, r) { try { await (await caches.open(STORE)).put(urlOf(k), r); } catch { } }
};

let asr = null, loadedKey = '';
async function load({ device, dtype }) {
  const key = device + JSON.stringify(dtype);
  if (asr && key === loadedKey) return;
  try { await navigator.storage?.persist?.(); } catch { }
  asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base_timestamped', { device, dtype });
  loadedKey = key;
}

onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      const t0 = performance.now();
      await load(m);
      postMessage({ type: 'loaded', ms: performance.now() - t0 });
    } else if (m.type === 'run') {
      const t0 = performance.now();
      const out = await asr(m.audio, { language: m.language || null, task: 'transcribe', return_timestamps: 'word', max_new_tokens: 112 });
      const words = (out.chunks || []).map(c => [c.text.trim(), (c.timestamp[0] ?? 0) + m.offset, (c.timestamp[1] ?? c.timestamp[0] ?? 0) + m.offset]);
      postMessage({ type: 'done', i: m.i, words, text: out.text, ms: performance.now() - t0 });
    }
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message || err), stack: String(err && err.stack || '') });
  }
};
