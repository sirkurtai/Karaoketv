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
