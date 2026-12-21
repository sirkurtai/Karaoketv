// Satırları ayrılmış vokalin cümle başlangıçlarına oturtma.
// 1) Temiz vokalde şarkıcının her cümleye başladığı anlar bulunur (sessizlikten sese geçiş).
// 2) Whisper'ın duyduğu kelimelerle eşleşen satırlar yaklaşık zamanı verir (±1 sn).
// 3) Satırlar sırasıyla bu başlangıçlara dağıtılır (sıra bozulmaz, sözlerde olmayan tekrarlar atlanabilir).
// Sonuç: satır, şarkıcının o cümleye başladığı ana konur.

// ---- kelime eşleştirme (Whisper'ın duyduğu kelimeler ↔ söz satırları)
const FOLD = { 'ı': 'i', 'İ': 'i', 'ş': 's', 'Ş': 's', 'ğ': 'g', 'Ğ': 'g', 'ü': 'u', 'Ü': 'u', 'ö': 'o', 'Ö': 'o', 'ç': 'c', 'Ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u' };
export const norm = w => w.replace(/[ıİşŞğĞüÜöÖçÇâîû]/g, c => FOLD[c]).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const wordsOf = l => l.split(/[\s\-–—/]+/).map(norm).filter(Boolean);
function ratio(a, b) { // difflib benzeri: 2*LCS/(|a|+|b|)
  const d = Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) { let prev = 0; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(d[j], d[j - 1]); prev = t; } }
  return 2 * d[b.length] / (a.length + b.length);
}
function sim(a, b) { if (a === b) return 1; if (a.length < 3 || b.length < 3) return 0; const r = ratio(a, b); return r >= 0.72 ? r : 0; }

export function alignLines(lines, rec, avg = 0.33) {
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
    // eşitlikte duyulan kelimeyi atla: söz dosyasında bir kez yazan ama iki kez söylenen nakarat ilk söylenişe bağlanır
    v = sc[i][j - 1] - GR; if (v > best - 1e-9) { best = v; b = 2; }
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
    let got = ks.filter(k => match[k] != null);
    // bir satırın eşleşen kelimeleri birbirinden çok uzaksa (ör. uydurma bir kelimeye bağlanma),
    // birbirine yakın (3 sn) olanların en kalabalık grubu alınır
    if (got.length > 1) {
      let best = [got[0]], cur = [got[0]];
      for (let x = 1; x < got.length; x++) {
        if (match[got[x]] - match[got[x - 1]] <= 3) cur.push(got[x]); else cur = [got[x]];
        if (cur.length > best.length) best = cur.slice();
      }
      got = best;
    }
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

/**
 * Whisper'ın uydurduğu sözleri ayıklar (müzikte konuşma yokken çıkan hazır cümleler, aynı ana
 * yığılmış ya da zamanı geriye giden kelimeler). words: [[kelime, başlangıç, bitiş], ...] bir pencereden.
 */
const HALLU = /altyaz|betimle|abone ol|izledi[ğg]iniz i[çc]in|te[şs]ekk[üu]r ederim|m\.k\.|www\.|\.com/i;
export function cleanWords(words, text = '') {
  if (HALLU.test(text) || HALLU.test(words.map(w => w[0]).join(' '))) return [];
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const t = words[i][1];
    let same = 0; for (const w of words) if (Math.abs(w[1] - t) < 0.01) same++;
    if (same >= 3) continue;                                   // aynı ana yığılmış
    if (out.length && t < out[out.length - 1][1] - 0.05) continue;  // zaman geri gidiyor
    out.push(words[i]);
  }
  return out;
}

/** db: 50 ms'lik vokal enerjisi (dB). Dönüş: cümle başlangıçları (sn) */
export function phraseOnsets(db, step = 0.05) {
  const s = [...db].sort((a, b) => a - b);
  const lo = s[Math.floor(s.length * 0.1)], hi = s[Math.floor(s.length * 0.97)];
  const thr = lo + 0.55 * (hi - lo);
  const minGap = Math.round(0.12 / step), minOn = Math.round(0.25 / step);
  const on = [];
  let quiet = minGap; // şarkı başı sessiz sayılır
  for (let k = 0; k < db.length; k++) {
    if (db[k] < thr) { quiet++; continue; }
    if (quiet >= minGap) {
      let n = 0; while (k + n < db.length && db[k + n] >= thr - 6) n++;
      if (n >= minOn) {
        // gerçek başlangıç: eşiğin 15 dB altından yükselmeye başladığı yer (en çok 0.3 sn geri)
        let b = k; while (b > 0 && k - b < Math.round(0.3 / step) && db[b - 1] > thr - 15 && db[b - 1] < db[b]) b--;
        on.push(+(b * step).toFixed(2));
      }
    }
    quiet = 0;
  }
  return { onsets: on, thr };
}

