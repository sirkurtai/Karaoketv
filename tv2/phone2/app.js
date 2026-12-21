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
const shown = { now: '', q: '' };
const PREP_NOTE = $('prepNote').textContent;
async function pollTv() {
  try {
    tvState = await api('/api/state');
    if (tvState.remotePort) $('remote').href = `http://${tvIp}:${tvState.remotePort}/`;
    const rows = [];
    const c = tvState.current;
    const nowHtml = c ? `<div class="item"><img src="${esc(c.thumb)}" alt=""><div class="t"><b>${esc(c.title)}</b><span class="now">Şimdi çalıyor${c.singer ? ' · 🎤 ' + esc(c.singer) : ''}${c.prepared ? ' · telefonda hazırlandı' : ''}</span></div></div>` : 'Şu an çalan şarkı yok.';
    if (shown.now !== nowHtml) $('now').innerHTML = shown.now = nowHtml;
    tvState.queue.forEach((s, i) => rows.push(`<div class="item"><img src="${esc(s.thumb)}" alt=""><div class="t"><b>${esc(s.title)}</b><span class="dim">${i + 1}. sırada${s.prepared ? ' · hazır' : ''}</span></div></div>`));
    const qHtml = rows.length ? rows.join('') : 'Sıra boş.';
    if (shown.q !== qHtml) $('tvq').innerHTML = shown.q = qHtml;
    const prep = $('prepNote');
    if (tvState.assetsTotal && tvState.assetsReady < tvState.assetsTotal)
      prep.innerHTML = `<span class="bad">TV box gerekli dosyaları internetten indiriyor (${tvState.assetsReady}/${tvState.assetsTotal}).</span> Bu yalnızca ilk sefer olur; bitene kadar hazırlık yavaş başlayabilir.`;
    else prep.textContent = PREP_NOTE;
  } catch (e) { shown.now = ''; $('now').textContent = 'TV box\'a ulaşılamadı: ' + e.message; }
}
pollTv(); setInterval(pollTv, 3000);
// üstteki "Ara": arama kutusuna gider ve klavyeyi açar
$('toSearch').addEventListener('click', e => { e.preventDefault(); $('q').focus({ preventScroll: true }); $('ara').scrollIntoView({ behavior: 'smooth', block: 'start' }); });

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
  keepAwake(true);   // dokunuşun içinde istenir: telefon ekranı kilitlemesin (kilitlenince iş durur)
  addJob({ ...s, singer: $('singer').value.trim() });
  b.textContent = 'Eklendi'; b.disabled = true;
});

// ---------------------------------------------------------------- hazırlık sırası
const jobs = [];
// Sayfa çökse (Safari belleği doldurunca sayfayı yeniden açar) bekleyen işler kaybolmasın:
// liste telefona yazılır, sayfa açılınca kaldığı yerden sürer. Aynı yerde iki kez çöken iş durdurulur.
const SAVE = 'ktv2-jobs';
function saveJobs() {
  try { localStorage.setItem(SAVE, JSON.stringify(jobs.filter(j => ['wait', 'run', 'queued', 'refine'].includes(j.state)).map(j => ({ song: j.song, tries: j.tries, stage: j.stage || '', state: j.state })))); } catch { }
}
function addJob(song, tries = 0, note = '', state = 'wait') {
  const el = document.createElement('div'); el.className = 'item';
  el.innerHTML = `<img src="${esc(song.thumb)}" alt=""><div class="t"><b>${esc(song.title)}</b><span class="dim st">Bekliyor</span><div class="bar"><i></i></div></div>`;
  $('jobs').prepend(el);
  const job = { song, state, el, tries };
  jobs.push(job);
  if (note) show(job, note);
  saveJobs();
  if (state === 'wait') runQueue();
  return job;
}
function show(job, text, p = null, cls = 'dim', stage = null) {
  const st = job.el.querySelector('.st'); st.className = cls + ' st';
  job.text = text;
  // çalışan işte geçen süre görünür: sayfanın donmadığı anlaşılır
  st.textContent = (job.state === 'run' || job.state === 'refine') && cls === 'dim' && job.t0 ? `${text} · ${mmss((performance.now() - job.t0) / 1000)}` + (job.away ? ' · ' + job.away : '') + (wakeFail ? ' · ' + wakeFail : '') : text;
  if (stage && job.stage !== stage) { job.stage = stage; saveJobs(); }
  if (p != null) job.el.querySelector('.bar i').style.width = Math.round(100 * Math.min(1, Math.max(0, p))) + '%';
}

