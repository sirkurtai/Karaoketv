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
const PAGE = 'S12';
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
const ACTIVE = ['wait', 'run', 'queued', 'refine', 'error'];
function saveJobs() {
  try { localStorage.setItem(SAVE, JSON.stringify(jobs.filter(j => ACTIVE.includes(j.state)).map(j => ({ song: j.song, tries: j.tries, stage: j.stage || '', state: j.state, msg: j.state === 'error' ? j.msg || '' : undefined, tk: j.takeover || undefined })))); } catch { }
  beatSoon();
}
function addJob(song, tries = 0, note = '', state = 'wait', takeover = null) {
  const el = document.createElement('div'); el.className = 'item';
  el.innerHTML = `<img src="${esc(song.thumb || ('https://i.ytimg.com/vi/' + song.id + '/mqdefault.jpg'))}" alt=""><div class="info"><div class="t">${esc(song.title)}</div><div class="s st">Bekliyor</div><div class="jbar"><i></i></div>` +
    `<div class="jact hidden" style="display:flex;gap:8px;margin-top:8px"><button class="main" style="font-size:14px;padding:8px 12px">↻ Tekrar dene</button><button style="font-size:14px;padding:8px 12px">✕ Kaldır</button></div></div>`;
  $('jobs').prepend(el);
  $('prepCard').classList.remove('hidden');
  const job = { song, state, el, tries, takeover };
  // devralınan iş öne: o şarkı daha önce istenmişti
  if (takeover) jobs.unshift(job); else jobs.push(job);
  if (takeover) {
    const tag = document.createElement('div'); tag.className = 's'; tag.style.cssText = 'color:var(--acc2);font-size:13px';
    tag.textContent = `📲 Devraldın · başlatan: ${takeover.fromWho || 'başka bir telefon'}` + (song.forWho && song.forWho !== takeover.fromWho ? ` · isteyen: ${song.forWho}` : '');
    el.querySelector('.t').after(tag);
  }
  const [retry, drop] = el.querySelectorAll('.jact button');
  retry.onclick = () => {
    if (job.state !== 'error') return;
    keepAwake(true);   // dokunuşun içinde: ekranı açık tutma izni
    el.querySelector('.jact').classList.add('hidden');
    job.state = 'wait'; job.tries = 0; job.msg = ''; show(job, 'Bekliyor', 0); saveJobs(); runQueue();
  };
  drop.onclick = () => {
    if (job.state === 'run' || job.state === 'refine') return;
    if (job.state === 'taken') { jobs.splice(jobs.indexOf(job), 1); el.remove(); if (!jobs.length) $('prepCard').classList.add('hidden'); return; }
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
  if (p != null) { job.p = Math.min(1, Math.max(0, p)); job.el.querySelector('.jbar i').style.width = Math.round(100 * job.p) + '%'; }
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

// ---------------------------------------------------------------- telefonlar arasında iş paylaşımı (TV 2.0.18)
// Sayfa birkaç saniyede bir TV'ye ne hazırladığını söyler. Yönetici bütün telefonlarınkini görür, diğerleri yalnızca
// kendininkini. Bir telefon 1 dakika susarsa (ekran kilitlendi, Safari kapandı, şarj bitti) yöneticinin telefonu işi
// kendiliğinden devralır; sözlerin eşleştirilmesi o telefonun bitirdiği son parçadan sürer.
// Yönetici "📲 Ben hazırlayayım" ile istediği işi hemen de devralabilir. İşi devredilen telefon durur.
let beatBusy = false, beatTimer = null, beatAgain = false, others = [], tvPrep = false, claiming = new Set();
// kayıtlı ad (2.0.19: herkes fotoğraf ve adıyla kayıt olur); eski TV'de kumandaya yazılan ad
const myName = () => { const n = window.ktv?.name?.(); if (n) return n.slice(0, 40); try { return (localStorage.getItem('singer') || '').trim().slice(0, 40); } catch { return ''; } };
const amAdmin = () => !!window.ktv?.state?.()?.me?.admin;
function beatSoon() { clearTimeout(beatTimer); beatTimer = setTimeout(beatNow, 300); }
async function beatNow() {
  if (beatBusy) { beatAgain = true; return; }
  beatBusy = true; clearTimeout(beatTimer);
  try {
    const list = jobs.filter(j => ACTIVE.includes(j.state)).map(j => {
      const o = { id: j.song.id, state: j.state, p: Math.round(100 * (j.p || 0)), text: j.text || '', hand: !!j.song.hand,
        song: { title: j.song.title, channel: j.song.channel, duration: j.song.duration || 0, thumb: j.song.thumb || '', singer: j.song.singer || '', mode: j.song.mode || 'end', lid: j.song.lid || 0, forCid: j.song.forCid || '', forWho: j.song.forWho || '', hand: j.song.hand || '' } };
      if (j.lyr?.found && j.lyr.lines?.length && !j.lyrSent) o.lyr = { artist: j.lyr.artist || '', track: j.lyr.track || '', lines: j.lyr.lines };
      return o;
    });
    const r = await api('/api/prep/beat?cid=' + encodeURIComponent(CID), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: myName(), jobs: list }) });
    tvPrep = true;
    for (const o of list) if (o.lyr) { const j = jobs.find(x => x.song.id === o.id); if (j) j.lyrSent = true; }
    for (const t of r.taken || []) { const j = jobs.find(x => x.song.id === t.id && ACTIVE.includes(x.state)); if (j) takenAway(j, t.by, t.done); }
    for (const id of r.done || []) { const j = jobs.find(x => x.song.id === id && (x.state === 'queued')); if (j) { j.state = 'done'; j.voc = null; show(j, 'Hazır: sözler TV\'ye ulaştı', 1, 'ok'); prepDel(id); saveJobs(); } }
    others = r.jobs || [];
    renderOthers();
    autoTakeOver();
  } catch { /* eski TV (2.0.17 ve öncesi) bunu bilmez: paylaşım olmadan sürer */ }
  finally {
    beatBusy = false;
    if (beatAgain) { beatAgain = false; beatTimer = setTimeout(beatNow, 300); }
    else beatTimer = setTimeout(beatNow, document.visibilityState === 'visible' ? 5000 : 15000);
  }
}

