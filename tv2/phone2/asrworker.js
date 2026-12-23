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
    } else if (m.type === 'salign') {
      // sözler sırasıyla Whisper'a verilir; şarkıda parça parça ilerlenip her satırın saniyesi bulunur
      const t0 = performance.now(), logs = [];
      // m.resume: başka bir telefonun (ya da sayfanın önceki açılışının) bitirdiği son parça; oradan sürer.
      // Her parçanın başında durum TV'ye yazılsın diye sayfaya verilir.
      const lines = await sequentialAlign(asr, m.voc, m.lines, m.db, m.onsets,
        s => logs.push(s), f => postMessage({ type: 'progress', frac: f }), m.lang || 'tr', m.resume || null, ck => postMessage({ type: 'ckpt', ck }));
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

// ======================================================================= sıralı zorla hizalama (sözler Whisper'a verilir)
// Sıralı zorla hizalama (OKBA Karaoke): söz dosyasındaki satırlar şarkıdaki sırayla Whisper'a verilir.
// Şarkıda baştan sona ilerlenir; her adımda "buradan başlayan parçada sıradaki satırlardan kaçı söyleniyor?"
// sorusu Whisper'ın verdiği olasılıklarla cevaplanır (satırlar + "burada söz bitti" işaretinin olasılığı),
// sonra o satırların saniyesi Whisper'ın dikkat haritasından (DTW) bulunur.
// Whisper'ın kendi yazdığı hiçbir şey kullanılmaz; ekrana yalnızca sözdeki satırlar çıkar.

const SOT = 50258, TRANSCRIBE = 50359, NOTS = 50363, EOT = 50257;
const LANG = { en: 50259, de: 50261, es: 50262, ru: 50263, fr: 50265, tr: 50268, ar: 50272, fa: 50300, ku: 50268 };

function medianFilter(a, w) {
  const h = w >> 1, out = new Float32Array(a.length), buf = new Float32Array(w);
  for (let i = 0; i < a.length; i++) {
    for (let k = -h; k <= h; k++) buf[k + h] = a[Math.min(a.length - 1, Math.max(0, i + k))];
    buf.sort(); out[i] = buf[h];
  }
  return out;
}

function dtw(cost, N, M) {
  const W = M + 1, D = new Float64Array((N + 1) * W).fill(Infinity), T = new Int8Array((N + 1) * W);
  D[0] = 0;
  for (let i = 1; i <= N; i++) for (let j = 1; j <= M; j++) {
    const c0 = D[(i - 1) * W + j - 1], c1 = D[(i - 1) * W + j], c2 = D[i * W + j - 1];
    let c = c0, t = 0;
    if (c1 < c) { c = c1; t = 1; }
    if (c2 < c) { c = c2; t = 2; }
    D[i * W + j] = cost[(i - 1) * M + j - 1] + c; T[i * W + j] = t;
  }
  const ti = [], tj = []; let i = N, j = M;
  while (i > 0 || j > 0) {
    ti.push(i - 1); tj.push(j - 1);
    if (i === 0) { j--; continue; } if (j === 0) { i--; continue; }
    const t = T[i * W + j];
    if (t === 0) { i--; j--; } else if (t === 1) i--; else j--;
  }
  return [ti.reverse(), tj.reverse()];
}

/** Bir parçanın sesi bir kez kodlanır (encoder); aynı parçada birçok deneme bunu kullanır. */
async function encodeWindow(asr, audio) {
  const { input_features } = await asr.processor(audio);
  const o = await asr.model.sessions.model.run({ input_features: input_features.ort_tensor });
  return { enc: new asr.__tf.Tensor(o.last_hidden_state), F: Math.min(1500, Math.ceil(audio.length / 320)) };
}

const tokCache = new Map();
function toks(asr, text) {
  if (!tokCache.has(text)) tokCache.set(text, asr.tokenizer.encode(' ' + text.trim(), { add_special_tokens: false }));
  return tokCache.get(text);
}

async function decode(asr, win, ids) {
  const { Tensor } = asr.__tf;
  const decoder_input_ids = new Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
  return await asr.model.forward({ encoder_outputs: win.enc, decoder_input_ids });
}

function logSoftmaxAt(L, V, t) {
  let mx = -Infinity; for (let v = 0; v < V; v++) if (L[t * V + v] > mx) mx = L[t * V + v];
  let se = 0; for (let v = 0; v < V; v++) se += Math.exp(L[t * V + v] - mx);
  return { mx, lse: mx + Math.log(se) };
}

/**
 * Bu parçada texts[0..k) söylenip sonra sözün bitme olasılığı, her k için tek geçişte:
 * dönüş { score[k] = log P(satır 1..k, sonra bitiş), avg[k] = k. satırın ortalama token olasılığı }
 */
async function prefixScores(asr, win, texts, lang = 'tr', ctx = null) {
  const prefix = [SOT, LANG[lang] ?? LANG.tr, TRANSCRIBE, NOTS, ...(ctx ? toks(asr, ctx) : [])];
  const lt = texts.map(t => toks(asr, t));
  const ids = [...prefix, ...lt.flat()];
  const out = await decode(asr, win, ids);
  const lg = out.logits, V = lg.dims[2], L = lg.data;
  const score = [], avg = [null];
  let cum = 0, pos = prefix.length - 1;
  const eotAt = p => { const { lse } = logSoftmaxAt(L, V, p); return L[p * V + EOT] - lse; };
  score.push(eotAt(pos));
  for (let i = 0; i < lt.length; i++) {
    let s = 0;
    for (let k = 0; k < lt[i].length; k++) { const { lse } = logSoftmaxAt(L, V, pos); s += L[pos * V + lt[i][k]] - lse; pos++; }
    cum += s; avg.push(s / Math.max(1, lt[i].length));
    score.push(cum + eotAt(pos));
  }
  return { score, avg };
}

/** texts parçada söyleniyor: her satırın başlangıcı ve sözün bittiği an (sn, parça başından). */
async function alignTexts(asr, win, texts0, heads, lang = 'tr', ctx = null) {
  const prefix = [SOT, LANG[lang] ?? LANG.tr, TRANSCRIBE, NOTS];
  const texts = ctx ? [ctx, ...texts0] : texts0;
  const lt = texts.map(t => toks(asr, t));
  const ids = [...prefix, ...lt.flat(), EOT];
  const out = await decode(asr, win, ids);
  const T = ids.length, F = win.F, H = heads.length, Wm = new Float32Array(T * F);
  for (const [l, h] of heads) {
    const a = out[`cross_attentions.${l}`], S = a.dims[3], data = a.data;
    const m = new Float32Array(T * F);
    for (let t = 0; t < T; t++) for (let f = 0; f < F; f++) m[t * F + f] = data[(h * T + t) * S + f];
    for (let f = 0; f < F; f++) {
      let s = 0, s2 = 0; for (let t = 0; t < T; t++) { const v = m[t * F + f]; s += v; s2 += v * v; }
      const mean = s / T, sd = Math.sqrt(Math.max(1e-12, s2 / T - mean * mean));
      for (let t = 0; t < T; t++) m[t * F + f] = (m[t * F + f] - mean) / sd;
    }
    for (let t = 0; t < T; t++) { const row = medianFilter(m.subarray(t * F, t * F + F), 7); for (let f = 0; f < F; f++) Wm[t * F + f] += row[f] / H; }
  }
  // önek çıkar, EOT kalsın (sözün bittiği yer)
  const n = T - prefix.length, cost = new Float32Array(n * F);
  for (let t = 0; t < n; t++) for (let f = 0; f < F; f++) cost[t * F + f] = -Wm[(t + prefix.length) * F + f];
  const [ti, tj] = dtw(cost, n, F);
  const start = new Float32Array(n).fill(-1);
  for (let k = 0; k < ti.length; k++) if (start[ti[k]] < 0) start[ti[k]] = tj[k] * 0.02;
  const res = []; let p = 0;
  for (let i = 0; i < texts.length; i++) {
    const tk = lt[i];
    // ilk kelimenin bitişi: ikinci kelimenin başı (yoksa satırın sonu)
    let w2 = -1; for (let k = 1; k < tk.length; k++) { if (asr.tokenizer.decode([tk[k]]).startsWith(' ')) { w2 = p + k; break; } }
    // ilk token uzun bir sessizliği/müziği yutmuşsa (DTW başa yapışır) başlangıç ikinci tokene göre alınır
    let t0 = start[p]; const t1 = start[p + 1];
    if (t1 - t0 > 1.0) t0 = t1 - 0.5;
    const lineEnd = start[p + tk.length];
    res.push({ t: t0, w0end: w2 >= 0 ? start[w2] : t0 + Math.max(0.3, (lineEnd - t0) / 2) });
    p += tk.length;
  }
  return { lines: ctx ? res.slice(1) : res, ctxLine: ctx ? res[0] : null, end: start[n - 1] };
}

/** Vokal enerjisinden söylenen kısımlar (sn): [[bas, bit]] */
function sungPhrases(db) {
  const s = [...db].sort((x, y) => x - y), lo = s[Math.floor(s.length * 0.1)], hi = s[Math.floor(s.length * 0.97)], thr = lo + 0.5 * (hi - lo);
  const ph = []; let st = -1, quiet = 0;
  for (let k = 0; k <= db.length; k++) {
    const on = k < db.length && db[k] > thr;
    if (on) { if (st < 0) st = k; quiet = 0; } else if (st >= 0 && ++quiet >= 5) { ph.push([st * 0.05, (k - 4) * 0.05]); st = -1; quiet = 0; }
  }
  return ph.filter(p => p[1] - p[0] >= 0.3);
}

/**
 * voc: 16 kHz vokal, lines: söz satırları [[dosyaMs, metin]] (sırayla), db: 50 ms vokal enerjisi, onsets: cümle başları.
 * Dönüş: [[ms, metin, sözdeki sırası, olasılık, nasıl]]  nasıl: 'h' duyuldu, 'a' arada (duyulmadı, sırası belli)
 */
// resume: bir başka telefonun yarıda kalan işi (onCheckpoint ile verdiği son durum) — oradan sürer.
async function sequentialAlign(asr, voc, lines, db, onsets, log = () => { }, prog = () => { }, lang = 'tr', resume = null, onCheckpoint = null) {
  const heads = asr.model.generation_config?.alignment_heads || asr.model.config.alignment_heads;
  const dur = voc.length / 16000;
  const cut = (a, b) => voc.slice(Math.max(0, Math.round(a * 16000)), Math.min(voc.length, Math.round(b * 16000)));
  const dbAt = t => db[Math.max(0, Math.min(db.length - 1, Math.round(t / 0.05)))];
  const silent = (() => { const s = [...db].sort((x, y) => x - y), lo = s[Math.floor(s.length * 0.1)], hi = s[Math.floor(s.length * 0.97)]; return lo + 0.25 * (hi - lo); })();
  // satır başı: Whisper'ın verdiği yere en yakın cümle başı (sessizlikten sonra) ya da nefes çukuru (≥15 dB yükselen);
  // bir önceki satırın başından en az 1 sn sonra olmalı
  // satır başı: Whisper'ın verdiği yerin (fa) en çok 0.8 sn öncesinden 0.3 sn sonrasına kadarki en geç cümle başı
  // (sessizlikten sonra), yoksa ilk kelime içindeki ilk cümle başı; yoksa en yakın nefes çukuru (şarkı içinde,
  // ardından ≥15 dB yükselen); o da yoksa biraz daha öndeki cümle başı. Önceki satırın başından en az 1 sn sonra.
  const snap = (fa, w0end, minT = 0) => {
    const c = onsets.filter(o => o >= Math.max(minT, fa - 0.8) && o < w0end - 0.05);
    const c1 = c.filter(o => o <= fa + 0.3);
    if (c1.length) return c1[c1.length - 1];
    if (c.length) return c[0];
    // nefes çukuru: önce Whisper'ın yerine yakın (0.8 sn önce - 0.4 sn sonra); yoksa daha önde (1.5 sn'ye kadar)
    // ama yalnızca gerçek bir nefes arası ise (en az 0.15 sn süren çukur)
    const valley = (a, b, wide) => {
      let best = null;
      for (let t = Math.max(0, minT, a); t < b; t += 0.05) {
        const v = dbAt(t);
        if (!(v <= dbAt(t - 0.05) && v <= dbAt(t + 0.05)) || v < silent) continue;
        let up = -Infinity; for (let u = t + 0.05; u <= t + 0.3; u += 0.05) up = Math.max(up, dbAt(u));
        if (up - v < 15) continue;
        if (wide && !(dbAt(t - 0.05) < up - 12 && dbAt(t - 0.1) < up - 12)) continue;
        if (best == null || Math.abs(t + 0.05 - fa) < Math.abs(best - fa)) best = t + 0.05;
      }
      return best;
    };
    let best = valley(fa - 0.8, Math.min(w0end - 0.05, fa + 0.4), false);
    if (best == null) best = valley(fa - 1.5, fa - 0.8, true);
    if (best != null) return +best.toFixed(2);
    const e = onsets.filter(o => o >= Math.max(minT, fa - 1.5) && o < fa - 0.8);
    return e.length ? e[e.length - 1] : fa;
  };
  const idx = lines.map((l, i) => i).filter(i => lines[i][1] && lines[i][1].trim());   // boş satırlar atlanır
  const L = idx.map(i => lines[i][1]);
  const FT = idx.map(i => lines[i][0] / 1000);
  const n = L.length;
  const nk = t => t.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  // tekrar için aday başlangıçlar: bölüm başları (dosyada önünde 6 sn+ boşluk) ve tekrar eden blokların başı
  const blockStart = new Set([0]);
  for (let i = 1; i < n; i++) {
    if (FT[i] - FT[i - 1] > 6) blockStart.add(i);
    const same = L.findIndex(x => nk(x) === nk(L[i]));
    if (same < i && L.findIndex(x => nk(x) === nk(L[i - 1])) === i - 1) blockStart.add(same);
  }
  const ph = sungPhrases(db);
  const voiced = (a, b) => { let on = 0; for (const [s, e] of ph) { const x = Math.max(a, s), y = Math.min(b, e); if (y > x) on += y - x; } return on / Math.max(0.05, b - a); };
  const GOOD = -2.5;
  // Satır sınıfı: G (iyi) / W (zayıf) / B (uymuyor). "kazanç" = sesle ve sessizlikle verilen olasılık farkı;
  // Whisper'ın sesi duymadan yalnızca önceki satırı kopyalayarak verdiği yüksek olasılıkları ayıklar.
  // C (kopya): olasılığı yüksek ama sessizlikle de aynı; Whisper sesi değil önceki satırı tekrarlıyor.
  // Böyle satır iki iyi satırın arasında da kabul edilmez.
  const cls = (a, g) => (a >= GOOD && g >= 1.2) || (a >= -6 && g >= 3.5) ? 'G' : (a >= -3 && g < 1.2) ? 'C' : (a >= -5.5 || g >= 2) ? 'W' : 'B';
  // kabul: iyi satırlar ve iki iyi satırın arasında kalan en çok 2 zayıf satır
  // (uzatılarak söylenen "Turnalar hey" gibi satırları Whisper iyi duyamaz ama sırası bellidir)
  // Sözün son satırları için (arkasında başka satır yok) sonda kalan zayıf ama sesle belirgin uyan satır da kabul edilir.
  const accept = (cl, eof, avg, gain) => {
    let k = 0, v = 0, w = 0, run = 0;
    for (let i = 0; i < cl.length; i++) {
      if (cl[i] === 'G') { k = i + 1; v += 1 + w; w = 0; run = 0; continue; }
      if (cl[i] === 'C' || (i === 0 && cl[i] === 'B')) break;
      if (++run > 2) break;
      w += cl[i] === 'W' ? 0.5 : 0.25;
    }
    if (eof && k < cl.length && cl.length - k <= 2 && cl.slice(k).every((c, j) => avg[k + j] >= -3.5 && gain[k + j] >= 2)) { v += 0.5 * (cl.length - k); k = cl.length; }
    return { k, v };
  };
  const valueOf = (cl, k) => { let v = 0, w = 0; for (let i = 0; i < k; i++) { if (cl[i] === 'G') { v += 1 + w; w = 0; } else w += cl[i] === 'W' ? 0.5 : 0.25; } return v; };
  const quietest = (a, b) => { let best = b, v = 1e9; for (let t = a; t < b; t += 0.05) { const x = dbAt(t); if (x < v) { v = x; best = t; } } return best; };
  const nullWin = await encodeWindow(asr, new Float32Array(16000 * 20));
  const K = 8;
  const out = [];
  let p = 0, tc = ph.length ? Math.max(0, ph[0][0] - 0.5) : 0, guard = 0;
  let ctx = null;            // son kabul edilen satır: { text, t }
  if (resume) {
    for (const o of resume.out) out.push(o.slice());
    p = resume.p; tc = resume.tc; ctx = resume.ctx ? { ...resume.ctx } : null; guard = resume.guard || 0;
    log(`(${tc.toFixed(1)} sn'den, ${p}. satırdan devam: ${out.length} satır hazırdı)`);
  }
  while (tc < dur - 1 && guard < 400) {
    // her pencerenin başında durum: iş başka telefona geçerse buradan sürer
    if (onCheckpoint) onCheckpoint({ out: out.map(o => o.slice()), p, tc, ctx: ctx ? { ...ctx } : null, guard, n, frac: Math.min(1, tc / dur) });
    guard++;
    const nextPh = ph.find(x => x[1] > tc + 0.2);
    if (!nextPh) break;
    if (!ctx && nextPh[0] > tc + 1) tc = Math.max(tc, nextPh[0] - 0.5);
    // pencere sonu: tc+20'ye en yakın söz arası (en az 10 sn); yoksa 16-28 sn arasındaki en sessiz an
    let end = Math.min(dur, tc + 28), bestGap = null;
    for (let i = 0; i + 1 < ph.length; i++) {
      const g0 = ph[i][1], g1 = ph[i + 1][0], mid = (g0 + g1) / 2;
      if (g0 < tc + 10 || mid > tc + 28) continue;
      if (bestGap == null || Math.abs(mid - (tc + 20)) < Math.abs(bestGap - (tc + 20))) bestGap = mid;
    }
    if (bestGap != null) end = bestGap; else if (end < dur) end = quietest(tc + 16, end);
    if (dur - end < 4) end = dur;
    if (voiced(tc, end) < 0.08) { log(`${tc.toFixed(1)}-${end.toFixed(1)} sn: vokal yok`); prog(Math.min(1, end / dur)); tc = end; ctx = null; continue; }
    const win = await encodeWindow(asr, cut(tc, end));
    const cx = ctx ? ctx.text : null;
    const cands = [], tried = [], seenSeq = new Set();
    const scoreStarts = async (starts, jump, tag) => {
      for (const [s, pen] of starts) {
        // aynı metinle başlayan adaylar (nakarat sözde birkaç kez yazılmış) bir kez denenir
        const key = L.slice(s, s + 4).map(nk).join('|');
        if (seenSeq.has(key)) continue;
        seenSeq.add(key);
        if (globalThis.__sfaStats) globalThis.__sfaStats[tag] = (globalThis.__sfaStats[tag] || 0) + 1;
        const texts = L.slice(s, s + K);
        if (!texts.length) continue;
        const r = await prefixScores(asr, win, texts, lang, cx);
        const avg = r.avg.slice(1);
        if (Math.max(...avg.slice(0, 3)) < -4) { tried.push(`${s}:-`); continue; }
        // sessizlikle karşılaştırma yalnızca gerektiğinde: bir satır kendisinden önce (bağlamda ya da aynı dizide)
        // geçiyorsa (Whisper kopyalayabilir) ya da olasılığı kararsız bölgedeyse (-6 ile -2.5 arası)
        const seen = new Set(cx ? [nk(cx)] : []);
        const needNull = texts.some((t, i) => { const r = seen.has(nk(t)); seen.add(nk(t)); return r || (avg[i] < GOOD && avg[i] >= -6); });
        let gain;
        if (needNull && globalThis.__sfaStats) globalThis.__sfaStats.null = (globalThis.__sfaStats.null || 0) + 1;
        if (needNull) { const z = await prefixScores(asr, nullWin, texts, lang, cx); gain = avg.map((a, i) => a - z.avg[i + 1]); }
        else gain = avg.map(a => a >= GOOD ? 9 : 0);
        const cl = avg.map((a, i) => cls(a, gain[i]));
        const eof = s + texts.length === n;
        const a = accept(cl, eof, avg, gain);
        const tailOk = i => eof && avg[i] >= -3.5 && gain[i] >= 2;
        tried.push(`${s}:${a.k}(${avg.slice(0, 3).map((x, i) => x.toFixed(1) + '/' + gain[i].toFixed(1)).join(",")})`);
        // sıradan sapan başlangıç (atlama/tekrar) için ilk satırın sesle uyması gerekir
        const firstOk = !jump || cl[0] === 'G' || (avg[0] >= -3.5 && gain[0] >= 2 && (cl[1] === 'G' || (texts.length === 1 && tailOk(0))));
        if (a.k > 0 && firstOk) cands.push({ s, pen, k: a.k, val: a.v + pen, avg, gain, cl, ok: i => cl[i] === 'G' || tailOk(i) });
      }
    };
    const validate = async () => {
      cands.sort((x, y) => y.val - x.val || Math.abs(x.s - p) - Math.abs(y.s - p));
      let best = null;
      for (const c of cands.slice(0, 10)) {
        if (best && c.val <= best.val) break;        // ham değer üst sınırdır; daha iyisi çıkamaz
        if (c.validated) { if (!best || c.vval > best.val) best = c.vbest; continue; }
        c.validated = true;
        const texts = L.slice(c.s, c.s + c.k);
        if (globalThis.__sfaStats) globalThis.__sfaStats.val = (globalThis.__sfaStats.val || 0) + 1;
        const al = await alignTexts(asr, win, texts, heads, lang, cx);
        const T = al.lines.map(x => tc + x.t);
        let k = 0;
        for (let i = 0; i < texts.length; i++) {
          const e = i + 1 < texts.length ? T[i + 1] : tc + al.end;
          const okLen = e - T[i] >= 0.6, okIn = T[i] < end - 0.6, okV = voiced(T[i], Math.max(e, T[i] + 0.6)) >= 0.25;
          if (!(okLen && okIn && okV)) break;
          k = i + 1;
        }
        while (k > 0 && !c.ok(k - 1)) k--;     // sonda zayıf satır bırakılmaz
        if (false) log(`   aday ${c.s} k=${c.k} -> ${k} T=${T.map(x => x.toFixed(1)).join(",")} end=${(tc + al.end).toFixed(1)}`);
        if (!k) { c.vval = -Infinity; continue; }
        const cand = { ...c, k, val: valueOf(c.cl, k) + c.pen, al, texts: texts.slice(0, k) };
        c.vval = cand.val; c.vbest = cand;
        if (!best || cand.val > best.val) best = cand;
      }
      return best;
    };
    // 1) sıradan devam (veya 1-2 satır atlayarak)
    const st = new Map();
    for (let s = p; s <= Math.min(n - 1, p + 2); s++) st.set(s, -1.5 * (s - p));
    await scoreStarts([...st].filter(([s]) => s === p), false, 's1');
    // sıradaki satır iyi uyuyorsa (en az iki satır) atlamalı başlangıçlar denenmez
    if (!cands.some(c => c.s === p && c.k >= 2 && c.cl[0] === 'G')) await scoreStarts([...st].filter(([s]) => s !== p), true, 's1j');
    let best = await validate();
    // 2) sıradan devam iki satırdan azsa ve pencerede açıklanmamış vokal kaldıysa: tekrarlar (nakarat vb.)
    const lastStart = best ? tc + best.al.lines[best.k - 1].t : tc;
    if ((!best || best.k < 2 || best.val < 2) && voiced(lastStart + 3, end) * (end - lastStart - 3) > 2) {
      const rp = new Map();
      for (let s = Math.max(0, p - 8); s < p; s++) rp.set(s, -1);
      for (const s of blockStart) if (s < p && !rp.has(s)) rp.set(s, -1);
      await scoreStarts([...rp], true, 's2');
      best = await validate();
    }
    // 3) hiçbiri uymadı ama pencerede ses var: daha ileriden başlayan satırlar (takılıp kalmamak için)
    if (!best && voiced(tc, end) > 0.25 && p + 3 < n) {
      const far = new Map();
      for (const s of blockStart) if (s > p + 2) far.set(s, -0.6 * Math.min(s - p, 10));
      await scoreStarts([...far], true, 's3');
      best = await validate();
    }
    prog(Math.min(1, tc / dur));
    if (!best) {
      log(`${tc.toFixed(1)}-${end.toFixed(1)} sn${cx ? " [" + cx + "]" : ""}: söz yok [${tried.join(' ')}]`);
      // pencerenin sonuna doğru başlayan bir söylenen kısım varsa bir sonraki pencere oradan başlar (satır bölünmesin)
      const lp = ph.filter(x => x[0] > tc + 5 && x[0] < end && x[1] > end - 1.5).pop();
      tc = lp ? lp[0] - 0.3 : end; ctx = null; continue;
    }
    // satırlar pencerenin başındaki başka bir sese yapışmış olabilir: sonrasında uzun, sesli bir kısım kaldıysa
    // aynı satırları o kısımda da dene; orada belirgin şekilde daha iyi uyuyorlarsa oraya yerleştir.
    let base = tc, al = best.al;
    const eot = tc + al.end;
    const later = ph.find(x => x[0] > eot + 0.5 && x[1] - x[0] >= 1.0 && x[0] < end - 1.5);
    if (later && !cx) {
      const w2 = await encodeWindow(asr, cut(later[0] - 0.4, end));
      const r2 = await prefixScores(asr, w2, best.texts, lang, null);
      const w1 = await encodeWindow(asr, cut(tc, Math.min(end, eot + 0.5)));
      const r1 = await prefixScores(asr, w1, best.texts, lang, null);
      const m = a => a.slice(1).reduce((x, y) => x + y, 0) / (a.length - 1);
      log(`   yer denetimi: önce ${m(r1.avg).toFixed(1)}, sonra ${m(r2.avg).toFixed(1)}`);
      if (m(r2.avg) > m(r1.avg) + 1.0) {
        base = later[0] - 0.4; al = await alignTexts(asr, w2, best.texts, heads, lang, null);
      }
    }
    const how = best.s === p ? '' : best.s < p ? ' (tekrar)' : ` (${best.s - p} satır atlandı)`;
    log(`${tc.toFixed(1)}-${end.toFixed(1)} sn${cx ? ' [' + cx + ']' : ''}: ${best.k} satır${how} [${best.avg.slice(0, best.k).map((x, i) => x.toFixed(1) + '/' + best.gain[i].toFixed(1)).join(' ')}]: ${best.texts.join(' / ')}`);
    let lastT = tc, minT = ctx ? ctx.t + 1.0 : 0;
    for (let i = 0; i < best.k; i++) {
      const x = al.lines[i];
      const t = snap(base + x.t, base + x.w0end, minT);
      minT = t + 1.0;
      const weak1 = best.k === 1 && (best.avg[0] < -1.0 || best.gain[0] < 3);
      out.push([Math.round(t * 1000), best.texts[i], best.s + i, +(best.avg[i]).toFixed(2), 'h', best.s >= p, weak1]);
      lastT = t;
    }
    if (best.s >= p) p = best.s + best.k; else p = Math.max(p, best.s + best.k);
    ctx = { text: best.texts[best.k - 1], t: lastT };
    const nt = lastT - 0.3;
    tc = nt > tc + 2 ? nt : end;
    if (tc >= end) ctx = null;
  }
  out.sort((a, b) => a[0] - b[0]);
  // duyulmayanlar duyulanların arasına konur. Söz dosyasının zamanları bu kayda uyuyorsa (duyulan satırların çoğu
  // dosyadaki yerine düşüyorsa) ve bu sonuç dosyayla çelişiyorsa (eksik/yanlış sırada satır, nakarat karışmış)
  // satırlar dosyadaki sırayla yerleşir; sonuç dosyayla zaten uyuyorsa olduğu gibi kalır.
  const gl = [];
  const G = fileGuide(out.map(o => o.slice()), L, FT, onsets, voiced, dur, nk, m => gl.push(m));
  let fin = fillUnheard(out, L, FT, onsets, voiced, dur, nk, log);
  if (G) {
    const same = G.length === fin.length && G.every((g, i) => nk(g[1]) === nk(fin[i][1]) && Math.abs(g[0] - fin[i][0]) <= 1000);
    if (same) log('   söz dosyası bu kayda uyuyor; sonuç dosyayla zaten uyumlu');
    else { gl.forEach(m => log(m + ' (sıralı sonuç dosyayla çelişiyordu)')); fin = G; }
  } else gl.forEach(m => log(m));
  return fin.map(o => [o[0], o[1], idx[o[2]], o[3], o[4]]);
}

/**
 * Söz dosyası bu kaydın zamanlamasıyla mı yazılmış? Vokalde duyulan satırların çoğu (en az 4'ü ve %60'ı) dosyadaki
 * aynı metinli bir satırın zamanına sabit bir kaymayla (±1.5 sn) düşüyorsa evet. O zaman:
 *  - duyulan her satır, dosyada aynı metinli satırlardan zamanı uyanına sayılır (nakarat tekrarları karışmaz),
 *  - dosyayla çelişen duyum atılır (ör. uzatılarak söylenen satırın ortasına yapışmış bir satır),
 *  - duyulamayan satırlar dosyadaki zamanına (komşu duyulanların kaymasıyla) ve en yakın vokal başına konur,
 *  - dosyada olmayan yerde (dosyanın bittiği yerden sonra ya da dosyada boş geçen uzun arada) iyi duyulan tekrar kalır.
 * Ekrana yine yalnızca söz dosyasındaki satırlar çıkar. Uymuyorsa null.
 * out: [ms, metin, L sırası, olasılık, 'h'|'a', sırada mı, zayıf tek satır mı]
 */
function fileGuide(out, L, FT, onsets, voiced, dur, nk, log = () => { }) {
  const n = L.length;
  let inc = 0; for (let i = 1; i < n; i++) if (FT[i] > FT[i - 1] + 0.3) inc++;
  if (n < 4 || inc < 0.9 * (n - 1)) return null;                       // zamansız (ya da zamanı bozuk) dosya
  const allHeard = out.filter(o => o[4] === 'h');
  // kaymayı ve uyumu yalnızca vokalde belirgin duyulan satırlar belirler
  const heard = allHeard.filter(o => o[3] == null || o[3] >= -5);
  if (heard.length < 4) return null;
  const sameIdx = L.map(x => { const k = nk(x); return L.map((y, j) => j).filter(j => nk(L[j]) === k); });
  const near = (o, off, tol) => {
    let best = -1, d = tol + 1e-9;
    for (const j of sameIdx[o[2]]) { const e = Math.abs(o[0] / 1000 - FT[j] - off); if (e <= d) { d = e; best = j; } }
    return best;
  };
  let off = 0, cnt = 0;
  for (const o of heard) for (const j of sameIdx[o[2]]) {
    const c = o[0] / 1000 - FT[j];
    const m = heard.filter(h => near(h, c, 1.5) >= 0).length;
    if (m > cnt || (m === cnt && Math.abs(c) < Math.abs(off))) { cnt = m; off = c; }
  }
  // dosya bu kaydın zamanlaması değilse (başka bir kayıt, başka sıra) eski yol
  const bad = heard.filter(h => h[3] != null && h[3] >= -2.5 && near(h, off, 1.5) < 0).length;
  if (cnt < Math.max(4, Math.ceil(0.8 * heard.length)) || bad > Math.max(2, Math.floor(0.15 * heard.length))) {
    log(`   söz dosyasının zamanları bu kayda uymuyor (${cnt}/${heard.length} duyulan satır uydu)`); return null;
  }
  { const os = heard.map(h => { const j = near(h, off, 1.5); return j >= 0 ? h[0] / 1000 - FT[j] : null; }).filter(x => x != null).sort((a, b) => a - b); off = os[os.length >> 1]; }
  // duyulanlar dosyadaki satırlarına (zayıf duyulan daha sıkı): her satıra en çok bir duyum (en uyanı); sıra bozulmaz
  const at = new Map();
  for (const h of allHeard) {
    const tol = h[3] != null && h[3] < -5 ? 0.7 : 1.5;
    const j = near(h, off, tol);
    if (j < 0) continue;
    const e = Math.abs(h[0] / 1000 - FT[j] - off);
    if (!at.has(j) || e < at.get(j).e) at.set(j, { h, e });
  }
  const anchors = [...at].map(([j, v]) => ({ j, t: v.h[0] / 1000, h: v.h, e: v.e })).sort((a, b) => a.j - b.j);
  for (let ch = true; ch;) {
    ch = false;
    for (let k = 1; k < anchors.length; k++) if (anchors[k].t <= anchors[k - 1].t + 0.5) {
      anchors.splice(anchors[k].e > anchors[k - 1].e ? k : k - 1, 1); ch = true; break;
    }
  }
  // her satırın kayması: komşu iki çapanın kaymaları arasında (yavaşça kayan kayıtlar için); uçlarda son 3 çapanın ortancası
  const ofs = c => c.t - FT[c.j];
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  const offAt = i => {
    if (!anchors.length) return off;
    let a = -1; for (let k = 0; k < anchors.length; k++) if (anchors[k].j <= i) a = k;
    if (a < 0) return med(anchors.slice(0, 3).map(ofs));
    if (a === anchors.length - 1) return anchors[a].j === i ? ofs(anchors[a]) : med(anchors.slice(-3).map(ofs));
    const A = anchors[a], B = anchors[a + 1];
    return ofs(A) + (ofs(B) - ofs(A)) * (FT[i] - FT[A.j]) / Math.max(1e-6, FT[B.j] - FT[A.j]);
  };
  const H = [];
  let last = -1, ai = 0;
  for (let i = 0; i < n; i++) {
    while (ai < anchors.length && anchors[ai].j < i) ai++;
    const an = ai < anchors.length && anchors[ai].j === i ? anchors[ai] : null;
    if (an) { H.push([Math.round(an.t * 1000), L[i], i, an.h[3], 'h', true, false]); last = an.t; continue; }
    let t = FT[i] + offAt(i);
    if (t < 0 || t > dur - 0.5) continue;
    const next = ai < anchors.length ? anchors[ai].t : dur;
    const on = onsets.filter(o => Math.abs(o - t) <= 1.2 && o > last + 0.8 && o < next - 0.8);
    if (on.length) t = on.reduce((x, y) => Math.abs(y - t) < Math.abs(x - t) ? y : x);
    t = Math.min(Math.max(t, last + 0.8), next - 0.8);
    if (t <= last) continue;
    H.push([Math.round(t * 1000), L[i], i, null, 'a', true, false]);
    last = t;
  }
  // dosyada olmayan yerdeki iyi duyulan tekrarlar (dosyanın bitişinden sonra ya da dosyada 12 sn'den uzun boş arada)
  const pred = L.map((x, i) => FT[i] + offAt(i));
  const covered = t => pred.some((p, i) => t >= p - 1.0 && t < (i + 1 < n ? Math.min(pred[i + 1], p + 12) : p + 12));
  const used = new Set(anchors.map(a => a.h));
  const extra = allHeard.filter(h => !used.has(h) && h[3] >= -2.5 && !covered(h[0] / 1000) && !H.some(o => Math.abs(o[0] - h[0]) < 1000));
  const dropped = allHeard.filter(h => !used.has(h) && !extra.includes(h));
  log(`   söz dosyası bu kayda uyuyor (kayma ${off >= 0 ? '+' : ''}${off.toFixed(2)} sn, ${cnt}/${heard.length} duyulan satır): satırlar dosyadaki sırayla yerleşti` +
    (dropped.length ? `; dosyayla çelişen ${dropped.length} duyum atıldı: ${dropped.map(h => `${h[1]} ${(h[0] / 1000).toFixed(1)} sn`).join(' / ')}` : '') +
    (extra.length ? `; dosyada olmayan yerde ${extra.length} tekrar kaldı` : ''));
  for (const h of extra) H.push([h[0], h[1], h[2], h[3], 'h', false, false]);
  H.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < H.length; i++) if (H[i][0] < H[i - 1][0] + 400) H[i][0] = H[i - 1][0] + 400;
  return H;
}

