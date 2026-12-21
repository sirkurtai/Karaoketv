// KaraokeTV 2 telefon sayfası: şarkıyı ara → telefonda hazırla → TV'deki sıraya gönder.
// Hazırlık: TV box sesi indirip çözer → telefon vokali ayırır (Spleeter, ekran kartı) →
// Whisper söylenen kelimeleri okur → satırlar şarkıcının cümle başlarına oturtulur →
// 4 kanallı ses (müzik + vokal) ve satır zamanları TV'ye gider.
import { alignLines, phraseOnsets, snapLines, regions, windows, fillRepeats, cleanWords } from './sync.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = s => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, opt = {}) {
  const r = await fetch(path, { cache: 'no-store', ...opt });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error(`${r.status} ${t.slice(0, 120)}`); }
  if (!r.ok || j.error) throw new Error(j.error || r.status);
  return j;
}

// ---------------------------------------------------------------- TV ve kumanda bağlantısı
const tvIp = location.hostname.endsWith('.local-ip.sh') ? location.hostname.replace('.local-ip.sh', '').replace(/-/g, '.') : location.hostname;
let tvState = { queue: [], current: null };
async function pollTv() {
  try {
    tvState = await api('/api/state');
    if (tvState.remotePort) $('remote').href = `http://${tvIp}:${tvState.remotePort}/`;
    const rows = [];
    if (tvState.current) rows.push(`<div class="item"><img src="${esc(tvState.current.thumb)}" alt=""><div class="t"><b>${esc(tvState.current.title)}</b><span class="now">Şimdi çalıyor${tvState.current.prepared ? ' · telefonda hazırlandı' : ''}</span></div></div>`);
    tvState.queue.forEach((s, i) => rows.push(`<div class="item"><img src="${esc(s.thumb)}" alt=""><div class="t"><b>${esc(s.title)}</b><span class="dim">${i + 1}. sırada${s.prepared ? ' · hazır' : ''}</span></div></div>`));
    $('tvq').innerHTML = rows.length ? rows.join('') : 'Sıra boş.';
    const prep = $('prepNote');
    if (tvState.assetsTotal && tvState.assetsReady < tvState.assetsTotal)
      prep.innerHTML = `<span class="bad">TV box gerekli dosyaları internetten indiriyor (${tvState.assetsReady}/${tvState.assetsTotal}).</span> Bu yalnızca ilk sefer olur; bitene kadar hazırlık yavaş başlayabilir.`;
    else prep.textContent = 'Seçtiğin şarkı telefonda hazırlanır (vokal ayırma + sözlerin yerleştirilmesi), sonra TV\'deki sıraya girer. Hazırlanırken bu sayfa açık ve ekran açık kalmalı.';
  } catch (e) { $('tvq').textContent = 'TV box\'a ulaşılamadı: ' + e.message; }
}
pollTv(); setInterval(pollTv, 3000);

// ---------------------------------------------------------------- arama
try { $('singer').value = localStorage.getItem('ktv2-singer') || ''; } catch { }
$('singer').addEventListener('change', () => { try { localStorage.setItem('ktv2-singer', $('singer').value.trim()); } catch { } });
let results = [];
$('f').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  $('q').blur(); $('bq').disabled = true; $('results').innerHTML = '<p class="dim">Aranıyor…</p>';
  try {
    results = (await api('/api/search?q=' + encodeURIComponent(q))).results || [];
    $('results').innerHTML = results.length ? results.map((s, i) => `<div class="item"><img src="${esc(s.thumb)}" alt="" loading="lazy">
      <div class="t"><b>${esc(s.title)}</b><span class="dim">${esc(s.channel)} · ${mmss(s.duration)}</span></div>
      <button data-i="${i}">Hazırla</button></div>`).join('') : '<p class="dim">Sonuç yok.</p>';
  } catch (err) { $('results').innerHTML = `<p class="bad">Arama olmadı: ${esc(err.message)}</p>`; }
  $('bq').disabled = false;
});
$('results').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]'); if (!b) return;
  const s = results[+b.dataset.i]; if (!s) return;
  const inTv = tvState.current?.id === s.id || tvState.queue.some(x => x.id === s.id);
  const inJobs = jobs.some(j => j.song.id === s.id && j.state !== 'error');
  if ((inTv || inJobs) && !confirm('Bu şarkı zaten sırada. Yine de eklensin mi?')) return;
  addJob({ ...s, singer: $('singer').value.trim() });
  b.textContent = 'Eklendi'; b.disabled = true;
});