let running = false, wake = null, wakeFail = '';
async function keepAwake(on) {
  try {
    if (on && !wake) {
      if (!navigator.wakeLock) { wakeFail = 'bu tarayıcı ekranı açık tutamıyor'; return; }
      wake = await navigator.wakeLock.request('screen'); wakeFail = '';
      wake.addEventListener('release', () => { wake = null; });
    }
    if (!on && wake) { await wake.release(); wake = null; }
  } catch (err) { wakeFail = 'ekran açık tutulamadı (' + (err && err.name || err) + ')'; }
}
// iPhone, Safari arka plana geçince (başka uygulama, ekran görüntüsü paylaşma…) sayfayı durdurur:
// iş, Safari tekrar öne gelince kaldığı yerden sürer. Bunu ekranda söyle.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = performance.now(); return; }
  if (running) keepAwake(true);
  const j = jobs.find(x => x.state === 'run' || x.state === 'refine');
  if (j && hiddenAt && performance.now() - hiddenAt > 3000) j.away = `ekran kilitliyken / Safari arka plandayken ${mmss((performance.now() - hiddenAt) / 1000)} durdu`;
  hiddenAt = 0;
});
setInterval(() => { const j = jobs.find(x => x.state === 'run' || x.state === 'refine'); if (j && j.text && j.el.querySelector('.st').className.startsWith('dim')) show(j, j.text); }, 1000);

// Önce bütün şarkılar hızlıca hazırlanıp TV sırasına girer (indirme + vokal ayırma + gönderme,
// sözler dosyadaki zamanlarla şarkıcının cümle başlarına oturtulmuş olarak). Sözleri Whisper ile
// iyileştirme ondan sonra, çalan / sıradaki şarkı önce olmak üzere yapılır ve TV'ye sonradan gider.
async function runQueue() {
  if (running) return;
  running = true; keepAwake(true);
  try {
    for (;;) {
      let job = jobs.find(j => j.state === 'wait'), phase = 'A';
      if (!job) {
        const order = [tvState.current?.id, ...(tvState.queue || []).map(x => x.id)];
        const q = jobs.filter(j => j.state === 'queued');
        q.sort((a, b) => { const ia = order.indexOf(a.song.id), ib = order.indexOf(b.song.id); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
        job = q[0]; phase = 'B';
      }
      if (!job) break;
      job.state = phase === 'A' ? 'run' : 'refine';
      if (phase === 'A') job.tries++;
      job.t0 = performance.now(); job.away = ''; saveJobs();
      try {
        if (phase === 'A') { await prepare(job); job.state = job.lyr?.found && !job.sameRec ? 'queued' : 'done'; if (job.state === 'done') job.voc = null; }
        else { await refine(job); job.state = 'done'; }
      } catch (err) { job.state = 'error'; show(job, 'Olmadı: ' + err.message, null, 'bad'); console.error(err); }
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

  // 4. sözler: önce dosyadaki zamanlar, şarkıcının cümle başlarına oturtularak (Whisper'sız, hemen)
  const lyr = await lyricsP;
  job.lyr = lyr; job.voc = sep.voc16; job.energy = sep.energy; job.songMs = sep.songMs; job.sepInfo = `ayırma ${(tSep / 1000).toFixed(1)} sn (${sep.device === 'webgpu' ? 'ekran kartı' : 'işlemci'})`;
  let lines = [];
  if (lyr.found && lyr.lines?.length) {
    const { db } = regions(job.voc);
    job.db = db;
    const { onsets } = phraseOnsets(db);
    job.onsets = onsets;
    const st = snapLines(lyr.lines, alignLines(lyr.lines.map(l => l[1]), []), onsets);
    lines = lyr.lines.map((l, i) => [Math.max(0, Math.round((st[i] ?? l[0] / 1000) * 1000)), l[1]]);
  }
  const add = await api('/api/prepared/add', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: s.id, title: s.title, channel: s.channel, duration: s.duration || 0, singer: s.singer || '', mode: 'end',
      rate: 44100, songMs: sep.songMs, artist: lyr.artist || '', track: lyr.track || '', lines,
      energy: Array.from(sep.energy, x => +x.toPrecision(4))
    })
  });
  job.place = add.place;
  // Süre aynı olsa bile söz dosyasının zamanları bu kayda uymayabilir (ör. Sevdan Bir Ateş: süre 325 sn
  // ikisinde de, ama dosyadaki sözler 34 sn geç başlıyor). Bu yüzden Whisper her şarkıda çalışır.
  job.sameRec = false;
  const where = add.place === 0 ? 'TV\'de çalıyor' : `TV'de ${add.place}. sırada`;
  if (lyr.found && lyr.lines?.length && !job.sameRec) show(job, `${where} · sözler iyileştirilecek (Whisper) · ${job.sepInfo}`, 0.5, 'ok', 'queued');
  else if (lyr.found) show(job, `Hazır: ${where} · sözler bu kaydın kendi zamanlarıyla · ${job.sepInfo} · ${Math.round((performance.now() - t0) / 1000)} sn`, 1, 'ok');
  else show(job, `Hazır: ${where} · söz bulunamadı (yalnızca müzik) · ${job.sepInfo}`, 1, 'ok');
  job.totalA = Math.round((performance.now() - t0) / 1000);
  pollTv();
}

// Whisper ile söylenen kelimeleri okuyup satırları kesin yerlerine koyar; TV'ye yalnızca satırlar gider.
async function refine(job) {
  const s = job.song, lyr = job.lyr, voc = job.voc, dur = voc.length / 16000;
  show(job, 'Kelime okuyucu açılıyor…', 0.52, 'dim', 'asr-load');
  try { await asrAsk({ type: 'load' }); }
  catch (err) { asrReset(); throw new Error('kelime okuyucu: ' + err.message); }
  const { regs, db } = regions(voc);
  const wins = windows(regs, db, dur);
  const total = wins.reduce((t, w) => t + w[1] - w[0], 0) || 1;
  const language = looksTurkish(lyr.lines) ? 'turkish' : null;
  const words = []; let done = 0, k = 0, lastMs = 0; const ta = performance.now();
  for (const [a, b] of wins) {
    k++;
    show(job, `Sözler iyileştiriliyor: %${Math.round(100 * done / total)} (parça ${k}/${wins.length}${lastMs ? `, son parça ${Math.round(lastMs / 1000)} sn` : ''})`, 0.55 + 0.43 * done / total, 'dim', 'asr-run');
    let res; const tw = performance.now();
    // bir parça 60 sn'yi geçerse Whisper bu telefonda çok yavaş çalışıyor demektir: ilk zamanlar kalır
    // yalnızca sayfanın gerçekten çalıştığı süre sayılır (ekran kilitliyken geçen süre sayılmaz)
    let active = 0, tick = performance.now(), guard;
    const slow = new Promise((_, no) => { guard = setInterval(() => {
      const now = performance.now(), gap = now - tick; tick = now;
      if (gap < 3000 && document.visibilityState === 'visible') active += gap;
      if (active > 60000) no(new Error('slow'));
    }, 1000); });
    try { res = await Promise.race([asrAsk({ type: 'run', audio: voc.slice(Math.floor(a * 16000), Math.floor(b * 16000)), offset: a, language }), slow]); }
    catch (err) {
      clearInterval(guard); asrReset();
      if (err.message === 'slow') {
        show(job, `Hazır: ${job.place === 0 ? "TV'de çalıyor" : 'TV sırasında'} · sözler ilk yerleştirmeyle kaldı: kelime okuma bu telefonda çok yavaş (${k}. parça 60 sn'yi geçti) · ${job.sepInfo}`, 1, 'ok');
        job.voc = null; return;
      }
      throw new Error('kelime okuma: ' + err.message);
    }
    clearInterval(guard);
    lastMs = Math.min(performance.now() - tw, active + 1000);
    words.push(...cleanWords(res.words.filter(w => w[0]), res.text));
    done += b - a;
  }
  asrReset();   // okuyucu kapanır: bellek boşalır
  const al = alignLines(lyr.lines.map(l => l[1]), words);
  const onsets = job.onsets || phraseOnsets(db).onsets;
  const starts = snapLines(lyr.lines, al, onsets);
  // sözlerde bir kez yazıp kayıtta tekrar söylenen bölümler (nakarat) kopyalanıp yerine konur
  const lines = fillRepeats(lyr.lines, starts.map((x, i) => x ?? lyr.lines[i][0] / 1000), words, onsets).map(l => [Math.max(0, l[0]), l[1]]);
  window.__ktv2 = { words, al, onsets, starts };
  const add = await api('/api/prepared/add', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: s.id, linesOnly: true, artist: lyr.artist || '', track: lyr.track || '', lines })
  });
  const where = add.place === 0 ? 'TV\'de çalıyor' : add.place > 0 ? `TV'de ${add.place}. sırada` : 'TV\'de çalındı';
  show(job, `Hazır: ${where} · ${al.matchedWords}/${al.totalWords} kelime duyuldu${lines.length > lyr.lines.length ? ` · ${lines.length - lyr.lines.length} tekrar satırı eklendi` : ''} · ${job.sepInfo} · sıraya girme ${job.totalA} sn · sözler ${Math.round((performance.now() - ta) / 1000)} sn`, 1, 'ok');
  job.voc = null; job.db = null;
  pollTv();
}

