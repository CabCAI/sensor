/**
 * rf.js —— 浏览器端可训练的随机森林（无依赖、可增量重训）
 *
 * 为什么用随机森林而不是继续堆 CNN-LSTM：
 *   每个类别只有几十条 15 秒录制时，深度网络的参数远多于有效样本，
 *   训练集能到 100%、换个人就崩。42 维人工特征 + 随机森林在同样数据量下
 *   泛化好、训练只要几秒、还能直接给出各类概率。
 *
 * 训练用 Trainer 分树构建（每棵一个 step），UI 可以在树与树之间让出主线程显示进度。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RF = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BINS = 16;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gini(counts, n) {
    var s = 0;
    for (var i = 0; i < counts.length; i++) {
      var p = counts[i] / n;
      s += p * p;
    }
    return 1 - s;
  }

  function Trainer(X, y, nClass, opt) {
    opt = opt || {};
    this.X = X;
    this.y = y;
    this.nClass = nClass;
    this.n = y.length;
    this.F = X.length / y.length;
    this.opt = {
      nTrees: opt.nTrees || 48,
      maxDepth: opt.maxDepth || 16,
      minLeaf: opt.minLeaf || 3,
      mtry: opt.mtry || Math.max(3, Math.round(Math.sqrt(this.F))),
      seed: opt.seed || 12345
    };
    this.rng = mulberry32(this.opt.seed);
    this.trees = [];
    this.importance = new Float64Array(this.F);
    this._hist = new Float64Array(BINS * nClass);
    this._right = new Float64Array(nClass);
    this._left = new Float64Array(nClass);
    this._pool = [];
    for (var f = 0; f < this.F; f++) this._pool.push(f);
  }

  Trainer.prototype.done = function () { return this.trees.length >= this.opt.nTrees; };
  Trainer.prototype.progress = function () { return this.trees.length / this.opt.nTrees; };

  Trainer.prototype.step = function () {
    var n = this.n;
    var idx = new Int32Array(n);
    var rng = this.rng;
    for (var i = 0; i < n; i++) idx[i] = (rng() * n) | 0;
    this.trees.push(this._build(idx, 0));
    return this.trees.length;
  };

  Trainer.prototype._leaf = function (counts, n) {
    var p = new Array(this.nClass);
    for (var c = 0; c < this.nClass; c++) p[c] = counts[c] / n;
    return { p: p, n: n };
  };

  Trainer.prototype._build = function (idx, depth) {
    var X = this.X, y = this.y, nClass = this.nClass, F = this.F;
    var n = idx.length, i, c;
    var counts = new Float64Array(nClass);
    for (i = 0; i < n; i++) counts[y[idx[i]]]++;

    var maxC = 0;
    for (c = 0; c < nClass; c++) if (counts[c] > maxC) maxC = counts[c];

    var o = this.opt;
    if (depth >= o.maxDepth || n <= o.minLeaf * 2 || maxC === n) {
      return this._leaf(counts, n);
    }

    // 随机选 mtry 个特征
    var pool = this._pool.slice();
    var rng = this.rng;
    for (var s = pool.length - 1; s > 0; s--) {
      var j = (rng() * (s + 1)) | 0;
      var tmp = pool[s]; pool[s] = pool[j]; pool[j] = tmp;
    }
    var feats = pool.slice(0, o.mtry);

    var parentG = gini(counts, n);
    var bestGain = 1e-12, bestF = -1, bestThr = 0;
    var hist = this._hist, left = this._left, right = this._right;

    for (var fi = 0; fi < feats.length; fi++) {
      var f = feats[fi];
      var vmin = Infinity, vmax = -Infinity;
      for (i = 0; i < n; i++) {
        var v = X[idx[i] * F + f];
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
      var range = vmax - vmin;
      if (range < 1e-9) continue;

      hist.fill(0);
      var scale = BINS / range;
      for (i = 0; i < n; i++) {
        var vi = idx[i];
        var b = ((X[vi * F + f] - vmin) * scale) | 0;
        if (b >= BINS) b = BINS - 1;
        hist[b * nClass + y[vi]]++;
      }

      left.fill(0);
      for (var b2 = 0; b2 < BINS - 1; b2++) {
        for (c = 0; c < nClass; c++) left[c] += hist[b2 * nClass + c];
        var nl = 0;
        for (c = 0; c < nClass; c++) nl += left[c];
        var nr = n - nl;
        if (nl < o.minLeaf || nr < o.minLeaf) continue;
        for (c = 0; c < nClass; c++) right[c] = counts[c] - left[c];
        var wg = (nl / n) * gini(left, nl) + (nr / n) * gini(right, nr);
        var gain = parentG - wg;
        if (gain > bestGain) {
          bestGain = gain;
          bestF = f;
          bestThr = vmin + (b2 + 1) * range / BINS;
        }
      }
    }

    if (bestF < 0) return this._leaf(counts, n);
    this.importance[bestF] += bestGain * n;

    var li = [], ri = [];
    for (i = 0; i < n; i++) {
      var ii = idx[i];
      if (X[ii * F + bestF] <= bestThr) li.push(ii); else ri.push(ii);
    }
    if (!li.length || !ri.length) return this._leaf(counts, n);

    return {
      f: bestF, t: bestThr, n: n,
      l: this._build(Int32Array.from(li), depth + 1),
      r: this._build(Int32Array.from(ri), depth + 1)
    };
  };

  Trainer.prototype.model = function () {
    var imp = Array.prototype.slice.call(this.importance);
    var i, sum = 0;
    for (i = 0; i < imp.length; i++) { imp[i] = Math.sqrt(imp[i]); sum += imp[i]; }
    if (sum > 0) for (i = 0; i < imp.length; i++) imp[i] /= sum;
    return {
      kind: 'rf-v1',
      nTrees: this.trees.length,
      nClass: this.nClass,
      F: this.F,
      trees: this.trees,
      importance: imp
    };
  };

  /** 返回各类概率（所有树叶分布的均值） */
  function predictProba(model, x) {
    var out = new Float64Array(model.nClass);
    var trees = model.trees;
    for (var t = 0; t < trees.length; t++) {
      var node = trees[t];
      while (node.p === undefined) {
        node = (x[node.f] <= node.t) ? node.l : node.r;
      }
      for (var c = 0; c < model.nClass; c++) out[c] += node.p[c];
    }
    if (trees.length) for (var c2 = 0; c2 < model.nClass; c2++) out[c2] /= trees.length;
    return out;
  }

  function predict(model, x) {
    var p = predictProba(model, x);
    var best = 0;
    for (var i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
    return best;
  }

  return { Trainer: Trainer, predict: predict, predictProba: predictProba };
});