// Bu telefonun işi başka telefona (yöneticiye) geçti: burada durur
let stopCur = null;
function takenAway(job, by, finished) {
  const wasRunning = job.state === 'run' || job.state === 'refine';
  job.state = 'taken'; job.cancelled = true; job.voc = null;
  job.takenBy = by || 'Yönetici';
  if (wasRunning) stopCur?.();
  job.el.querySelector('.jact').classList.add('hidden');
  show(job, finished ? `Hazır: ${job.takenBy} hazırladı` : `📲 ${job.takenBy} devraldı, hazırlık onun telefonunda sürüyor`, finished ? 1 : null, finished ? 'ok' : 'dim');
  prepDel(job.song.id);
  saveJobs();
}
const isTaken = err => err && err.message === 'TAKEN';
const chk = job => { if (job.cancelled) throw new Error('TAKEN'); };

// Yönetici: diğer telefonların işleri. Diğerleri: kendi isteği olup yöneticiye geçen işler.
function renderOthers() {
  const admin = amAdmin();
  // kendi isteğim yöneticide sürüyor: satırımda ilerlemesi görünür; bitince "hazır"
  for (const j of jobs.filter(x => x.state === 'taken')) {
    const o = others.find(x => x.id === j.song.id && x.cid !== CID);
    if (o) show(j, `📲 ${j.takenBy} devraldı: ${o.text || 'hazırlanıyor'}`, o.p / 100);
    else { j.state = 'done'; show(j, `Hazır: ${j.takenBy} hazırladı`, 1, 'ok'); }
  }
  let box = $('otherJobs');
  const list = admin ? others.filter(o => o.cid !== CID) : [];
  if (!list.length) { if (box) box.remove(); if (!jobs.length) $('prepCard').classList.add('hidden'); return; }
  if (!box) {
    if (!$('otherCss')) {
      // kendi işlerimin listesiyle (#jobs) aynı görünüm
      const st = document.createElement('style'); st.id = 'otherCss';
      st.textContent = '#otherJobs .info{text-align:left;margin-top:0;font-size:14px;color:var(--text);min-height:0}#otherJobs .s{white-space:normal}' +
        '#otherJobs .s.dim{color:var(--muted)}#otherJobs .s.bad{color:#ff6b6b}';
      document.head.appendChild(st);
    }
    box = document.createElement('div'); box.id = 'otherJobs';
    box.innerHTML = '<div class="sec" style="margin-top:10px"><span>👥 Diğer telefonlarda hazırlananlar</span></div><div class="lst"></div>';
    $('prepCard').appendChild(box);
  }
  $('prepCard').classList.remove('hidden');
  const key = JSON.stringify(list.map(o => [o.id, o.state, o.p, o.text, o.who, o.silentSec >= 15, o.stale]));
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.querySelector('.lst').innerHTML = list.map(o => {
    const s = o.song || {}, who = o.who || 'bir telefon';
    const quiet = o.stale ? `<div class="s bad">⚠ Bu telefondan ${Math.round(o.silentSec / 60) || 1} dakikadır haber yok: sen devralıyorsun</div>`
      : o.silentSec >= 15 ? `<div class="s bad">⚠ Bu telefondan ${o.silentSec} sn'dir haber yok (1 dakika olursa sen devralırsın)</div>` : '';
    const st = o.state === 'error' ? `<div class="s bad">Durdu: ${esc(o.text)}</div>` : `<div class="s dim">${esc(o.text || 'Bekliyor')}</div>`;
    return `<div class="item"><img src="${esc(s.thumb || ('https://i.ytimg.com/vi/' + o.id + '/mqdefault.jpg'))}" alt=""><div class="info">` +
      `<div class="t">${esc(s.title || o.id)}</div><div class="s">📱 ${esc(who)}${s.singer ? ' · 🎤 ' + esc(s.singer) : ''}</div>${st}${quiet}` +
      `<div class="jbar"><i style="width:${o.p || 0}%"></i></div>` +
      `<div style="margin-top:8px"><button class="main" style="font-size:14px;padding:8px 12px" data-take="${esc(o.id)}">📲 Ben hazırlayayım</button></div></div></div>`;
  }).join('');
  box.querySelectorAll('[data-take]').forEach(b => b.onclick = () => {
    const o = others.find(x => x.id === b.dataset.take); if (!o) return;
    if (!confirm(`"${o.song?.title || o.id}" şu an başka bir telefonda hazırlanıyor (📱 ${o.who || 'isimsiz'}).\nSen devralırsan o telefon durur, iş senin telefonunda sürer.\nDevralınsın mı?`)) return;
    keepAwake(true);   // dokunuşun içinde: ekranı açık tutma izni
    takeOver(o);
  });
}