/**
 * lines: [[dosyaZamanıMs, metin]], al: alignLines sonucu (starts, anchored), onsets: phraseOnsets.
 * Dosya zamanları yalnızca kelimeyle bulunamayan satırların sırasını çözmek için zayıf ipucu olarak kullanılır.
 */
export function snapLines(lines, al, onsets) {
  const n = lines.length, m = onsets.length;
  if (!m) return al.starts.slice();
  // Tek kelimeyle tutunan satıra, komşu eşleşmelerle aynı kaymayı göstermiyorsa güvenme
  // (ör. nakaratın sözlerde yazmayan tekrarındaki aynı kelimeye yanlışlıkla bağlanma).
  const fileOk = lines.every((l, i) => i === 0 || l[0] >= lines[i - 1][0]) && lines[lines.length - 1][0] > lines[0][0];
  const off = i => al.starts[i] - lines[i][0] / 1000;
  const trust = al.anchored.map((a, i) => a && al.starts[i] != null);
  if (fileOk) for (let i = 0; i < n; i++) {
    if (!trust[i] || al.nmatch[i] >= 2) continue;
    let p = i - 1; while (p >= 0 && !(trust[p] && al.nmatch[p] >= 2)) p--;
    let q = i + 1; while (q < n && !(trust[q] && al.nmatch[q] >= 2)) q++;
    const agree = k => k >= 0 && k < n && Math.abs(off(k) - off(i)) <= 3;
    if ((p >= 0 || q < n) && !agree(p) && !agree(q)) trust[i] = false;
  }
  // her satır için beklenen zaman: güvenilen satırda kelime zamanı, diğerlerinde en yakın güvenilen satırın kaymasıyla dosya zamanı
  const anchors = trust.map((t, i) => t ? i : -1).filter(i => i >= 0);
  const exp = lines.map((l, i) => {
    if (trust[i]) return al.starts[i];
    if (!anchors.length) return al.starts[i] ?? l[0] / 1000;
    let best = anchors[0]; for (const a of anchors) if (Math.abs(a - i) < Math.abs(best - i)) best = a;
    return l[0] / 1000 + (al.starts[best] - lines[best][0] / 1000);
  });
  const INF = 1e18, SKIP_ON = 0.5, SKIP_LINE = 3;
  const cost = (i, j) => {
    const d = Math.abs(onsets[j] - exp[i]);
    if (trust[i]) return d <= 2.5 ? d : 5 + d;           // kelimeyle bulunan satır: yakın başlangıca
    return 0.3 + 0.15 * Math.min(d, 8);                   // bulunamayan: sıraya göre, dosya ipucu zayıf
  };
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  const B = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  D[0][0] = 0;
  for (let j = 1; j <= m; j++) { D[0][j] = D[0][j - 1] + SKIP_ON; B[0][j] = 2; }
  for (let i = 1; i <= n; i++) {
    D[i][0] = D[i - 1][0] + SKIP_LINE; B[i][0] = 1;
    for (let j = 1; j <= m; j++) {
      let v = D[i - 1][j - 1] + cost(i - 1, j - 1), b = 0;
      let w = D[i - 1][j] + SKIP_LINE; if (w < v) { v = w; b = 1; }
      w = D[i][j - 1] + SKIP_ON; if (w < v) { v = w; b = 2; }
      D[i][j] = v; B[i][j] = b;
    }
  }
  const out = Array(n).fill(null);
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const b = B[i][j];
    if (i > 0 && j > 0 && b === 0) { out[i - 1] = onsets[j - 1]; i--; j--; }
    else if (i > 0 && (j === 0 || b === 1)) i--; else j--;
  }
  // başlangıcı bulunamayan satır: komşuların arasına
  for (let k = 0; k < n; k++) if (out[k] == null) {
    let p = k - 1; while (p >= 0 && out[p] == null) p--;
    let q = k + 1; while (q < n && out[q] == null) q++;
    if (p >= 0 && q < n) out[k] = out[p] + (out[q] - out[p]) * (k - p) / (q - p);
    else out[k] = exp[k];
  }
  return out;
}

