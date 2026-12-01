/**
 * tools/test_ml.js —— 在 Node 里验证「特征 + 随机森林」这条链路
 * 用合成的 8 类手机 IMU 数据训练/评估，检查准确率、耗时、JSON 序列化往返。
 *
 * 运行： node "D:\drop sensor\tools\test_ml.js"
 */
const path = require('path');
const Features = require(path.join(__dirname, '..', 'js', 'features.js'));
const RF = require(path.join(__dirname, '..', 'js', 'rf.js'));
const Dataset = require(path.join(__dirname, '..', 'js', 'dataset.js'));

const FS = 50, WIN = Features.WIN, CH = 6;
const CLASSES = ['手持·静止', '手持·步行', '手持·跑步', '手持·跌倒',
                 '口袋·静止', '口袋·步行', '口袋·跑步', '口袋·跌倒'];

// ---------- 合成一段录制 ----------
function synth(cls, seed) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.2;

  const N = 750;
  const place = cls < 4 ? 'hand' : 'pocket';
  const kind = cls % 4;                    // 0 静止 1 步行 2 跑步 3 跌倒
  // 重力方向：手持多沿 -Z，口袋多沿 +Y（手机竖插）
  const gv = place === 'hand' ? [0.05, 0.15, 0.98] : [0.10, 0.97, 0.20];
  const out = new Float32Array(N * CH);

  const f = kind === 1 ? 1.7 + rnd() * 0.5 : kind === 2 ? 2.7 + rnd() * 0.7 : 0;
  const amp = kind === 1 ? 2.5 + rnd() * 1.5 : kind === 2 ? 7 + rnd() * 3 : 0.15;
  const gamp = kind === 1 ? 28 + rnd() * 20 : kind === 2 ? 80 + rnd() * 60 : 2;
  const ph = rnd() * 6.28;

  const fallAt = kind === 3 ? 300 + ((rnd() * 200) | 0) : -1;

  for (let t = 0; t < N; t++) {
    const tt = t / FS;
    let ax = gv[0] * 9.81 + gauss() * 0.25;
    let ay = gv[1] * 9.81 + gauss() * 0.25;
    let az = gv[2] * 9.81 + gauss() * 0.25;
    let gx = gauss() * 1.5, gy = gauss() * 1.5, gz = gauss() * 1.5;

    if (kind === 1 || kind === 2) {
      const w = 2 * Math.PI * f * tt + ph;
      const s1 = Math.sin(w), s2 = Math.sin(2 * w + 0.7);
      ax += amp * s1 * 0.8;
      ay += amp * s2 * 0.6;
      az += amp * (0.9 * s1 + 0.35 * s2);
      gx += gamp * s1;
      gy += gamp * 0.6 * s2;
      gz += gamp * 0.4 * s1;
    }

    if (kind === 3 && t >= fallAt - 40) {
      const rel = t - fallAt;
      // 失重 -> 冲击 -> 之后躺地（重力换向 + 静止）
      if (rel < -20) {
        const k = (rel + 40) / 20;               // 0..1 失重加深
        ax *= 1 - 0.8 * k; ay *= 1 - 0.8 * k; az *= 1 - 0.8 * k;
      } else if (rel < 0) {
        ax *= 0.2; ay *= 0.2; az *= 0.2;
        gx += 120; gy -= 90; gz += 60;
      } else if (rel < 12) {
        const k = 1 - rel / 12;
        ax += 18 * k * (place === 'hand' ? 1 : -0.6);
        ay += -14 * k;
        az += 26 * k;
        gx += 260 * k; gy -= 180 * k; gz += 140 * k;
      } else {
        // 躺地
        ax = (place === 'hand' ? 1.2 : 8.5) + gauss() * 0.15;
        ay = (place === 'hand' ? -9.0 : 4.0) + gauss() * 0.15;
        az = (place === 'hand' ? 3.5 : 3.0) + gauss() * 0.15;
        gx = gauss() * 1.2; gy = gauss() * 1.2; gz = gauss() * 1.2;
      }
    }

    const o = t * CH;
    out[o] = ax; out[o + 1] = ay; out[o + 2] = az;
    out[o + 3] = gx; out[o + 4] = gy; out[o + 5] = gz;
  }
  return out;
}

// ---------- 构造数据集 ----------
const PER_CLASS = 20;
const recs = [];
let seed = 7;
for (let c = 0; c < 8; c++) {
  for (let r = 0; r < PER_CLASS; r++) {
    recs.push({ cls: c, recId: c * 100 + r, fs: 50, samples: synth(c, seed++) });
  }
}

