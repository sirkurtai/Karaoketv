// Spleeter 2stems, telefonda: STFT → model (maske) → ters STFT.
// TV'deki SpleeterDsp.kt'nin birebir JavaScript karşılığı (çerçeve 4096, adım 1024, Hann,
// başta bir çerçeve sıfır, 512 çerçevelik bölümler, modele 1024 frekans).
export const N = 4096, HOP = 1024, BINS = N / 2 + 1, F = 1024, T = 512, RATE = 44100;
const COMP = 2 / 3;

const levels = Math.log2(N);
const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2);
for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / N); sinT[i] = Math.sin(2 * Math.PI * i / N); }
const rev = new Uint32Array(N);
for (let i = 0; i < N; i++) { let r = 0, x = i; for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
const win = new Float64Array(N);
for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);

function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = i, k = 0; j < i + half; j++, k += step) {
        const wr = cosT[k], wi = sign * sinT[k], l = j + half;
        const tr = re[l] * wr - im[l] * wi, ti = re[l] * wi + im[l] * wr;
        re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
      }
    }
  }
}

const tick = () => new Promise(r => setTimeout(r, 0));

/**
 * @param L, R Float32Array (44.1 kHz, -1..1)
 * @param runMask async (mag Float32Array [T*F*2]) => Float32Array mask, same layout
 * @returns { acc: [L, R], voc: [L, R], energy: Float32Array per frame (vocal band) }
 */
export async function separate(L, R, runMask, onProgress = () => { }) {
  const len = L.length;
  const frames = Math.ceil((len + N) / HOP);
  const segments = Math.ceil(frames / T);
  const mag = new Float32Array(T * F * 2);
  const lRe = new Float32Array(T * BINS), lIm = new Float32Array(T * BINS);
  const rRe = new Float32Array(T * BINS), rIm = new Float32Array(T * BINS);
  const re = new Float64Array(N), im = new Float64Array(N);
  // padded coordinates: p = sample + N
  const outL = new Float64Array(frames * HOP + N), outR = new Float64Array(frames * HOP + N);
  const energy = new Float32Array(frames);
  const sample = (x, p) => { const o = p - N; return o < 0 || o >= len ? 0 : x[o]; };

  for (let s = 0; s < segments; s++) {
    const f0 = s * T, fCount = Math.min(T, frames - f0);
    mag.fill(0);
    for (let fi = 0; fi < fCount; fi++) {
      const start = (f0 + fi) * HOP;
      for (let n = 0; n < N; n++) { re[n] = sample(L, start + n) * win[n]; im[n] = sample(R, start + n) * win[n]; }
      fft(re, im, false);
      const row = fi * BINS;
      for (let k = 0; k < BINS; k++) {
        const nk = (N - k) & (N - 1);
        const zr = re[k], zi = im[k], nr = re[nk], ni = im[nk];
        const a = (zr + nr) * 0.5, b = (zi - ni) * 0.5, c = (zi + ni) * 0.5, d = -(zr - nr) * 0.5;
        lRe[row + k] = a; lIm[row + k] = b; rRe[row + k] = c; rIm[row + k] = d;
        if (k < F) { const m = (fi * F + k) * 2; mag[m] = Math.sqrt(a * a + b * b); mag[m + 1] = Math.sqrt(c * c + d * d); }
      }
    }
    await tick();
    const mask = await runMask(mag);
    for (let fi = 0; fi < fCount; fi++) {
      const row = fi * BINS;
      let e = 0;
      for (let k = 0; k < BINS; k++) {
        let ml = 1, mr = 1;
        if (k < F) { const m = (fi * F + k) * 2; ml = mask[m]; mr = mask[m + 1]; }
        const a = lRe[row + k] * ml, b = lIm[row + k] * ml, c = rRe[row + k] * mr, d = rIm[row + k] * mr;
        if (k >= 6 && k <= 330) {
          const vl = 1 - ml, vr = 1 - mr;
          e += vl * vl * (lRe[row + k] ** 2 + lIm[row + k] ** 2) + vr * vr * (rRe[row + k] ** 2 + rIm[row + k] ** 2);
        }
        re[k] = a - d; im[k] = b + c;
        if (k >= 1 && k < BINS - 1) { const j = N - k; re[j] = a + d; im[j] = c - b; }
      }
      energy[f0 + fi] = e;
      fft(re, im, true);
      const off = (f0 + fi) * HOP;
      for (let n = 0; n < N; n++) { const w = win[n] / N * COMP; outL[off + n] += re[n] * w; outR[off + n] += im[n] * w; }
    }
    onProgress((s + 1) / segments);
    await tick();
  }
  const aL = new Float32Array(len), aR = new Float32Array(len), vL = new Float32Array(len), vR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    aL[i] = outL[i + N]; aR[i] = outR[i + N];
    vL[i] = L[i] - aL[i]; vR[i] = R[i] - aR[i];
  }
  return { acc: [aL, aR], voc: [vL, vR], energy };
}

/** onnxruntime-web oturumu ile maske çalıştırıcı. */
export function maskRunner(ort, session) {
  return async mag => {
    const out = await session.run({ mag: new ort.Tensor('float32', mag, [1, T, F, 2]) });
    return out.acc_mask.data;
  };
}