// ---- vokal olan yerler ve Whisper pencereleri (16 kHz tek kanal vokal üzerinde)
export function regions(pcm) {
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

export function windows(regs, db, dur) {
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

/**
 * Söz dosyasında bir kez yazan ama kayıtta tekrar söylenen bölümler (ör. nakarat iki kez):
 * satırların arasındaki uzun boşlukta duyulan kelimeler bir satır grubuyla eşleşiyorsa ve orada
 * şarkıcı gerçekten söylüyorsa (cümle başlangıçları var), o satırların bir kopyası araya konur.
 * lines: [[ms, metin]], starts: saniye. Dönüş: yeni [[ms, metin]] listesi (zamana göre sıralı).
 */
export function fillRepeats(lines, starts, words, onsets) {
  const n = lines.length, out = lines.map((l, i) => [Math.round(starts[i] * 1000), l[1]]);
  const extra = [];
  const bounds = [[-1e9, -1]].concat(starts.map((s, i) => [s, i])).concat([[1e9, n]]);
  for (let k = 0; k + 1 < bounds.length; k++) {
    const a = bounds[k][0], b = bounds[k + 1][0], before = bounds[k][1], after = bounds[k + 1][1];
    const from = (k === 0 ? 0 : a + 3), to = (after === n ? 1e9 : b - 0.5);
    if (to - from < 7) continue;
    const gw = words.filter(w => w[1] > from && w[1] < to && norm(w[0]));
    if (gw.length < 4) continue;
    // Aday gruplar: boşluktan hemen önce söylenenlerin tekrarı ya da hemen sonra gelecek olanların
    // önden söylenişi en olası olanlar (artı puan); diğerleri ancak çok iyi eşleşirse.
    let best = null;
    for (let s = 0; s < n; s++) for (let e = s; e < Math.min(n, s + 8); e++) {
      const al = alignLines(lines.slice(s, e + 1).map(l => l[1]), gw);
      const tot = al.totalWords || 1, got = al.matchedWords, near = e === before || s === after;
      if (got < 4 || got / tot < (near ? 0.55 : 0.75)) continue;
      const score = got - 0.3 * (tot - got) + (near ? 2 : 0);
      if (!best || score > best.score) best = { s, e, al, score };
    }
    if (!best) continue;
    const gOn = onsets.filter(o => o > from - 0.5 && o < to);
    const block = lines.slice(best.s, best.e + 1);
    if (gOn.length < block.length) continue;      // orada o kadar cümle söylenmiyor
    const t = snapLines(block, best.al, gOn);
    block.forEach((l, i) => { if (t[i] != null) extra.push([Math.round(t[i] * 1000), l[1]]); });
  }
  return out.concat(extra).sort((x, y) => x[0] - y[0]);
}

// ======================================================================================
// Çapraz kontrol (OKBA kuralları): zamanı Whisper belirler, yazıyı söz dosyası verir.
//  1. Whisper'ın duyduğu kelimeler cümlelere ayrılır (araya 0.9 sn'den uzun boşluk girince).
//  2. Her cümle, söz dosyasında sırada beklenen satır ve sonraki 4 satırla karşılaştırılır.
//     Duyulanların %80'i örtüşürse (3 ya da daha az kelimede 2 kelime) o satırlar dosyadaki
//     yazısıyla, duyulduğu saniyeye konur. Benzer kelime aynı sayılır, ayrık yazılan birleştirilir.
//  3. Örtüşmezse duyulanlar söz dosyasının başka yerinde aranır (tekrar söylenen nakarat gibi);
//     bulunursa o satırlar konur ve sözler oradan devam eder.
//  4. Hiçbir yerde yoksa ve net duyulduysa (vokalde ses var, uydurma ya da tek hece tekrarı değil)
//     Whisper'ın duyduğu metin kendi saniyesinde satır olur.
//  5. Hiç duyulmayan satırlar, duyulan komşularının arasına şarkıcının cümle başlarına konur.
//  6. Bütün şarkıda net cümlelerin %80'inden azı söz dosyasıyla örtüşürse dosya bu kayda ait
//     değildir: yalnızca Whisper'ın duyduğu metin kullanılır.
// ======================================================================================
const HALLU2 = /altyaz|betimle|abone ol|izledi[ğg]iniz i[çc]in|te[şs]ekk[üu]r(ler| ederim)|m\.k\.|www\.|\.com|video(nu|yu|mu|nuz|ya)/i;

/** Whisper kelimeleri → cümleler: [{ w: [[kelime, bas, bit]...], t0, t1 }] */
export function phrasesOf(words, gap = 0.9) {
  const out = []; let cur = null;
  for (const x of words) {
    if (!norm(x[0])) continue;
    if (cur && x[1] - cur.t1 > gap) { out.push(cur); cur = null; }
    if (!cur) cur = { w: [], t0: x[1], t1: x[2] };
    cur.w.push(x); cur.t1 = Math.max(cur.t1, x[2]);
  }
  if (cur) out.push(cur);
  // dolgu heceler ("o, o, o", "ah", "na na") sözden sayılmaz
  const FILL = new Set(['o', 'a', 'ah', 'oh', 'ey', 'hey', 'la', 'na', 'ya', 'aa', 'oo', 'hu', 'he']);
  for (const p of out) {
    const cnt = {}; p.w.forEach(x => { const n = norm(x[0]); cnt[n] = (cnt[n] || 0) + 1; });
    const keep = p.w.filter(x => { const n = norm(x[0]); return !(n.length <= 2 && (FILL.has(n) || cnt[n] >= 3)); });
    if (keep.length && keep.length < p.w.length) { p.w = keep; p.t0 = keep[0][1]; p.t1 = Math.max(...keep.map(x => x[2])); }
  }
  return out;
}

/** Cümlenin kelimeleri (pw) ile satır kelimeleri (toks: [{w, li, k}]) sırayla eşleştirilir. */
// Whisper'ın Türkçede sık karıştırdığı sert/yumuşak ünsüzler (coştu → "cocdu", oldu → "oğlu") eş sayılır
const soft = w => w.replace(/d/g, 't').replace(/b/g, 'p').replace(/g/g, 'k');
function simLoose(a, b) { const r = sim(a, b); if (r) return r; if (a.length < 4 || b.length < 4) return 0; const q = ratio(soft(a), soft(b)); return q >= 0.72 ? q : 0; }
function matchSeq(pw, toks, S = sim) {
  // Yerel hizalama: satırların başındaki/sonundaki atlanan kelimeler bedava, iki eşleşme arasında
  // atlanan her dosya kelimesi 0.12 puan götürür (cümle uzak bir satıra "kaçamasın").
  const n = pw.length, m = toks.length, GAP = 0.12;
  const D = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const C = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  const B = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (!i) { B[i][j] = j ? 9 : 0; continue; }                                   // baştaki dosya kelimeleri bedava
    let v = D[i - 1][j], c = C[i - 1][j], b = 1;                                 // duyulan kelime dosyada yok
    const up = (nv, nc, nb) => { if (nv > v + 1e-6 || (Math.abs(nv - v) < 1e-6 && nc > c)) { v = nv; c = nc; b = nb; } };
    if (j > 0) up(D[i][j - 1] - (C[i][j - 1] > 0 ? GAP : 0), C[i][j - 1], 2);    // dosyadaki kelime duyulmadı
    if (j > 0 && S(pw[i - 1], toks[j - 1].w)) up(D[i - 1][j - 1] + 1, C[i - 1][j - 1] + 1, 3);
    if (i > 1 && j > 0 && sim(pw[i - 2] + pw[i - 1], toks[j - 1].w)) up(D[i - 2][j - 1] + 2, C[i - 2][j - 1] + 2, 4); // "ben de" = "bende"
    if (j > 1 && toks[j - 2].li === toks[j - 1].li && sim(pw[i - 1], toks[j - 2].w + toks[j - 1].w)) up(D[i - 1][j - 2] + 1, C[i - 1][j - 2] + 1, 5);
    D[i][j] = v; C[i][j] = c; B[i][j] = b;
  }
  let j = 0; for (let k = 1; k <= m; k++) if (D[n][k] > D[n][j] + 1e-6) j = k;    // sondaki dosya kelimeleri bedava
  const got = C[n][j], pairs = []; let i = n;
  while (i > 0) {
    const b = B[i][j];
    if (b === 1) i--; else if (b === 2) j--;
    else if (b === 3) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (b === 4) { pairs.push([i - 1, j - 1]); pairs.push([i - 2, j - 1]); i -= 2; j--; }
    else if (b === 5) { pairs.push([i - 1, j - 2]); i--; j -= 2; }
    else break;
  }
  pairs.reverse();
  return { got, pairs, score: D[n][j] };
}
const enough = (got, n) => n <= 3 ? got >= Math.min(2, n) : got / n >= 0.8;

/**
 * lines: söz dosyası [[ms, metin]], words: Whisper [[kelime, bas, bit]] (temizlenmiş),
 * regs: vokal olan aralıklar [[bas, bit]] (sn), onsets: şarkıcının cümle başları (sn).
 * Dönüş: { lines: [[ms, metin, kaynak]], stats } — kaynak: 'f' söz dosyası, 'w' Whisper, 'a' araya konan.
 */
export function crossCheck(lines, words, regs, onsets) {
  const L = lines.map(l => wordsOf(l[1]));
  const nL = L.length;
  const ph = phrasesOf(words);
  const inVocal = (a, b) => { let t = 0; for (const [s, e] of regs) t += Math.max(0, Math.min(b, e) - Math.max(a, s)); return b > a ? t / (b - a) : 0; };
  const clear = p => {
    const pw = p.w.map(x => norm(x[0])), text = p.w.map(x => x[0]).join(' ');
    if (pw.length < 2 || HALLU2.test(text)) return false;
    const mw = pw.filter(w => w.length >= 3);
    const cnt = {}; mw.forEach(w => cnt[w] = (cnt[w] || 0) + 1);
    const distinct = Object.keys(cnt).length, top = mw.length ? Math.max(...Object.values(cnt)) : 0;
    if (distinct < 3 || (mw.length >= 4 && top / mw.length > 0.5)) return false;
    return inVocal(p.t0, Math.max(p.t1, p.t0 + 0.3)) >= 0.5;
  };
  const tryAt = (pw, s, S = sim) => {
    const e = Math.min(nL - 1, s + 4 + Math.floor(pw.length / 3));
    const toks = []; for (let li = s; li <= e; li++) L[li].forEach((w, k) => toks.push({ w, li, k }));
    const r = matchSeq(pw, toks, S); r.toks = toks; r.s = s; return r;
  };
  // Şarkının girişinde (müzik kısmı) Whisper sık sık uydurur; uydurduğu birkaç kelime söz dosyasındaki bir
  // satıra benzeyince satır vokal girmeden ekrana çıkar (ör. "Eritse şu ruhumu" 0:10'da, "Allah Allah mu'm?").
  // Bu yüzden önce sözlerin gerçekten başladığı yer (çapa) bulunur: en az 3 kelimesi örtüşen bir cümle ve
  // ardından sözlerde ileri giden bir cümle daha. Çapadan önce duyulanlar sözden sayılmaz.
  const pass = (fromT, toT) => {
  const entries = [];       // { t, li } (dosyadan) ya da { t, text } (Whisper)
  let ptr = 0, matched = 0, clearN = 0, lastT = -1; const dbg = [], marks = [];
  const place = (p, r) => {
    const byLine = new Map();
    for (const [pi, j] of r.pairs) { const tk = r.toks[j]; if (!byLine.has(tk.li)) byLine.set(tk.li, { pi, k: tk.k }); }
    let last = -1;
    for (const [li, { pi, k }] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
      let t = p.w[pi][1];
      if (k > 0) {   // satırın ilk kelimeleri duyulmadı: önündeki duyulmuş ama eşleşmemiş kelimeden ya da tahminle başlat
        const prev = p.w[pi - 1];
        const usedPrev = prev && !r.pairs.some(x => x[0] === pi - 1);
        t = usedPrev ? prev[1] : Math.max(p.t0, t - 0.35 * k);
      }
      t = Math.max(t, lastT + 0.3);
      entries.push({ t, li }); lastT = t; last = li;
    }
    return last;
  };
  for (const p of ph) {
    if (p.t0 < fromT - 0.2) { dbg.push(`${p.t0.toFixed(1)} giriş "${p.w.map(x => x[0]).join(' ')}"`); continue; }
    const pw = p.w.map(x => norm(x[0]));
    const isClear = clear(p) && p.t0 <= toT;
    // 2. sırada beklenen satır + sonraki 4 satır
    let r = ptr < nL ? tryAt(pw, ptr, simLoose) : null;
    if (!(r && r.got > 0 && enough(r.got, pw.length))) {
      // 3. başka yerde (tekrar söylenen bölüm): ileride en yakın, yoksa geride en yakın
      r = null;
      if (pw.length >= 3) {
        let best = null;
        for (let s = 0; s < nL; s++) {
          const x = tryAt(pw, s, simLoose);
          if (!enough(x.got, pw.length)) continue;
          const dist = s >= ptr ? s - ptr : 1000 + (ptr - s);
          if (!best || x.score > best.score + 1e-6 || (Math.abs(x.score - best.score) < 1e-6 && dist < best.dist)) { best = x; best.dist = dist; }
        }
        r = best;
      }
    }
    if (r) {
      const lis = r.pairs.map(([, j]) => r.toks[j].li);
      marks.push({ t0: p.t0, first: Math.min(...lis), last: Math.max(...lis), strong: r.got >= 3 && r.got / pw.length >= 0.8 });
    }
    if (r) { matched++; if (isClear || pw.length >= 2) clearN++; const last = place(p, r); dbg.push(`${p.t0.toFixed(1)} ✓ s=${r.s} ${r.got}/${pw.length} "${p.w.map(x => x[0]).join(' ')}" → ${r.pairs.map(([pi, j]) => p.w[pi][0] + '>' + r.toks[j].li).join(' ')}`); if (last >= 0) ptr = last + 1; continue; }
    dbg.push(`${p.t0.toFixed(1)} ${isClear ? 'W' : '×'} "${p.w.map(x => x[0]).join(' ')}"`);
    if (!isClear) continue;
    clearN++;
    // Sözlerde olmayan hiçbir şey ekrana yazılmaz (kullanıcının kuralı): duyulan ama sözlerde bulunmayan
    // cümle yalnızca sayılır. (Aşağıdaki eski kod bu yüzden çalışmaz.)
    if (true) continue;
    // 4. dosyada yok ama net duyuldu: Whisper'ın metni (uzun cümle ≤7 kelimelik satırlara bölünür)
    const chunks = []; let c = [];
    p.w.forEach((x, i) => { if (c.length >= 7 || (c.length >= 3 && x[1] - p.w[i - 1][2] > 0.45)) { chunks.push(c); c = []; } c.push(x); });
    if (c.length) chunks.push(c);
    for (const ch of chunks) {
      const text = ch.map(x => x[0]).join(' ').replace(/^[\s,.;!?]+|[\s,;]+$/g, '');
      const t = Math.max(ch[0][1], lastT + 0.3);
      entries.push({ t, text: text.charAt(0).toLocaleUpperCase('tr') + text.slice(1) }); lastT = t;
    }
  }
  return { entries, matched, clearN, dbg, marks };
  };
  // çapa: güçlü bir eşleşme, ya kendisi iki satırı kapsar ya da 30 sn içinde sözlerde ileri giden bir eşleşme izler
  const first = pass(-1, 1e9);
  let anchorT = -1, lastStrong = 1e9;
  for (let i = 0; i < first.marks.length; i++) {
    const m = first.marks[i];
    if (!m.strong) continue;
    const next = first.marks.slice(i + 1).find(x => x.t0 - m.t0 < 30 && x.first > m.last);
    if (m.last > m.first || next) { anchorT = m.t0; break; }
  }
  const strongs = first.marks.filter(m => m.strong);
  if (strongs.length) lastStrong = strongs[strongs.length - 1].t0 + 15;
  const { entries, matched, clearN, dbg } = anchorT > 0 ? pass(anchorT, lastStrong) : first;
  dbg.unshift(`çapa ${anchorT.toFixed(1)} sn`);

  const stats = { phrases: ph.length, clear: clearN, matched, fileLines: 0, whisperLines: 0, between: 0, whisperOnly: false };
  // 6. dosya bu kayda ait değil
  if (clearN >= 4 && matched / clearN < 0.8) {
    // söz dosyası bu kayda pek uymuyor: yine de yalnızca sözdeki satırlar kullanılır; hangilerinin
    // gerçekten söylendiğine 2. ve 3. aşamada Whisper (sözler verilerek) karar verir
    stats.whisperOnly = true;
  }
  // 5. duyulmayan satırlar: komşularının arasına, cümle başlarına
  const fileE = entries.filter(e => e.li != null).sort((a, b) => a.t - b.t);
  const gaps = []; for (let i = 1; i < fileE.length; i++) if (fileE[i].li === fileE[i - 1].li + 1) gaps.push(fileE[i].t - fileE[i - 1].t);
  gaps.sort((a, b) => a - b);
  const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 4;
  const snap = (target, lo, hi, tol = 1.5) => {
    let best = null; for (const o of onsets) if (o > lo && o < hi && Math.abs(o - target) < tol && (best == null || Math.abs(o - target) < Math.abs(best - target))) best = o;
    return best ?? target;
  };
  const extra = [];
  for (let i = 1; i < fileE.length; i++) {
    const a = fileE[i - 1], b = fileE[i], miss = b.li - a.li - 1;
    if (miss < 1 || miss > 6 || b.t - a.t < (miss + 1) * 1.2 || b.t - a.t > (miss + 1) * step * 2) continue;
    for (let k = 1; k <= miss; k++) {
      const target = a.t + (b.t - a.t) * k / (miss + 1);
      extra.push({ t: snap(target, a.t + 0.6, b.t - 0.6), li: a.li + k, between: true });
    }
  }
  if (fileE.length) {
    // şarkının başı: ilk duyulan satırdan önceki satırlar, vokalin girdiği yere doğru geriye
    // her bölümün başı (ilk satır ya da sözlerde geriye dönülen yer, ör. nakarat yeniden):
    // önündeki duyulmamış satırlar şarkıcının söylediği yere doğru geriye konur
    for (let i = 0; i < fileE.length; i++) {
      const f = fileE[i], prev = fileE[i - 1];
      if (prev && prev.li < f.li) continue;                   // sıra ileri gidiyor: aradakiler yukarıda
      // geriye dönüş yalnızca aynı kısa bölümün tekrarıysa (ör. son nakarat): bölüm en çok 4 satır sayılır
      const lim = prev ? 3 - (prev.li - f.li) : 8;
      if (lim < 1) continue;
      const floor = prev ? prev.t + 1.5 : 0;
      let up = f.t;
      for (let k = 1; k <= f.li && k <= lim; k++) {
        const target = up - step;
        if (target < floor) break;
        const t = snap(target, Math.max(floor, target - 2.5), up - 0.8, 2.5);
        if (inVocal(t, t + 2) < 0.2) break;
        extra.push({ t, li: f.li - k, between: true }); up = t;
      }
    }
    // sonu: son duyulan satırdan sonrakiler
    const z = fileE[fileE.length - 1]; let dn = z.t;
    for (let k = 1; z.li + k < nL && k <= 6; k++) {
      const target = dn + step;
      const t = snap(target, dn + 0.8, target + 2.5, 2.5);
      if (inVocal(t, t + 2) < 0.2) break;
      extra.push({ t, li: z.li + k, between: true }); dn = t;
    }
  }
  const all = entries.concat(extra).sort((a, b) => a.t - b.t);
  const out = []; let prev = -1;
  for (const e of all) {
    const t = Math.max(e.t, prev + 0.4); prev = t;
    if (e.li != null) { out.push([Math.round(t * 1000), lines[e.li][1], e.between ? 'a' : 'f']); if (e.between) stats.between++; else stats.fileLines++; }
    else { out.push([Math.round(t * 1000), e.text, 'w']); stats.whisperLines++; }
  }
  return { lines: out, stats, dbg };
}