// ---------------------------------------------------------------- hazırlık sırası
const jobs = [];
// Sayfa çökse (Safari belleği doldurunca sayfayı yeniden açar) bekleyen işler kaybolmasın:
// liste telefona yazılır, sayfa açılınca kaldığı yerden sürer. Aynı yerde iki kez çöken iş durdurulur.
const SAVE = 'ktv2-jobs';
function saveJobs() {
  try { localStorage.setItem(SAVE, JSON.stringify(jobs.filter(j => j.state === 'wait' || j.state === 'run').map(j => ({ song: j.song, tries: j.tries, stage: j.stage || '' })))); } catch { }
}
function addJob(song, tries = 0, note = '') {
  const el = document.createElement('div'); el.className = 'item';
  el.innerHTML = `<img src="${esc(song.thumb)}" alt=""><div class="t"><b>${esc(song.title)}</b><span class="dim st">Bekliyor</span><div class="bar"><i></i></div></div>`;
  $('jobs').prepend(el);
  const job = { song, state: 'wait', el, tries };
  jobs.push(job);
  if (note) show(job, note);
  saveJobs();
  runQueue();
  return job;
}
function show(job, text, p = null, cls = 'dim', stage = null) {
  const st = job.el.querySelector('.st'); st.className = cls + ' st'; st.textContent = text;
  if (stage && job.stage !== stage) { job.stage = stage; saveJobs(); }
  if (p != null) job.el.querySelector('.bar i').style.width = Math.round(100 * Math.min(1, Math.max(0, p))) + '%';
}

let running = false, wake = null;
async function keepAwake(on) {
  try {
    if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    if (!on && wake) { await wake.release(); wake = null; }
  } catch { }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && running) keepAwake(true); });

async function runQueue() {
  if (running) return;
  running = true; keepAwake(true);
  try {
    for (;;) {
      const job = jobs.find(j => j.state === 'wait'); if (!job) break;
      job.state = 'run'; job.tries++; saveJobs();
      try { await prepare(job); job.state = 'done'; }
      catch (err) { job.state = 'error'; show(job, 'Olmadı: ' + err.message, null, 'bad'); console.error(err); }
      saveJobs();
    }
  } finally { running = false; keepAwake(false); }
}

// ---------------------------------------------------------------- işçiler
function sepRun(pcm, rate, onProgress) {
  return new Promise((ok, no) => {
    const w = new Worker('/app/sepworker.js', { type: 'module' });
    w.onmessage = e => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d);
      else { w.terminate(); d.type === 'done' ? ok(d) : no(new Error(d.message)); }
    };
    w.onerror = e => { w.terminate(); no(new Error(e.message || 'ayırma işçisi açılamadı')); };
    w.postMessage({ pcm, rate }, [pcm]);
  });
}

let asrW = null, asrReady = false;
function asrAsk(msg, onProgress) {
  if (!asrW) { asrW = new Worker('/app/asrworker.js', { type: 'module' }); asrReady = false; }
  return new Promise((ok, no) => {
    asrW.onmessage = e => { const d = e.data; if (d.type === 'progress') onProgress?.(d); else if (d.type === 'error') no(new Error(d.message)); else ok(d); };
    asrW.onerror = e => no(new Error(e.message || 'okuma işçisi açılamadı'));
    asrW.postMessage(msg, msg.audio ? [msg.audio.buffer] : []);
  });
}
function asrReset() { asrW?.terminate(); asrW = null; asrReady = false; }

