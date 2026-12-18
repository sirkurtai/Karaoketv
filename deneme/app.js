import { separate, maskRunner, RATE } from './sep.js?v=20261218214016';
// KaraokeTV kelime okuma denemesi. Whisper telefonda çalışır; sözler sırayla eşleştirilir.
const $ = id => document.getElementById(id);
const R = 16000;
const logEl = $('log');
function log(...a) { logEl.textContent += a.join(' ') + '\n'; logEl.scrollTop = 1e9; }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = s => { if (s == null || isNaN(s)) return '–'; const m = Math.floor(s / 60), x = s - m * 60; return m + ':' + (x < 10 ? '0' : '') + x.toFixed(1); };

const state = { blob: null, pcm: null, dur: 0, url: null, name: '', lines: null, truth: null, lyrTitle: '', env: {}, result: null };

// ---------------------------------------------------------------- 1. telefon
async function checkEnv() {
  const e = state.env;
  e.secure = window.isSecureContext;
  e.isolated = window.crossOriginIsolated;
  e.cores = navigator.hardwareConcurrency || '?';
  e.gpu = 'yok';
  if (navigator.gpu) {
    try {
      const ad = await navigator.gpu.requestAdapter();
      if (ad) {
        e.gpu = 'var';
        e.f16 = ad.features.has('shader-f16');
        const info = ad.info || {};
        e.gpuName = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || '?';
        e.maxBuf = Math.round(ad.limits.maxBufferSize / 1048576) + ' MB';
      } else e.gpu = 'var ama bağdaştırıcı verilmedi';
    } catch (err) { e.gpu = 'hata: ' + err.message; }
  }
  try { const s = await navigator.storage.estimate(); e.quota = Math.round(s.quota / 1048576) + ' MB'; } catch { }
  e.ua = navigator.userAgent;
  const rows = [
    ['Güvenli sayfa (https)', e.secure ? '<span class="ok">evet</span>' : '<span class="bad">hayır</span>'],
    ['WebGPU', e.gpu === 'var' ? `<span class="ok">var</span> ${esc(e.gpuName)} · f16: ${e.f16 ? 'var' : 'yok'} · en büyük tampon ${e.maxBuf}` : `<span class="warn">${esc(e.gpu)}</span> → WASM kullanılacak`],
    ['Çok çekirdek (WASM)', e.isolated ? 'açık' : 'kapalı (tek çekirdek)'],
    ['Çekirdek', e.cores], ['Depolama izni', e.quota || '?'],
    ['Tarayıcı', `<span class="dim">${esc(e.ua)}</span>`]
  ];
  $('env').innerHTML = rows.map(([k, v]) => `<b>${k}</b><span>${v}</span>`).join('');
}

// ---------------------------------------------------------------- 2. ses
async function decodeTo16k(buf) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const ab = await new Promise((ok, no) => ac.decodeAudioData(buf, ok, no));
  ac.close?.();
  const n = ab.length, ch = ab.numberOfChannels;
  const mono = new Float32Array(n);
  // TV'nin parçaları 4 kanallı: müzik L/R + vokal L/R → yalnızca vokal
  const use = ch === 4 ? [2, 3] : [...Array(ch).keys()];
  for (const c of use) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / use.length; }
  const outLen = Math.ceil(n * R / ab.sampleRate);
  const oc = new OfflineAudioContext(1, outLen, R);
  const b = oc.createBuffer(1, n, ab.sampleRate); b.copyToChannel(mono, 0);
  const src = oc.createBufferSource(); src.buffer = b; src.connect(oc.destination); src.start();
  const r = await oc.startRendering();
  return { pcm: r.getChannelData(0), ch, rate: ab.sampleRate };
}

async function setAudio(blob, name) {
  $('audioInfo').textContent = 'Ses açılıyor…';
  try {
    const t0 = performance.now();
    const { pcm, ch, rate } = await decodeTo16k(await blob.arrayBuffer());
    state.pcm = pcm; state.dur = pcm.length / R; state.name = name; state.blob = blob; state.sepDone = false;
    if (state.url) URL.revokeObjectURL(state.url);
    state.url = URL.createObjectURL(blob);
    $('audioInfo').textContent = `${name}: ${mmss(state.dur)} · ${ch} kanal${ch === 4 ? ' (TV parçası, yalnızca vokal kullanılıyor)' : ''} · ${rate} Hz · ${Math.round(performance.now() - t0)} ms'de açıldı`;
    log('ses:', name, mmss(state.dur), ch + 'ch', rate);
  } catch (err) { $('audioInfo').innerHTML = `<span class="bad">Ses açılamadı: ${esc(err.message || err)}</span>`; }
  ready();
}