/**
 * Duyulmayan satırlar: Whisper'ın duyamadığı ama sözde sırası belli satırlar. Komşu duyulan satırlara göre
 * söz dosyasındaki aralıklarıyla tahmin edilip en yakın vokal başlangıcına oturtulur; yalnızca vokal olan yere konur
 * (müzik kısmına satır konmaz) ve hep komşularının arasında kalır.
 * out: [ms, metin, L sırası, olasılık, 'h', sırada mı, zayıf tek satır mı]
 */
function fillUnheard(out, L, FT, onsets, voiced, dur, nk, log = () => { }) {
  const n = L.length;
  let H = out.slice();
  const seqOf = () => H.filter(o => o[5]);
  // a) Tek başına zayıf kabul edilmiş, öncekine göre beklenenden çok geç düşen satır: arada vokal varken
  //    pencere o kısmı kaçırmış demektir; satır geri alınır ve aşağıda sırasıyla yeniden yerleştirilir.
  {
    const S = seqOf();
    for (let i = 1; i < S.length; i++) {
      const a = S[i - 1], b = S[i];
      if (!b[6]) continue;
      const exp = a[0] / 1000 + (FT[b[2]] - FT[a[2]]);
      if (b[0] / 1000 - exp > 8 && voiced(a[0] / 1000 + 2, b[0] / 1000 - 1) > 0.6) {
        log(`   geri alındı: ${b[1]} (${(b[0] / 1000).toFixed(1)} sn, beklenen ${exp.toFixed(1)})`);
        H = H.filter(o => o !== b);
      }
    }
  }
  const S = seqOf();
  const offAt = k => {   // k. sıradaki çapanın çevresindeki dosya kayması (medyan)
    const near = S.slice(Math.max(0, k - 3), k + 1).concat(S.slice(k + 1, k + 3)).map(o => o[0] / 1000 - FT[o[2]]);
    near.sort((x, y) => x - y); return near[near.length >> 1];
  };
  const taken = t => H.some(o => Math.abs(o[0] / 1000 - t) < 1.0);
  const fills = [];
  for (let k = 0; k < S.length; k++) {
    const a = S[k], b = S[k + 1];
    const from = a[2] + 1, to = b ? b[2] : n;
    if (to <= from) continue;
    const tA = a[0] / 1000, tB = b ? b[0] / 1000 : dur;
    const off = offAt(k);
    let last = tA;
    for (let j = from; j < to; j++) {
      let t = FT[j] + off;
      const on = onsets.filter(o => Math.abs(o - t) <= 1.2 && o > last + 0.8 && o < tB - 0.8);
      if (on.length) t = on.reduce((x, y) => Math.abs(y - t) < Math.abs(x - t) ? y : x);
      if (!(t > last + 0.8 && t < tB - 0.8)) continue;
      if (!on.length && voiced(t, t + 1) < 0.5) continue;
      if (taken(t)) continue;
      fills.push([Math.round(t * 1000), L[j], j, null, 'a', true, false]);
      last = t;
    }
  }
  if (fills.length) log(`   duyulmayan ${fills.length} satır arasına yerleştirildi: ${fills.map(f => f[1]).join(' / ')}`);
  H.push(...fills);
  H.sort((a, b) => a[0] - b[0]);
  // b) Şarkı, sözün son bölümünün (nakaratın) tekrarıyla bitiyor ve son satır duyulamadıysa (ses kısılarak biter):
  //    son duyulan satırdan sonraki ilk vokal başlangıcına sözün son satırı konur.
  const z = H[H.length - 1];
  if (z && n >= 2 && nk(z[1]) === nk(L[n - 2]) && nk(z[1]) !== nk(L[n - 1])) {
    const on = onsets.find(o => o > z[0] / 1000 + 1.0 && o < dur - 0.3);
    if (on != null) { H.push([Math.round(on * 1000), L[n - 1], n - 1, null, 'a', false, false]); log(`   son satır eklendi: ${L[n - 1]} ${on.toFixed(1)} sn`); }
  }
  H.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < H.length; i++) if (H[i][0] < H[i - 1][0] + 400) H[i][0] = H[i - 1][0] + 400;
  return H;
}
