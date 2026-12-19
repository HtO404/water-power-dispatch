# ONNX 文件模型 · 页面验收报告

- 日期：2026-12-19（Asia/Shanghai） ｜ 版本：**1.2.0** ｜ 分支：`feat/onnx-model`
- 验证方式：**Playwright 驱动真实 Electron 窗口**，登录/选模型文件/点加载/选电站/选模型/点重新预测全部走页面；造数用临时用户目录 + 种子库副本 + 4 个测试站，不碰真实用户数据。
- 环境：Windows x64 · Electron 45.6.1 · Node 24 · onnxruntime-node 1.31.1（CPU）· Python 参考 onnxruntime 1.32.0 / torch 2.16.0+cpu · Playwright 1.66.1。
- 产物目录：本报告同级的 `ONNX页面验收/`（截图、Playwright JSON 报告、逐项数值证据）。

## 复跑命令

```bash
npm run test:all            # 单元 94 + 集成 58 + 前端 90 = 242
npm run test:e2e            # 构建 + 开发构建真实 Electron 页面验收（5 个用例）
npm run pack:dir            # 打 release/win-unpacked（已内置 1.2 前端与 ORT 资源）
npm run test:e2e:packaged   # 打包成品 exe 页面验收（4 个用例，含热替换）
```

## 验收结果总览

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| A1 四种架构导入后出现在下拉、选中、重新预测，图表+列表+指标展示 | **通过**：RNN / LSTM / GRU / Transformer 四个模型均 `format=wpd-onnx-v1`、`model=file:<id>`，表格 31 行、canvas 已渲染、MAE/RMSE/MAPE 出现 | `four-architectures.json`、`forecast-rnn/lstm/gru/transformer.png`；打包版 `packaged-four-architectures.json` + `packaged-forecast-*.png` |
| A2 与 Python 参考逐点一致（31 天 series + future 3 天） | **通过**：六个样例逐点最大绝对差均为 **0.000e+0 m³/s**（远小于 `1e-4 × max(1, abs(ref))`），窗口内 31 个预测点、future 3 点、metrics 全部一致 | `four-architectures.json`、`two-variable-window8.json`；`tests/tmp/e2e-report.json` |
| A3 变量顺序 / 窗口 / 按所选电站取数 | **通过**：双变量窗口 8 模型 `variables=["level","inflow"]`（与 DB 列序相反）、输出 `none`；与 Python 参考差 0；把配置 variables 反序后与参考最大差 26.54 m³/s（单元测试断言），证明顺序真的参与计算；切换第二座同数据站结果一致、缺水位站报错 | `two-variable-window8.json`、`packaged-two-variable.json`；`tests/unit/onnx-model.test.js` |
| A4 归一化与单位还原 | **通过**：覆盖 zscore 进出（四架构）、zscore 进 + minmax 出（LSTM B）、`[level zscore, inflow minmax]` 进 + 输出 none（模型已直接输出 m³/s）；结果全部匹配 Python | `four-architectures.json`、`hot-swap-dev.json`、`two-variable-window8.json` |
| A5 不兼容 / 缺变量 / 数据不足 / 日期断档的原因在页面可见 | **通过**：4 类导入错误 + 3 类运行时错误均显示后端原文、HTTP 400（不是 500）、无静默降级；失败后旧指标被清空；失败模型未进下拉 | `import-errors.json`、`runtime-errors.json`、`error-*.png`、`upload-error-*.png` |
| A6 更换模型无需改代码 / 重新打包 | **通过**：打包后的 `release/win-unpacked/*.exe` 启动 → 页面再导入 LSTM B（同接口不同权重、不同输出归一化）→ 下拉出现 → 重新预测结果匹配 B 的 Python 参考（差 0），与 A 最大差 11.864 m³/s；全程 exe 与 app.asar 的 sha256、mtime 不变 | `hot-swap-packaged.json`、`packaged-hot-swap-lstm-alt.png` |
| A7 回归 | **通过**：全量 242（单元 94 / 集成 58 / 前端 90）全绿；XGBoost、自有格式、内置模型、旧接口行为不变；页面验收 5 + 4 = 9 全绿 | `docs/05-测试报告/测试报告.md`、`e2e-report.json`、`e2e-packaged-report.json` |

## 数值对照（与 `samples/onnx/expected.json`；原始输入 `samples/onnx/sample-inflow.csv` 60 天）

