/**
 * dataset.js —— 把一条 15 秒录制切成训练窗口（训练与采集共用）
 *
 * 关键点：一条"跌倒"录制里，大部分时间是跌倒前的站立和跌倒后的躺地，
 * 如果把整段都标成"跌倒"，模型就会把站立学成跌倒（召回率崩、误报爆炸）。
 * 所以对跌倒类只保留冲击前后约 ±0.9 s 的窗口，其余全部丢弃。
 *
 * 其余类别整段都用。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Dataset = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CH = 6;
  var WIN = 64;

  /** 找冲击点：加速度模长最大值，且必须超过 2g（19.62 m/s²） */
  function findFallEvent(samples, fs) {
    var n = samples.length / CH;
    var best = -1, bestMag = 0;
    for (var t = 0; t < n; t++) {
      var o = t * CH;
      var m = Math.sqrt(samples[o] * samples[o] + samples[o + 1] * samples[o + 1] +
                        samples[o + 2] * samples[o + 2]);
      if (m > bestMag) { bestMag = m; best = t; }
    }
    if (bestMag < 20) return null;
    return { index: best, maxMag: bestMag };
  }

  /**
   * @param {Object} rec  {cls:number, samples:Float32Array, fs:number, kind?:string}
   * @param {Object} opt  {stride:number, fallStride:number, fallHalfSec:number}
   * @returns {Array<{buf:Float32Array, cls:number}>}
   */
  function buildWindows(rec, opt) {
    opt = opt || {};
    var fs = rec.fs || 50;
    var stride = opt.stride || 25;
    var fallStride = opt.fallStride || 12;
    var half = Math.round((opt.fallHalfSec || 0.9) * fs);
    var n = rec.samples.length / CH;
    var kind = rec.kind || (['static', 'walk', 'run', 'fall'][rec.cls % 4]);

    var ev = kind === 'fall' ? findFallEvent(rec.samples, fs) : null;
    var out = [];

    if (kind === 'fall' && ev) {
      var start = Math.max(0, ev.index - half - WIN + 1);
      var end = Math.min(n - WIN, ev.index + half);
      for (var s = start; s <= end; s += fallStride) {
        out.push({ buf: rec.samples.slice(s * CH, (s + WIN) * CH), cls: rec.cls });
      }
      return out;
    }

    if (kind === 'fall') return out;   // 没检测到冲击的跌倒录制不参与训练

    for (var i = 0; i + WIN <= n; i += stride) {
      out.push({ buf: rec.samples.slice(i * CH, (i + WIN) * CH), cls: rec.cls });
    }
    return out;
  }

  /** 采集后立刻检查这段跌倒也录到了冲击，供 UI 提示 */
  function checkFallRecording(samples, fs) {
    var ev = findFallEvent(samples, fs);
    return ev ? { ok: true, index: ev.index, maxMag: ev.maxMag }
              : { ok: false, reason: '没有检测到超过 2g 的冲击，可能没真跌或录晚了' };
  }

  return { WIN: WIN, CH: CH, buildWindows: buildWindows, findFallEvent: findFallEvent,
           checkFallRecording: checkFallRecording };
});