function parseLrc(txt) {
  const out = [];
  for (const l of txt.split(/\r?\n/)) {
    const ts = [...l.matchAll(/\[(\d+):(\d+(?:[.,]\d+)?)\]/g)];
    const text = l.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const m of ts) out.push([Math.round((+m[1] * 60 + parseFloat(m[2].replace(',', '.'))) * 1000), text]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

async function loadLrc(id) {
  $('lyrInfo').textContent = 'Sözler alınıyor…';
  try {
    const r = await fetch('https://lrclib.net/api/get/' + encodeURIComponent(id));
    if (!r.ok) throw new Error('LRCLIB ' + r.status);
    const j = await r.json();
    const lines = parseLrc(j.syncedLyrics || '');
    if (!lines.length) throw new Error('bu kayıtta zamanlı söz yok');
    state.lines = lines; state.truth = null;
    state.lyrTitle = `${j.artistName} – ${j.trackName}`;
    $('lyrInfo').textContent = `${state.lyrTitle} · ${lines.length} satır · dosya süresi ${mmss(j.duration)} · ilk satır ${mmss(lines[0][0] / 1000)}`;
    log('sözler:', state.lyrTitle, lines.length, 'satır');
  } catch (err) { $('lyrInfo').innerHTML = `<span class="bad">Sözler alınamadı: ${esc(err.message || err)}</span>`; }
  ready();
}

async function loadSample() {
  $('audioInfo').textContent = 'Örnek iniyor…';
  const [a, j] = await Promise.all([fetch('ornek.mp3').then(r => r.blob()), fetch('ornek.json').then(r => r.json())]);
  state.lines = j.lines; state.truth = j.truth; state.lyrTitle = j.title;
  $('lyrInfo').textContent = `${j.title} · ${j.lines.length} satır · dosyadaki zamanlar bilerek 30 sn geç (doğrusu biliniyor)`;
  await setAudio(a, 'ornek.mp3');
}

function ready() { $('bSep').disabled = !state.blob; if (state.blob && !state.sepDone) $('sepStat').textContent = 'Hazır.'; $('bRun').disabled = !(state.pcm && state.lines); if (state.pcm && state.lines) $('stat').textContent = 'Hazır.'; }


// ---------------------------------------------------------------- 2b. vokal ayırma
let ortMod = null; const sessions = {};
async function getSession(dev) {
  if (!ortMod) {
    ortMod = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.mjs');
    ortMod.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
    // motorun 29 MB'lık dosyası da telefonda kalsın
    try {
      const u = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm';
      const st = await caches.open('ktv-ayirma-1');
      let r = await st.match(u);
      if (!r) { $('sepStat').textContent = 'Ayırma motoru iniyor (29 MB, bir kez)…'; const f = await fetch(u); if (f.ok) { await st.put(u, f.clone()); r = f; log('ayırma motoru telefona kaydedildi'); } }
      else log('ayırma motoru telefondan (indirme yok)');
      if (r) ortMod.env.wasm.wasmBinary = await r.arrayBuffer();
    } catch (e) { log('motor önbelleği', e.message); }
  }
  if (!sessions[dev] && !sessions.buf) {
    // modeli kalıcı depoya koy: bir kez iner, sonra hep telefondan gelir
    try { await navigator.storage?.persist?.(); } catch { }
    let store = null; try { store = await caches.open('ktv-ayirma-1'); } catch { }
    const cached = store && await store.match('spleeter2_w16.onnx');
    if (cached) { sessions.buf = new Uint8Array(await cached.arrayBuffer()); log('ayırma modeli telefondan (indirme yok)'); }
  }
  if (!sessions[dev] && !sessions.buf) {
    let store = null; try { store = await caches.open('ktv-ayirma-1'); } catch { }
    const r = await fetch('spleeter2_w16.onnx');
    const total = +r.headers.get('content-length') || 39302953;
    const rd = r.body.getReader(); const parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length;
      $('sepPb').style.width = (100 * got / total).toFixed(1) + '%'; $('sepStat').textContent = `Model iniyor: ${(got / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB`; }
    const buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
    sessions.buf = buf;
    try { await store?.put('spleeter2_w16.onnx', new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })); log('ayırma modeli telefona kaydedildi'); } catch (e) { log('model kaydedilemedi', e.message); }
  }
  if (!sessions[dev]) sessions[dev] = await ortMod.InferenceSession.create(sessions.buf, { executionProviders: [dev] });
  sessions.buf = null; // bellek: model oturuma yüklendi, ham dosyayı tutma
  return sessions[dev];
}

async function decode44(buf) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const ab = await new Promise((ok, no) => ac.decodeAudioData(buf, ok, no));
  ac.close?.();
  const ch = ab.numberOfChannels, n = ab.length;
  const l = ab.getChannelData(0), r = ch > 1 ? ab.getChannelData(1) : l;
  if (ab.sampleRate === RATE) return [l.slice(), r.slice()];
  const oc = new OfflineAudioContext(2, Math.ceil(n * RATE / ab.sampleRate), RATE);
  const b = oc.createBuffer(2, n, ab.sampleRate); b.copyToChannel(l, 0); b.copyToChannel(r, 1);
  const src = oc.createBufferSource(); src.buffer = b; src.connect(oc.destination); src.start();
  const out = await oc.startRendering();
  return [out.getChannelData(0), out.getChannelData(1)];
}

