// Satırları ayrılmış vokalin cümle başlangıçlarına oturtma.
// 1) Temiz vokalde şarkıcının her cümleye başladığı anlar bulunur (sessizlikten sese geçiş).
// 2) Whisper'ın duyduğu kelimelerle eşleşen satırlar yaklaşık zamanı verir (±1 sn).
// 3) Satırlar sırasıyla bu başlangıçlara dağıtılır (sıra bozulmaz, sözlerde olmayan tekrarlar atlanabilir).
// Sonuç: satır, şarkıcının o cümleye başladığı ana konur.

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
  // her satır için beklenen zaman: eşleşen satırda kelime zamanı, diğerlerinde en yakın eşleşmenin kaymasıyla dosya zamanı
  const anchors = al.starts.map((s, i) => al.anchored[i] && s != null ? i : -1).filter(i => i >= 0);
  const exp = lines.map((l, i) => {
    if (al.anchored[i] && al.starts[i] != null) return al.starts[i];
    if (!anchors.length) return al.starts[i] ?? l[0] / 1000;
    let best = anchors[0]; for (const a of anchors) if (Math.abs(a - i) < Math.abs(best - i)) best = a;
    return l[0] / 1000 + (al.starts[best] - lines[best][0] / 1000);
  });
  const INF = 1e18, SKIP_ON = 0.5, SKIP_LINE = 3;
  const cost = (i, j) => {
    const d = Math.abs(onsets[j] - exp[i]);
    if (al.anchored[i]) return d <= 2.5 ? d : 5 + d;     // kelimeyle bulunan satır: yakın başlangıca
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
