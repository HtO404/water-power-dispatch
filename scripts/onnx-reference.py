#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
wpd-onnx-v1 的 Python 参考实现（只用于开发验收，不随安装包发布）。

它和软件后端的算法一一对应：
  - 按配置 variables 顺序取数据、归一化，组 [1, window, 变量数] float32 张量
  - 用 onnxruntime CPUExecutionProvider 跑 ONNX
  - 输出反归一化回 m³/s
  - 与软件相同：最近 days=31 天逐日做「用之前 window 天预测这一天」；单变量再递归 future 天
依赖：numpy、onnxruntime（pip install numpy onnxruntime）

用法：
  python scripts/onnx-reference.py --model samples/onnx/lstm.onnx \
      --config samples/onnx/lstm.onnx.json --csv samples/onnx/sample-inflow.csv \
      --horizon 3 --days 31
输出 JSON 到 stdout（也可 --out 写文件）。
"""
import argparse
import csv
import datetime as dt
import json
import math
import sys
from pathlib import Path

import numpy as np

try:
    import onnxruntime as ort
except ImportError as exc:  # pragma: no cover
    raise SystemExit("缺少 Python 包 onnxruntime：请先 pip install numpy onnxruntime") from exc

SOURCES = ["inflow", "level", "output_mw", "flow"]


def load_rows(path):
    """读原始日数据 CSV：表头 date,inflow,level,output_mw,flow；按日期升序。空值为 None。"""
    rows = []
    with open(path, newline="", encoding="utf-8-sig") as f:
        for raw in csv.DictReader(f):
            row = {"date": raw["date"].strip()}
            for k in SOURCES:
                v = raw.get(k)
                row[k] = None if v is None or str(v).strip() == "" else float(v)
            rows.append(row)
    rows.sort(key=lambda r: r["date"])
    return rows


def normalize_value(value, n):
    method = n.get("method")
    if method == "none":
        return value
    if method == "zscore":
        return (value - n["mean"]) / n["std"]
    if method == "minmax":
        return (value - n["min"]) / (n["max"] - n["min"])
    raise ValueError("不支持的归一化方式: %r" % (method,))


def denormalize_value(value, n):
    method = n.get("method")
    if method == "none":
        return value
    if method == "zscore":
        return value * n["std"] + n["mean"]
    if method == "minmax":
        return value * (n["max"] - n["min"]) + n["min"]
    raise ValueError("不支持的还原方式: %r" % (method,))


def round6(v):
    return round(float(v), 6)


def metrics(actual, pred):
    """与 server/src/services/modeling.js 的 metrics 口径一致。"""
    sae = 0.0
    sse = 0.0
    smape = 0.0
    cnt = 0
    for a, p in zip(actual, pred):
        d = p - a
        sae += abs(d)
        sse += d * d
        if abs(a) > 1e-6:
            smape += abs(d / a)
            cnt += 1
    mape_val = smape / cnt if cnt else 0.0
    n = len(actual) or 1
    return {
        "mae": round(sae / n, 4),
        "rmse": round(math.sqrt(sse / n), 4),
        "mape": round(mape_val * 100, 2),
        "accuracy": round(100 - mape_val * 100, 2),
        "n": len(actual),
    }


def _window_input(window_rows, variables):
    w = len(window_rows)
    j = len(variables)
    arr = np.zeros((1, w, j), dtype=np.float32)
    for t, row in enumerate(window_rows):
        for k, var in enumerate(variables):
            v = row.get(var["source"])
            if v is None:
                raise ValueError("缺少输入变量: 日期 %s 的 %s 为空（模型需要变量 %s）" % (row["date"], var["source"], var["name"]))
            arr[0, t, k] = normalize_value(float(v), var["normalize"])
    return arr


def _infer(session, cfg, window_rows):
    x = _window_input(window_rows, cfg["variables"])
    out = session.run([cfg["output"]["name"]], {cfg["input"]["name"]: x})[0]
    flat = np.asarray(out).reshape(-1)
    if flat.size != 1:
        raise ValueError("模型对 1 个样本输出 %d 个值，v1 只支持单值输出" % flat.size)
    raw = float(flat[0])
    y = denormalize_value(raw, cfg["output"]["normalize"])
    if not math.isfinite(y):
        raise ValueError("模型输出不是有效数字")
    return y


def run_reference(model_path, cfg, rows, horizon=3, days=31):
    """与软件相同的取数/推理/还原流程，返回 series / future / metrics。"""
    w = int(cfg["window"])
    vars_ = cfg["variables"]
    n = len(rows)
    if n < w + 1:
        raise ValueError("数据量不足: 模型需要 %d 天窗口 + 1 天目标日，共 %d 天，当前只有 %d 天" % (w, w + 1, n))
    for i in range(1, n):
        prev = dt.date.fromisoformat(rows[i - 1]["date"])
        cur = dt.date.fromisoformat(rows[i]["date"])
        if cur != prev + dt.timedelta(days=1):
            raise ValueError("日期不连续: %s 之后缺少 %s" % (rows[i - 1]["date"], (prev + dt.timedelta(days=1)).isoformat()))
    sess = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    start = max(0, n - int(days))
    series = []
    pairs = []
    for i in range(start, n):
        predicted = None
        if i >= w:
            y = _infer(sess, cfg, rows[i - w:i])
            predicted = round6(y)
            a = rows[i]["inflow"]
            if a is not None and math.isfinite(float(a)):
                pairs.append((float(a), predicted))
        series.append({"date": rows[i]["date"], "actual": rows[i]["inflow"], "predicted": predicted})
    m = metrics([p[0] for p in pairs], [p[1] for p in pairs]) if pairs else {"mae": 0, "rmse": 0, "mape": 0, "accuracy": 0, "n": 0}
    future = []
    note = None
    if horizon and horizon > 0:
        if len(vars_) > 1:
            note = "模型有 %d 个输入变量，不递推未来" % len(vars_)
        else:
            var = vars_[0]
            hist = [float(row[var["source"]]) for row in rows]
            for _ in range(int(horizon)):
                win = [{"date": "future", var["source"]: v} for v in hist[-w:]]
                y = _infer(sess, cfg, win)
                hist.append(y)
                future.append(round6(y))
    return {
        "format": cfg.get("format"),
        "architecture": cfg.get("architecture", ""),
        "window": w,
        "variables": [v["name"] for v in vars_],
        "series": series,
        "future": future,
        "metrics": m,
        "note": note,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="wpd-onnx-v1 Python reference")
    ap.add_argument("--model", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--csv", required=True)
    ap.add_argument("--horizon", type=int, default=3)
    ap.add_argument("--days", type=int, default=31)
    ap.add_argument("--out", default="")
    args = ap.parse_args(argv)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    rows = load_rows(args.csv)
    result = run_reference(args.model, cfg, rows, horizon=args.horizon, days=args.days)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    else:
        sys.stdout.write(text + "\n")


if __name__ == "__main__":
    main()