// sayfa açılışı: çöken/yarım kalan işleri sürdür, modelleri boşta indir
try {
  const saved = JSON.parse(localStorage.getItem(SAVE) || '[]');
  for (const j of saved) {
    if (j.state === 'queued' || j.state === 'refine') {
      // şarkı zaten TV sırasında; yalnızca söz iyileştirmesi yarıda kaldı (ayrılmış vokal sayfayla gitti)
      const job = addJob(j.song, j.tries, '', 'done');
      show(job, "Hazır: TV sırasında · sözler ilk yerleştirmeyle kaldı (sayfa yeniden açıldığı için Whisper iyileştirmesi yapılmadı)", 1, 'ok'); saveJobs();
    } else if (j.tries >= 2) {
      const job = addJob(j.song, j.tries, '', 'error');
      show(job, `Durduruldu: telefonun belleği yetmedi (iki kez "${j.stage}" adımında çöktü).`, null, 'bad'); saveJobs();
    } else addJob(j.song, j.tries, 'Sayfa yeniden açıldı, kaldığı yerden sürüyor…');
  }
} catch { }
setTimeout(prefetchModels, 1500);

fetch('/api/ping', { cache: 'no-store' }).then(r => r.json()).then(j => { $('ver').textContent = `${j.app} ${j.version}${j.page ? " · sayfa " + j.page : ""}`; }).catch(() => { });
