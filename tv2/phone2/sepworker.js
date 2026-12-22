// Vokal ayırma işçisi: bir şarkı için açılır, işi bitince kapatılır (bellek tamamen boşalır).
// Girdi: TV box'ın çözdüğü ses (16 bit stereo). Çıktı: TV'nin çalacağı 4 kanallı WAV
// (müzik sol/sağ, vokal sol/sağ), kelime okuma için 16 kHz tek kanal vokal ve vokal enerjisi.
import { separateToWav, maskRunner, RATE } from './sep.js';

const ORT = '/cdn/npm/onnxruntime-web@1.31.1/dist/';
const MODEL = '/m/spleeter2_w16.onnx';
const STORE = 'ktv2-models';

async function modelBytes() {
  let store = null; try { store = await caches.open(STORE); } catch { }
  const hit = store && await store.match(MODEL);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const r = await fetch(MODEL);
  if (!r.ok) throw new Error('ayırma modeli alınamadı: ' + r.status);
  postMessage({ type: 'progress', stage: 'model', p: 0 });
  if (store) { await store.put(MODEL, r); return new Uint8Array(await (await store.match(MODEL)).arrayBuffer()); }
  return new Uint8Array(await r.arrayBuffer());
}

/** doğrusal ara değerleme ile örnek hızı değiştirme (48000 → 44100 gibi küçük farklar için) */
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from), y = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) { const t = i * r, k = Math.floor(t), f = t - k; y[i] = (x[k] ?? 0) * (1 - f) + (x[k + 1] ?? x[k] ?? 0) * f; }
  return y;
}

/** 44.1 kHz tek kanal vokal → 16 kHz (Whisper için): 7 kHz alçak geçiren süzgeç + ara değerleme */
function to16k(x) {
  const taps = 63, fc = 7000 / RATE, h = new Float32Array(taps); let sum = 0;
  for (let i = 0; i < taps; i++) {
    const m = i - (taps - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const w = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (taps - 1));
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const n = Math.floor(x.length * 16000 / RATE), out = new Float32Array(n), r = RATE / 16000, half = (taps - 1) / 2;
  for (let i = 0; i < n; i++) {
    const c = Math.round(i * r); let s = 0;
    for (let j = 0; j < taps; j++) { const k = c + j - half; if (k >= 0 && k < x.length) s += h[j] * x[k]; }
    out[i] = s;
  }
  return out;
}

onmessage = async e => {
  let { pcm, rate, save, vocalOnly } = e.data;
  e.data.pcm = null;
  try {
    const t0 = performance.now();
    let s16 = new Int16Array(pcm);
    const frames = s16.length / 2;
    if (rate !== RATE) {
      // nadiren 48 kHz gelir: 44.1 kHz'e çevrilir
      const L = new Float32Array(frames), R = new Float32Array(frames);
      for (let i = 0; i < frames; i++) { L[i] = s16[2 * i] / 32768; R[i] = s16[2 * i + 1] / 32768; }
      const l2 = resample(L, rate, RATE), r2 = resample(R, rate, RATE);
      s16 = new Int16Array(l2.length * 2);
      for (let i = 0; i < l2.length; i++) { s16[2 * i] = Math.max(-1, Math.min(1, l2[i])) * 32767; s16[2 * i + 1] = Math.max(-1, Math.min(1, r2[i])) * 32767; }
    }
    pcm = null;
    const ort = await import(ORT + 'ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    const bytes = await modelBytes();
    let sess = null, device = 'webgpu';
    if (self.navigator.gpu) { try { sess = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] }); } catch (err) { sess = null; } }
    if (!sess) { device = 'wasm'; sess = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }); }
    const t1 = performance.now();
    // yalnızca vokal: TV'nin şarkısıyla örnek örnek aynı hizada olmalı (44.1 kHz geldiyse; çevrilen sesle olmaz)
    const vOnly = !!vocalOnly && rate === RATE;
    const res = await separateToWav(s16, maskRunner(ort, sess), p => postMessage({ type: 'progress', stage: 'separate', p }), vOnly);
    try { await sess.release(); } catch { }
    s16 = null;
    const sepMs = performance.now() - t1;
    const voc16 = to16k(res.voc);
    res.voc = null;
    // TV'ye gidecek ses (100 MB'a kadar) doğrudan telefonun diskine yazılır: sayfaya hiç gelmez,
    // bu işçi kapanınca bellekten tamamen çıkar (sayfa ekran kilitlenince iOS tarafından daha zor kapatılır)
    let saved = false;
    if (save) { try { const c = await caches.open(save.cache); await c.put(save.key, new Response(res.wav)); saved = true; res.wav = null; } catch { } }
    postMessage({ type: 'done', wav: saved ? null : res.wav, saved, vocalOnly: vOnly, voc16, energy: res.energy, songMs: Math.round(frames / rate * 1000), device, sepMs, totalMs: performance.now() - t0 },
      saved ? [voc16.buffer, res.energy.buffer] : [res.wav, voc16.buffer, res.energy.buffer]);
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
