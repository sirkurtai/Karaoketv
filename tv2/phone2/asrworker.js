// Kelime okuma işçisi: Whisper base (77 MB, işlemcide) telefonun içinde çalışır.
// Model ve kitaplık TV box'tan gelir (TV onları bir kez internetten indirip saklar) ve telefonun
// kalıcı deposunda da tutulur.
import { pipeline, env, Tensor } from '/cdn/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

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
      asr.__tf = { Tensor };
      postMessage({ type: 'loaded', ms: performance.now() - t0 });
    } else if (m.type === 'align') {
      // 2. ve 3. aşama: sözler Whisper'a verilir, satırların saniyesini o bulur (zorla hizalama)
      const t0 = performance.now(), logs = [];
      const lines = await stage23(asr, m.voc, m.fileLines, m.entries, m.onsets, m.db,
        s => logs.push(s), (k, n) => postMessage({ type: 'progress', align: k, total: n }));
      postMessage({ type: 'aligned', lines, logs, ms: performance.now() - t0 });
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

// ======================================================================= zorla hizalama (sözler Whisper'a verilir)
// Zorla hizalama (forced alignment): sözler Whisper'a verilir, Whisper her kelimenin saniyesini söyler.
// Tarayıcıda ve Node'da aynı kod: transformers.js pipeline nesnesi (asr) kullanılır.
const SOT = 50258, TRANSCRIBE = 50359, NOTS = 50363, EOT = 50257;
const LANG = { tr: 50268, en: 50259 };

function medianFilter(a, w) {
  const h = w >> 1, out = new Float32Array(a.length), buf = [];
  for (let i = 0; i < a.length; i++) {
    buf.length = 0;
    for (let k = i - h; k <= i + h; k++) buf.push(a[Math.min(a.length - 1, Math.max(0, k))]);
    buf.sort((x, y) => x - y); out[i] = buf[h];
  }
  return out;
}

function dtw(cost, N, M) {   // cost: Float32Array N*M (küçük = iyi)
  const D = new Float64Array((N + 1) * (M + 1)).fill(Infinity), T = new Int8Array((N + 1) * (M + 1));
  D[0] = 0;
  for (let i = 1; i <= N; i++) for (let j = 1; j <= M; j++) {
    const c0 = D[(i - 1) * (M + 1) + j - 1], c1 = D[(i - 1) * (M + 1) + j], c2 = D[i * (M + 1) + j - 1];
    let c = c0, t = 0;
    if (c1 < c) { c = c1; t = 1; }
    if (c2 < c) { c = c2; t = 2; }
    D[i * (M + 1) + j] = cost[(i - 1) * M + j - 1] + c; T[i * (M + 1) + j] = t;
  }
  const ti = [], tj = []; let i = N, j = M;
  while (i > 0 || j > 0) {
    ti.push(i - 1); tj.push(j - 1);
    if (i === 0) { j--; continue; } if (j === 0) { i--; continue; }
    const t = T[i * (M + 1) + j];
    if (t === 0) { i--; j--; } else if (t === 1) i--; else j--;
  }
  return [ti.reverse(), tj.reverse()];
}

/**
 * audio: 16 kHz Float32Array (≤ 30 sn), texts: bu parçada söylenen satırlar (sırayla).
 * Dönüş: her satır için { t (sn, parça başından), words: [[kelime, bas]], logp (ortalama token olasılığı) }
 */
/** Bir parçanın sesini bir kez kodlar (encoder); aynı parçada birçok söz denemesi bunu kullanır. */
async function encodeWindow(asr, audio) {
  const { input_features } = await asr.processor(audio);
  const o = await asr.model.sessions.model.run({ input_features: input_features.ort_tensor });
  return { enc: new asr.__tf.Tensor(o.last_hidden_state), F: Math.min(1500, Math.ceil(audio.length / 320)) };
}

/** Verilen satırların bu parçada söylenme olasılığı (ortalama token log-olasılığı); hızlı, yalnızca çözücü. */
async function scoreLines(asr, win, texts, lang = 'tr') {
  const r = await alignWindow(asr, null, texts, lang, null, win, true);
  return r;
}

async function alignWindow(asr, audio, texts, lang = 'tr', heads = null, win = null, scoreOnly = false) {
  const { Tensor } = asr.__tf;
  if (!win) win = await encodeWindow(asr, audio);
  const tok = asr.tokenizer;
  const prefix = [SOT, LANG[lang] ?? LANG.tr, TRANSCRIBE, NOTS];
  const lineToks = texts.map(t => tok.encode(' ' + t.trim(), { add_special_tokens: false }));
  const ids = [...prefix, ...lineToks.flat(), EOT];
  const decoder_input_ids = new Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
  const out = await asr.model.forward({ encoder_outputs: win.enc, decoder_input_ids });
  heads = heads || asr.model.generation_config?.alignment_heads || asr.model.config.alignment_heads;
  const T = ids.length, F = win.F;
  const logpOf = () => {
    const lg = out.logits, V = lg.dims[2], Ld = lg.data, lp = [];
    for (let t = prefix.length - 1; t < T - 2; t++) {
      let mx = -Infinity; for (let v = 0; v < V; v++) if (Ld[t * V + v] > mx) mx = Ld[t * V + v];
      let se = 0; for (let v = 0; v < V; v++) se += Math.exp(Ld[t * V + v] - mx);
      lp.push(Ld[t * V + ids[t + 1]] - mx - Math.log(se));
    }
    return lp;
  };
  if (scoreOnly) {
    const lp = logpOf(); let p = 0;
    return lineToks.map(tk => { const x = lp.slice(p, p + tk.length); p += tk.length; return x.reduce((a, b) => a + b, 0) / Math.max(1, x.length); });
  }
  const att = {};
  for (const k in out) if (k.startsWith('cross_attentions.')) att[+k.split('.')[1]] = out[k];
  const H = heads.length, W = new Float32Array(T * F);
  for (const [l, h] of heads) {
    const a = att[l], dims = a.dims, data = a.data;            // [1, heads, T, 1500]
    const S = dims[3];
    const m = new Float32Array(T * F);
    for (let t = 0; t < T; t++) for (let f = 0; f < F; f++) m[t * F + f] = data[(h * T + t) * S + f];
    // her karede kelimeler boyunca normalize (Whisper'ın yaptığı gibi), sonra karelerde medyan süzgeç
    for (let f = 0; f < F; f++) {
      let s = 0, s2 = 0; for (let t = 0; t < T; t++) { const v = m[t * F + f]; s += v; s2 += v * v; }
      const mean = s / T, sd = Math.sqrt(Math.max(1e-12, s2 / T - mean * mean));
      for (let t = 0; t < T; t++) m[t * F + f] = (m[t * F + f] - mean) / sd;
    }
    for (let t = 0; t < T; t++) { const row = medianFilter(m.subarray(t * F, t * F + F), 7); for (let f = 0; f < F; f++) W[t * F + f] += row[f] / H; }
  }
  // önek ve sondaki EOT çıkarılır
  const n = T - prefix.length - 1, cost = new Float32Array(n * F);
  for (let t = 0; t < n; t++) for (let f = 0; f < F; f++) cost[t * F + f] = -W[(t + prefix.length) * F + f];
  const [ti, tj] = dtw(cost, n, F);
  const start = new Float32Array(n).fill(-1);
  for (let k = 0; k < ti.length; k++) if (start[ti[k]] < 0) start[ti[k]] = tj[k] * 0.02;
  // token olasılıkları (zorla verilen sözün sesle ne kadar uyduğu)
  const logp = logpOf();
  const res = []; let p = 0;
  for (let i = 0; i < texts.length; i++) {
    const tk = lineToks[i], words = [];
    let cur = null;
    for (let k = 0; k < tk.length; k++) {
      const piece = tok.decode([tk[k]]);
      if (piece.startsWith(' ') || !cur) { cur = [piece.trim(), start[p + k]]; words.push(cur); } else cur[0] += piece;
    }
    const lp = logp.slice(p, p + tk.length);
    res.push({ t: start[p], words, logp: lp.reduce((a, b) => a + b, 0) / Math.max(1, lp.length) });
    p += tk.length;
  }
  return res;
}

// 2. ve 3. aşama: Whisper'a sözler verilir, her satırın saniyesini o söyler (zorla hizalama).
// entries: 1. aşamanın yerleştirdiği satırlar [{ t, text }], fileLines: söz dosyası metinleri (sırayla),
// voc: 16 kHz vokal, onsets: şarkıcının cümle başları (sn), db: 50 ms vokal enerjisi (dB).

const ACCEPT_LINE = -3.5, ACCEPT_BLOCK = -2.5;

async function stage23(asr, voc, fileLines, entries, onsets, db, log = () => { }, prog = () => { }) {
  const dur = voc.length / 16000;
  const cut = (a, b) => voc.slice(Math.max(0, Math.round(a * 16000)), Math.min(voc.length, Math.round(b * 16000)));
  // satır başı: Whisper'ın verdiği ilk kelimenin bitişinden önceki en yakın vokal başlangıcı
  // satırın başladığı an: Whisper'ın ilk kelimesinin bitişinden önceki son "sessizlikten sese geçiş".
  // Önce cümle başları listesine bakılır; orada yoksa Whisper'ın verdiği ana en yakın vadiden (≥15 dB yükselen) başlatılır.
  const dbAt = t => db[Math.max(0, Math.min(db.length - 1, Math.round(t / 0.05)))];
  const snap = (fa, w0end) => {
    const c = onsets.filter(o => o >= fa - 0.8 && o < w0end - 0.05);
    if (c.length) return c[c.length - 1];
    let best = null;
    for (let t = Math.max(0, fa - 0.8); t < w0end - 0.05; t += 0.05) {
      const v = dbAt(t);
      if (!(v <= dbAt(t - 0.05) && v <= dbAt(t + 0.05))) continue;           // vadi
      let up = -Infinity; for (let u = t + 0.05; u <= t + 0.3; u += 0.05) up = Math.max(up, dbAt(u));
      if (up - v >= 15 && (best == null || Math.abs(t + 0.05 - fa) < Math.abs(best - fa))) best = t + 0.05;
    }
    return best != null ? +best.toFixed(2) : fa;
  };
  // --- 2. aşama: 1. aşamanın satırlarını gruplar halinde hizala, sesle uymayanları at
  const ent = entries.map(e => ({ ...e })).sort((a, b) => a.t - b.t);
  const groups = []; let g = null;
  for (const e of ent) { if (!g || e.t - g[0].t > 22 || e.t - g[g.length - 1].t > 8) { g = []; groups.push(g); } g.push(e); }
  const placed = [];
  let work = 0;
  for (let k = 0; k < groups.length; k++) {
    prog(++work, groups.length);
    let G = groups[k];
    const prev = groups[k - 1], next = groups[k + 1];
    const a = Math.max(prev ? prev[prev.length - 1].t + 2.5 : 0, G[0].t - 3);
    const b = Math.min(next ? next[0].t - 0.2 : dur, G[G.length - 1].t + 7, a + 29.5);
    const win = await encodeWindow(asr, cut(a, b));
    for (let tries = 0; tries < 3 && G.length; tries++) {
      const r = await alignWindow(asr, null, G.map(e => e.text), 'tr', null, win);
      const bad = r.map((x, i) => x.logp < ACCEPT_LINE ? i : -1).filter(i => i >= 0);
      // iki satır 0.8 sn'den yakın düştüyse biri orada söylenmiyor: sesle daha az uyanı atılır
      if (!bad.length) for (let i = 0; i + 1 < r.length; i++) {
        const st0 = snap(a + r[i].t, a + (r[i].words[1] ? r[i].words[1][1] : r[i].t + 0.6));
        const st1 = snap(a + r[i + 1].t, a + (r[i + 1].words[1] ? r[i + 1].words[1][1] : r[i + 1].t + 0.6));
        if (st1 - st0 < 0.8) { bad.push(r[i].logp < r[i + 1].logp ? i : i + 1); break; }
      }
      if (!bad.length) {
        r.forEach((x, i) => { const e = G[i]; e.fa = a + x.t; e.logp = x.logp; e.t = snap(e.fa, a + (x.words[1] ? x.words[1][1] : x.t + 0.6)); e.how = 'hiz'; placed.push(e); });
        break;
      }
      log(`2: ${G.filter((e, i) => bad.includes(i)).map(e => e.text).join(', ')} sesle uymadı (${bad.map(i => r[i].logp.toFixed(1)).join(', ')}), atıldı`);
      G = G.filter((e, i) => !bad.includes(i));
    }
  }
  placed.sort((x, y) => x.t - y.t);
  // --- 3. aşama: vokalde söylenen ama satırı olmayan yerler: sözlerden hangi satırlar söylendiğini Whisper'a sor
  const s = [...db].sort((x, y) => x - y), lo = s[Math.floor(s.length * 0.1)], hi = s[Math.floor(s.length * 0.97)], thr = lo + 0.5 * (hi - lo);
  const ph = []; let st = -1, quiet = 0;
  for (let k = 0; k <= db.length; k++) {
    const on = k < db.length && db[k] > thr;
    if (on) { if (st < 0) st = k; quiet = 0; } else if (st >= 0 && ++quiet >= 5) { ph.push([st * 0.05, (k - 4) * 0.05]); st = -1; quiet = 0; }
  }
  const sung = ph.filter(p => p[1] - p[0] >= 1.0);
  const covered = p => placed.some(e => e.t >= p[0] - 0.6 && e.t <= p[1]);
  const free = sung.filter(p => !covered(p));
  // ardışık boş cümleler parçalara (en çok 4 cümle, 28 sn)
  const chunks = []; let c = null;
  for (const p of free) {
    const between = c && placed.some(e => e.t > c[c.length - 1][1] && e.t < p[0]);
    if (!c || between || c.length >= 4 || p[1] - c[0][0] > 28 || p[0] - c[c.length - 1][1] > 6) { c = []; chunks.push(c); }
    c.push(p);
  }
  // aday bloklar: sözlerde tekrar eden bölümlerin başları + önceki satırın devamı + önceki bloğun tekrarı
  const key = x => x.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const firstIdx = new Map(); fileLines.forEach((l, i) => { const k = key(l); if (!firstIdx.has(k)) firstIdx.set(k, i); });
  const repeatedStart = new Set();
  for (let i = 0; i < fileLines.length; i++) for (let j = i + 1; j < fileLines.length; j++)
    if (key(fileLines[i]) === key(fileLines[j]) && (i === 0 || key(fileLines[i - 1]) !== key(fileLines[j - 1]))) { repeatedStart.add(firstIdx.get(key(fileLines[i]))); }
  for (const ch of chunks) {
    prog(++work, groups.length + chunks.length);
    const a = Math.max(0, ch[0][0] - 0.6), b = Math.min(dur, ch[ch.length - 1][1] + 0.6);
    const before = placed.filter(e => e.t < a), prevE = before[before.length - 1];
    const afterE = placed.find(e => e.t > b);
    const prevIdx = prevE ? firstIdx.get(key(prevE.text)) : -1;
    // sözlerin başlamasından önce (ilk satırdan önce sözde satır yoksa) ve bitişinden sonra aranmaz
    if (!prevE && afterE && firstIdx.get(key(afterE.text)) === 0) { log(`3: ${ch[0][0].toFixed(1)}-${ch[ch.length - 1][1].toFixed(1)} sn: sözler başlamadan önce, atlandı`); continue; }
    const starts = new Set([...repeatedStart]);
    if (prevE) { starts.add(prevIdx + 1); for (let k = 1; k <= 4; k++) starts.add(prevIdx + 1 - k); }
    if (afterE) { const ni = firstIdx.get(key(afterE.text)); for (let k = 1; k <= 4; k++) starts.add(ni - k); }
    const win = await encodeWindow(asr, cut(a, b));
    let best = null, tried = 0;
    const nMax = Math.min(4, ch.length);
    for (let n = nMax; n >= Math.max(1, nMax - 1) && !(best && best.avg > -1.5); n--) {
      for (const s0 of starts) {
        if (s0 < 0 || s0 + n > fileLines.length) continue;
        const bl = fileLines.slice(s0, s0 + n);
        const sc = await scoreLines(asr, win, bl); tried++;
        const avg = sc.reduce((x, y) => x + y, 0) / sc.length;
        if (avg >= ACCEPT_BLOCK && Math.min(...sc) >= ACCEPT_LINE && (!best || avg > best.avg)) best = { bl, avg, sc };
      }
    }
    if (!best) { log(`3: ${ch[0][0].toFixed(1)}-${ch[ch.length - 1][1].toFixed(1)} sn: sözlerden hiçbir satır uymadı (söz yok, ${tried} deneme)`); continue; }
    const r = await alignWindow(asr, null, best.bl, 'tr', null, win);
    r.forEach((x, i) => { const t = snap(a + x.t, a + (x.words[1] ? x.words[1][1] : x.t + 0.6)); placed.push({ t, text: best.bl[i], fa: a + x.t, logp: x.logp, how: 'ek' }); });
    log(`3: ${ch[0][0].toFixed(1)}-${ch[ch.length - 1][1].toFixed(1)} sn: "${best.bl.join(' / ')}" eklendi (${best.avg.toFixed(2)})`);
    placed.sort((x, y) => x.t - y.t);
  }
  // sıra ve en az aralık
  placed.sort((x, y) => x.t - y.t);
  const out = []; let last = -1;
  for (const e of placed) { const t = Math.max(e.t, last + 0.4); last = t; out.push([Math.round(t * 1000), e.text, e.how, +e.logp.toFixed(2)]); }
  return out;
}