function wav(L, Rr, rate) {
  const n = L.length, b = new ArrayBuffer(44 + n * 4), v = new DataView(b);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0, o = 44; i < n; i++, o += 4) { v.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 32767, true); v.setInt16(o + 2, Math.max(-1, Math.min(1, Rr[i])) * 32767, true); }
  return new Blob([b], { type: 'audio/wav' });
}

async function to16kMono(L, Rr) {
  const n = L.length, oc = new OfflineAudioContext(1, Math.ceil(n * R / RATE), R);
  const b = oc.createBuffer(1, n, RATE); const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = (L[i] + Rr[i]) / 2; b.copyToChannel(m, 0);
  const src = oc.createBufferSource(); src.buffer = b; src.connect(oc.destination); src.start();
  return (await oc.startRendering()).getChannelData(0);
}

async function sepRun() {
  $('bSep').disabled = true; $('sepRes').hidden = true;
  const dev = $('sepDev').value, st = $('sepStat'), pb = $('sepPb');
  try {
    const tl = performance.now();
    st.textContent = 'Model hazırlanıyor…';
    let sess, used = dev;
    try { sess = await getSession(dev); }
    catch (err) { log('ayırma', dev, 'açılamadı:', err.message); used = 'wasm'; sess = await getSession('wasm'); }
    const loadMs = performance.now() - tl;
    st.textContent = 'Ses açılıyor…';
    const [L, Rr] = await decode44(await state.blob.arrayBuffer());
    const dur = L.length / RATE;
    const t0 = performance.now();
    pb.style.width = '0%';
    const res = await separate(L, Rr, maskRunner(ortMod, sess), p => {
      pb.style.width = (100 * p).toFixed(1) + '%';
      st.textContent = `Ayrılıyor: %${Math.round(100 * p)} · geçen ${((performance.now() - t0) / 1000).toFixed(0)} sn`;
    });
    const ms = performance.now() - t0;
    // bellek: ayırma bitti, modeli ekran kartından boşalt (Whisper'a yer açılsın)
    try { await sess.release(); } catch { }
    delete sessions[used]; delete sessions.webgpu; delete sessions.wasm;
    state.pcm = await to16kMono(res.voc[0], res.voc[1]); state.dur = state.pcm.length / R; state.sepDone = true;
    $('pAcc').src = URL.createObjectURL(wav(res.acc[0], res.acc[1], RATE));
    const vb = wav(res.voc[0], res.voc[1], RATE); $('pVoc').src = URL.createObjectURL(vb);
    if (state.url) URL.revokeObjectURL(state.url); state.url = URL.createObjectURL(vb);
    $('sSpeed').innerHTML = `<span class="${ms / 1000 < dur ? 'ok' : 'bad'}">${mmss(ms / 1000)} / ${mmss(dur)}</span>`;
    $('sLoad').textContent = (loadMs / 1000).toFixed(1) + ' sn';
    $('sDev').textContent = used === 'webgpu' ? 'WebGPU' : 'WASM';
    $('sepRes').hidden = false;
    st.textContent = `Bitti: ${(ms / 1000).toFixed(1)} sn (şarkının ${(dur / (ms / 1000)).toFixed(1)} katı hızlı). Kelime okuma artık vokal üzerinde.`;
    state.sepInfo = { used, ms, loadMs, dur };
    log('ayırma:', used, Math.round(ms), 'ms /', dur.toFixed(1), 's · model', Math.round(loadMs), 'ms');
  } catch (err) { st.innerHTML = `<span class="bad">Hata: ${esc(err.message || err)}</span>`; log('ayırma HATA', err.message, err.stack || ''); }
  $('bSep').disabled = false;
}