// Modeller boşta iken telefona kaydedilir (akış halinde: bellek kullanmadan diske yazılır)
const MODEL_FILES = [['ktv2-models', '/m/spleeter2_w16.onnx', '/m/spleeter2_w16.onnx']].concat(
  ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
    'encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'].map(n => ['ktv2-whisper-1', n, '/m/whisper/' + (n.endsWith('.onnx') ? 'onnx/' : '') + n]));
let modelsReady = false;
async function prefetchModels() {
  try { await navigator.storage?.persist?.(); } catch { }
  for (let tryNo = 0; tryNo < 30 && !modelsReady; tryNo++) {
    let have = 0;
    for (const [store, key, url] of MODEL_FILES) {
      try {
        const c = await caches.open(store);
        if (!(await c.match(key))) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); await c.put(key, r); }
        have++;
      } catch { }
      $('models').textContent = have < MODEL_FILES.length ? `Modeller telefona kaydediliyor: ${have}/${MODEL_FILES.length}` : '';
    }
    modelsReady = have === MODEL_FILES.length;
    if (!modelsReady) await sleep(20000);
  }
}

// ---------------------------------------------------------------- bir şarkının hazırlığı
const looksTurkish = lines => /[ğışçöüĞİŞÇÖÜ]/.test(lines.map(l => l[1]).join(' ')) || !/\b(the|you|love|and|my|me|is)\b/i.test(lines.map(l => l[1]).join(' '));