// Yönetici sayfası açık ve öndeyse 1 dakikadır susan telefonun işi kendiliğinden devralınır
function autoTakeOver() {
  if (!amAdmin() || document.visibilityState !== 'visible') return;
  for (const o of others) if (o.cid !== CID && o.stale && o.state !== 'error') takeOver(o, true);
}

async function takeOver(o, auto = false) {
  if (claiming.has(o.id) || jobs.some(j => j.song.id === o.id && ACTIVE.includes(j.state))) return;
  claiming.add(o.id);
  try {
    const r = await api(`/api/prep/claim?cid=${encodeURIComponent(CID)}&id=${encodeURIComponent(o.id)}&name=${encodeURIComponent(myName())}`, { method: 'POST' });
    const s = r.song || o.song || {};
    const song = { id: r.id, title: s.title, channel: s.channel, duration: s.duration || 0, thumb: s.thumb, singer: s.singer || '', mode: s.mode || 'end', lid: s.lid || 0, forCid: r.forCid || '', forWho: r.forWho || '', hand: s.hand || '' };
    const tk = { fromWho: r.takenFromWho || o.who || '', phase: r.phase };
    const job = addJob(song, 0, r.phase === 'B' ? 'Devralındı: sözler eşleştirilecek…' : 'Devralındı: hazırlanacak…', r.phase === 'B' ? 'queued' : 'wait', tk);
    if (r.lyr) { job.lyrFile = r.lyr; job.lyrSent = true; }
    job.ckpt = r.ckpt || null;
    window.ktv?.toast?.(`📲 "${song.title}" artık senin telefonunda hazırlanıyor` + (auto ? ' (öbür telefondan 1 dakikadır haber yoktu)' : ''));
    others = others.filter(x => x.id !== o.id); renderOthers();
    runQueue();
  } catch (err) { window.ktv?.toast?.('Devralınamadı: ' + err.message, true); }
  finally { claiming.delete(o.id); }
}

