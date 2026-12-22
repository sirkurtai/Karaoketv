// OKBA Karaoke: kumanda sayfasının içinde (yalnızca güvenli https sayfada) şarkıyı telefonda hazırlar.
// Kumandadaki "+ Sıraya / Sıradaki / ▶ Şimdi" düğmeleri window.ktvPrep(şarkı, yer) ile buraya gelir.
// Hazırlık: TV box sesi indirip çözer → telefon vokali ayırır (Spleeter, ekran kartı) →
// Whisper söylenen kelimeleri okur → satırlar şarkıcının cümle başlarına oturtulur →
// 4 kanallı ses (müzik + vokal) ve satır zamanları TV'ye gider.
import { phraseOnsets, regions } from './sync.js';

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

// ---------------------------------------------------------------- TV'nin durumu (kumanda sayfası her saniye alıyor)
const tv = () => { const st = window.ktv?.state?.(); return st ? { current: st.current, queue: st.queue || [] } : { current: null, queue: [] }; };
let CID = ''; try { CID = localStorage.getItem('cid') || ''; } catch { }
const PREP_NOTE = 'Şarkının vokali telefonda ayrılır, şarkı hemen TV sırasına girer; sözler ardından Whisper ile düzeltilir. Bu sırada Safari önde ve ekran açık kalmalı (başka uygulamaya geçince ya da ekran kilitlenince iş durur, geri dönünce sürer).';
// TV box ilk açılışta gerekli dosyaları internetten indirir: bitene kadar haber ver
// TV box neleri yapabiliyor (2.0.15: yalnızca vokal gönderme, şarkı arşivi)
let tvCaps = {};
async function pollAssets() {
  try {
    const st = await api('/api/pstate');
    tvCaps = { vocalOnly: !!st.vocalOnly, library: !!st.library };
    const prep = $('prepNote');
    if (st.assetsTotal && st.assetsReady < st.assetsTotal) {
      prep.innerHTML = `<span class="bad">TV box gerekli dosyaları internetten indiriyor (${st.assetsReady}/${st.assetsTotal}).</span> Bu yalnızca ilk sefer olur; bitene kadar hazırlık yavaş başlayabilir.`;
      setTimeout(pollAssets, 5000); return;
    }
    prep.textContent = PREP_NOTE;
  } catch { setTimeout(pollAssets, 10000); }
}

// Telefon sayfasının sürümü (her yüklemede bir artar; tv2/phone2/version.txt ile aynı): kumanda sayfasının en
// altındaki "Sürüm 2.0.14" yazısının sonuna eklenir, sayfa her saniye yazıyı yenilese de eklenmiş kalır.
const PAGE = 'S10';
{
  const v = $('ver');
  if (v) {
    const tag = () => { const t = v.textContent || ''; if (t && !t.endsWith(' ' + PAGE)) v.textContent = t + ' ' + PAGE; };
    new MutationObserver(tag).observe(v, { childList: true, characterData: true, subtree: true });
    tag();
  }
}

// Kumandadaki ekleme düğmeleri buraya gelir
window.ktvPrep = (song, mode = 'end') => {
  const t = tv();
  const inTv = t.current?.id === song.id || t.queue.some(x => x.id === song.id);
  const inJobs = jobs.some(j => j.song.id === song.id && j.state !== 'error' && j.state !== 'done');
  if ((inTv || inJobs) && !confirm('Bu şarkı zaten ' + (inTv ? 'TV sırasında' : 'hazırlanıyor') + '.\nYine de eklemek istediğine emin misin?')) return false;
  keepAwake(true);   // dokunuşun içinde istenir: telefon ekranı kilitlemesin (kilitlenince iş durur)
  addJob({ ...song, mode });
  window.ktv?.toast?.('📱 Telefonda hazırlanıyor — hazır olunca TV sırasına girer');
  return true;
};

