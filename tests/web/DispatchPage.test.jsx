/**
 * 单元测试：web/src/pages/DispatchPage.jsx
 * 覆盖：参数区渲染、指标卡、日志台、计算触发、视图切换
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const stations = vi.fn();
const dispatchLatest = vi.fn();
const dispatchRun = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: {
    stations: (...a) => stations(...a),
    dispatchLatest: (...a) => dispatchLatest(...a),
    dispatchRun: (...a) => dispatchRun(...a)
  }
}));
vi.mock('../../web/src/components/Chart.jsx', () => ({
  default: () => <div data-testid="chart" />,
  darkBase: {}, gridStyle: () => ({}), axisLineStyle: () => ({})
}));

import DispatchPage from '../../web/src/pages/DispatchPage.jsx';

const TIMES = Array.from({ length: 96 }, (_, s) => String(Math.floor(s / 4)).padStart(2, '0') + ':' + String((s % 4) * 15).padStart(2, '0'));

const RESULT = {
  times: TIMES,
  plan96: new Array(96).fill(20),
  levels: new Array(96).fill(36.2),
  flows: new Array(96).fill(80),
  summary: { totalEnergy: 480, maxPower: 42, avgPower: 20, minLevel: 36, maxLevel: 36.5, endLevel: 36.1, spillWan: 0, shortageWan: 0, waterBalance: 5, fitness: 1, iterations: 100, particles: 30, powerCap: 13 },
  history: [],
  logs: [
    { level: 'info', message: '[算法初始化] 电站=五里亭 装机=42MW' },
    { level: 'debug', message: '[第1次] 全局最优适应度 = 1' },
    { level: 'ok', message: '[收敛] 出力方案生成完成' }
  ]
};

function renderPage() {
  return render(<MemoryRouter><DispatchPage /></MemoryRouter>);
}

describe('DispatchPage 智能调度页', () => {
  beforeEach(() => {
    stations.mockReset().mockResolvedValue({
      ok: true,
      stations: [{ id: 1, name: '五里亭', normalLevel: 36.5, deadLevel: 36 }]
    });
    dispatchLatest.mockReset().mockResolvedValue({ ok: true, dispatch: null });
    dispatchRun.mockReset().mockResolvedValue({ ok: true, dispatchId: 7, result: RESULT });
  });

  it('渲染六个参数输入与计算按钮', async () => {
    renderPage();
    expect(screen.getByText('智能联合调度')).toBeInTheDocument();
    expect(screen.getByText('日均入库径流')).toBeInTheDocument();
    expect(screen.getByText('起调水位')).toBeInTheDocument();
    expect(screen.getByText('生态流量')).toBeInTheDocument();
    expect(screen.getByText('粒子数')).toBeInTheDocument();
    expect(screen.getByText('迭代次数')).toBeInTheDocument();
    expect(screen.getByText('开始调度计算')).toBeInTheDocument();
  });

  it('未计算时提示先点开始调度计算', () => {
    renderPage();
    expect(screen.getByText(/尚未生成调度方案/)).toBeInTheDocument();
  });

  it('点计算后调用接口并渲染指标卡与日志', async () => {
    renderPage();
    fireEvent.click(screen.getByText('开始调度计算'));
    await waitFor(() => expect(dispatchRun).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('总发电量')).toBeInTheDocument());
    expect(screen.getByText('480.0')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/\[算法初始化\]/)).toBeInTheDocument());
    expect(screen.getByText(/\[收敛\]/)).toBeInTheDocument();
  });

  it('计算成功后有提示信息', async () => {
    renderPage();
    fireEvent.click(screen.getByText('开始调度计算'));
    await waitFor(() => expect(screen.getByText(/调度方案已生成并存储（编号 #7）/)).toBeInTheDocument());
  });

  it('切换到水位过程视图', async () => {
    renderPage();
    fireEvent.click(screen.getByText('开始调度计算'));
    await waitFor(() => expect(screen.getByTestId('chart')).toBeInTheDocument());
    fireEvent.click(screen.getByText('水位过程'));
    expect(screen.getByText('水位过程').className).toContain('btn');
    expect(screen.getByTestId('chart')).toBeInTheDocument();
  });

  it('已有历史方案时刷新页面自动恢复', async () => {
    dispatchLatest.mockResolvedValue({ ok: true, dispatch: { id: 3, result: RESULT } });
    renderPage();
    await waitFor(() => expect(dispatchLatest).toHaveBeenCalledWith(1));
    await waitFor(() => expect(screen.getByText('总发电量')).toBeInTheDocument());
  });
});