// Önce bütün şarkılar hızlıca hazırlanıp TV sırasına girer (indirme + vokal ayırma + gönderme,
// sözler dosyadaki zamanlarla şarkıcının cümle başlarına oturtulmuş olarak). Sözleri Whisper ile
// iyileştirme ondan sonra, çalan / sıradaki şarkı önce olmak üzere yapılır ve TV'ye sonradan gider.
async function runQueue() {
  if (running) return;
  running = true; keepAwake(true);
  try {
    for (;;) {
      await beatNow().catch(() => { });   // bu arada iş başka telefona geçtiyse burada öğrenilir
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
        if (isTaken(err) || job.state === 'taken') { asrReset(); continue; }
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
    stopCur = () => { w.terminate(); no(new Error('TAKEN')); };
    w.onmessage = e => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d);
      else { stopCur = null; w.terminate(); d.type === 'done' ? ok(d) : no(new Error(d.message)); }
    };
    w.onerror = e => { stopCur = null; w.terminate(); no(new Error(e.message || 'ayırma işçisi açılamadı')); };
    w.postMessage({ pcm, rate, save, vocalOnly }, [pcm]);
  });
}

let asrW = null, asrReady = false;
function asrAsk(msg, onProgress) {
  if (!asrW) { asrW = new Worker('/app/asrworker.js', { type: 'module' }); asrReady = false; }
  return new Promise((ok, no) => {
    stopCur = () => { asrReset(); no(new Error('TAKEN')); };
    asrW.onmessage = e => { const d = e.data; if (d.type === 'progress' || d.type === 'ckpt') onProgress?.(d); else if (d.type === 'error') { stopCur = null; no(new Error(d.message)); } else { stopCur = null; ok(d); } };
    asrW.onerror = e => { stopCur = null; no(new Error(e.message || 'okuma işçisi açılamadı')); };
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
    stopCur = () => { x.abort(); no(new Error('TAKEN')); };
    x.open('PUT', '/api/prepared/upload?id=' + id);
    x.upload.onprogress = e => show(job, `Ses TV'ye gönderiliyor: %${Math.round(100 * e.loaded / (e.total || 1))}`, 0.4 + 0.05 * e.loaded / (e.total || 1), 'dim', 'upload');
    x.onload = () => { stopCur = null; x.status === 200 ? ok() : no(new Error('gönderilemedi ' + x.status)); };
    x.onerror = () => { stopCur = null; no(new Error('ses TV\'ye gönderilemedi (bağlantı koptu)')); };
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
      chk(job);
      const add = await api('/api/library/queue?' + new URLSearchParams({ id: s.id, singer: s.singer || '', mode: s.mode || 'end', force: 1, cid: s.forCid || CID }), { method: 'POST' });
      job.lyr = null; job.sameRec = true; job.place = add.added;
      const where = add.added === 0 ? 'TV\'de sırası geldi' : `TV'de ${add.added}. sırada`;
      const tvSong = [add.current, ...(add.queue || [])].find(x => x && x.id === s.id);
      const noLyr = tvSong && (tvSong.lyr === 'none' || tvSong.lyr === 'failed');
      show(job, `Hazır: ${where} · 📚 arşivden ` + (noLyr ? '· sözü yok' : '(vokal ayırma ve sözler daha önce yapılmıştı)') + ` · ${Math.round((performance.now() - t0) / 1000)} sn`, 1, 'ok');
      if (noLyr) offerLyrics(job);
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
      chk(job);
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
    chk(job);

    // 2. vokal ayırma (ayrı işçide; bitince bellek boşalır)
    show(job, 'Vokal ayrılıyor…', 0.2, 'dim', 'separate');
    await prepDel(s.id);
    // TV 2.0.15+: yalnızca vokal gönderilir (TV müziği "şarkı − vokal" diye kendisi çıkarır: yarı boyut, yarı bellek)
    const sep = await sepRun(pcm, rate, d => show(job, d.stage === 'model' ? `Ayırma modeli TV'den geliyor (ilk sefer): %${Math.round(d.p * 100)}` : `Vokal ayrılıyor: %${Math.round(d.p * 100)}`, 0.2 + 0.18 * d.p),
      { cache: PREP, key: new URL(pkey(s.id, 'wav'), location.href).href }, tvCaps.vocalOnly);
    chk(job);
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
    chk(job);
    show(job, 'Ses TV\'ye gönderiliyor…', 0.4, 'dim', 'upload');
    await upload(job, s.id, body);
    body = null; wav = null;
    meta.uploaded = true; await putMeta(s.id, meta); await prepDel(s.id, 'wav');
  }

  // 4. sözler
  const lyr = await lyricsP;
  chk(job);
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
    id: s.id, title: s.title, channel: s.channel, duration: s.duration || 0, singer: s.singer || '', mode: s.mode || 'end', cid: s.forCid || CID, lid: s.lid || 0,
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
  else { show(job, `Hazır: ${where} · söz bulunamadı · ${job.sepInfo}`, 1, 'ok'); offerLyrics(job); }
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
  catch (err) { asrReset(); if (isTaken(err)) throw err; throw new Error('kelime okuyucu: ' + err.message); }
  chk(job);
  const { db } = regions(voc);
  const onsets = job.onsets || phraseOnsets(db).onsets;
  const ta = performance.now();
  // başka telefonun (ya da bu sayfanın önceki açılışının) bitirdiği parçalar: oradan sürer
  const ck = job.ckpt && job.ckpt.n === lyr.lines.filter(l => l[1] && l[1].trim()).length ? job.ckpt : null;
  let lastFrac = ck ? ck.frac || 0 : 0;
  show(job, ck ? `${title}: kaldığı yerden sürüyor (%${Math.round(100 * lastFrac)})` : `${title}: %0`, 0.55 + 0.44 * lastFrac, 'dim', 'asr-align');
  // 2 dakika (yalnızca sayfanın gerçekten çalıştığı süre) hiç ilerleme olmazsa Whisper bu telefonda çok yavaş demektir
  let active = 0, tick = performance.now(), guard;
  const slow = new Promise((_, no) => { guard = setInterval(() => {
    const now = performance.now(), gap = now - tick; tick = now;
    if (gap < 3000 && document.visibilityState === 'visible') active += gap;
    if (active > 120000) no(new Error('slow'));
  }, 1000); });
  let al;
  try {
    al = await Promise.race([asrAsk({ type: 'salign', voc: voc.slice(), lines: lyr.lines, onsets, db: Array.from(db), lang: langOf(lyr.lines), resume: ck },
      d => {
        if (d.type === 'ckpt') { tellCheckpoint(job, d.ck); return; }
        if (d.frac != null && d.frac > lastFrac) { lastFrac = d.frac; active = 0; show(job, `${title}: %${Math.round(100 * d.frac)}`, 0.55 + 0.44 * d.frac); tellProgress(job, d.frac); }
      }), slow]);
  } catch (err) {
    clearInterval(guard); asrReset();
    if (isTaken(err)) throw err;
    if (err.message === 'slow') { job.slowAt = Math.round(100 * lastFrac); return null; }
    throw new Error('sözleri sesle eşleştirme: ' + err.message);
  }
  chk(job);
  clearInterval(guard);
  asrReset();   // okuyucu kapanır: bellek boşalır
  // [ms, metin, nasıl]  nasıl: 'hiz' sesle eşleşti, 'ara' duyulamadı, komşularının arasına kondu
  const lines = al.lines.map(l => [l[0], l[1], l[4] === 'h' ? 'hiz' : 'ara']);
  window.__ktv2 = { al };
  // söz kaydı: her parçada verilen karar (sorun olursa bu dosya gönderilir)
  job.debug = { v: 3, at: new Date().toISOString(), song: job.song, file: { artist: lyr.artist, track: lyr.track, lines: lyr.lines }, align: al.logs, lines: al.lines, ms: Math.round(al.ms) };
  const nH = lines.filter(l => l[2] === 'hiz').length, nA = lines.length - nH;
  if (ck) job.debug.resumedAt = { tc: ck.tc, line: ck.p };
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
// Sözlerin eşleştirilmesinde bitirilen son parça TV'ye yazılır: telefon durursa yönetici buradan sürdürür
function tellCheckpoint(job, ck) {
  job.ckpt = ck;
  api(`/api/prep/ckpt?cid=${encodeURIComponent(CID)}&id=${encodeURIComponent(job.song.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ck }) })
    .catch(err => { if (/başka bir telefon/.test(err.message) && !job.cancelled) takenAway(job, 'Yönetici'); });
}
// Sözler eşleştirilemedi: TV şarkıyı sonsuza dek beklemesin (yönetici "sözsüz başlatılsın mı?" diye sorulur)
function tellLyricsFailed(job, why) {
  return api('/api/prepared/add', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.song.id, linesOnly: true, failed: true, why, lines: [], hand: job.song.hand || undefined }) }).catch(() => {});
}

// ---------------------------------------------------------------- "🔎 Söz ara" (TV 2.0.19)
// Sözü bulunamayan şarkıda, şarkıyı hazırlayan (ya da sözsüz şarkıyı gören yönetici) sözü arar, bulur, ekler.
// Seçilen sözler bu telefonda vokalle eşleştirilir (ayrılmış vokal telefonda yoksa TV'den gelir) ve TV'ye gider;
// şarkı arşive sözlü girer. Yönetici "senkron doğru" deyince o şarkının sözü hep bu olur.
function offerLyrics(job) {
  if (job.el.querySelector('.jlyr')) return;
  const b = document.createElement('button');
  b.className = 'main jlyr'; b.style.cssText = 'font-size:14px;padding:8px 12px;margin-top:8px';
  b.textContent = '🔎 Söz ara';
  b.onclick = () => openLyricsFinder(job.song);
  job.el.querySelector('.info').appendChild(b);
  window.ktv?.toast?.(`"${job.song.title}": sözü bulunamadı. 🔎 Söz ara ile bulup ekleyebilirsin.`);
}
const cleanTitle = t => String(t || '').replace(/[([][^)\]]*[)\]]/g, ' ').replace(/\b(official|video|lyrics?|audio|klip|hd|4k|music)\b/gi, ' ')
  .replace(/[|•]/g, ' ').replace(/\s+/g, ' ').trim();
let finderSong = null;
function finder() {
  let m = $('lyrFind');
  if (m) return m;
  m = document.createElement('div'); m.className = 'modal hidden'; m.id = 'lyrFind'; m.style.zIndex = '25';
  m.innerHTML = `<div class="box" style="text-align:left;max-height:88vh;overflow:auto">
    <div style="font-weight:800;font-size:18px">🔎 Söz ara</div>
    <div class="info" id="lfSong" style="text-align:left;margin:4px 0 8px"></div>
    <div class="searchrow"><input type="search" id="lfQ" placeholder="Sanatçı ve şarkı adı" autocomplete="off" enterkeyhint="search">
      <button class="main" id="lfGo" style="flex:none;padding:10px 14px">Ara</button></div>
    <div id="lfRes" style="margin-top:6px"></div>
    <div class="row"><button id="lfClose">Vazgeç</button></div></div>`;
  document.body.appendChild(m);
  $('lfClose').onclick = () => m.classList.add('hidden');
  $('lfGo').onclick = () => finderSearch();
  $('lfQ').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('lfQ').blur(); finderSearch(); } });
  return m;
}
function openLyricsFinder(song) {
  finderSong = song;
  const m = finder();
  $('lfSong').textContent = song.title ? `"${song.title}" için sözü bul ve ekle. Seçtiğin sözler bu telefonda şarkının vokaliyle eşleştirilir (1-2 dakika).` : '';
  $('lfQ').value = cleanTitle(song.title);
  $('lfRes').innerHTML = '';
  m.classList.remove('hidden');
  if ($('lfQ').value) finderSearch();
}
let finderResults = [];
async function finderSearch() {
  const q = $('lfQ').value.trim(); if (!q) return;
  $('lfRes').innerHTML = '<div class="spin">Aranıyor…</div>';
  try {
    const j = await api('/api/lyrics/search?' + new URLSearchParams({ q, cid: CID }));
    finderResults = j.results || [];
    $('lfRes').innerHTML = !finderResults.length ? '<div class="empty">Söz bulunamadı. Sanatçı ve şarkı adını değiştirip yeniden ara.</div>'
      : finderResults.map((r, i) => `<div class="item"><div class="info" style="text-align:left">
        <div class="t">${esc(r.artist)} – ${esc(r.track)}</div>
        <div class="s">${r.synced ? '⏱ zamanlı' : '📝 zamansız'}${r.duration ? ' • ' + mmss(r.duration) : ''}${r.album ? ' • ' + esc(r.album) : ''}</div></div>
        <div class="qbtn"><button class="main" data-i="${i}">Ekle</button></div></div>`).join('');
    $('lfRes').querySelectorAll('[data-i]').forEach(b => b.onclick = () => { keepAwake(true); pickLyrics(finderSong, finderResults[+b.dataset.i]); });
  } catch (err) { $('lfRes').innerHTML = `<div class="empty">Arama olmadı: ${esc(err.message)}</div>`; }
}
async function pickLyrics(song, r) {
  $('lyrFind').classList.add('hidden');
  const id = song.id;
  const old = jobs.find(j => j.song.id === id);
  if (old && ['wait', 'run', 'queued', 'refine'].includes(old.state)) { window.ktv?.toast?.('Bu şarkı zaten hazırlanıyor', true); return; }
  let started = false;
  const by = myName() || 'Biri';
  try {
    // TV: şarkı bu sözleri bekler (Başlat sözler gelince açılır)
    await api(`/api/lyrics/hand?` + new URLSearchParams({ cid: CID, id, name: by }), { method: 'POST' });
    started = true;
    const qs = new URLSearchParams({ id, title: song.title || '', channel: song.channel || '', duration: song.duration || 0, lid: r.id });
    const lyr = await api('/api/plyrics?' + qs);
    if (!lyr.found || !lyr.lines?.length) throw new Error('seçilen söz dosyası alınamadı');
    if (old) { jobs.splice(jobs.indexOf(old), 1); old.el.remove(); }
    const s = { id, title: song.title || '', channel: song.channel || '', duration: song.duration || 0, thumb: song.thumb || '', singer: song.singer || '',
      mode: 'end', lid: r.id, hand: by };
    const job = addJob(s, 0, `Seçilen sözler (${lyr.artist} – ${lyr.track}) vokalle eşleştirilecek…`, 'queued');
    job.lyrFile = lyr; job.lyr = { found: true, ...lyr };
    saveJobs();
    window.ktv?.toast?.('🔎 Sözler eşleştiriliyor: sayfa açık kalsın');
    runQueue();
  } catch (err) {
    window.ktv?.toast?.('Söz eklenemedi: ' + err.message, true);
    // TV şarkıyı boşuna beklemesin
    if (started) api('/api/prepared/add', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, linesOnly: true, failed: true, why: err.message, lines: [], hand: by }) }).catch(() => {});
  }
}
window.ktvLyrics = song => openLyricsFinder(song);

async function refine(job) {
  const s = job.song;
  // TV'deki son durum: önceki telefonun (ya da bu sayfanın kapanmadan önce) bitirdiği parçalar
  if (tvPrep) {
    try { const r = await api(`/api/prep/job?cid=${encodeURIComponent(CID)}&id=${encodeURIComponent(s.id)}`); if (r.ckpt) job.ckpt = r.ckpt; if (r.lyr && !job.lyrFile) job.lyrFile = r.lyr; }
    catch (err) { if (/başka bir telefon/.test(err.message)) throw new Error('TAKEN'); }
  }
  if (!job.lyr || !job.voc) {
    // sayfa yeniden açılmıştı: ayrılmış vokal ve söz dosyası telefondaki kayıttan
    const meta = await prepMeta(s.id), vr = meta && await prepGet(s.id, 'voc');
    if (meta && vr && meta.lyr) {
      job.lyr = meta.lyr; job.voc = new Float32Array(await vr.arrayBuffer()); job.sepInfo = meta.sepInfo; job.totalA = meta.totalA; job.onsets = null;
    } else if (job.takeover || tvPrep) {
      // başka telefondan devralındı (ya da kayıt silinmiş): vokal TV'den gelir (şarkı TV'de hazır), söz dosyası da
      show(job, 'Vokal TV\'den alınıyor…', 0.5, 'dim', 'asr-load');
      const r = await fetch(`/api/prep/voc16?cid=${encodeURIComponent(CID)}&id=${encodeURIComponent(s.id)}`, { cache: 'no-store' });
      if (!r.ok) { let m = r.status; try { m = (await r.json()).error || m; } catch { } throw new Error(/başka bir telefon/.test(m) ? 'TAKEN' : 'vokal TV\'den alınamadı: ' + m); }
      const i16 = new Int16Array(await r.arrayBuffer());
      const voc = new Float32Array(i16.length); for (let i = 0; i < i16.length; i++) voc[i] = i16[i] / 32768;
      chk(job);
      let lyr = job.lyrFile ? { found: true, ...job.lyrFile } : null;
      if (!lyr?.lines?.length) {
        const qs = `id=${s.id}&title=${encodeURIComponent(s.title)}&channel=${encodeURIComponent(s.channel || '')}&duration=${s.duration || 0}&lid=${s.lid || 0}`;
        lyr = await api('/api/plyrics?' + qs).catch(() => ({ found: false }));
        job.ckpt = null;   // başka söz dosyası olabilir: önceki parçalara güvenilmez
      }
      if (!lyr.found || !lyr.lines?.length) throw new Error('söz dosyası bulunamadı');
      job.lyr = lyr; job.voc = voc; job.sepInfo = 'vokal TV\'den'; job.onsets = null;
    } else throw new Error('sözler eşleştirilemedi: sayfa yeniden açıldı ve ayrılmış ses telefonda bulunamadı');
  }
  // elle seçilen sözler ("🔎 Söz ara"): telefondaki kayıtta duran (bulunamamış) söz dosyasının yerine
  if (s.hand && job.lyrFile?.lines?.length) job.lyr = { found: true, ...job.lyrFile };
  const lyr = job.lyr;
  const res = await whisperLines(job);
  if (!res) {
    await tellLyricsFailed(job, 'yavaş');
    show(job, `Hazır: ${job.place === 0 ? "TV'de sırası geldi" : 'TV sırasında'} · sözler eklenemedi: kelime okuma bu telefonda çok yavaş (%${job.slowAt}'de 2 dakika ilerlemedi) · ${job.sepInfo}`, 1, 'ok');
    job.voc = null; return;
  }
  const add = await api('/api/prepared/add', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: s.id, linesOnly: true, artist: lyr.artist || '', track: lyr.track || '', lines: res.lines, hand: s.hand || undefined, debug: job.debug ? JSON.stringify(job.debug) : '' })
  });
  const where = add.place === 0 ? 'TV\'de sırası geldi' : add.place > 0 ? `TV'de ${add.place}. sırada` : 'TV\'de çalındı';
  if (s.hand) show(job, `Hazır: sözler eklendi (${res.lines.length} satır) · ${where} · yönetici "senkron doğru" deyince bu şarkının sözü hep bu olur`, 1, 'ok');
  else show(job, `Hazır: ${where} · ${res.info} · ${job.sepInfo}` + (job.totalA ? ` · sıraya girme ${job.totalA} sn` : ''), 1, 'ok');
  job.voc = null; job.db = null;
  window.ktv?.refresh?.();
}