// ---------------------------------------------------------------- hazırlık sırası
const jobs = [];
// Sayfa kapanıp açılsa da (ekran kilitlendi, Safari arka plana geçti, bellek doldu) işler kaybolmasın:
// liste telefona yazılır, sayfa açılınca kaldığı yerden sürer. Yarıda kalan, durdurulan iş de listede kalır.
const SAVE = 'ktv2-jobs';
function saveJobs() {
  try { localStorage.setItem(SAVE, JSON.stringify(jobs.filter(j => ['wait', 'run', 'queued', 'refine', 'error'].includes(j.state)).map(j => ({ song: j.song, tries: j.tries, stage: j.stage || '', state: j.state, msg: j.state === 'error' ? j.msg || '' : undefined })))); } catch { }
}
function addJob(song, tries = 0, note = '', state = 'wait') {
  const el = document.createElement('div'); el.className = 'item';
  el.innerHTML = `<img src="${esc(song.thumb || ('https://i.ytimg.com/vi/' + song.id + '/mqdefault.jpg'))}" alt=""><div class="info"><div class="t">${esc(song.title)}</div><div class="s st">Bekliyor</div><div class="jbar"><i></i></div>` +
    `<div class="jact hidden" style="display:flex;gap:8px;margin-top:8px"><button class="main" style="font-size:14px;padding:8px 12px">↻ Tekrar dene</button><button style="font-size:14px;padding:8px 12px">✕ Kaldır</button></div></div>`;
  $('jobs').prepend(el);
  $('prepCard').classList.remove('hidden');
  const job = { song, state, el, tries };
  jobs.push(job);
  const [retry, drop] = el.querySelectorAll('.jact button');
  retry.onclick = () => {
    if (job.state !== 'error') return;
    keepAwake(true);   // dokunuşun içinde: ekranı açık tutma izni
    el.querySelector('.jact').classList.add('hidden');
    job.state = 'wait'; job.tries = 0; job.msg = ''; show(job, 'Bekliyor', 0); saveJobs(); runQueue();
  };
  drop.onclick = () => {
    if (job.state === 'run' || job.state === 'refine') return;
    jobs.splice(jobs.indexOf(job), 1); el.remove(); prepDel(song.id); saveJobs();
    if (!jobs.length) $('prepCard').classList.add('hidden');
  };
  if (note) show(job, note);
  saveJobs();
  if (state === 'wait') runQueue();
  return job;
}
// iş durdu: sebebi yazılır, "Tekrar dene" ve "Kaldır" düğmeleri çıkar (ayrılmış ses telefonda kalır, tekrar
// denenince baştan değil kaldığı yerden sürer)
function fail(job, msg) {
  job.state = 'error'; job.msg = msg;
  show(job, msg, null, 'bad');
  job.el.querySelector('.jact').classList.remove('hidden');
  saveJobs();
}
function show(job, text, p = null, cls = 'dim', stage = null) {
  const st = job.el.querySelector('.st'); st.className = 's st ' + cls;
  job.text = text;
  // çalışan işte geçen süre görünür: sayfanın donmadığı anlaşılır
  st.textContent = (job.state === 'run' || job.state === 'refine') && cls === 'dim' && job.t0 ? `${text} · ${mmss((performance.now() - job.t0) / 1000)}` + (job.away ? ' · ' + job.away : '') + (wakeFail ? ' · ' + wakeFail : '') : text;
  if (stage && job.stage !== stage) { job.stage = stage; saveJobs(); }
  if (cls === 'ok' && job.debug && !job.el.querySelector('.dl')) {
    const a = document.createElement('a'); a.href = '#'; a.className = 'dl'; a.textContent = '📤 Söz kaydını indir';
    a.style.cssText = 'display:inline-block;margin-top:6px;font-size:13px;color:var(--acc2)';
    a.onclick = e => {
      e.preventDefault();
      const url = URL.createObjectURL(new Blob([JSON.stringify(job.debug)], { type: 'application/json' }));
      const d = document.createElement('a'); d.href = url; d.download = `soz-kaydi-${job.song.id}.json`; document.body.appendChild(d); d.click(); d.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    };
    st.after(a);
  }
  if (p != null) job.el.querySelector('.jbar i').style.width = Math.round(100 * Math.min(1, Math.max(0, p))) + '%';
}

