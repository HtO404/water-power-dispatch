# -*- coding: utf-8 -*-
"""
生成一个真实训练出来的 XGBoost 示例模型，并保存「Python 侧自己的预测结果」，
用来验证：软件里加载这个模型跑出来的数值，与模型单独运行的结果是否一致。

用法（在本机）：
    python scripts/train-sample-model.py

产物（都放在 samples/models/）：
    inflow-xgboost.json      XGBoost 官方导出的模型文件，可以直接在软件「数据上传」页加载
    inflow-xgboost.expected.json   Python 用同一组输入算出的预测值，供一致性测试比对

特征口径（软件端必须一致，否则结果对不上）：
    第 i 个点的输入 = [q(i-1), q(i-2), ..., q(i-L)]
    L = 5，i 之前的点不够时用序列最早的值填。
"""
import json
import os
import numpy as np
import xgboost as xgb

L = 5              # 滞后阶数
T = 400            # 造多少个历史点
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'samples', 'models')
os.makedirs(OUT_DIR, exist_ok=True)


def build_lags(seq, L):
    """与 server/src/services/modeling.js 的 buildLagFeatures 完全同口径"""
    rows = []
    for i in range(len(seq)):
        row = []
        for k in range(1, L + 1):
            idx = i - k
            row.append(float(seq[idx if idx >= 0 else 0]))
        rows.append(row)
    return np.array(rows, dtype=np.float32)


def main():
    rng = np.random.default_rng(7)
    # 合成一条有小波动的径流序列，模拟真实入库过程
    t = np.arange(T)
    q = 72 + 9 * np.sin(t / 9.0) + 4 * np.cos(t / 3.3) + rng.normal(0, 1.2, T)

    X = build_lags(q, L)
    y = q.astype(np.float32)

    model = xgb.XGBRegressor(
        n_estimators=60,
        max_depth=3,
        learning_rate=0.15,
        subsample=1.0,
        colsample_bytree=1.0,
        min_child_weight=1,
        objective='reg:squarederror',
        random_state=7,
        n_jobs=1,
        tree_method='exact',
    )
    model.fit(X, y, verbose=False)

    model_path = os.path.join(OUT_DIR, 'inflow-xgboost.json')
    model.get_booster().save_model(model_path)

    pred = model.predict(X).astype(np.float64)
    payload = {
        'description': 'Python/XGBoost 单独运行的结果，用于与软件端逐点比对',
        'lookback': L,
        'input': [float(v) for v in q],
        'predicted': [round(float(v), 6) for v in pred],
    }
    with open(os.path.join(OUT_DIR, 'inflow-xgboost.expected.json'), 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print('模型已导出：', model_path)
    print('预测结果已导出：', os.path.join(OUT_DIR, 'inflow-xgboost.expected.json'))
    print('前 5 个预测值：', [round(float(v), 4) for v in pred[:5]])


if __name__ == '__main__':
    main()