async function prepare(job) {
  const s = job.song, t0 = performance.now();
  const qs = `id=${s.id}&title=${encodeURIComponent(s.title)}&channel=${encodeURIComponent(s.channel)}&duration=${s.duration || 0}`;

  // 1. TV box sesi indirir ve çözer; sözler aynı anda aranır
  show(job, 'TV box şarkıyı indiriyor…', 0, 'dim', 'fetch');
  await api('/api/fetch?' + qs, { method: 'POST' });
  const lyricsP = api('/api/plyrics?' + qs).catch(() => ({ found: false }));
  for (;;) {
    const st = await api('/api/fetch?id=' + s.id);
    if (st.state === 'done') break;
    if (st.state === 'error') throw new Error('TV indiremedi: ' + st.message);
    show(job, st.state === 'decode' ? 'TV box sesi çözüyor…' : `TV box şarkıyı indiriyor: %${st.progress}`, st.state === 'decode' ? 0.15 : st.progress / 100 * 0.15);
    await sleep(700);
  }
  const r = await fetch('/api/audio?id=' + s.id, { cache: 'no-store' });
  if (!r.ok) throw new Error('ses alınamadı ' + r.status);
  const rate = +r.headers.get('X-Rate') || 44100;
  const pcm = await r.arrayBuffer();

  // 2. vokal ayırma (ayrı işçide; bitince bellek boşalır)
  show(job, 'Vokal ayrılıyor…', 0.2, 'dim', 'separate');
  const sep = await sepRun(pcm, rate, d => show(job, d.stage === 'model' ? `Ayırma modeli TV'den geliyor (ilk sefer): %${Math.round(d.p * 100)}` : `Vokal ayrılıyor: %${Math.round(d.p * 100)}`, 0.2 + 0.18 * d.p));
  const tSep = sep.sepMs;

  // 3. sesi hemen TV'ye gönder ve telefondan bırak (Whisper'a bellek kalsın)
  await new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api/prepared/upload?id=' + s.id);
    x.upload.onprogress = e => show(job, `Ses TV'ye gönderiliyor: %${Math.round(100 * e.loaded / (e.total || 1))}`, 0.4 + 0.05 * e.loaded / (e.total || 1), 'dim', 'upload');
    x.onload = () => x.status === 200 ? ok() : no(new Error('gönderilemedi ' + x.status));
    x.onerror = () => no(new Error('gönderilemedi (bağlantı)'));
    x.send(new Blob([sep.wav], { type: 'audio/wav' }));
  });
  sep.wav = null;

  // 4. sözler ve zamanları
  const lyr = await lyricsP;
  let lines = [], info = '';
  if (lyr.found && lyr.lines?.length) {
    show(job, 'Kelime okuyucu açılıyor…', 0.46, 'dim', 'asr-load');
    try { await asrAsk({ type: 'load' }); }
    catch (err) { asrReset(); throw new Error('kelime okuyucu: ' + err.message); }
    const voc = sep.voc16, dur = voc.length / 16000;
    const { regs, db } = regions(voc);
    const wins = windows(regs, db, dur);
    const total = wins.reduce((t, w) => t + w[1] - w[0], 0) || 1;
    const language = looksTurkish(lyr.lines) ? 'turkish' : null;
    const words = []; let done = 0; const ta = performance.now();
    for (const [a, b] of wins) {
      show(job, `Sözler yerleştiriliyor: %${Math.round(100 * done / total)}`, 0.48 + 0.48 * done / total, 'dim', 'asr-run');
      let res;
      try { res = await asrAsk({ type: 'run', audio: voc.slice(Math.floor(a * 16000), Math.floor(b * 16000)), offset: a, language }); }
      catch (err) { asrReset(); throw new Error('kelime okuma: ' + err.message); }
      words.push(...cleanWords(res.words.filter(w => w[0]), res.text));
      done += b - a;
    }
    asrReset();   // okuyucu kapanır: bir sonraki şarkının ayırması için bellek boşalır
    const al = alignLines(lyr.lines.map(l => l[1]), words);
    const { onsets } = phraseOnsets(db);
    const starts = snapLines(lyr.lines, al, onsets);
    // sözlerde bir kez yazıp kayıtta tekrar söylenen bölümler (nakarat) kopyalanıp yerine konur
    lines = fillRepeats(lyr.lines, starts.map((x, i) => x ?? lyr.lines[i][0] / 1000), words, onsets).map(l => [Math.max(0, l[0]), l[1]]);
    window.__ktv2 = { words, al, onsets, starts };
    info = ` · ${al.matchedWords}/${al.totalWords} kelime duyuldu${lines.length > lyr.lines.length ? ` · ${lines.length - lyr.lines.length} tekrar satırı eklendi` : ''} · okuma ${Math.round((performance.now() - ta) / 1000)} sn`;
  } else info = ' · söz bulunamadı (yalnızca müzik)';

  // 5. satırları gönder: şarkı TV'de sıraya girer
  const add = await api('/api/prepared/add', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: s.id, title: s.title, channel: s.channel, duration: s.duration || 0, singer: s.singer || '', mode: 'end',
      rate: 44100, songMs: sep.songMs, artist: lyr.artist || '', track: lyr.track || '', lines,
      energy: Array.from(sep.energy, x => +x.toPrecision(4))
    })
  });
  const where = add.place === 0 ? 'TV\'de çalıyor' : `TV'de ${add.place}. sırada`;
  show(job, `Hazır: ${where} · ayırma ${(tSep / 1000).toFixed(1)} sn (${sep.device === 'webgpu' ? 'ekran kartı' : 'işlemci'})${info} · toplam ${Math.round((performance.now() - t0) / 1000)} sn`, 1, 'ok');
  pollTv();
}

// sayfa açılışı: çöken/yarım kalan işleri sürdür, modelleri boşta indir
try {
  const saved = JSON.parse(localStorage.getItem(SAVE) || '[]');
  for (const j of saved) {
    if (j.tries >= 2) {
      const job = addJob(j.song, j.tries); job.state = 'error';
      show(job, `Durduruldu: telefonun belleği yetmedi (iki kez "${j.stage}" adımında çöktü).`, null, 'bad'); saveJobs();
    } else addJob(j.song, j.tries, 'Sayfa yeniden açıldı, kaldığı yerden sürüyor…');
  }
} catch { }
setTimeout(prefetchModels, 1500);

fetch('/api/ping', { cache: 'no-store' }).then(r => r.json()).then(j => { $('ver').textContent = `${j.app} ${j.version}${j.page ? " · sayfa " + j.page : ""}`; }).catch(() => { });