let running = false, wake = null, wakeFail = '';
// Ekranı açık tutma (ekran kilitlenince iPhone sayfayı durdurur, bazen tamamen kapatır):
// 1) tarayıcının kendi izni (Wake Lock); iPhone bunu bazen vermiyor (NotAllowedError) ya da yolda bırakıyor,
// 2) bu yüzden ayrıca görünmeyen, sessiz, döngüde oynayan küçük bir video (iPhone'da ekranı açık tutmanın bilinen yolu).
// İzin yalnızca bir dokunuşla alınabiliyorsa ekrana ilk dokunuşta yeniden istenir.
const TINY_MP4 = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMxbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAlt0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAAAAABAAAAAAHTbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABfm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAT5zdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAe/+EAFWdCwB7aewEQAAADABAAAAMAQPFi6gEABGjOPIAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAKoAAACqAAAAAYc3R0cwAAAAAAAAABAAAABAAAIAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAABAAAAAEAAAAkc3RzegAAAAAAAAAAAAAABAAAAo0AAAAJAAAACQAAAAkAAAAUc3RjbwAAAAAAAAABAAADYQAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjAuMTYuMTAwAAAACGZyZWUAAAKwbWRhdAAAAncGBf//c9xF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0xIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxIG1lPWhleCBzdWJtZT0yIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBzdGl0Y2hhYmxlPTEgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD00IGtleWludF9taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAADmWIhAX///8PRQABPf+AAAAABUGaIBf1AAAABUGaQBf1AAAABUGaYBX1';
let vid = null;
function videoAwake(on) {
  if (!on) { if (vid) vid.pause(); return Promise.resolve(true); }
  if (!vid) {
    vid = document.createElement('video');
    vid.muted = true; vid.defaultMuted = true; vid.loop = true; vid.playsInline = true;
    vid.setAttribute('muted', ''); vid.setAttribute('playsinline', ''); vid.setAttribute('aria-hidden', 'true');
    vid.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
    vid.src = TINY_MP4;
    document.body.appendChild(vid);
  }
  return vid.play().then(() => true, () => false);
}
async function keepAwake(on) {
  if (!on) {
    if (wake) { try { await wake.release(); } catch { } wake = null; }
    videoAwake(false); wakeFail = ''; return;
  }
  let native = !!wake, why = '';
  if (!wake && navigator.wakeLock && document.visibilityState === 'visible') {
    try {
      wake = await navigator.wakeLock.request('screen'); native = true;
      wake.addEventListener('release', () => { wake = null; if (running && document.visibilityState === 'visible') keepAwake(true); });
    } catch (err) { why = err && err.name || String(err); }
  }
  const v = await videoAwake(true);
  wakeFail = native || v ? '' : 'ekran açık tutulamadı' + (why ? ` (${why})` : '') + ' — ekrana bir kez dokun';
}
// sayfa kendiliğinden açılıp iş kendiliğinden başladıysa izin ancak bir dokunuşla alınır
document.addEventListener('pointerdown', () => { if (running && (!wake || !vid || vid.paused)) keepAwake(true); }, { capture: true, passive: true });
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
setInterval(() => { const j = jobs.find(x => x.state === 'run' || x.state === 'refine'); if (j && j.text && j.el.querySelector('.st').classList.contains('dim')) show(j, j.text); }, 1000);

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
        const t = tv(), order = [t.current?.id, ...t.queue.map(x => x.id)];
        const q = jobs.filter(j => j.state === 'queued');
        q.sort((a, b) => { const ia = order.indexOf(a.song.id), ib = order.indexOf(b.song.id); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
        job = q[0]; phase = 'B';
      }
      if (!job) break;
      job.state = phase === 'A' ? 'run' : 'refine';
      job.tries++;
      job.t0 = performance.now(); job.away = ''; saveJobs();
      try {
        if (phase === 'A') { await prepare(job); job.state = job.lyr?.found && job.lyr.lines?.length && !job.sameRec ? 'queued' : 'done'; if (job.state === 'done') { job.voc = null; prepDel(job.song.id); } }
        else { await refine(job); job.state = 'done'; prepDel(job.song.id); }
        job.tries = 0;
        setTimeout(() => window.ktv?.libraryChanged?.(), 20000);   // TV şarkıyı arşive yazınca listede görünsün
      } catch (err) {
        fail(job, 'Olmadı: ' + err.message); console.error(err);
        if (phase === 'B') tellLyricsFailed(job, err.message);   // şarkı TV sırasında: sözsüz kaldığını bilsin
      }
      saveJobs();
    }
  } finally { running = false; keepAwake(false); }
}

