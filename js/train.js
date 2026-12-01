/**
 * train.js —— 在浏览器里拟合模型
 * 每类需要 ≥ 20 条录制；按"录制"分组切分训练/测试，避免同一段时间窗同时出现在两边。
 */
(function () {
  'use strict';
  var App = window.App = window.App || {};
  var $ = function (id) { return document.getElementById(id); };

  var training = false;
  var pending = false;
  var lastResult = null;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function countByClass(recs) {
    var c = new Array(App.CLASSES.length).fill(0);
    recs.forEach(function (r) { if (r.cls >= 0 && r.cls < c.length) c[r.cls]++; });
    return c;
  }

  function ready(counts) {
    return counts.every(function (n) { return n >= App.MIN_PER_CLASS; });
  }

  /* ---------------- 数据集 ---------------- */
  function buildDataset(recs) {
    var byClass = App.CLASSES.map(function () { return []; });
    recs.forEach(function (r) { if (byClass[r.cls]) byClass[r.cls].push(r); });
    byClass.forEach(function (list) {
      list.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    });

    var Xtr = [], ytr = [], Xte = [], yte = [];
    var skippedFall = 0, windowsPerClass = new Array(App.CLASSES.length).fill(0);

    byClass.forEach(function (list, cls) {
      list.forEach(function (rec, idx) {
        var isTest = (idx % 5 === 4) && list.length >= 5;   // 每 5 条留 1 条做测试
        var wins = Dataset.buildWindows(rec, { stride: 25, fallStride: 12 });
        if (rec.kind === 'fall' && wins.length === 0) { skippedFall++; return; }
        for (var i = 0; i < wins.length; i++) {
          var f = new Float64Array(App.NFEAT);
          Features.extract(wins[i].buf, f);
          if (isTest) { Xte.push(f); yte.push(cls); }
          else { Xtr.push(f); ytr.push(cls); windowsPerClass[cls]++; }
        }
      });
    });

    function pack(arr) {
      var X = new Float32Array(arr.length * App.NFEAT);
      arr.forEach(function (v, i) { X.set(v, i * App.NFEAT); });
      return X;
    }

    return {
      Xtr: pack(Xtr), ytr: Uint8Array.from(ytr),
      Xte: pack(Xte), yte: Uint8Array.from(yte),
      nTrain: Xtr.length, nTest: Xte.length,
      skippedFall: skippedFall, windowsPerClass: windowsPerClass
    };
  }

  /* ---------------- 训练 ---------------- */
  async function train(manual) {
    if (training) { pending = true; return; }
    training = true;
    var t0 = Date.now();

    try {
      setBusy(true);
      var recs = await DB.allRecordings();
      var counts = countByClass(recs);
      if (!ready(counts)) {
        App.toast('还有动作没达到 ' + App.MIN_PER_CLASS + ' 条', 'err');
        return;
      }
      var ds = buildDataset(recs);
      if (ds.nTrain < 50) throw new Error('训练窗口太少：' + ds.nTrain);

      updateStat('正在提取特征并训练…');
      $('trainBar').style.width = '2%';

      var trainer = new RF.Trainer(ds.Xtr, ds.ytr, App.CLASSES.length, {
        nTrees: 48, maxDepth: 16, minLeaf: 3, seed: 42
      });
      while (!trainer.done()) {
        trainer.step();
        $('trainBar').style.width = (4 + trainer.progress() * 86).toFixed(1) + '%';
        updateStat('正在训练第 ' + trainer.trees.length + '/' + trainer.opt.nTrees + ' 棵树…');
        await sleep(0);
      }

      updateStat('正在评估…');
      $('trainBar').style.width = '94%';

      var model = trainer.model();
      model.classes = App.CLASSES.map(function (c) { return c.label; });

      // 评估
      var C = App.CLASSES.length;
      var conf = [];
      for (var i = 0; i < C; i++) conf.push(new Array(C).fill(0));
      var correct = 0;
      for (var t = 0; t < ds.nTest; t++) {
        var x = ds.Xte.subarray(t * App.NFEAT, (t + 1) * App.NFEAT);
        var p = RF.predictProba(model, x);
        var best = 0;
        for (var k = 1; k < C; k++) if (p[k] > p[best]) best = k;
        conf[ds.yte[t]][best]++;
        if (best === ds.yte[t]) correct++;
      }
      var acc = ds.nTest ? correct / ds.nTest : 0;

      model.meta = {
        trainedAt: Date.now(),
        acc: acc,
        nTrain: ds.nTrain,
        nTest: ds.nTest,
        skippedFall: ds.skippedFall,
        counts: counts,
        windowsPerClass: ds.windowsPerClass,
        ms: Date.now() - t0,
        conf: conf
      };

      await DB.setMeta('model', model);
      App.setModel(model);
      lastResult = model.meta;

      $('trainBar').style.width = '100%';
      updateStat('拟合完成');
      renderResult(model);
      App.toast('模型已更新，准确率 ' + (acc * 100).toFixed(1) + '%', 'ok');
    } catch (e) {
      console.error(e);
      App.toast('训练失败：' + e.message, 'err');
      updateStat('训练失败：' + e.message);
    } finally {
      training = false;
      setBusy(false);
      if (pending) { pending = false; setTimeout(function () { train(false); }, 300); }
    }
  }

  /* ---------------- 界面 ---------------- */
  function setBusy(b) {
    $('trainBtn').disabled = b;
    $('trainBtn').textContent = b ? '拟合中…' : '开始拟合';
    $('trainBar').classList.toggle('warn', false);
  }

  function updateStat(html) {
    $('trainStat').innerHTML = html;
  }

  function renderReadiness(counts) {
    var C = App.CLASSES.length;
    var lack = [];
    for (var i = 0; i < C; i++) {
      if ((counts[i] || 0) < App.MIN_PER_CLASS) lack.push(App.CLASSES[i].label);
    }
    if (!lack.length) {
      updateStat('数据齐全，可以拟合了。<br><b>' + C + ' 个动作</b>都达到 ' + App.MIN_PER_CLASS + ' 条以上。');
      $('trainBtn').disabled = training;
    } else {
      updateStat('还差 <b>' + lack.length + '</b> 个动作没到 ' + App.MIN_PER_CLASS + ' 条：<br><span class="bad">' +
        lack.slice(0, 4).join('、') + (lack.length > 4 ? ' 等' : '') + '</span>');
      $('trainBtn').disabled = true;
    }
  }

  function renderResult(model) {
    var m = model.meta;
    $('resultCard').style.display = '';
    var d = new Date(m.trainedAt);
    $('resultTime').textContent = d.toLocaleString('zh-CN', { hour12: false });

    var perClass = App.CLASSES.map(function (c, i) {
      var tot = 0, ok = 0;
      for (var j = 0; j < App.CLASSES.length; j++) {
        tot += m.conf[i][j];
        if (i === j) ok += m.conf[i][j];
      }
      return tot ? ok / tot : 0;
    });
    var worst = Math.min.apply(null, perClass);

    $('metrics').innerHTML =
      '<div class="metric"><div class="k">整体准确率</div><div class="v">' +
        (m.acc * 100).toFixed(1) + '<small>%</small></div></div>' +
      '<div class="metric"><div class="k">最差类别召回</div><div class="v">' +
        (worst * 100).toFixed(1) + '<small>%</small></div></div>' +
      '<div class="metric"><div class="k">训练窗口</div><div class="v">' + m.nTrain +
        '<small> / 测试 ' + m.nTest + '</small></div></div>' +
      '<div class="metric"><div class="k">耗时</div><div class="v">' + m.ms +
        '<small> ms</small></div></div>';

    renderConfusion(m.conf);

    if (m.skippedFall > 0) {
      App.toast('有 ' + m.skippedFall + ' 条跌倒录制没检测到冲击，未参与训练', 'err');
    }
  }

  function renderConfusion(conf) {
    var C = App.CLASSES.length;
    var html = '<tr><th></th>';
    for (var j = 0; j < C; j++) html += '<th>' + App.CLASSES[j].short + '</th>';
    html += '</tr>';
    for (var i = 0; i < C; i++) {
      var rowTotal = conf[i].reduce(function (a, b) { return a + b; }, 0) || 1;
      html += '<tr><th style="text-align:right">' + App.CLASSES[i].short + '</th>';
      for (j = 0; j < C; j++) {
        var v = conf[i][j];
        var p = v / rowTotal;
        var bg = v ? 'rgba(77,163,255,' + (0.12 + 0.75 * p).toFixed(2) + ')' : 'transparent';
        html += '<td class="' + (i === j ? 'diag' : '') + '" style="background:' + bg + '">' + (v || '') + '</td>';
      }
      html += '</tr>';
    }
    $('confusion').innerHTML = html;
  }

  function onDataChanged() {
    DB.counts().then(function (counts) {
      renderReadiness(counts);
      var auto = $('autoChk').checked;
      if (auto && ready(counts) && !training) {
        App.toast('数据已更新，自动重新拟合…');
        setTimeout(function () { train(false); }, 600);
      }
    });
  }

  function init() {
    $('trainBtn').addEventListener('click', function () { train(true); });
    DB.counts().then(renderReadiness);
    DB.getMeta('model').then(function (m) {
      if (m && m.meta) renderResult(m);
    });
  }

  App.train = { init: init, onDataChanged: onDataChanged, trainNow: train, ready: ready,
    renderReadiness: renderReadiness, renderResult: renderResult };
})();
