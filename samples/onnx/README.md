# samples/onnx —— wpd-onnx-v1 样例模型与参考结果

这组文件只用于**验收软件接口与数值一致性**：用合成数据训练出的极小模型（每类几十 KB），不代表真实径流预报精度。

## 文件一览

| 文件 | 架构 / 配置 | 覆盖点 |
| --- | --- | --- |
| `rnn.onnx` + `rnn.onnx.json` | RNN，窗口 7，变量 `[inflow]`，zscore 进 / zscore 出 | 四架构之一 |
| `lstm.onnx` + `lstm.onnx.json` | LSTM，同上 | 四架构之一 |
| `gru.onnx` + `gru.onnx.json` | GRU，同上 | 四架构之一 |
| `transformer.onnx` + `transformer.onnx.json` | Transformer Encoder，同上 | 四架构之一 |
| `lstm-alt.onnx` + `lstm-alt.onnx.json` | LSTM，接口相同但权重与输出 minmax 参数不同 | 换模型不重新打包（热替换） |
| `gru-2var-w8.onnx` + `gru-2var-w8.onnx.json` | GRU，窗口 8，变量顺序 `[level, inflow]`，level zscore / inflow minmax 输入，输出不归一化（已折进模型直接输出 m³/s） | 变量顺序、窗口、minmax、none、双变量不递推 future |
| `bad-rank2.onnx`、`bad-two-inputs.onnx`、`bad-multi-output.onnx`、`bad-unsupported-op.onnx`（各带 `.onnx.json`） | 故意不兼容：二维输入 / 两个输入 / 每样本 3 个输出 / 未注册算子 | 导入报「不兼容」的具体原因 |
| `sample-inflow.csv` | 60 天原始日数据：`date,inflow,level,output_mw,flow`（与训练集不同的一段合成序列） | 页面「同原始输入」验收的原始数据 |
| `expected.json` | `scripts/onnx-reference.py` 对 sample-inflow.csv 的逐点结果（最近 31 天 series、future 3 天、metrics），另含变量反序探针与 alt-vs-lstm 差异探针 | 数值对照「标准答案」 |

## 配置怎么写（wpd-onnx-v1）

一个 `.onnx` + 同名 `.onnx.json` 一起在「数据上传 → 选择模型文件」选中。字段：

- `format`: 固定 `wpd-onnx-v1`；`name`、`architecture` 只用于显示（架构名不参与推理分支）。
- `window`: 训练时回看天数；输入张量形状 `[batch, window, variables.length]`，float32，batch 允许 1 或动态符号。
- `variables`: **按训练时的特征顺序**；`source` 取数据库 `inflow_daily` 的 `inflow / level / output_mw / flow`；`normalize.method` 为 `none` / `zscore`(mean,std) / `minmax`(min,max)。
- `input.name` / `output.name`: ONNX 图里的张量名；模型只能有一个输入、每个样本只能输出一个值。
- `output.normalize`: 预测值的反归一化；`output.unit` 必须 `m3/s`（`m³/s` 同义）。

## 重新生成 / 复跑

```bash
# 仅开发用：建一个不在仓库里的 Python 环境（uv 可选）
uv venv --python 3.12 D:/test/wpd-onnx-tools/venv
uv pip install --python D:/test/wpd-onnx-tools/venv/Scripts/python.exe torch --index-url https://download.pytorch.org/whl/cpu
uv pip install --python D:/test/wpd-onnx-tools/venv/Scripts/python.exe onnx onnxruntime numpy

# 重新训练导出四架构 + 不兼容样例 + sample-inflow.csv + expected.json
D:/test/wpd-onnx-tools/venv/Scripts/python.exe scripts/onnx-train-fixtures.py

# 单独跑 Python 参考推理（输出 JSON）
D:/test/wpd-onnx-tools/venv/Scripts/python.exe scripts/onnx-reference.py --model samples/onnx/lstm.onnx --config samples/onnx/lstm.onnx.json --csv samples/onnx/sample-inflow.csv --horizon 3 --days 31

# 软件侧逐点对照（后端单元）与页面验收（Playwright 驱动真实 Electron）
node --test tests/unit/onnx-model.test.js
npm run test:e2e
npm run test:e2e:packaged   # 需先 npm run pack:dir
```

约定误差：每个点 `|软件值 − Python值| ≤ 1e-4 × max(1, |Python值|)` m³/s；界面表格显示 6 位小数。