// ---------------------------------------------------------------- işçiler
function sepRun(pcm, rate, onProgress, save = null, vocalOnly = false) {
  return new Promise((ok, no) => {
    const w = new Worker('/app/sepworker.js', { type: 'module' });
    w.onmessage = e => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d);
      else { w.terminate(); d.type === 'done' ? ok(d) : no(new Error(d.message)); }
    };
    w.onerror = e => { w.terminate(); no(new Error(e.message || 'ayırma işçisi açılamadı')); };
    w.postMessage({ pcm, rate, save, vocalOnly }, [pcm]);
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

// ---------------------------------------------------------------- yarım kalan işin telefondaki kaydı
// Ayrılmış ses telefona (tarayıcının diskine) yazılır. Sayfa kapanıp açılırsa (ekran kilitlendi, Safari arka
// plana geçti) iş baştan değil kaldığı yerden sürer: TV'ye gönderme ya da sözlerin eşleştirilmesi.
// TV'ye gönderilecek 100 MB'lık ses de bellekten değil diskteki bu kopyadan gönderilir.
const PREP = 'ktv2-prep';
const pkey = (id, k) => `/prep/${encodeURIComponent(id)}/${k}`;
async function prepPut(id, k, body) { try { const c = await caches.open(PREP); await c.put(pkey(id, k), new Response(body)); return true; } catch { return false; } }
async function prepGet(id, k) { try { const c = await caches.open(PREP); return (await c.match(pkey(id, k))) || null; } catch { return null; } }
async function prepDel(id, only = null) {
  try {
    const c = await caches.open(PREP), pre = `/prep/${encodeURIComponent(id)}/`;
    for (const r of await c.keys()) { const p = new URL(r.url).pathname; if (p.startsWith(pre) && (!only || p === pre + only)) await c.delete(r); }
  } catch { }
}
async function prepMeta(id) { const r = await prepGet(id, 'meta'); return r ? r.json().catch(() => null) : null; }
const putMeta = (id, m) => prepPut(id, 'meta', JSON.stringify(m));

function upload(job, id, body) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api/prepared/upload?id=' + id);
    x.upload.onprogress = e => show(job, `Ses TV'ye gönderiliyor: %${Math.round(100 * e.loaded / (e.total || 1))}`, 0.4 + 0.05 * e.loaded / (e.total || 1), 'dim', 'upload');
    x.onload = () => x.status === 200 ? ok() : no(new Error('gönderilemedi ' + x.status));
    x.onerror = () => no(new Error('ses TV\'ye gönderilemedi (bağlantı koptu)'));
    x.send(body);
  });
}

