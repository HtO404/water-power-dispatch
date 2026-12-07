/**
 * 单元测试：web/src/pages/ForecastPage.jsx
 * 覆盖：模型下拉、31 天明细表、量程设置、重新预测、误差指标展示
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const stations = vi.fn();
const forecastModels = vi.fn();
const forecastGet = vi.fn();
const forecastRun = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: {
    stations: (...a) => stations(...a),
    forecastModels: (...a) => forecastModels(...a),
    forecastGet: (...a) => forecastGet(...a),
    forecastRun: (...a) => forecastRun(...a)
  }
}));
vi.mock('../../web/src/components/Chart.jsx', () => ({
  default: () => <div data-testid="chart" />,
  darkBase: {}, gridStyle: () => ({}), axisLineStyle: () => ({})
}));

import ForecastPage from '../../web/src/pages/ForecastPage.jsx';

const SERIES = Array.from({ length: 31 }, (_, i) => ({
  date: '2016-01-' + String(i + 28).padStart(2, '0'),
  actual: 70 + i,
  predicted: 69 + i
}));

function setup() {
  beforeEach(() => {
    stations.mockReset().mockResolvedValue({ ok: true, stations: [{ id: 1, name: '五里亭' }] });
    forecastModels.mockReset().mockResolvedValue({
      ok: true,
      models: [
        { key: 'xgboost_model', label: 'XGBoost 回归树', shortLabel: 'XGBoost 回归树', source: 'builtin' },
        { key: 'lstm_model', label: 'LSTM 长短期记忆网络', shortLabel: 'LSTM 长短期记忆网络', source: 'builtin' }
      ]
    });
    forecastGet.mockReset().mockResolvedValue({ ok: true, series: SERIES });
    forecastRun.mockReset().mockResolvedValue({
      ok: true, series: SERIES, modelLabel: 'XGBoost 回归树',
      metrics: { mae: 6.9, rmse: 8.1, mape: 10.2, accuracy: 89.8, n: 31 }
    });
  });
}

describe('ForecastPage 径流预报页', () => {
  setup();

  it('渲染标题、量程设置与明细表表头', async () => {
    render(<ForecastPage />);
    expect(screen.getByText('日入库径流预测可视化')).toBeInTheDocument();
    expect(screen.getByText('历史径流与预报值')).toBeInTheDocument();
    expect(screen.getByText('日入库径流实际值（m3/s）')).toBeInTheDocument();
    expect(screen.getByText('日入库径流预报值（m3/s）')).toBeInTheDocument();
  });

  it('加载后表格显示 31 行数据', async () => {
    render(<ForecastPage />);
    await waitFor(() => expect(forecastGet).toHaveBeenCalledWith(1, 'xgboost_model'));
    await waitFor(() => {
      const rows = document.querySelectorAll('tbody tr');
      expect(rows.length).toBe(31);
    });
  });

  it('模型下拉包含后端返回的模型', async () => {
    render(<ForecastPage />);
    await waitFor(() => expect(screen.getByText('LSTM 长短期记忆网络')).toBeInTheDocument());
  });

  it('切换模型会重新拉取预测', async () => {
    render(<ForecastPage />);
    await waitFor(() => expect(forecastGet).toHaveBeenCalledTimes(1));
    // 页面有两个下拉：第 0 个是电站，第 1 个是模型
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'lstm_model' } });
    await waitFor(() => expect(forecastGet).toHaveBeenCalledWith(1, 'lstm_model'));
  });

  it('点确认设置只改量程，不重新请求', async () => {
    render(<ForecastPage />);
    await waitFor(() => expect(forecastGet).toHaveBeenCalledTimes(1));
    const inputs = document.querySelectorAll('input.input');
    fireEvent.change(inputs[0], { target: { value: '200' } });
    fireEvent.click(screen.getByText('确认设置'));
    expect(forecastGet).toHaveBeenCalledTimes(1);
  });

  it('点重新预测会调用 run 接口并显示误差指标', async () => {
    render(<ForecastPage />);
    await waitFor(() => expect(forecastGet).toHaveBeenCalled());
    fireEvent.click(screen.getByText('重新预测'));
    await waitFor(() => expect(forecastRun).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(/拟合准确度/)).toBeInTheDocument());
  });
});
