/**
 * features.js —— 窗口特征提取（训练与实时推理共用，保证完全一致）
 *
 * 输入：一个窗口 64 采样点 × 6 通道（ax ay az gx gy gz）
 *       加速度单位 m/s²，角速度单位 deg/s（手机原始单位）
 * 输出：42 维特征
 *
 * 这 42 维覆盖：重力方向（手持/口袋姿态）、运动强度、节律（步频）、
 * 冲击（跌倒）、失重、频谱分布。随机森林在这个特征空间上比小样本 CNN-LSTM 稳得多。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Features = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WIN = 64;          // 窗口长度（@50Hz = 1.28 s）
  var CH = 6;
  var FS = 50;
  var NFEAT = 42;

  // ---- 预计算 DFT 三角函数表（k=1..16）----
  var NBIN = 16;
  var COS = [], SIN = [], HANN = [];
  (function build() {
    for (var k = 0; k <= NBIN; k++) {
      COS[k] = new Float64Array(WIN);
      SIN[k] = new Float64Array(WIN);
      for (var n = 0; n < WIN; n++) {
        var ang = -2 * Math.PI * k * n / WIN;
        COS[k][n] = Math.cos(ang);
        SIN[k][n] = Math.sin(ang);
      }
    }
    for (var i = 0; i < WIN; i++) {
      HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1));
    }
  })();

  function corr(a, b, ma, mb, sa, sb) {
    if (sa < 1e-9 || sb < 1e-9) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - ma) * (b[i] - mb);
    return s / (a.length * sa * sb);
  }

  /**
   * @param {Float32Array|Float64Array} buf 长度 WIN*CH，行优先：t*6 + c
   * @param {Float64Array} out 长度 42
   */
  function extract(buf, out) {
    out = out || new Float64Array(NFEAT);
    var N = WIN, i, t, c;

    // 各通道一阶统计
    var mean = new Float64Array(CH), sq = new Float64Array(CH),
        vmin = new Float64Array(CH), vmax = new Float64Array(CH);
    for (c = 0; c < CH; c++) { vmin[c] = Infinity; vmax[c] = -Infinity; }
    var ax = new Float64Array(N), ay = new Float64Array(N), az = new Float64Array(N);
    var gx = new Float64Array(N), gy = new Float64Array(N), gz = new Float64Array(N);
    var axA = ax, ayA = ay, azA = az, gxA = gx, gyA = gy, gzA = gz;
    var tmp = new Float64Array(CH);

    for (t = 0; t < N; t++) {
      var o = t * CH;
      var v0 = buf[o], v1 = buf[o + 1], v2 = buf[o + 2];
      var v3 = buf[o + 3], v4 = buf[o + 4], v5 = buf[o + 5];
      ax[t] = v0; ay[t] = v1; az[t] = v2; gx[t] = v3; gy[t] = v4; gz[t] = v5;
      tmp[0] = v0; tmp[1] = v1; tmp[2] = v2; tmp[3] = v3; tmp[4] = v4; tmp[5] = v5;
      for (c = 0; c < CH; c++) {
        var v = tmp[c];
        mean[c] += v; sq[c] += v * v;
        if (v < vmin[c]) vmin[c] = v;
        if (v > vmax[c]) vmax[c] = v;
      }
    }
    var sd = new Float64Array(CH);
    for (c = 0; c < CH; c++) { mean[c] /= N; sd[c] = Math.sqrt(Math.max(0, sq[c] / N - mean[c] * mean[c])); }

    // 模长 / 角速度模长 / 冲击
    var mag = new Float64Array(N), gmag = new Float64Array(N);
    var meanMag = 0, sqMag = 0, maxMag = -Infinity, minMag = Infinity;
    var meanGmag = 0, sqGmag = 0, maxGmag = -Infinity;
    var sma = 0, freefall = 0, impact = 0;
    for (t = 0; t < N; t++) {
      var m = Math.sqrt(ax[t] * ax[t] + ay[t] * ay[t] + az[t] * az[t]);
      var gm = Math.sqrt(gx[t] * gx[t] + gy[t] * gy[t] + gz[t] * gz[t]);
      mag[t] = m; gmag[t] = gm;
      meanMag += m; sqMag += m * m;
      if (m > maxMag) maxMag = m;
      if (m < minMag) minMag = m;
      meanGmag += gm; sqGmag += gm * gm;
      if (gm > maxGmag) maxGmag = gm;
      sma += Math.abs(ax[t]) + Math.abs(ay[t]) + Math.abs(az[t]);
      if (m < 3.0) freefall++;
      if (m > 25.0) impact++;
    }
    meanMag /= N; meanGmag /= N;
    var sdMag = Math.sqrt(Math.max(0, sqMag / N - meanMag * meanMag));
    var sdGmag = Math.sqrt(Math.max(0, sqGmag / N - meanGmag * meanGmag));
    sma /= N;

    // 抖动 jerk
    var maxJerk = 0, sumJerk = 0, sqJerk = 0;
    for (t = 1; t < N; t++) {
      var j = Math.abs(mag[t] - mag[t - 1]);
      if (j > maxJerk) maxJerk = j;
      sumJerk += j; sqJerk += j * j;
    }
    var meanJerk = sumJerk / (N - 1);
    var sdJerk = Math.sqrt(Math.max(0, sqJerk / (N - 1) - meanJerk * meanJerk));

    // 频谱（对去均值的模长加汉宁窗）
    var re = new Float64Array(NBIN + 1), pow = new Float64Array(NBIN + 1);
    var pLow = 0, pMid = 0, pHigh = 0, pTotal = 0, domK = 0, domP = -1;
    for (var k = 1; k <= NBIN; k++) {
      var sr = 0, si = 0, ck = COS[k], sk = SIN[k];
      for (t = 0; t < N; t++) {
        var xv = (mag[t] - meanMag) * HANN[t];
        sr += xv * ck[t];
        si += xv * sk[t];
      }
      var p = (sr * sr + si * si) / N;
      pow[k] = p;
      pTotal += p;
      if (k <= 3) pLow += p; else if (k <= 6) pMid += p; else pHigh += p;
      if (p > domP) { domP = p; domK = k; }
    }
    var binHz = FS / WIN;
    var entropy = 0;
    if (pTotal > 1e-12) {
      for (k = 1; k <= NBIN; k++) {
        var pk = pow[k] / pTotal;
        if (pk > 1e-12) entropy -= pk * Math.log(pk);
      }
      entropy /= Math.log(NBIN);
    }

    // 过零率（模长去均值）
    var zc = 0;
    for (t = 1; t < N; t++) {
      if ((mag[t] - meanMag) * (mag[t - 1] - meanMag) < 0) zc++;
    }
    var zcr = zc * FS / (N - 1);

    // 重力方向
    var norm = Math.sqrt(mean[0] * mean[0] + mean[1] * mean[1] + mean[2] * mean[2]);
    var gx0 = 0, gy0 = 0, gz0 = 0, tilt = 0;
    if (norm > 1e-6) {
      gx0 = mean[0] / norm; gy0 = mean[1] / norm; gz0 = mean[2] / norm;
      tilt = Math.acos(Math.max(-1, Math.min(1, gz0))) * 180 / Math.PI;
    }

    out[0] = mean[0]; out[1] = mean[1]; out[2] = mean[2];
    out[3] = sd[0]; out[4] = sd[1]; out[5] = sd[2];
    out[6] = vmax[0]; out[7] = vmax[1]; out[8] = vmax[2];
    out[9] = vmin[0]; out[10] = vmin[1]; out[11] = vmin[2];
    out[12] = meanMag; out[13] = sdMag; out[14] = maxMag; out[15] = minMag;
    out[16] = sma;
    out[17] = meanGmag; out[18] = sdGmag; out[19] = maxGmag;
    out[20] = Math.abs(mean[3]); out[21] = Math.abs(mean[4]); out[22] = Math.abs(mean[5]);
    out[23] = maxJerk; out[24] = meanJerk; out[25] = sdJerk;
    out[26] = domK * binHz;
    out[27] = pLow; out[28] = pMid; out[29] = pHigh; out[30] = pTotal;
    out[31] = entropy;
    out[32] = zcr;
    out[33] = gx0; out[34] = gy0; out[35] = gz0; out[36] = tilt;
    out[37] = corr(axA, ayA, mean[0], mean[1], sd[0], sd[1]);
    out[38] = corr(ayA, azA, mean[1], mean[2], sd[1], sd[2]);
    out[39] = corr(axA, azA, mean[0], mean[2], sd[0], sd[2]);
    out[40] = freefall / N;
    out[41] = impact / N;
    return out;
  }

  /** 特征名（调试 / 展示用） */
  var NAMES = [
    'meanAx', 'meanAy', 'meanAz', 'stdAx', 'stdAy', 'stdAz',
    'maxAx', 'maxAy', 'maxAz', 'minAx', 'minAy', 'minAz',
    'meanMag', 'stdMag', 'maxMag', 'minMag', 'sma',
    'meanGmag', 'stdGmag', 'maxGmag', 'meanGx', 'meanGy', 'meanGz',
    'maxJerk', 'meanJerk', 'stdJerk',
    'domFreq', 'pLow', 'pMid', 'pHigh', 'pTotal', 'specEntropy', 'zcr',
    'gravX', 'gravY', 'gravZ', 'tilt',
    'corrXY', 'corrYZ', 'corrXZ', 'freefall', 'impact'
  ];

  return { WIN: WIN, CH: CH, FS: FS, NFEAT: NFEAT, extract: extract, NAMES: NAMES };
});