async function prepare(job) {
  const s = job.song, t0 = performance.now();
  const qs = `id=${s.id}&title=${encodeURIComponent(s.title)}&channel=${encodeURIComponent(s.channel)}&duration=${s.duration || 0}&lid=${s.lid || 0}`;
  let lyricsP = null;
  try { const st = await api('/api/pstate'); tvCaps = { vocalOnly: !!st.vocalOnly, library: !!st.library }; } catch { }

  // şarkı TV box'taki arşivde: hemen hazır (indirme, vokal ayırma ve söz eşleştirme yeniden yapılmaz)
  if (tvCaps.library) {
    const h = await api('/api/library/has?id=' + encodeURIComponent(s.id)).catch(() => ({}));
    if (h.has) {
      const add = await api('/api/library/queue?' + new URLSearchParams({ id: s.id, singer: s.singer || '', mode: s.mode || 'end', force: 1, cid: CID }), { method: 'POST' });
      job.lyr = null; job.sameRec = true; job.place = add.added;
      const where = add.added === 0 ? 'TV\'de sırası geldi' : `TV'de ${add.added}. sırada`;
      show(job, `Hazır: ${where} · 📚 arşivden (vokal ayırma ve sözler daha önce yapılmıştı) · ${Math.round((performance.now() - t0) / 1000)} sn`, 1, 'ok');
      await prepDel(s.id);
      window.ktv?.refresh?.();
      return;
    }
  }

  // 0. daha önce ayrılmış ses telefonda varsa (sayfa yarıda kapanmıştı) indirme ve ayırma atlanır
  let meta = await prepMeta(s.id), voc16 = null, wav = null;
  if (meta) {
    const vr = await prepGet(s.id, 'voc');
    if (vr && (meta.uploaded || await prepGet(s.id, 'wav'))) {
      voc16 = new Float32Array(await vr.arrayBuffer());
      show(job, 'Daha önce ayrılan ses telefonda bulundu, kaldığı yerden sürüyor…', 0.4, 'dim', 'resume');
    } else meta = null;
  }
  if (!meta) {
    // 1. TV box sesi indirir ve çözer; sözler aynı anda aranır
    show(job, 'TV box şarkıyı indiriyor…', 0, 'dim', 'fetch');
    await api('/api/fetch?' + qs, { method: 'POST' });
    lyricsP = api('/api/plyrics?' + qs).catch(() => ({ found: false }));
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
    await prepDel(s.id);
    // TV 2.0.15+: yalnızca vokal gönderilir (TV müziği "şarkı − vokal" diye kendisi çıkarır: yarı boyut, yarı bellek)
    const sep = await sepRun(pcm, rate, d => show(job, d.stage === 'model' ? `Ayırma modeli TV'den geliyor (ilk sefer): %${Math.round(d.p * 100)}` : `Vokal ayrılıyor: %${Math.round(d.p * 100)}`, 0.2 + 0.18 * d.p),
      { cache: PREP, key: new URL(pkey(s.id, 'wav'), location.href).href }, tvCaps.vocalOnly);
    voc16 = sep.voc16; wav = sep.saved ? null : sep.wav;
    meta = { songMs: sep.songMs, energy: Array.from(sep.energy, x => +x.toPrecision(4)), sepInfo: `ayırma ${(sep.sepMs / 1000).toFixed(1)} sn (${sep.device === 'webgpu' ? 'ekran kartı' : 'işlemci'})`, uploaded: false, added: false };
    // telefona yaz: sayfa kapanırsa buradan sürer (gönderilecek ses işçi tarafından zaten diske yazıldı)
    // yer yoksa kayıtsız sürer (sayfa kapanırsa baştan başlar)
    if (sep.saved) { if (!(await prepPut(s.id, 'voc', voc16) && await putMeta(s.id, meta))) await prepDel(s.id, 'meta'); }
  }
  if (!lyricsP) lyricsP = api('/api/plyrics?' + qs).catch(() => ({ found: false }));

  // 3. sesi TV'ye gönder: diskteki kopyadan (bellekteki 100 MB bırakılır); kayıt yoksa bellekten, kopyasız
  if (!meta.uploaded) {
    let body = wav;
    if (!body) { const wr = await prepGet(s.id, 'wav'); if (wr) body = await wr.blob(); }
    if (!body) throw new Error('ayrılan ses bulunamadı');
    show(job, 'Ses TV\'ye gönderiliyor…', 0.4, 'dim', 'upload');
    await upload(job, s.id, body);
    body = null; wav = null;
    meta.uploaded = true; await putMeta(s.id, meta); await prepDel(s.id, 'wav');
  }

  // 4. sözler
  const lyr = await lyricsP;
  job.lyr = lyr; job.voc = voc16; job.songMs = meta.songMs; job.sepInfo = meta.sepInfo;
  if (lyr.found && lyr.lines?.length) {
    const { db } = regions(job.voc);
    job.db = db;
    job.onsets = phraseOnsets(db).onsets;
  }
  // TV boşsa ya da "▶ Şimdi" denildiyse şarkı eklenir eklenmez çalar: o zaman sözler Whisper'la
  // vokalle karşılaştırılmadan TV'ye gitmez (dosyanın zamanları kayda uymayabilir, ör. Sevdan Bir Ateş:
  // dosyada sözler 1:08'de, şarkıda vokal 0:35'te başlıyor). Sıradaki şarkılarda Whisper sonradan çalışır.
  // TV 2.0.16: hiçbir şarkı kendiliğinden çalmaz (yönetici ▶ Başlat'a basar, sözler bitmeden basamaz):
  // şarkı hemen sıraya girer, sözler sonra eşleştirilir.
  job.firstWhisper = false;
  let res = null;
  if (job.firstWhisper) {
    res = await whisperLines(job, 'Şarkı hemen çalacak: sözler önce vokalle karşılaştırılıyor');
  }
  // Söz dosyasının kendi zamanları bu kayda uymayabilir: TV'ye yalnızca sesle eşleştirilmiş satırlar gider.
  // Sırada bekleyen şarkının satırları eşleştirme bitince gider (çalarken gelirse de hemen ekrana çıkar).
  const lines = res ? res.lines : [];
  if (meta.added && !res) {
    // şarkı zaten TV sırasına girmişti (sayfa ondan sonra kapandı): yalnızca sözler kaldı
    job.place = -2; job.sameRec = false;
    show(job, `TV sırasında · sözler sesle eşleştirilecek · ${job.sepInfo}`, 0.5, 'ok', 'queued');
    job.totalA = meta.totalA || Math.round((performance.now() - t0) / 1000);
    return;
  }
  const addBody = JSON.stringify({
    id: s.id, title: s.title, channel: s.channel, duration: s.duration || 0, singer: s.singer || '', mode: s.mode || 'end', cid: CID, lid: s.lid || 0,
    rate: 44100, songMs: meta.songMs, artist: lyr.artist || '', track: lyr.track || '', lines,
    lyricsPending: !!(lyr.found && lyr.lines?.length) && !res,
    energy: meta.energy, debug: job.debug ? JSON.stringify(job.debug) : ''
  });
  const addReq = () => api('/api/prepared/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: addBody });
  let add;
  try { add = await addReq(); }
  catch (err) {
    // yalnızca vokal gönderildi ama TV şarkının kendisini silmiş (arada başka şarkılar indirildi): yeniden indirip dener
    if (!/bulunamadı/.test(err.message)) throw err;
    show(job, 'TV box şarkıyı yeniden indiriyor…', 0.46, 'dim', 'fetch');
    await api('/api/fetch?' + qs, { method: 'POST' });
    for (;;) { const st = await api('/api/fetch?id=' + s.id); if (st.state === 'done') break; if (st.state === 'error') throw new Error('TV indiremedi: ' + st.message); await sleep(700); }
    add = await addReq();
  }
  job.place = add.place;
  job.sameRec = !!res;     // sözler zaten Whisper'la yerleşti: sonradan iyileştirme gerekmez
  job.totalA = Math.round((performance.now() - t0) / 1000);
  meta.added = true; meta.totalA = job.totalA; meta.lyr = lyr; await putMeta(s.id, meta);
  if (res) {
    const where = add.place === 0 ? 'TV\'de sırası geldi' : `TV'de ${add.place}. sırada`;
    show(job, `Hazır: ${where} · ${res.info} · ${job.sepInfo} · ${job.totalA} sn`, 1, 'ok');
    job.voc = null; job.db = null;
    window.ktv?.refresh?.();
    return;
  }
  const where = add.place === 0 ? 'TV\'de sırası geldi' : `TV'de ${add.place}. sırada`;
  if (lyr.found && lyr.lines?.length) show(job, `${where} · sözler sesle eşleştirilecek · ${job.sepInfo}`, 0.5, 'ok', 'queued');
  else show(job, `Hazır: ${where} · söz bulunamadı (yalnızca müzik) · ${job.sepInfo}`, 1, 'ok');
  window.ktv?.refresh?.();
}

// Sözlerin dili (Whisper'a söylenir)
const langOf = lines => {
  const t = lines.map(l => l[1]).join(' ');
  if (/[\u0600-\u06FF]/.test(t)) return 'ar';
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  return looksTurkish(lines) ? 'tr' : 'en';
};

/**
 * Sözler sırasıyla Whisper'a verilir (asrworker.js sequentialAlign): şarkıda parça parça ilerlenir, her parçada
 * sıradaki satırlardan hangilerinin söylendiği sesle ölçülür ve saniyeleri bulunur. Whisper'ın kendi yazdığı hiçbir
 * şey ekrana çıkmaz; yalnızca söz dosyasındaki satırlar. Duyulamayan satırlar komşularının arasına, vokal olan yere konur.
 * Dönüş: { lines, info } ya da null (Whisper bu telefonda çok yavaşsa; ekranda söylenir).
 */
async function whisperLines(job, title = 'Sözler vokalle eşleştiriliyor') {
  const lyr = job.lyr, voc = job.voc;
  show(job, 'Kelime okuyucu açılıyor…', 0.52, 'dim', 'asr-load');
  try { await asrAsk({ type: 'load' }); }
  catch (err) { asrReset(); throw new Error('kelime okuyucu: ' + err.message); }
  const { db } = regions(voc);
  const onsets = job.onsets || phraseOnsets(db).onsets;
  const ta = performance.now();
  show(job, `${title}: %0`, 0.55, 'dim', 'asr-align');
  // 2 dakika (yalnızca sayfanın gerçekten çalıştığı süre) hiç ilerleme olmazsa Whisper bu telefonda çok yavaş demektir
  let active = 0, tick = performance.now(), guard, lastFrac = 0;
  const slow = new Promise((_, no) => { guard = setInterval(() => {
    const now = performance.now(), gap = now - tick; tick = now;
    if (gap < 3000 && document.visibilityState === 'visible') active += gap;
    if (active > 120000) no(new Error('slow'));
  }, 1000); });
  let al;
  try {
    al = await Promise.race([asrAsk({ type: 'salign', voc: voc.slice(), lines: lyr.lines, onsets, db: Array.from(db), lang: langOf(lyr.lines) },
      d => { if (d.frac != null && d.frac > lastFrac) { lastFrac = d.frac; active = 0; show(job, `${title}: %${Math.round(100 * d.frac)}`, 0.55 + 0.44 * d.frac); tellProgress(job, d.frac); } }), slow]);
  } catch (err) {
    clearInterval(guard); asrReset();
    if (err.message === 'slow') { job.slowAt = Math.round(100 * lastFrac); return null; }
    throw new Error('sözleri sesle eşleştirme: ' + err.message);
  }
  clearInterval(guard);
  asrReset();   // okuyucu kapanır: bellek boşalır
  // [ms, metin, nasıl]  nasıl: 'hiz' sesle eşleşti, 'ara' duyulamadı, komşularının arasına kondu
  const lines = al.lines.map(l => [l[0], l[1], l[4] === 'h' ? 'hiz' : 'ara']);
  window.__ktv2 = { al };
  // söz kaydı: her parçada verilen karar (sorun olursa bu dosya gönderilir)
  job.debug = { v: 3, at: new Date().toISOString(), song: job.song, file: { artist: lyr.artist, track: lyr.track, lines: lyr.lines }, align: al.logs, lines: al.lines, ms: Math.round(al.ms) };
  const nH = lines.filter(l => l[2] === 'hiz').length, nA = lines.length - nH;
  const info = !lines.length ? 'sözler bu kayıtta bulunamadı (söz dosyası başka bir şarkıya ait olabilir)'
    : `${lines.length} satır yerleşti: ${nH} satır sesle eşleşti` + (nA ? `, ${nA} satır duyulamadı, sırasıyla arasına kondu` : '') +
      ` · ilk satır ${mmss(lines[0][0] / 1000)} · sözler ${Math.round((performance.now() - ta) / 1000)} sn`;
  return { lines, info };
}

// Sözler eşleşirken TV'ye ne kadarının bittiği söylenir (TV'de ve telefonlarda "Sözler hazırlanıyor %86")
function tellProgress(job, frac) {
  const now = Date.now();
  if (now - (job.toldAt || 0) < 4000) return;
  job.toldAt = now;
  api('/api/prepared/add', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.song.id, progressOnly: true, p: Math.round(100 * frac) }) }).catch(() => {});
}
// Sözler eşleştirilemedi: TV şarkıyı sonsuza dek beklemesin (yönetici "sözsüz başlatılsın mı?" diye sorulur)
function tellLyricsFailed(job, why) {
  return api('/api/prepared/add', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.song.id, linesOnly: true, failed: true, why, lines: [] }) }).catch(() => {});
}

