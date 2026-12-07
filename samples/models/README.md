# 示例模型文件

这两个文件是配套的，用来验证「软件里算的」和「模型单独跑的」是否一致。

| 文件 | 是什么 |
| --- | --- |
| `inflow-xgboost.json` | 真实训练出来的 XGBoost 模型（60 棵树、5 个滞后特征），XGBoost 官方 JSON 导出格式 |
| `inflow-xgboost.expected.json` | Python 用同一组输入算出的预测值，作为比对基准 |

## 怎么用

**在界面上用**：进入「数据上传」页 → 预测模型区 → 「选择模型文件」选 `inflow-xgboost.json` → 「加载模型」。
成功后到「径流预报服务」页，模型下拉框里会出现它，点「重新预测」就能看到结果。

**在命令行核对**：

```bash
node scripts/model-runner.js --model samples/models/inflow-xgboost.json --input samples/models/inflow-xgboost.expected.json
```

输出的 `predicted` 数组应与界面明细表里的预报值一致（实测最大偏差 3.7e-5）。

**想自己重新生成**：

```bash
python scripts/train-sample-model.py
```

需要装 `numpy` 和 `xgboost`（`pip install numpy xgboost`）。

## 特征口径（对不上结果时先看这里）

模型的第 i 个输入 = 最近 5 个实测值，顺序为 `[q(i-1), q(i-2), q(i-3), q(i-4), q(i-5)]`；
序列开头不够 5 个点时，用最早的那个值填。训练脚本与软件端用的是同一套规则。