// sayfa açılışı: yarım kalan işleri sürdür, modelleri boşta indir
const STAGE = { fetch: 'TV\'nin şarkıyı indirmesi', separate: 'vokal ayırma', save: 'sesi kaydetme', upload: 'sesi TV\'ye gönderme', resume: 'devam', 'asr-load': 'sözleri eşleştirme', 'asr-align': 'sözleri eşleştirme', queued: 'sözleri eşleştirme' };
try {
  const saved = JSON.parse(localStorage.getItem(SAVE) || '[]');
  let resume = false;
  for (const j of saved) {
    if (j.state === 'error') fail(addJob(j.song, j.tries, '', 'error', j.tk), j.msg || 'Yarıda kaldı.');
    else if (j.tries >= 3) {
      fail(addJob(j.song, j.tries, '', 'error', j.tk), `Durduruldu: iş ${j.tries} kez yarıda kaldı (${STAGE[j.stage] || j.stage || 'hazırlık'} sırasında). Ekran kapandı ya da Safari arka plana geçti. Telefonun Otomatik Kilit'ini "Asla" yapıp Tekrar dene.`);
    } else if (j.state === 'queued' || j.state === 'refine') {
      // şarkı TV sırasında; sözler eşleştirilecek (ayrılmış vokal telefonda kayıtlı)
      addJob(j.song, j.tries, 'Sayfa yeniden açıldı: sözler eşleştirilecek…', 'queued', j.tk); resume = true;
    } else addJob(j.song, j.tries, 'Sayfa yeniden açıldı (ekran kapanmış ya da Safari arka plana geçmiş olabilir), kaldığı yerden sürüyor…', 'wait', j.tk);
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
beatNow();
if (jobs.length) $('prepCard').classList.remove('hidden');

