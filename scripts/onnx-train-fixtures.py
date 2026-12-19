#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成 samples/onnx/ 下的四类架构 ONNX 样例模型、wpd-onnx-v1 配置与 expected.json。

这是「开发/验收夹具生成脚本」，只在需要重造样例时运行（需要 torch、onnx、onnxruntime、numpy）：
  uv venv --python 3.12 D:/test/wpd-onnx-tools/venv
  uv pip install --python .../python.exe torch --index-url https://download.pytorch.org/whl/cpu
  uv pip install --python .../python.exe onnx onnxruntime numpy
  .../python.exe scripts/onnx-train-fixtures.py

产物（全部是合成数据训练出的极小模型，仅用于验证软件接口与数值一致性，不代表真实预报精度）：
  rnn.onnx / lstm.onnx / gru.onnx / transformer.onnx + 同名 .json   —— 7 天单变量径流，zscore 进出
  lstm-alt.onnx + .json                                             —— 同接口不同权重（验证换模型不重新打包）
  gru-2var-w8.onnx + .json   —— 8 天窗口、变量顺序 [level, inflow]、minmax 输入、无输出归一化
  bad-*.onnx + .json         —— 不兼容模型样例（二维输入 / 双输入 / 多值输出 / 不支持的算子）
  sample-inflow.csv          —— 60 天原始日数据（与训练集不同的另一段合成序列）
  expected.json              —— Python 参考脚本对上述 CSV 的逐点结果
