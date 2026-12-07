#!/usr/bin/env node
/**
 * ============================================================================
 * 文件：scripts/model-runner.js
 * 作用：脱离界面，单独跑一个模型文件，用来核对结果。
 *
 * 验收标准里有一句「使用同一组输入数据，软件输出应与该模型单独运行的结果一致」，
 * 这个脚本就是「单独运行」那一半：它不经过 HTTP、不碰数据库，
 * 直接读模型文件 + 输入序列，算出预测值。
 * 只要它和界面上的数字一致，就说明软件确实在用你加载的模型，而不是内置算法。
 *
 * 用法：
 *   node scripts/model-runner.js --model samples/models/inflow-xgboost.json --input samples/models/input.json
 *   node scripts/model-runner.js --model xgb.json --input q.csv --out result.json
 *
 * 输入格式：
 *   JSON —— { "input": [78.1, 67.3, ...] }  或者直接一个数组 [78.1, ...]
 *   CSV  —— 每行一个数值；两列时取第二列（第一列当日期忽略）
 *
 * 输出：JSON（默认打到 stdout）
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseModelFile, predictWithLoadedModel } from '../server/src/services/modeling.js';

/** 读 --name value 形式的参数 */
function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

/** 从 JSON 或 CSV 里读出数值序列 */
function readSequence(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text) throw new Error('输入文件是空的');

  if (/^[\[{]/.test(text)) {
    const obj = JSON.parse(text);
    const arr = Array.isArray(obj) ? obj : obj.input || obj.actual || obj.values;
    if (!Array.isArray(arr)) throw new Error('JSON 输入里找不到数组（期望 { "input": [...] } 或直接数组）');
    return arr.map(Number);
  }

  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (/^[a-zA-Z\u4e00-\u9fa5]/.test(s)) continue;           // 跳过表头
    const parts = s.split(/[,;\t]/);
    const v = Number(parts[parts.length - 1]);                  // 两列时取最后一列
    if (Number.isFinite(v)) out.push(v);
  }
  if (!out.length) throw new Error('CSV 里没有解析到数值');
  return out;
}

function main() {
  const modelPath = arg('model');
  const inputPath = arg('input');
  const outPath = arg('out');
  if (!modelPath || !inputPath) {
    console.error('用法：node scripts/model-runner.js --model <模型文件> --input <输入序列文件> [--out <结果文件>]');
    process.exit(2);
  }

  const parsed = parseModelFile(fs.readFileSync(modelPath), modelPath.split(/[\\/]/).pop());
  if (!parsed.ok) {
    console.error('模型文件有问题：' + parsed.error);
    process.exit(1);
  }

  const seq = readSequence(inputPath);
  const loaded = { name: modelPath, format: parsed.format, spec: parsed.spec };
  const r = predictWithLoadedModel(loaded, seq, { horizon: 0 });

  const payload = {
    model: modelPath,
    format: parsed.format,
    modelLabel: r.modelLabel,
    points: r.points.length,
    predicted: r.points,
    metrics: r.metrics
  };
  const text = JSON.stringify(payload, null, 2);
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, text + '\n', 'utf8');
    console.error('已写入 ' + outPath + '（共 ' + r.points.length + ' 个点）');
  } else {
    console.log(text);
  }
}

main();