// ---------------------------------------------------------------- sayfalar arası aktarım (bellek için)
function idb() { return new Promise((ok, no) => { const r = indexedDB.open('ktv-deneme', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); }
async function idbPut(key, val) { const db = await idb(); await new Promise((ok, no) => { const t = db.transaction('k', 'readwrite'); t.objectStore('k').put(val, key); t.oncomplete = ok; t.onerror = () => no(t.error); }); db.close(); }
async function idbGet(key) { const db = await idb(); const v = await new Promise((ok, no) => { const r = db.transaction('k').objectStore('k').get(key); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); db.close(); return v; }

async function goRead() {
  $('bGo').disabled = true; $('sepStat').textContent = 'Vokal kaydediliyor, sayfa temizleniyor…';
  await idbPut('job', { pcm: state.pcm, lines: state.lines, truth: state.truth, lyrTitle: state.lyrTitle, name: state.name, sepInfo: state.sepInfo, log: logEl.textContent });
  location.hash = 'oku'; location.reload();
}

async function resume() {
  if (location.hash !== '#oku') return;
  const j = await idbGet('job').catch(() => null);
  history.replaceState(null, '', location.pathname);
  if (!j) return;
  Object.assign(state, { pcm: j.pcm, dur: j.pcm.length / R, lines: j.lines, truth: j.truth, lyrTitle: j.lyrTitle, name: j.name + ' (ayrılmış vokal)', sepInfo: j.sepInfo, sepDone: true });
  logEl.textContent = j.log || '';
  const b = wav(j.pcm, j.pcm, R); state.url = URL.createObjectURL(b);
  $('audioInfo').textContent = `${state.name}: ${mmss(state.dur)}`;
  if (state.lines) $('lyrInfo').textContent = `${state.lyrTitle} · ${state.lines.length} satır`;
  $('sepStat').textContent = j.sepInfo ? `Ayrıldı: ${(j.sepInfo.ms / 1000).toFixed(1)} sn (${j.sepInfo.used}). Sayfa temizlendi.` : 'Sayfa temizlendi.';
  ready();
  $('bSep').disabled = true;
  $('stat').innerHTML = '<span class="ok">Ayrılmış vokal hazır.</span> Şimdi <b>Kelimeleri oku</b>\'ya basın.';
  log('--- sayfa temizlendi, okuma için hazır');
}

// ---------------------------------------------------------------- 3. vokal olan yerler ve pencereler
function regions(pcm) {
  const F = 800, nf = Math.floor(pcm.length / F), db = new Float32Array(nf);
  for (let k = 0; k < nf; k++) { let s = 0; for (let i = k * F; i < k * F + F; i++) s += pcm[i] * pcm[i]; db[k] = 10 * Math.log10(s / F + 1e-10); }
  const sorted = [...db].sort((a, b) => a - b);
  const lo = sorted[Math.floor(nf * 0.1)], hi = sorted[Math.floor(nf * 0.97)];
  const thr = lo + 0.35 * (hi - lo);
  const regs = []; let st = -1;
  for (let k = 0; k <= nf; k++) {
    const on = k < nf && db[k] > thr;
    if (on && st < 0) st = k;
    if (!on && st >= 0) { regs.push([st * 0.05, k * 0.05]); st = -1; }
  }
  const merged = [];
  for (const r of regs) { const p = merged[merged.length - 1]; if (p && r[0] - p[1] < 0.8) p[1] = r[1]; else merged.push([...r]); }
  return { regs: merged.filter(r => r[1] - r[0] >= 0.25), db, thr };
}

function windows(regs, db, dur) {
  const MAX = 28, PAD = 0.4, out = [];
  let cur = null;
  const quietest = (a, b) => { let best = b, v = 1e9; for (let t = a; t < b; t += 0.05) { const x = db[Math.round(t / 0.05)] ?? 0; if (x < v) { v = x; best = t; } } return best; };
  for (let [s, e] of regs) {
    s = Math.max(0, s - PAD); e = Math.min(dur, e + PAD);
    if (cur && e - cur[0] <= MAX) { cur[1] = e; continue; }
    if (cur) out.push(cur);
    while (e - s > MAX) { const cut = quietest(s + 18, s + MAX); out.push([s, cut]); s = cut; }
    cur = [s, e];
  }
  if (cur) out.push(cur);
  return out;
}

// ---------------------------------------------------------------- eşleştirme (tools/asr/align.py'nin aynısı)
const FOLD = { 'ı': 'i', 'İ': 'i', 'ş': 's', 'Ş': 's', 'ğ': 'g', 'Ğ': 'g', 'ü': 'u', 'Ü': 'u', 'ö': 'o', 'Ö': 'o', 'ç': 'c', 'Ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u' };
const norm = w => w.replace(/[ıİşŞğĞüÜöÖçÇâîû]/g, c => FOLD[c]).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const wordsOf = l => l.split(/[\s\-–—/]+/).map(norm).filter(Boolean);
function ratio(a, b) { // difflib benzeri: 2*LCS/(|a|+|b|)
  const d = Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) { let prev = 0; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(d[j], d[j - 1]); prev = t; } }
  return 2 * d[b.length] / (a.length + b.length);
}
function sim(a, b) { if (a === b) return 1; if (a.length < 3 || b.length < 3) return 0; const r = ratio(a, b); return r >= 0.72 ? r : 0; }

function alignLines(lines, rec, avg = 0.33) {
  const lw = []; lines.forEach((l, i) => wordsOf(l).forEach(w => lw.push([i, w])));
  const Rw = rec.map(([w, s, e]) => [norm(w), s, e]).filter(x => x[0]);
  const n = lw.length, m = Rw.length, GL = 0.25, GR = 0.15;
  const sc = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), bt = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 1; i <= n; i++) { sc[i][0] = sc[i - 1][0] - GL; bt[i][0] = 1; }
  for (let j = 1; j <= m; j++) { sc[0][j] = sc[0][j - 1] - GR; bt[0][j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const s = sim(lw[i - 1][1], Rw[j - 1][0]);
    let best = sc[i - 1][j - 1] + (s > 0 ? 1 + s : -0.6), b = 0;
    let v = sc[i - 1][j] - GL; if (v > best) { best = v; b = 1; }
    v = sc[i][j - 1] - GR; if (v > best) { best = v; b = 2; }
    sc[i][j] = best; bt[i][j] = b;
  }
  const match = Array(n).fill(null);
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const b = bt[i][j];
    if (i > 0 && j > 0 && b === 0) { if (sim(lw[i - 1][1], Rw[j - 1][0]) > 0) match[i - 1] = Rw[j - 1][1]; i--; j--; }
    else if (i > 0 && (j === 0 || b === 1)) i--; else j--;
  }
  const nl = lines.length, starts = Array(nl).fill(null), nmatch = Array(nl).fill(0), nwords = Array(nl).fill(0);
  for (let li = 0; li < nl; li++) {
    const ks = lw.map((x, k) => x[0] === li ? k : -1).filter(k => k >= 0);
    nwords[li] = ks.length;
    const got = ks.filter(k => match[k] != null);
    nmatch[li] = got.length;
    if (got.length) starts[li] = match[got[0]] - (got[0] - ks[0]) * avg;
  }
  const anchored = starts.map((s, li) => s != null && (nmatch[li] >= 2 || nwords[li] <= 2));
  const known = starts.map((s, k) => anchored[k] ? k : -1).filter(k => k >= 0);
  const W = (a, b) => { let t = 0; for (let x = a; x < b; x++) t += nwords[x]; return t; };
  const out = starts.map((s, li) => anchored[li] ? s : null);
  for (let li = 0; li < nl; li++) {
    if (out[li] != null) continue;
    const prev = known.filter(k => k < li).pop(), nxt = known.find(k => k > li);
    if (prev != null && nxt != null) out[li] = out[prev] + (out[nxt] - out[prev]) * W(prev, li) / Math.max(1, W(prev, nxt));
    else if (prev != null) out[li] = out[prev] + W(prev, li) * avg * 1.4;
    else if (nxt != null) out[li] = out[nxt] - W(li, nxt) * avg * 1.4;
    else out[li] = null;
  }
  for (let li = 1; li < nl; li++) if (out[li] != null && out[li - 1] != null && out[li] < out[li - 1] + 0.2) out[li] = out[li - 1] + 0.2;
  return { starts: out, nmatch, nwords, anchored, matchedWords: match.filter(x => x != null).length, totalWords: n };
}


