/**
 * sensor.js —— 读取手机 IMU 并重采样到固定 50 Hz
 *
 * 手机 devicemotion 的回调间隔不均匀（常见 16~60 ms 抖动），
 * 直接按回调计数会让"窗口 64 点"对应的真实时长每次都不同。
 * 这里用线性插值把数据重采样到严格的 50 Hz 网格，训练与监测才一致。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sensor = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var FS = 50;
  var PERIOD = 1000 / FS;

  var S = {
    fs: FS,
    running: false,
    onSample: null,      // function([ax,ay,az,gx,gy,gz])
    onStatus: null,      // function({type, ...})
    _handler: null,
    _last: null,
    _next: 0,
    _got: 0,
    _t0: 0,
    _lastEventAt: 0,
    _watch: null
  };

  S.isSupported = function () {
    return typeof window !== 'undefined' && typeof DeviceMotionEvent !== 'undefined';
  };

  /** 必须在用户手势（点击）里调用，iOS 才允许申请权限 */
  S.start = function () {
    if (S.running) return Promise.resolve(true);
    return new Promise(function (resolve, reject) {
      if (!S.isSupported()) {
        reject(new Error('本浏览器不支持 DeviceMotion'));
        return;
      }
      var go = function () {
        S._last = null; S._next = 0; S._got = 0; S._t0 = performance.now();
        S._lastEventAt = performance.now();
        S._handler = function (e) { S._on(e); };
        window.addEventListener('devicemotion', S._handler, false);
        S.running = true;
        S._watch = setInterval(function () {
          if (S.running && S.onStatus && performance.now() - S._lastEventAt > 2500) {
            S.onStatus({ type: 'silent' });
          }
        }, 2000);
        resolve(true);
      };
      if (typeof DeviceMotionEvent.requestPermission === 'function') {
        DeviceMotionEvent.requestPermission().then(function (res) {
          if (res === 'granted') go();
          else reject(new Error('没有获得运动传感器权限'));
        }).catch(function (e) { reject(e); });
      } else {
        go();
      }
    });
  };

  S.stop = function () {
    if (S._handler) {
      window.removeEventListener('devicemotion', S._handler);
      S._handler = null;
    }
    if (S._watch) { clearInterval(S._watch); S._watch = null; }
    S.running = false;
    S._last = null;
  };

  S._on = function (e) {
    if (!S.running) return;
    var a = e.accelerationIncludingGravity || e.acceleration;
    if (!a || a.x == null) return;
    var r = e.rotationRate || {};
    var t = performance.now();
    S._lastEventAt = t;

    // 单位：m/s²、deg/s
    var s = [a.x, a.y, a.z, r.beta || 0, r.gamma || 0, r.alpha || 0];

    if (!S._last) {
      S._last = { t: t, s: s };
      S._next = t + PERIOD;
      return;
    }
    var gap = t - S._last.t;
    if (gap <= 0) return;
    if (gap > 2000) {                     // 切后台很久，重置
      S._last = { t: t, s: s };
      S._next = t + PERIOD;
      return;
    }

    while (S._next <= t) {
      var k = (S._next - S._last.t) / gap;
      var out = [
        S._last.s[0] + (s[0] - S._last.s[0]) * k,
        S._last.s[1] + (s[1] - S._last.s[1]) * k,
        S._last.s[2] + (s[2] - S._last.s[2]) * k,
        S._last.s[3] + (s[3] - S._last.s[3]) * k,
        S._last.s[4] + (s[4] - S._last.s[4]) * k,
        S._last.s[5] + (s[5] - S._last.s[5]) * k
      ];
      S._got++;
      if (S.onSample) S.onSample(out);
      S._next += PERIOD;
    }
    S._last = { t: t, s: s };
  };

  /** 实测采样率（大致） */
  S.effectiveRate = function () {
    if (!S._t0 || !S._got) return 0;
    return S._got / ((performance.now() - S._t0) / 1000);
  };

  return S;
});