async function refine(job) {
  const s = job.song;
  if (!job.lyr || !job.voc) {
    // sayfa yeniden açılmıştı: ayrılmış vokal ve söz dosyası telefondaki kayıttan
    const meta = await prepMeta(s.id), vr = meta && await prepGet(s.id, 'voc');
    if (!meta || !vr || !meta.lyr) throw new Error('sözler eşleştirilemedi: sayfa yeniden açıldı ve ayrılmış ses telefonda bulunamadı');
    job.lyr = meta.lyr; job.voc = new Float32Array(await vr.arrayBuffer()); job.sepInfo = meta.sepInfo; job.totalA = meta.totalA; job.onsets = null;
  }
  const lyr = job.lyr;
  const res = await whisperLines(job);
  if (!res) {
    await tellLyricsFailed(job, 'yavaş');
    show(job, `Hazır: ${job.place === 0 ? "TV'de sırası geldi" : 'TV sırasında'} · sözler eklenemedi: kelime okuma bu telefonda çok yavaş (%${job.slowAt}'de 2 dakika ilerlemedi) · ${job.sepInfo}`, 1, 'ok');
    job.voc = null; return;
  }
  const add = await api('/api/prepared/add', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: s.id, linesOnly: true, artist: lyr.artist || '', track: lyr.track || '', lines: res.lines, debug: job.debug ? JSON.stringify(job.debug) : '' })
  });
  const where = add.place === 0 ? 'TV\'de sırası geldi' : add.place > 0 ? `TV'de ${add.place}. sırada` : 'TV\'de çalındı';
  show(job, `Hazır: ${where} · ${res.info} · ${job.sepInfo} · sıraya girme ${job.totalA} sn`, 1, 'ok');
  job.voc = null; job.db = null;
  window.ktv?.refresh?.();
}

