// Kelime okuma işçisi: Whisper (transformers.js) telefonun kendi içinde çalışır.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;

// Dosyalardan seçilen model dosyaları (internetten indirmeden). Adı eşleşmeyen küçük dosyalar
// tarayıcı önbelleğinden ya da internetten gelir.
let picked = {};
const nameOf = k => String(k && k.url || k).split('?')[0].split('/').pop();
env.customCache = {
  async match(k) {
    const f = picked[nameOf(k)];
    if (f) return new Response(f, { headers: { 'content-length': String(f.size) } });
    try { return await (await caches.open('transformers-cache')).match(k); } catch { return undefined; }
  },
  async put(k, r) { try { const n = +r.headers.get('content-length'); if (!n || n < 5e6) await (await caches.open('transformers-cache')).put(k, r); } catch { } }
};
let asr = null, loadedKey = '';

async function load({ model, device, dtype }) {
  const key = model + device + JSON.stringify(dtype);
  if (asr && key === loadedKey) return;
  const seen = {};
  asr = await pipeline('automatic-speech-recognition', model, {
    device, dtype,
    progress_callback: p => {
      if (p.status === 'progress' && p.total) {
        seen[p.file] = [p.loaded, p.total];
        let a = 0, b = 0; for (const [x, y] of Object.values(seen)) { a += x; b += y; }
        postMessage({ type: 'dl', loaded: a, total: b });
      }
    }
  });
  loadedKey = key;
}

onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      if (m.files && m.files.length) { picked = {}; for (const f of m.files) picked[f.name] = f; env.useCustomCache = true; }
      const t0 = performance.now();
      await load(m);
      postMessage({ type: 'loaded', ms: performance.now() - t0 });
    } else if (m.type === 'run') {
      const t0 = performance.now();
      const out = await asr(m.audio, {
        language: 'turkish', task: 'transcribe',
        return_timestamps: 'word'
      });
      const words = (out.chunks || []).map(c => [c.text.trim(), (c.timestamp[0] ?? 0) + m.offset, (c.timestamp[1] ?? c.timestamp[0] ?? 0) + m.offset]);
      postMessage({ type: 'done', i: m.i, words, text: out.text, ms: performance.now() - t0 });
    }
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message || err), stack: String(err && err.stack || '') });
  }
};
