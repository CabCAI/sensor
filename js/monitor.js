/**
 * monitor.js —— 实时监测
 * 64 点窗口（1.28 s）每 160 ms 滑一次 → 特征 → 随机森林 → 平滑 → 跌倒报警
 */
(function () {
  'use strict';
  var App = window.App = window.App || {};
  var $ = function (id) { return document.getElementById(id); };

  var WIN = 64, HOP = 8, FS = 50;
  var COLORS = ['#ff4d4f', '#ff7a45', '#ffb347', '#ff4d4f',
                '#7c8ca3', '#34d399', '#fbbf24', '#ff4d4f'];
  var ICONS = { static: '🧍', walk: '🚶', run: '🏃', fall: '🤕' };

  var st = {
    running: false,
    samples: [],
    ema: null,
    hits: 0,
    armed: true,
    alarm: false,
    alarmTimer: null,
    countdown: 0,
    n: 0,
    lastRate: 0,
    rateTimer: null
  };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fallIndices() {
    var out = [];
    App.CLASSES.forEach(function (c, i) { if (c.kind === 'fall') out.push(i); });
    return out;
  }

  /* ---------------- 概率条 ---------------- */
  function renderBars() {
    var box = $('bars');
    box.innerHTML = '';
    App.CLASSES.forEach(function (c, i) {
      var row = document.createElement('div');
      row.className = 'bar-row';
      row.innerHTML = '<span class="lb"></span><span class="bar-track"><span class="bar-fill" style="background:' +
        COLORS[i % COLORS.length] + '"></span></span><span class="vl">0%</span>';
      row.querySelector('.lb').textContent = c.label;
      box.appendChild(row);
    });
  }

  function updateBars(p) {
    var rows = $('bars').children;
    for (var i = 0; i < rows.length; i++) {
      var v = Math.max(0, Math.min(1, p[i] || 0));
      rows[i].querySelector('.bar-fill').style.width = (v * 100).toFixed(1) + '%';
      rows[i].querySelector('.vl').textContent = (v * 100).toFixed(0) + '%';
    }
  }

  /* ---------------- 主循环 ---------------- */
  function onSample(s) {
    if (!st.running) return;
    st.samples.push(s);
    if (st.samples.length > WIN) st.samples.shift();
    st.n++;
    if (st.samples.length === WIN && st.n % HOP === 0) infer();
  }

  function infer() {
    var win = new Float32Array(WIN * 6);
    for (var i = 0; i < WIN; i++) {
      var s = st.samples[i];
      for (var c = 0; c < 6; c++) win[i * 6 + c] = s[c];
    }
    var f = new Float64Array(App.NFEAT);
    Features.extract(win, f);
    var raw = RF.predictProba(App.model, f);

    if (!st.ema) st.ema = Float64Array.from(raw);
    else for (i = 0; i < raw.length; i++) st.ema[i] = 0.4 * raw[i] + 0.6 * st.ema[i];

    var ema = st.ema;
    var best = 0;
    for (i = 1; i < ema.length; i++) if (ema[i] > ema[best]) best = i;

    var fi = fallIndices();
    var pFall = 0;
    for (i = 0; i < fi.length; i++) pFall += ema[fi[i]];

    renderDecision(best, ema, pFall);
    updateBars(ema);
    checkFall(pFall);
  }

  function renderDecision(best, ema, pFall) {
    var c = App.CLASSES[best];
    var key = c.kind === 'fall' ? 'fall' : (c.kind === 'static' ? 'idle' : c.kind);
    $('stateBox').dataset.k = key;
    $('stateIcon').textContent = ICONS[c.kind] || '❔';
    $('stateName').textContent = c.label;
    $('stateHint').textContent = '置信度 ' + (ema[best] * 100).toFixed(0) + '%  ·  跌倒概率 ' +
      (pFall * 100).toFixed(0) + '%';

    var cv = $('liveCanvas');
    if (cv && cv.clientWidth) {
      var s = st.samples[st.samples.length - 1];
      $('liveNow').textContent = 'Ax ' + s[0].toFixed(0) + ' Ay ' + s[1].toFixed(0) + ' Az ' + s[2].toFixed(0);
    }
  }

  function checkFall(pFall) {
    var thr = App.settings.fallThr;
    if (pFall >= thr) {
      st.hits++;
      if (st.hits >= App.settings.needHits && st.armed) fire();
    } else {
      st.hits = Math.max(0, st.hits - 1);
      if (st.armed === false && st.hits === 0 && pFall < thr * 0.75) st.armed = true;
    }
  }

  /* ---------------- 报警 ---------------- */
  var audio = null, beepTimer = null;

  function beep(on) {
    if (!on) {
      if (beepTimer) { clearInterval(beepTimer); beepTimer = null; }
      return;
    }
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var play = function () {
        var o = audio.createOscillator(), g = audio.createGain();
        o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.08;
        o.connect(g); g.connect(audio.destination);
        o.start(); o.stop(audio.currentTime + 0.18);
      };
      play();
      beepTimer = setInterval(play, 700);
    } catch (e) {}
  }

  function fire() {
    st.alarm = true;
    st.countdown = App.settings.alarmSec;
    $('overlay').classList.add('show');
    $('alarmSub').textContent = '跌倒概率 ' + Math.round((st.ema ? fallProb() : 0) * 100) + '%，请确认状态';
    $('alarmCount').textContent = st.countdown;
    beep(true);
    if (navigator.vibrate) { try { navigator.vibrate([300, 120, 300, 120, 600]); } catch (e) {} }
    App.log('触发跌倒报警');

    clearInterval(st.alarmTimer);
    st.alarmTimer = setInterval(function () {
      st.countdown--;
      $('alarmCount').textContent = Math.max(0, st.countdown);
      if (st.countdown <= 0) {
        clearInterval(st.alarmTimer);
        document.querySelector('.alarm-title').textContent = '已超时 · 请尽快求助';
        App.log('报警超时未响应');
        setTimeout(function () { closeAlarm(); }, 4000);
      }
    }, 1000);
  }

  function fallProb() {
    var fi = fallIndices(), s = 0;
    for (var i = 0; i < fi.length; i++) s += st.ema[fi[i]];
    return s;
  }

  function closeAlarm() {
    st.alarm = false;
    clearInterval(st.alarmTimer);
    st.alarmTimer = null;
    beep(false);
    $('overlay').classList.remove('show');
    document.querySelector('.alarm-title').textContent = '检测到跌倒';
    st.armed = false;
    st.hits = 0;
    setTimeout(function () {
      if (st.running) st.armed = true;
    }, 8000);
  }

  /* ---------------- 绘制 ---------------- */
  var lastDraw = 0;
  function draw(ts) {
    if (ts - lastDraw > 100) {
      lastDraw = ts;
      var cv = $('liveCanvas');
      if (cv && cv.clientWidth && st.samples.length > 8) {
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        var w = cv.clientWidth, h = 86;
        if (cv.width !== Math.round(w * dpr)) {
          cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
        }
        var ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#080d13';
        ctx.fillRect(0, 0, w, h);

        var n = st.samples.length, lo = -12, hi = 12;
        for (var i = 0; i < n; i++) {
          for (var c = 0; c < 3; c++) {
            var v = st.samples[i][c];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        var span = Math.max(6, hi - lo);
        var cols = ['#4da3ff', '#34d399', '#fbbf24'];
        for (c = 0; c < 3; c++) {
          ctx.strokeStyle = cols[c];
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          for (i = 0; i < n; i++) {
            var x = i / (n - 1) * (w - 4) + 2;
            var y = h - 2 - (st.samples[i][c] - lo) / span * (h - 4);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }
    }
    if (st.running) requestAnimationFrame(draw);
  }

  /* ---------------- 启停 ---------------- */
  async function start() {
    if (st.running) return;
    if (!App.model) {
      App.toast('还没有模型：先采集 8 类各 20 条，再点“开始拟合”', 'err');
      return;
    }
    if (App.collect && App.collect.isBusy()) { App.toast('正在录制，先结束录制'); return; }

    try {
      await Sensor.start();
    } catch (e) {
      App.toast(e.message || '无法读取传感器', 'err');
      return;
    }

    st.samples = [];
    st.ema = null;
    st.hits = 0;
    st.armed = true;
    st.n = 0;
    st.running = true;
    Sensor.onSample = onSample;
    $('monBtn').textContent = '停止监测';
    $('monBtn').classList.add('danger');
    $('tagModel').textContent = '模型：' + (App.model.meta ? new Date(App.model.meta.trainedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '已加载');
    requestAnimationFrame(draw);

    clearInterval(st.rateTimer);
    st.rateTimer = setInterval(function () {
      var r = Sensor.effectiveRate();
      $('tagRate').textContent = '采样：' + r.toFixed(1) + ' Hz';
    }, 1000);
    App.log('开始监测');
  }

  function stop() {
    st.running = false;
    Sensor.onSample = null;
    Sensor.stop();
    clearInterval(st.rateTimer);
    $('monBtn').textContent = '开始监测';
    $('monBtn').classList.remove('danger');
    $('stateBox').dataset.k = 'none';
    $('stateIcon').textContent = '⏸';
    $('stateName').textContent = '未开始';
    $('stateHint').textContent = '先采集并拟合模型，再开始监测';
    App.log('停止监测');
  }

  function init() {
    renderBars();
    $('monBtn').addEventListener('click', function () {
      if (st.running) stop(); else start();
    });
    $('btnImOk').addEventListener('click', function () { closeAlarm(); App.log('用户取消了报警', 'ok'); });
    $('btnHelp').addEventListener('click', function () {
      document.querySelector('.alarm-title').textContent = '已请求帮助';
      $('alarmSub').textContent = '（示例）此处应接入短信 / 电话 / 推送通知紧急联系人';
      beep(false);
      clearInterval(st.alarmTimer);
      setTimeout(closeAlarm, 5000);
      App.log('用户请求帮助', 'fall');
    });
    Sensor.onStatus = function (s) {
      if (s.type === 'silent' && st.running) App.toast('收不到传感器数据：确认 https 打开、页面在前台', 'err');
    };
  }

  App.monitor = {
    init: init,
    start: start,
    stop: stop,
    isRunning: function () { return st.running; }
  };
})();