// sayfa açılışı: yarım kalan işleri sürdür, modelleri boşta indir
const STAGE = { fetch: 'TV\'nin şarkıyı indirmesi', separate: 'vokal ayırma', save: 'sesi kaydetme', upload: 'sesi TV\'ye gönderme', resume: 'devam', 'asr-load': 'sözleri eşleştirme', 'asr-align': 'sözleri eşleştirme', queued: 'sözleri eşleştirme' };
try {
  const saved = JSON.parse(localStorage.getItem(SAVE) || '[]');
  let resume = false;
  for (const j of saved) {
    if (j.state === 'error') fail(addJob(j.song, j.tries, '', 'error'), j.msg || 'Yarıda kaldı.');
    else if (j.tries >= 3) {
      fail(addJob(j.song, j.tries, '', 'error'), `Durduruldu: iş ${j.tries} kez yarıda kaldı (${STAGE[j.stage] || j.stage || 'hazırlık'} sırasında). Ekran kapandı ya da Safari arka plana geçti. Telefonun Otomatik Kilit'ini "Asla" yapıp Tekrar dene.`);
    } else if (j.state === 'queued' || j.state === 'refine') {
      // şarkı TV sırasında; sözler eşleştirilecek (ayrılmış vokal telefonda kayıtlı)
      addJob(j.song, j.tries, 'Sayfa yeniden açıldı: sözler eşleştirilecek…', 'queued'); resume = true;
    } else addJob(j.song, j.tries, 'Sayfa yeniden açıldı (ekran kapanmış ya da Safari arka plana geçmiş olabilir), kaldığı yerden sürüyor…');
  }
  // listede olmayan şarkıların telefondaki kayıtları silinir
  caches.open(PREP).then(async c => {
    const keep = new Set(saved.map(j => `/prep/${encodeURIComponent(j.song.id)}/`));
    for (const r of await c.keys()) { const p = new URL(r.url).pathname; if (![...keep].some(k => p.startsWith(k))) await c.delete(r); }
  }).catch(() => { });
  if (resume) runQueue();
} catch { }
setTimeout(prefetchModels, 1500);
pollAssets();
if (jobs.length) $('prepCard').classList.remove('hidden');

