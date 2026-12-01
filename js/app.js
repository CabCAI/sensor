/**
 * app.js —— 应用骨架：类别定义、Tab、设置、启动
 */
(function () {
  'use strict';
  var App = window.App = window.App || {};
  var $ = function (id) { return document.getElementById(id); };

  App.MIN_PER_CLASS = 20;
  App.NFEAT = Features.NFEAT;

  App.CLASSES = [
    { key: 'hand_static',   label: '手持 · 静止', short: '手静', place: 'hand',   state: 'static', kind: 'static' },
    { key: 'hand_walk',     label: '手持 · 步行', short: '手走', place: 'hand',   state: 'walk',   kind: 'walk' },
    { key: 'hand_run',      label: '手持 · 跑步', short: '手跑', place: 'hand',   state: 'run',    kind: 'run' },
    { key: 'hand_fall',     label: '手持 · 跌倒', short: '手跌', place: 'hand',   state: 'fall',   kind: 'fall' },
    { key: 'pocket_static', label: '口袋 · 静止', short: '袋静', place: 'pocket', state: 'static', kind: 'static' },
    { key: 'pocket_walk',   label: '口袋 · 步行', short: '袋走', place: 'pocket', state: 'walk',   kind: 'walk' },
    { key: 'pocket_run',    label: '口袋 · 跑步', short: '袋跑', place: 'pocket', state: 'run',    kind: 'run' },
    { key: 'pocket_fall',   label: '口袋 · 跌倒', short: '袋跌', place: 'pocket', state: 'fall',   kind: 'fall' }
  ];

  App.model = null;
  App.settings = { fallThr: 0.6, needHits: 3, alarmSec: 15, autoTrain: true };

  var toastTimer = null;

  App.toast = function (msg, type) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast' + (type ? ' ' + type : ''); }, 3200);
  };

  App.log = function (msg) {
    console.log('[drop-sensor]', msg);
  };

  App.setModel = function (model) {
    App.model = model;
    var el = $('pillModel');
    var txt = $('pillModelText');
    if (model && model.meta) {
      el.classList.add('on');
      el.classList.remove('warn');
      txt.textContent = '模型 ' + (model.meta.acc * 100).toFixed(0) + '%';
    } else if (model) {
      el.classList.add('on');
      txt.textContent = '模型已加载';
    } else {
      el.classList.remove('on');
      el.classList.remove('warn');
      txt.textContent = '未训练';
    }
  };

  App.refreshCounts = function () {
    return DB.counts().then(function (counts) {
      var total = 0, full = 0;
      (counts || []).forEach(function (n) { total += n; });
      App.CLASSES.forEach(function (c, i) { if ((counts[i] || 0) >= App.MIN_PER_CLASS) full++; });
      $('statusLine').textContent = '已采集 ' + total + ' 条 · ' + full + '/8 类已达标';
      if (App.collect) App.collect.renderCounts(counts);
      if (App.train) App.train.renderReadiness(counts);
      return counts;
    });
  };

  /* ---------------- Tab ---------------- */
  function initTabs() {
    $('tabbar').addEventListener('click', function (e) {
      var b = e.target.closest('.tab');
      if (!b) return;
      var name = b.dataset.tab;
      Array.prototype.forEach.call(this.querySelectorAll('.tab'), function (t) {
        t.classList.toggle('active', t === b);
      });
      Array.prototype.forEach.call(document.querySelectorAll('.view'), function (v) {
        v.classList.toggle('active', v.id === 'view-' + name);
      });
      $('main').scrollTop = 0;
      if (name === 'monitor') setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 40);
    });
  }

  App.goTab = function (name) {
    var b = document.querySelector('.tab[data-tab="' + name + '"]');
    if (b) b.click();
  };

  /* ---------------- 设置 ---------------- */
  function bindSettings() {
    var thr = $('fallThr'), need = $('needHits'), alarm = $('alarmSec');
    thr.value = Math.round(App.settings.fallThr * 100);
    need.value = App.settings.needHits;
    alarm.value = App.settings.alarmSec;
    $('fallThrVal').textContent = App.settings.fallThr.toFixed(2);
    $('needHitsVal').textContent = App.settings.needHits;
    $('alarmSecVal').textContent = App.settings.alarmSec + ' 秒';

    function save() {
      App.settings.fallThr = Number(thr.value) / 100;
      App.settings.needHits = Number(need.value);
      App.settings.alarmSec = Number(alarm.value);
      App.settings.autoTrain = $('autoChk').checked;
      $('fallThrVal').textContent = App.settings.fallThr.toFixed(2);
      $('needHitsVal').textContent = App.settings.needHits;
      $('alarmSecVal').textContent = App.settings.alarmSec + ' 秒';
      DB.setMeta('settings', App.settings);
    }
    [thr, need, alarm].forEach(function (el) { el.addEventListener('input', save); });
    $('autoChk').addEventListener('change', save);

    $('exportBtn').addEventListener('click', function () {
      DB.exportAll().then(function (data) {
        var blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        var a = document.createElement('a');
        var d = new Date();
        var p = function (n) { return String(n).padStart(2, '0'); };
        a.href = URL.createObjectURL(blob);
        a.download = 'drop-sensor-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
          '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
        App.toast('已导出 ' + data.recordings.length + ' 条录制', 'ok');
      }).catch(function (e) { App.toast('导出失败：' + e.message, 'err'); });
    });

    $('importBtn').addEventListener('click', function () { $('importFile').click(); });
    $('importFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () {
        try {
          var data = JSON.parse(fr.result);
          DB.importAll(data).then(function (n) {
            App.refreshCounts();
            App.toast('已导入 ' + n + ' 条录制', 'ok');
            if (App.train) App.train.onDataChanged();
          });
        } catch (e) {
          App.toast('导入失败：' + e.message, 'err');
        }
      };
      fr.readAsText(f);
    });

    $('clearBtn').addEventListener('click', function () {
      if (!confirm('确定清空全部录制数据和模型？此操作不可恢复。')) return;
      DB.clearAll().then(function () {
        App.setModel(null);
        App.refreshCounts();
        $('resultCard').style.display = 'none';
        App.toast('已清空', 'ok');
      });
    });
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    initTabs();
    bindSettings();

    DB.open().then(function () {
      return DB.getMeta('settings');
    }).then(function (s) {
      if (s) {
        Object.keys(s).forEach(function (k) { App.settings[k] = s[k]; });
        $('autoChk').checked = App.settings.autoTrain !== false;
        $('fallThr').value = Math.round(App.settings.fallThr * 100);
        $('needHits').value = App.settings.needHits;
        $('alarmSec').value = App.settings.alarmSec;
        $('fallThrVal').textContent = App.settings.fallThr.toFixed(2);
        $('needHitsVal').textContent = App.settings.needHits;
        $('alarmSecVal').textContent = App.settings.alarmSec + ' 秒';
      }
      return DB.getMeta('model');
    }).then(function (model) {
      if (model && model.trees) App.setModel(model);
      App.collect.init();
      App.train.init();
      App.monitor.init();
      return App.refreshCounts();
    }).then(function () {
      var q = new URLSearchParams(location.search);
      if (q.get('tab')) App.goTab(q.get('tab'));
      App.log('ready');
    }).catch(function (e) {
      console.error(e);
      $('statusLine').textContent = '初始化失败：' + e.message;
      App.toast('初始化失败：' + e.message, 'err');
    });

    // iOS 权限必须在用户手势里申请；这里只做能力提示
    if (!Sensor.isSupported()) {
      $('statusLine').textContent = '当前浏览器不支持运动传感器';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