| 样例 | 架构 | 窗口 / 变量 | MAE | RMSE | MAPE | 应用−Python 最大绝对差 |
| --- | --- | --- | --- | --- | --- | --- |
| rnn | RNN | 7 / inflow | 3.9732 | 4.7448 | 6.32% | 0.000e+0 |
| lstm | LSTM | 7 / inflow | 4.1804 | 4.9973 | 6.66% | 0.000e+0 |
| gru | GRU | 7 / inflow | 3.8016 | 4.7763 | 6.31% | 0.000e+0 |
| transformer | Transformer | 7 / inflow | 4.7464 | 5.7266 | 7.77% | 0.000e+0 |
| lstm-alt（替换模型 B） | LSTM | 7 / inflow | 5.9598 | 7.6624 | 9.69% | 0.000e+0（vs B 参考；与 A 最大差 11.864） |
| gru-2var-w8 | GRU | 8 / [level, inflow] | 7.2534 | 8.8605 | 11.93% | 0.000e+0 |

- 判据：每点 `|应用值 − Python参考值| ≤ 1e-4 × max(1, abs(Python参考值))` m³/s；界面表格 6 位小数也逐行比对（`tableMaxAbsDiff=0`）。
- `lstm-alt` 输出 minmax 还原；`gru-2var-w8` 的 `* (max-min)+min` 已折进 ONNX 图，配置输出 `normalize=none`；二者均由 Python 参考独立复算。

## 报错原文（E2E 页面断言的就是这些）

| 场景 | code | 页面显示要点 |
| --- | --- | --- |
| 模型为二维输入 | ONNX_INCOMPATIBLE | 输入张量必须是三维 `[batch, window, 变量数]`，实际 shape `[batch, 7]` |
| 模型有两个输入 | ONNX_INCOMPATIBLE | 只支持 1 个输入张量，该模型有 2 个：input、extra（提示 h0/c0/attention_mask 的常见原因） |
| 模型每样本输出 3 个值 | ONNX_INCOMPATIBLE | 输出不兼容：对 1 个样本输出 3 个值，只支持单值输出（seq2seq 暂不支持） |
| 自定义未注册算子 | ONNX_INCOMPATIBLE | ONNX Runtime 无法加载 + 原文 `com.wpd.bad:NoSuchOp(-1) is not a registered function/op` |
| 只选 `.onnx` 没选配置 | 前端预检 | 缺少模型配套配置：请把「rnn.onnx」和它的配置 JSON 一起选中 |
| 缺输入变量 | ONNX_MISSING_INPUT | 缺少输入变量：日期 2026-01-22 的 level 为空（模型需要变量 level）… |
| 数据量不足 | ONNX_INSUFFICIENT_DATA | 需要 7 天历史输入加 1 天目标日（至少 8 天），电站「ONNX短序列站」当前只有 5 天 |
| 日期不连续 | ONNX_DATA_GAP | 2026-02-09 之后缺少 2026-02-10（下一条是 2026-02-11） |

## 热替换时的成品指纹（`hot-swap-packaged.json`）

| 文件 | 大小 | sha256（替换前 = 替换后） |
| --- | --- | --- |
| `release/win-unpacked/区域小水电发电量预测与优化调度系统.exe` | 250,807,296 bytes | `ecb254cb2fd60755ac83354758924fb3c7df5380ae9a0454516460aac23e1ded` |
| `release/win-unpacked/resources/app.asar` | 4,098,628 bytes | `c51e9a2a84c08306820af23c8f513f3fceda5fac8bf9092997fe2922f9883864` |

- 两个文件的 mtime 也前后相同；新导入的 6 个 ONNX 二进制写入 `<userData>/data/models/<sha256>.onnx`，没有写入安装目录。
- 打包版内 ONNX Runtime 位于 `resources/onnxruntime-node/`（仅 win32-x64 CPU：onnxruntime_binding.node + onnxruntime.dll，约 31 MB），不进 asar。

## 边界与说明

- 样例是**合成数据训练出的极小模型**（每个几十 KB），只用于验证导入/推理/数值一致性与报错路径；MAE 等数字不代表真实预报精度。真实模型由用户按同一契约导出 `.onnx` + `.onnx.json` 后导入。
- v1 契约边界：单输入张量、float32、三维 `[batch, window, 变量数]`、每样本单值输出；不含直接多步 seq2seq、多输入（h0/c0、attention_mask）、float16、GPU/自定义算子、外部权重 `.onnx.data`。遇到会明确报「不兼容」。
- 多变量模型只做历史 31 天逐日一步回测（`future=[]` 并提示）；单变量模型额外递推 future 3 天。
- 自动化覆盖的是 `release/win-unpacked` 下的打包成品 exe（与安装包同一套 app.asar/二进制）。NSIS 安装与绿色版自解压的 UAC/首次启动未自动化，仍需人工点一次。