// ---------------------------------------------------------------- Whisper dosyaları (Dosyalar'dan)
const W_REPO = 'onnx-community/whisper-base_timestamped';
const W_SETS = {
  big: { label: '160 MB · ekran kartı (eski ayar)', device: 'webgpu', dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' }, onnx: ['onnx/encoder_model_fp16.onnx', 'onnx/decoder_model_merged_q4.onnx'] },
  small: { label: '77 MB · işlemci (q8)', device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' }, onnx: ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'] }
};
const W_JSON = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json'];
const wSet = () => W_SETS[$('wSet').value];
const wList = () => [...wSet().onnx, ...W_JSON];
function wLinks() { $('wLinks').innerHTML = wList().map(f => `<li><a href="https://huggingface.co/${W_REPO}/resolve/main/${f}?download=true" download>${esc(f.split('/').pop())}</a></li>`).join(''); }
$('wSet').innerHTML = Object.entries(W_SETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
$('wSet').addEventListener('change', () => { wLinks(); state.wFiles = null; $('wFilesInfo').textContent = 'Seçilmedi.'; });
wLinks();
$('wFiles').addEventListener('change', e => {
  const fs = [...e.target.files];
  const need = wList().map(f => f.split('/').pop());
  const byName = {}; for (const f of fs) { const n = f.name.replace(/[ -]?\(\d+\)(?=\.[a-z]+$)/, ''); if (need.includes(n)) byName[n] = new File([f], n); }
  const miss = need.filter(n => !byName[n]);
  state.wFiles = Object.values(byName);
  $('wFilesInfo').innerHTML = miss.length
    ? `<span class="warn">${state.wFiles.length}/${need.length} seçildi.</span> Eksik: ${esc(miss.join(', '))}${miss.every(n => n.endsWith('.json')) ? ' (küçük dosyalar, eksikse internetten gelir)' : ''}`
    : `<span class="ok">${need.length}/${need.length} seçildi</span> · ${(state.wFiles.reduce((t, f) => t + f.size, 0) / 1048576).toFixed(0)} MB · model Dosyalar'dan yüklenecek`;
  log('whisper dosyaları:', state.wFiles.map(f => f.name).join(', '));
});

// ---------------------------------------------------------------- 3. okuma
let worker = null;
function newWorker() { worker?.terminate(); worker = new Worker('worker.js?v=20261218214016', { type: 'module' }); return worker; }
const ask = (msg, onProgress) => new Promise((ok, no) => {
  worker.onmessage = e => { const d = e.data; if (d.type === 'dl') onProgress?.(d); else if (d.type === 'error') no(new Error(d.message)); else ok(d); };
  worker.onerror = e => no(new Error(e.message || 'işçi açılamadı'));
  worker.postMessage(msg, msg.audio ? [msg.audio.buffer] : []);
});

async function run() {
  $('bRun').disabled = true; $('res').hidden = true;
  const files = state.wFiles || [];
  const model = files.length ? W_REPO : $('model').value;
  let device = $('dev').value;
  if (device === 'auto') device = files.length ? wSet().device : (state.env.gpu === 'var' ? 'webgpu' : 'wasm');
  // bellek: en küçük dosyalar (webgpu: 41+69 MB, wasm: 23+54 MB). Eski ayar 41+124 MB idi ve Safari'yi çökertiyordu.
  const dtype = files.length ? (device === wSet().device ? wSet().dtype : { encoder_model: 'q8', decoder_model_merged: 'q8' }) : device === 'webgpu'
    ? (state.env.f16 ? { encoder_model: 'fp16', decoder_model_merged: 'q4' } : { encoder_model: 'q8', decoder_model_merged: 'q8' })
    : { encoder_model: 'q8', decoder_model_merged: 'q8' };
  log('model:', model, device, JSON.stringify(dtype));
  const pb = $('pb'), stat = $('stat');
  try {
    if (!worker) newWorker();
    stat.textContent = 'Model yükleniyor…'; try { localStorage.setItem('ktv-asama', 'Whisper modeli yüklenirken (' + device + ')'); } catch { }
    const ld = await ask({ type: 'load', model, device, dtype, files }, d => {
      pb.style.width = (100 * d.loaded / d.total).toFixed(1) + '%';
      stat.textContent = `Model iniyor: ${(d.loaded / 1048576).toFixed(0)} / ${(d.total / 1048576).toFixed(0)} MB`;
    });
    log('model hazır', Math.round(ld.ms), 'ms');

    const { regs, db } = regions(state.pcm);
    const wins = windows(regs, db, state.dur);
    const vocalS = wins.reduce((t, w) => t + w[1] - w[0], 0);
    log('vokal başlangıcı', mmss(regs[0]?.[0]), '·', wins.length, 'pencere ·', mmss(vocalS), 'okunacak');
    const words = []; let procMs = 0, doneS = 0;
    const t0 = performance.now();
    for (let k = 0; k < wins.length; k++) {
      const [s, e] = wins[k];
      const audio = state.pcm.slice(Math.floor(s * R), Math.floor(e * R));
      stat.textContent = `Okunuyor: ${k + 1}/${wins.length} · ${mmss(s)}–${mmss(e)} · geçen ${((performance.now() - t0) / 1000).toFixed(0)} sn`;
      try { localStorage.setItem('ktv-asama', `Okurken, pencere ${k + 1}/${wins.length} (${device})`); } catch { }
      const r = await ask({ type: 'run', audio, offset: s, i: k });
      procMs += r.ms; doneS += e - s;
      words.push(...r.words.filter(w => w[0]));
      pb.style.width = (100 * doneS / vocalS).toFixed(1) + '%';
      log(`#${k + 1} ${mmss(s)}–${mmss(e)} ${Math.round(r.ms)}ms: ${r.text.trim().slice(0, 90)}`);
    }
    const wall = performance.now() - t0;
    const al = alignLines(state.lines.map(l => l[1]), words);
    state.result = { model, device, dtype, wall, procMs, loadMs: ld.ms, words, al, firstVocal: regs[0]?.[0] ?? null, wins: wins.length };
    stat.textContent = `Bitti: ${(wall / 1000).toFixed(1)} sn.`; try { localStorage.removeItem('ktv-asama'); } catch { }
    show();
  } catch (err) {
    stat.innerHTML = `<span class="bad">Hata: ${esc(err.message)}</span> — WASM ile ya da küçük modelle tekrar deneyin.`;
    log('HATA', err.message); newWorker();
  }
  $('bRun').disabled = false;
}

// ---------------------------------------------------------------- 4. sonuç
function show() {
  const r = state.result, al = r.al, L = state.lines, T = state.truth;
  $('res').hidden = false;
  const ratioT = r.wall / 1000 / state.dur;
  $('mSpeed').innerHTML = `<span class="${ratioT < 1 ? 'ok' : 'bad'}">${mmss(r.wall / 1000)} / ${mmss(state.dur)}</span>`;
  $('mWords').textContent = `${Math.round(100 * al.matchedWords / al.totalWords)}%  (${al.matchedWords}/${al.totalWords})`;
  const anch = al.anchored.filter(Boolean).length;
  let fitTxt, note = '';
  if (T) {
    const errs = al.starts.map((s, i) => s == null ? 99 : Math.abs(s - T[i][0] / 1000));
    const good = errs.filter(x => x <= 0.5).length;
    fitTxt = `${Math.round(100 * good / L.length)}%`; $('mFitL').textContent = 'satır 0,5 sn içinde (gerçeğe göre)';
    const oldGood = L.filter((l, i) => Math.abs(l[0] - T[i][0]) <= 500).length;
    note = `Dosyadaki zamanlarla bu oran ${Math.round(100 * oldGood / L.length)}%.`;
  } else {
    fitTxt = `${anch}/${L.length}`; $('mFitL').textContent = 'satır kelimeyle yerine kondu';
  }
  $('mFit').textContent = fitTxt;
  const diffs = al.starts.map((s, i) => s == null ? null : s - L[i][0] / 1000).filter((x, i) => x != null && al.anchored[i]).sort((a, b) => a - b);
  const med = diffs.length ? diffs[Math.floor(diffs.length / 2)] : null;
  note = `Vokal ${mmss(r.firstVocal)}'te başlıyor; dosya ilk satırı ${mmss(L[0][0] / 1000)}'e koyuyor. ` +
    (med != null ? `Kelimelere göre dosya ortalama ${Math.abs(med).toFixed(1)} sn ${med < 0 ? 'geç' : 'erken'}. ` : '') + note +
    ` Model ${r.device === 'webgpu' ? 'WebGPU' : 'WASM'} ile ${r.model.split('/')[1].replace('_timestamped', '')}; model yükleme ${(r.loadMs / 1000).toFixed(1)} sn (ilk sefer iniş dahil).`;
  $('mNote').textContent = note;

  const rows = L.map((l, i) => {
    const s = al.starts[i], d = s == null ? null : s - l[0] / 1000;
    const tr = T ? T[i][0] / 1000 : null;
    const e = tr != null && s != null ? s - tr : null;
    return `<tr><td>${i + 1}</td><td>${esc(l[1])}</td><td>${mmss(l[0] / 1000)}</td><td class="${al.anchored[i] ? '' : 'dim'}">${mmss(s)}</td><td>${d == null ? '–' : (d > 0 ? '+' : '') + d.toFixed(1)}</td><td>${al.nmatch[i]}/${al.nwords[i]}</td>${T ? `<td class="${Math.abs(e) <= 0.5 ? 'ok' : 'bad'}">${e == null ? '–' : e.toFixed(2)}</td>` : ''}</tr>`;
  }).join('');
  $('tbl').innerHTML = `<tr><th>#</th><th>Satır</th><th>Dosya</th><th>Yeni</th><th>Fark</th><th>Kelime</th>${T ? '<th>Hata</th>' : ''}</tr>` + rows;
  $('heard').textContent = r.words.map(w => `${mmss(w[1])} ${w[0]}`).join('\n');
  $('player').src = state.url;
}

function tick() {
  const r = state.result; if (!r) return;
  const t = $('player').currentTime, useNew = $('timesSel').value === 'new';
  const st = state.lines.map((l, i) => useNew ? r.al.starts[i] : l[0] / 1000);
  let cur = -1; st.forEach((s, i) => { if (s != null && s <= t) cur = i; });
  const show = [cur - 1, cur, cur + 1].map(i => i >= 0 && i < st.length ? `<div class="${i === cur ? 'cur' : ''}">${esc(state.lines[i][1].toLocaleUpperCase('tr'))}</div>` : '<div>&nbsp;</div>');
  $('lyr').innerHTML = show.join('');
}
$('player').addEventListener('timeupdate', tick);
$('timesSel').addEventListener('change', tick);

$('bCopy').addEventListener('click', async () => {
  const r = state.result; if (!r) return;
  const L = state.lines;
  const txt = [`KaraokeTV kelime okuma denemesi`, `ses: ${state.name} ${mmss(state.dur)} · sözler: ${state.lyrTitle}`,
    `model: ${r.model} ${r.device} ${JSON.stringify(r.dtype)} · yükleme ${Math.round(r.loadMs)} ms`,
    `okuma: ${Math.round(r.wall)} ms (${r.wins} pencere) · kelime ${r.al.matchedWords}/${r.al.totalWords} · ilk vokal ${mmss(r.firstVocal)}`,
    `ayırma: ${state.sepInfo ? state.sepInfo.used + ' ' + Math.round(state.sepInfo.ms) + ' ms / ' + state.sepInfo.dur.toFixed(1) + ' s, model ' + Math.round(state.sepInfo.loadMs) + ' ms' : 'yapılmadı'}`,
    `gpu: ${state.env.gpu} ${state.env.gpuName || ''} f16=${state.env.f16} · ${state.env.ua}`,
    ...L.map((l, i) => `${i + 1}\t${mmss(l[0] / 1000)}\t${mmss(r.al.starts[i])}\t${r.al.nmatch[i]}/${r.al.nwords[i]}\t${l[1]}`),
    `--- duyulan`, r.words.map(w => `${w[1].toFixed(2)} ${w[0]}`).join(' | '), `--- kayıt`, logEl.textContent].join('\n');
  try { await navigator.clipboard.writeText(txt); $('bCopy').textContent = 'Kopyalandı'; }
  catch { $('heard').textContent = txt; $('bCopy').textContent = 'Kopyalanamadı: "Duyulan kelimeler" içinden seçin'; }
});

// ---------------------------------------------------------------- 5. TV testi
async function tvTest() {
  const ip = $('tvIp').value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), port = $('tvPort').value.trim() || '8080';
  if (!ip) { $('tvOut').innerHTML = '<b>Adres</b><span class="bad">TV adresini yazın (telefon kumandasındaki adres)</span>'; return; }
  const base = `http://${ip}:${port}`;
  const out = [];
  const put = (k, v) => { out.push(`<b>${k}</b><span>${v}</span>`); $('tvOut').innerHTML = out.join(''); };
  // a) https sayfadan http'ye fetch
  let t0 = performance.now();
  try {
    const ac = new AbortController(); setTimeout(() => ac.abort(), 6000);
    const r = await fetch(base + '/api/state', { signal: ac.signal, cache: 'no-store' });
    const j = await r.json();
    put('Doğrudan veri (fetch)', `<span class="ok">ÇALIŞTI</span> · ${Math.round(performance.now() - t0)} ms · sürüm ${esc(j.version || '?')}`);
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    put('Doğrudan veri (fetch)', `<span class="bad">ENGELLENDİ</span> · ${ms} ms · ${esc(err.name)}: ${esc(err.message)}${ms < 1000 ? ' (anında: Safari güvenlik engeli)' : ' (zaman aşımı: ağ/adres sorunu olabilir)'}`);
  }
  // b) WebSocket
  try { const ws = new WebSocket(`ws://${ip}:${port}/`); ws.close(); put('WebSocket (ws://)', '<span class="warn">açılabildi</span> (TV ws sunmuyor, yalnızca izin denendi)'); }
  catch (err) { put('WebSocket (ws://)', `<span class="bad">ENGELLENDİ</span> · ${esc(err.name)}`); }
  // c) resim (pasif içerik)
  await new Promise(ok => {
    const im = new Image(); const t = setTimeout(() => { put('Resim yükleme', 'zaman aşımı'); ok(); }, 6000);
    im.onload = () => { clearTimeout(t); put('Resim yükleme', '<span class="ok">yüklendi</span>'); ok(); };
    im.onerror = () => { clearTimeout(t); put('Resim yükleme', '<span class="bad">yüklenmedi</span> (Safari http resmi https\'e çeviriyor olabilir)'); ok(); };
    im.src = base + '/api/photo?x=' + Date.now();
  });
  // d) http sayfayı yeni pencerede açma (pencereler arası mesaj yolu için ön koşul)
  const w = window.open(base + '/?local=1', 'tvtest');
  put('TV sayfasını yeni pencerede açma', w ? '<span class="ok">açıldı</span> · Pencereler arası veri için TV tarafında ek gerekiyor (sonraki adım).' : '<span class="bad">açılamadı</span> (açılır pencere engeli)');
  log('TV testi', base, out.length, 'sonuç');
}

// ---------------------------------------------------------------- başla
$('bSample').addEventListener('click', loadSample);
$('file').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  // kendi şarkısı seçilince örnek şarkının sözleri silinir, kutudaki LRCLIB sözleri kendiliğinden gelir
  state.lines = null; state.truth = null; state.lyrTitle = ''; $('lyrInfo').textContent = '';
  await setAudio(f, f.name);
  await loadLrc($('lrcId').value.trim());
});
$('bLrc').addEventListener('click', () => loadLrc($('lrcId').value.trim()));
$('bRun').addEventListener('click', run);
$('bSep').addEventListener('click', sepRun);
$('bGo').addEventListener('click', goRead);
$('bTv').addEventListener('click', tvTest);
checkEnv();
resume();
try { const a = localStorage.getItem('ktv-asama'); if (a) { localStorage.removeItem('ktv-asama'); const el = document.createElement('section'); el.innerHTML = `<b class="bad">Önceki deneme çöktü:</b> ${esc(a)}`; document.body.insertBefore(el, document.body.children[2]); } } catch { }