"""
import argparse
import datetime as dt
import importlib.util
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "samples" / "onnx"
SOURCES = ["inflow", "level", "output_mw", "flow"]


def load_reference():
    spec = importlib.util.spec_from_file_location("wpd_onnx_reference", ROOT / "scripts" / "onnx-reference.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def synth(n, seed):
    """合成日序列：多周期波动 + 噪声，保证数值有变化、非负。"""
    rng = np.random.default_rng(seed)
    t = np.arange(n, dtype=np.float64)
    inflow = (
        70
        + 22 * np.sin(2 * np.pi * t / 28 + seed * 0.13)
        + 13 * np.sin(2 * np.pi * t / 7 + seed * 0.31)
        + 6 * np.sin(2 * np.pi * t / 61 + 0.4)
        + rng.normal(0, 2.5, n)
    )
    inflow = np.maximum(inflow, 5.0)
    level = 102.5 + 0.02 * (inflow - 70) + 0.25 * np.sin(2 * np.pi * t / 13 + seed * 0.2) + rng.normal(0, 0.06, n)
    output_mw = np.maximum(0.55 * inflow + rng.normal(0, 1.0, n), 1.0)
    flow = np.maximum(0.9 * output_mw + rng.normal(0, 0.6, n), 0.5)
    return {"inflow": inflow, "level": level, "output_mw": output_mw, "flow": flow}


def zscore(arr):
    return {"method": "zscore", "mean": float(np.mean(arr)), "std": float(np.std(arr))}


def minmax(arr):
    return {"method": "minmax", "min": float(np.min(arr)), "max": float(np.max(arr))}


def none_scaler():
    return {"method": "none"}


def normalize(arr, n):
    if n["method"] == "zscore":
        return (arr - n["mean"]) / n["std"]
    if n["method"] == "minmax":
        return (arr - n["min"]) / (n["max"] - n["min"])
    return arr


def windows(feature_arrays, target_norm, W):
    N = len(target_norm) - W
    X = np.zeros((N, W, len(feature_arrays)), dtype=np.float32)
    for j, f in enumerate(feature_arrays):
        for i in range(N):
            X[i, :, j] = f[i:i + W]
    y = target_norm[W:].astype(np.float32)
    return X, y


def write_csv(path, rows, dates):
    header = ["date"] + SOURCES
    with open(path, "w", newline="", encoding="utf-8") as f:
        f.write(",".join(header) + "\n")
        for i, d in enumerate(dates):
            vals = [("%.4f" % rows[k][i]) for k in SOURCES]
            f.write(d + "," + ",".join(vals) + "\n")


def export_onnx(model, path, W, J, names=("input",), out_names=("output",), dynamic_batch=True):
    import torch
    model.eval()
    dummy = tuple(torch.zeros(1, W, J, dtype=torch.float32) for _ in names)
    kwargs = dict(export_params=True, opset_version=17, do_constant_folding=True,
                  input_names=list(names), output_names=list(out_names))
    if dynamic_batch:
        axes = {n: {0: "batch"} for n in names}
        axes.update({n: {0: "batch"} for n in out_names})
        kwargs["dynamic_axes"] = axes
    try:
        torch.onnx.export(model, dummy if len(dummy) > 1 else dummy[0], str(path), dynamo=False, **kwargs)
    except TypeError:
        torch.onnx.export(model, dummy if len(dummy) > 1 else dummy[0], str(path), **kwargs)


def run_ort(model_path, X, names=("input",), out_name="output"):
    import onnxruntime as ort
    sess = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    feeds = {n: np.asarray(X, dtype=np.float32) for n in names}
    return np.asarray(sess.run([out_name], feeds)[0])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    import torch
    import torch.nn as nn
    import onnx
    from onnx import TensorProto, helper

    torch.set_num_threads(4)

    # ---------- 训练数据 & 评估（sample-inflow.csv）----------
    train_data = synth(1400, 42)
    ev = synth(60, 2026)
    dates = [(dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat() for i in range(60)]
    write_csv(out / "sample-inflow.csv", ev, dates)

    inflow_sc = zscore(train_data["inflow"])
    level_sc = zscore(train_data["level"])
    inflow_mm = minmax(train_data["inflow"])

    class RecurrentNet(nn.Module):
        def __init__(self, cell, in_dim, hidden=16):
            super().__init__()
            self.rnn = {"rnn": nn.RNN, "lstm": nn.LSTM, "gru": nn.GRU}[cell](in_dim, hidden, batch_first=True)
            self.head = nn.Linear(hidden, 1)

        def forward(self, x):
            h, _ = self.rnn(x)
            return self.head(h[:, -1, :])

    class TransformerNet(nn.Module):
        def __init__(self, in_dim, window, d_model=16, nhead=4):
            super().__init__()
            self.proj = nn.Linear(in_dim, d_model)
            self.pos = nn.Parameter(torch.zeros(1, window, d_model))
            layer = nn.TransformerEncoderLayer(d_model=d_model, nhead=nhead, dim_feedforward=32, dropout=0.0,
                                               batch_first=True, activation="relu")
            self.enc = nn.TransformerEncoder(layer, num_layers=1, enable_nested_tensor=False)
            self.head = nn.Linear(d_model, 1)

        def forward(self, x):
            h = self.proj(x) + self.pos
            h = self.enc(h)
            return self.head(h[:, -1, :])

    def train(model, X, y, seed, epochs, lr=0.008):
        torch.manual_seed(seed)
        np.random.seed(seed)
        opt = torch.optim.Adam(model.parameters(), lr=lr)
        lossf = nn.MSELoss()
        Xt = torch.from_numpy(X)
        yt = torch.from_numpy(y).view(-1, 1)
        n = len(Xt)
        model.train()
        for _ in range(epochs):
            perm = torch.randperm(n)
            for b in range(0, n, 128):
                idx = perm[b:b + 128]
                opt.zero_grad()
                loss = lossf(model(Xt[idx]), yt[idx])
                loss.backward()
                opt.step()
        model.eval()
        with torch.no_grad():
            return float(lossf(model(Xt), yt).item())

    def cfg(name, arch, W, variables, output_norm):
        return {
            "format": "wpd-onnx-v1",
            "name": name,
            "architecture": arch,
            "window": W,
            "variables": variables,
            "input": {"name": "input", "dtype": "float32"},
            "output": {"name": "output", "normalize": output_norm, "unit": "m3/s"},
        }

    # ---------- 四个标准架构（窗口 7、单变量 inflow、zscore 进出）----------
    W = 7
    Xstd, ystd = windows([normalize(train_data["inflow"], inflow_sc)], normalize(train_data["inflow"], inflow_sc), W)
    std_specs = [
        ("rnn", "rnn", "RNN", "RNN 日径流预报", 101),
        ("lstm", "lstm", "LSTM", "LSTM 日径流预报", 102),
        ("gru", "gru", "GRU", "GRU 日径流预报", 103),
        ("transformer", "transformer", "Transformer", "Transformer 日径流预报", 104),
    ]
    summary = {}
    for key, cell, arch, name, seed in std_specs:
        torch.manual_seed(seed)
        model = TransformerNet(1, W) if cell == "transformer" else RecurrentNet(cell, 1)
        loss = train(model, Xstd, ystd, seed, args.epochs)
        path = out / (key + ".onnx")
        export_onnx(model, path, W, 1)
        cfg_obj = cfg(name, arch, W, [{"name": "inflow", "source": "inflow", "normalize": inflow_sc}], inflow_sc)
        (out / (key + ".onnx.json")).write_text(json.dumps(cfg_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        with torch.no_grad():
            torch_out = model(torch.from_numpy(Xstd[:2])).numpy().reshape(-1)
        ort_out = run_ort(path, Xstd[:2]).reshape(-1)
        maxdiff = float(np.max(np.abs(torch_out - ort_out)))
        summary[key] = {"loss": round(loss, 6), "trainVsOrtMaxAbs": maxdiff, "bytes": path.stat().st_size}
        assert maxdiff < 1e-3, "export mismatch for %s: %s" % (key, maxdiff)
        print("trained", key, summary[key])

    # ---------- lstm-alt：同接口不同权重；输出用 minmax 归一化（覆盖 minmax 输出还原）----------
    torch.manual_seed(205)
    alt = RecurrentNet("lstm", 1)
    y_mm = normalize(train_data["inflow"], inflow_mm)[W:]
    loss = train(alt, Xstd, y_mm, 205, args.epochs)
    export_onnx(alt, out / "lstm-alt.onnx", W, 1)
    alt_cfg = cfg("LSTM 日径流预报 B", "LSTM", W, [{"name": "inflow", "source": "inflow", "normalize": inflow_sc}], inflow_mm)
    (out / "lstm-alt.onnx.json").write_text(json.dumps(alt_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    summary["lstm-alt"] = {"loss": round(loss, 6), "bytes": (out / "lstm-alt.onnx").stat().st_size}

    # ---------- 双变量窗口 8：变量顺序 [level, inflow]，inflow 用 minmax ----------
    # 用 minmax 目标训练保证收敛；导出时把「* (max-min) + min」折进模型，配置 output.normalize=none
    # （模型直接输出 m³/s，覆盖输出不归一化的情况）
    W2 = 8
    y2 = normalize(train_data["inflow"], inflow_mm)[W2:]
    X2, _unused = windows([normalize(train_data["level"], level_sc), normalize(train_data["inflow"], inflow_mm)], normalize(train_data["inflow"], inflow_mm), W2)
    torch.manual_seed(106)
    m2 = RecurrentNet("gru", 2)
    loss2 = train(m2, X2, y2, 106, args.epochs)

    class AffineOut(nn.Module):
        def __init__(self, base, scale, offset):
            super().__init__()
            self.base = base
            self.scale = float(scale)
            self.offset = float(offset)

        def forward(self, x):
            return self.base(x) * self.scale + self.offset

    wrapped = AffineOut(m2, inflow_mm["max"] - inflow_mm["min"], inflow_mm["min"])
    export_onnx(wrapped, out / "gru-2var-w8.onnx", W2, 2)
    cfg2 = cfg("GRU 双变量（水位+径流，8 天窗口）", "GRU", W2, [
        {"name": "level", "source": "level", "normalize": level_sc},
        {"name": "inflow", "source": "inflow", "normalize": inflow_mm},
    ], none_scaler())
    (out / "gru-2var-w8.onnx.json").write_text(json.dumps(cfg2, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    summary["gru-2var-w8"] = {"loss": round(loss2, 6), "bytes": (out / "gru-2var-w8.onnx").stat().st_size}

    # ---------- 不兼容样例 ----------
    class Rank2(nn.Module):
        def __init__(self):
            super().__init__()
            self.lin = nn.Linear(7, 1)

        def forward(self, x):
            return self.lin(x)

    # 这是一个二维输入的模型 [batch, 7]：故意不符合「三维 [batch, window, 变量数]」的约定
    r2 = Rank2()
    r2_kwargs = dict(export_params=True, opset_version=17, do_constant_folding=True,
                     input_names=["input"], output_names=["output"],
                     dynamic_axes={"input": {0: "batch"}, "output": {0: "batch"}})
    try:
        torch.onnx.export(r2, torch.zeros(1, 7), str(out / "bad-rank2.onnx"), dynamo=False, **r2_kwargs)
    except TypeError:
        torch.onnx.export(r2, torch.zeros(1, 7), str(out / "bad-rank2.onnx"), **r2_kwargs)

    class TwoInputs(nn.Module):
        def forward(self, x, y):
            return x[:, -1, :].mean(dim=1, keepdim=True) + 0.0 * y[:, -1, :].mean(dim=1, keepdim=True)

    export_onnx(TwoInputs(), out / "bad-two-inputs.onnx", W, 1, names=("input", "extra"), dynamic_batch=True)

    class MultiValues(nn.Module):
        def forward(self, x):
            m = x.mean(dim=1)
            return torch.cat([m, m * 0.5, m * 0.25], dim=1)

    export_onnx(MultiValues(), out / "bad-multi-output.onnx", W, 1, dynamic_batch=True)

    # 自定义 domain 的算子：ORT 没注册，加载时报 "No Op registered"
    inp = helper.make_tensor_value_info("input", TensorProto.FLOAT, ["batch", W, 1])
    outp = helper.make_tensor_value_info("output", TensorProto.FLOAT, ["batch", 1])
    node = helper.make_node("NoSuchOp", ["input"], ["output"], domain="com.wpd.bad")
    g = helper.make_graph([node], "bad-unsupported-op", [inp], [outp])
    bad = helper.make_model(g, opset_imports=[helper.make_opsetid("", 17), helper.make_opsetid("com.wpd.bad", 1)])
    bad.ir_version = 10
    onnx.save(bad, str(out / "bad-unsupported-op.onnx"))

    base_cfg = cfg("不兼容示例（用于验证报错）", "RNN", W, [{"name": "inflow", "source": "inflow", "normalize": inflow_sc}], inflow_sc)
    for nm in ["bad-rank2", "bad-two-inputs", "bad-multi-output", "bad-unsupported-op"]:
        (out / (nm + ".onnx.json")).write_text(json.dumps(base_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # ---------- Python 参考结果 expected.json ----------
    ref = load_reference()
    rows = ref.load_rows(out / "sample-inflow.csv")
    expected = {
        "csv": "sample-inflow.csv", "horizon": 3, "days": 31,
        "note": "由 scripts/onnx-reference.py 生成；软件结果应逐点满足 |delta| <= 1e-4 * max(1, |ref|)",
        "models": {},
    }
    for key in ["rnn", "lstm", "gru", "transformer", "lstm-alt", "gru-2var-w8"]:
        cfg_obj = json.loads((out / (key + ".onnx.json")).read_text(encoding="utf-8"))
        expected["models"][key] = ref.run_reference(out / (key + ".onnx"), cfg_obj, rows, horizon=3, days=31)
        print("oracle", key, "mae", expected["models"][key]["metrics"]["mae"])
    # 变量顺序探针：把双变量配置的 variables 反过来，结果应有明显差异（证明顺序真的参与计算）
    swapped = json.loads(json.dumps(cfg2))
    swapped["variables"] = list(reversed(swapped["variables"]))
    sw = ref.run_reference(out / "gru-2var-w8.onnx", swapped, rows, horizon=0, days=31)
    diffs = [abs(a["predicted"] - b["predicted"]) for a, b in zip(sw["series"], expected["models"]["gru-2var-w8"]["series"])
             if a["predicted"] is not None and b["predicted"] is not None]
    swapped_max = max(diffs) if diffs else 0.0
    alt_diffs = [abs(a["predicted"] - b["predicted"]) for a, b in zip(expected["models"]["lstm-alt"]["series"], expected["models"]["lstm"]["series"])
                 if a["predicted"] is not None and b["predicted"] is not None]
    alt_max = max(alt_diffs) if alt_diffs else 0.0
    expected["probes"] = {"swappedVariablesMaxAbsDiff": swapped_max, "lstmAltVsLstmMaxAbsDiff": alt_max}
    (out / "expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("probes", expected["probes"])
    assert swapped_max > 1e-3, "变量顺序交换后结果太接近，无法用于验证变量顺序"
    assert alt_max > 1e-3, "替换模型与原模型结果太接近"
    summary["probes"] = expected["probes"]
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