// 按录制分组切分：每类前 16 条训练，后 4 条测试（模拟"新数据"）
const trainRecs = recs.filter(r => (r.recId % 100) < 16);
const testRecs = recs.filter(r => (r.recId % 100) >= 16);
console.log(`录制：train ${trainRecs.length} 条 / test ${testRecs.length} 条`);

const tmp = new Float64Array(Features.NFEAT);
function buildSet(list) {
  const xs = [], ys = [];
  for (const r of list) {
    const wins = Dataset.buildWindows(r, { stride: 25, fallStride: 12 });
    for (const w of wins) {
      Features.extract(w.buf, tmp);
      xs.push(Float64Array.from(tmp));
      ys.push(w.cls);
    }
  }
  const X = new Float32Array(xs.length * Features.NFEAT);
  const y = new Uint8Array(xs.length);
  xs.forEach((f, i) => { X.set(f, i * Features.NFEAT); y[i] = ys[i]; });
  return { X, y, n: xs.length };
}

const tr = buildSet(trainRecs);
const te = buildSet(testRecs);
console.log(`窗口：train ${tr.n} / test ${te.n}  （特征 ${Features.NFEAT} 维）`);
// 特征是否含 NaN
let bad = 0;
for (let i = 0; i < tr.X.length; i++) if (!isFinite(tr.X[i])) bad++;
console.log('非有限特征值个数：', bad);

// ---------- 训练 ----------
const t0 = Date.now();
const trainer = new RF.Trainer(tr.X, tr.y, 8, { nTrees: 48, maxDepth: 16, minLeaf: 3, seed: 42 });
while (!trainer.done()) trainer.step();
const model = trainer.model();
const trainMs = Date.now() - t0;
console.log(`训练完成：${model.nTrees} 棵树，用时 ${trainMs} ms`);

// ---------- 评估 ----------
const conf = Array.from({ length: 8 }, () => new Array(8).fill(0));
let correct = 0;
for (let i = 0; i < te.n; i++) {
  const x = te.X.subarray(i * Features.NFEAT, (i + 1) * Features.NFEAT);
  const p = RF.predictProba(model, x);
  let best = 0;
  for (let k = 1; k < 8; k++) if (p[k] > p[best]) best = k;
  conf[te.y[i]][best]++;
  if (best === te.y[i]) correct++;
}
const acc = correct / te.n * 100;
console.log(`\n测试准确率：${acc.toFixed(2)}%  (${correct}/${te.n})`);
console.log('\n混淆矩阵（行=真值，列=预测）:');
console.log('            ' + CLASSES.map((c, i) => String(i).padStart(4)).join(''));
for (let i = 0; i < 8; i++) {
  console.log(CLASSES[i].padEnd(8) + conf[i].map(v => String(v).padStart(4)).join(''));
}
console.log('\n各类召回率：');
for (let i = 0; i < 8; i++) {
  const tot = conf[i].reduce((a, b) => a + b, 0);
  console.log(`  ${CLASSES[i]}  ${(conf[i][i] / Math.max(1, tot) * 100).toFixed(1)}%  (${conf[i][i]}/${tot})`);
}

// ---------- 单次推理耗时 ----------
const t1 = Date.now();
for (let i = 0; i < 200; i++) {
  const x = te.X.subarray(i * Features.NFEAT, (i + 1) * Features.NFEAT);
  RF.predictProba(model, x);
}
console.log(`\n单次推理：${((Date.now() - t1) / 200).toFixed(3)} ms`);

// ---------- JSON 往返（模型要存进 IndexedDB）----------
const json = JSON.stringify(model);
console.log(`模型 JSON 体积：${(json.length / 1024).toFixed(0)} KB`);
const model2 = JSON.parse(json);
const p1 = RF.predictProba(model, te.X.subarray(0, Features.NFEAT));
const p2 = RF.predictProba(model2, te.X.subarray(0, Features.NFEAT));
let maxDiff = 0;
for (let k = 0; k < 8; k++) maxDiff = Math.max(maxDiff, Math.abs(p1[k] - p2[k]));
console.log('JSON 往返最大概率差：', maxDiff.toExponential(2));

if (bad > 0 || acc < 80 || maxDiff > 1e-9) {
  console.error('\n❌ 不达标');
  process.exit(1);
}
console.log('\n✅ 特征 + 随机森林链路正常');
