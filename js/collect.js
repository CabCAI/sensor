/**
 * collect.js —— 数据采集
 * 选动作 → 3 秒准备 → 录 15 秒（50 Hz，750 点）→ 自动存进 IndexedDB
 */
(function () {
  'use strict';
  var App = window.App = window.App || {};
  var $ = function (id) { return document.getElementById(id); };

  var FS = 50, DURATION = 15, TOTAL = FS * DURATION;

  var st = {
    place: 'hand',
    state: 'static',
    phase: 'idle',          // idle | countdown | recording
    buf: null,
    n: 0,
    lastRec: null
  };

  function clsIndex(place, state) {
    return (place === 'hand' ? 0 : 4) + ['static', 'walk', 'run', 'fall'].indexOf(state);
  }

  function curClass() {
    return App.CLASSES[clsIndex(st.place, st.state)];
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---------------- 界面 ---------------- */
  function renderSelection() {
    var c = curClass();
    $('collectHint').textContent = c.kind === 'fall'
      ? '跌倒录制：站好 → 开始 → 自然倒下 → 保持躺地 2 秒。请在有软垫的地方，注意安全。'
      : (c.kind === 'run'
        ? '跑步录制：保持较快速度，手机拿稳或放在口袋里。'
        : '每次录制 15 秒，50 Hz 采样。点“开始录制”后有 3 秒准备时间。');
    Array.prototype.forEach.call($('stateGrid').children, function (b) {
      b.classList.toggle('active', b.dataset.state === st.state);
    });
    Array.prototype.forEach.call($('placeSeg').children, function (b) {
      b.classList.toggle('active', b.dataset.place === st.place);
    });
  }

  function renderCounts(counts) {
    var box = $('counts');
    box.innerHTML = '';
    var total = 0;
    App.CLASSES.forEach(function (c, i) {
      var n = counts[i] || 0;
      total += n;
      var row = document.createElement('div');
      row.className = 'count-row' + (n >= App.MIN_PER_CLASS ? ' ok' : '');
      row.dataset.cls = i;
      row.innerHTML = '<span class="lb"></span><span class="tr"><span class="fl"></span></span><span class="nm"></span>';
      row.querySelector('.lb').textContent = c.label;
      row.querySelector('.fl').style.width = Math.min(100, n / App.MIN_PER_CLASS * 100) + '%';
      row.querySelector('.nm').textContent = n + '/' + App.MIN_PER_CLASS;
      row.addEventListener('click', function () {
        st.place = c.place;
        st.state = c.state;
        renderSelection();
        App.toast('已选择：' + c.label);
      });
      box.appendChild(row);
    });
    $('totalCount').textContent = total + ' 条';
  }

  function setProgress(p) {
    $('recBar').style.width = (p * 100).toFixed(1) + '%';
  }

  function drawPreview(rec) {
    var cv = $('previewCanvas');
    if (!cv || !cv.clientWidth) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = cv.clientWidth, h = 88;
    cv.width = w * dpr; cv.height = h * dpr;
    cv.style.height = h + 'px';
    var ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#080d13';
    ctx.fillRect(0, 0, w, h);

    var s = rec.samples, n = s.length / 6;
    var mag = new Float64Array(n), lo = Infinity, hi = -Infinity;
    for (var i = 0; i < n; i++) {
      var m = Math.sqrt(s[i * 6] * s[i * 6] + s[i * 6 + 1] * s[i * 6 + 1] + s[i * 6 + 2] * s[i * 6 + 2]);
      mag[i] = m;
      if (m < lo) lo = m;
      if (m > hi) hi = m;
    }
    if (hi - lo < 4) { lo -= 2; hi += 2; }
    ctx.strokeStyle = '#4da3ff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (i = 0; i < n; i++) {
      var x = i / (n - 1) * (w - 4) + 2;
      var y = h - 2 - (mag[i] - lo) / (hi - lo) * (h - 4);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 2g 参考线
    var y2 = h - 2 - (19.6 - lo) / (hi - lo) * (h - 4);
    if (y2 > 0 && y2 < h) {
      ctx.strokeStyle = 'rgba(255,77,79,.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(0, y2); ctx.lineTo(w, y2); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = '#4a5b70';
    ctx.font = '10px sans-serif';
    ctx.fillText('加速度模长  峰值 ' + hi.toFixed(1) + ' m/s²', 6, 12);
  }

  /* ---------------- 录制 ---------------- */
  function startOrCancel() {
    if (st.phase === 'recording' || st.phase === 'countdown') { cancelRecording('已取消'); return; }
    if (st.phase !== 'idle') return;
    run();
  }

  function cancelRecording(msg) {
    st.phase = 'idle';
    Sensor.onSample = null;
    Sensor.stop();
    $('recBtn').textContent = '开始录制';
    $('recBtn').classList.remove('danger');
    $('recState').textContent = '已取消';
    $('recSub').textContent = '可以重新开始';
    setProgress(0);
    if (msg) App.toast(msg);
  }

  async function run() {
    var cls = curClass();
    st.phase = 'countdown';
    $('recBtn').classList.add('danger');
    $('recBtn').textContent = '取消';
    setProgress(0);

    if (App.monitor && App.monitor.isRunning()) App.monitor.stop();

    try {
      await Sensor.start();
    } catch (e) {
      st.phase = 'idle';
      $('recBtn').classList.remove('danger');
      $('recBtn').textContent = '开始录制';
      App.toast(e.message || '无法读取传感器', 'err');
      $('recState').textContent = '传感器不可用';
      $('recSub').textContent = '需要 https 或 localhost';
      return;
    }

    for (var i = 3; i > 0; i--) {
      $('recState').textContent = '准备 ' + i + ' 秒';
      $('recSub').textContent = cls.label + ' · 站好别动';
      await sleep(1000);
      if (st.phase !== 'countdown') return;   // 被取消
    }

    st.buf = new Float32Array(TOTAL * 6);
    st.n = 0;
    st.phase = 'recording';
    $('recState').textContent = '录制中…';
    $('recBtn').textContent = '停止录制';

    Sensor.onSample = function (s) {
      if (st.phase !== 'recording') return;
      if (st.n < TOTAL) {
        var o = st.n * 6;
        st.buf[o] = s[0]; st.buf[o + 1] = s[1]; st.buf[o + 2] = s[2];
        st.buf[o + 3] = s[3]; st.buf[o + 4] = s[4]; st.buf[o + 5] = s[5];
        st.n++;
        if (st.n % 10 === 0) {
          setProgress(st.n / TOTAL);
          $('recSub').textContent = (DURATION - st.n / FS).toFixed(1) + ' 秒  ·  ' + st.n + '/' + TOTAL + ' 点';
        }
      }
      if (st.n >= TOTAL) finish();
    };
  }

  async function finish() {
    if (st.phase !== 'recording') return;
    st.phase = 'saving';
    Sensor.onSample = null;
    Sensor.stop();
    setProgress(1);

    var rec = {
      cls: clsIndex(st.place, st.state),
      kind: st.state,
      place: st.place,
      fs: FS,
      samples: st.buf.slice(0, st.n * 6)
    };

    if (st.n < TOTAL * 0.9) {
      st.phase = 'idle';
      $('recBtn').textContent = '开始录制';
      $('recBtn').classList.remove('danger');
      $('recState').textContent = '采样不足';
      $('recSub').textContent = '只拿到 ' + st.n + ' 点，请重试';
      App.toast('采样不足，请重试', 'err');
      return;
    }

    try {
      await DB.addRecording(rec);
    } catch (e) {
      App.toast('保存失败：' + e.message, 'err');
    }

    st.lastRec = rec;
    st.phase = 'idle';
    $('recBtn').textContent = '开始录制';
    $('recBtn').classList.remove('danger');
    $('recState').textContent = '已保存';
    $('recSub').textContent = curClass().label + ' · ' + st.n + ' 点';
    setProgress(1);

    $('previewCard').style.display = '';
    $('previewLabel').textContent = curClass().label + ' · ' + (st.n / FS).toFixed(1) + ' s';
    setTimeout(function () { drawPreview(rec); }, 30);

    if (rec.kind === 'fall') {
      var chk = Dataset.checkFallRecording(rec.samples, FS);
      if (!chk.ok) {
        App.toast('已保存，但没检测到 2g 以上冲击：这段不会参与训练，建议重录', 'err');
      } else {
        App.toast('已保存（冲击 ' + (chk.maxMag / 9.81).toFixed(1) + 'g）', 'ok');
      }
    } else {
      App.toast('已保存：' + curClass().label, 'ok');
    }

    await App.refreshCounts();
    if (App.train && App.train.onDataChanged) App.train.onDataChanged();
  }

  function init() {
    $('placeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-place]');
      if (!b || st.phase !== 'idle') return;
      st.place = b.dataset.place;
      renderSelection();
    });
    $('stateGrid').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-state]');
      if (!b || st.phase !== 'idle') return;
      st.state = b.dataset.state;
      renderSelection();
    });
    $('recBtn').addEventListener('click', startOrCancel);
    renderSelection();
  }

  App.collect = {
    init: init,
    renderCounts: renderCounts,
    isBusy: function () { return st.phase !== 'idle'; },
    lastRecording: function () { return st.lastRec; }
  };
})();
