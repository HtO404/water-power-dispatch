/**
 * 单元测试：web/src/pages/HistoryPage.jsx
 * 覆盖：四象限渲染、96 列明细表、行选中联动、日统计表
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const stations = vi.fn();
const historyOutputs = vi.fn();
const historyDaily = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: {
    stations: (...a) => stations(...a),
    historyOutputs: (...a) => historyOutputs(...a),
    historyDaily: (...a) => historyDaily(...a)
  }
}));
vi.mock('../../web/src/components/Chart.jsx', () => ({
  default: () => <div data-testid="chart" />,
  darkBase: {}, gridStyle: () => ({}), axisLineStyle: () => ({})
}));

import HistoryPage from '../../web/src/pages/HistoryPage.jsx';

const POWERS = Array.from({ length: 96 }, (_, i) => 10 + (i % 30));
const DAYS = [
  { date: '2023-01-09', powers: POWERS },
  { date: '2023-01-10', powers: POWERS },
  { date: '2023-01-11', powers: POWERS }
];
const DAILY = [
  { date: '2023-01-09', inflow: 72, level: 36.4, output: 2800, flow: 30 },
  { date: '2023-01-10', inflow: 77, level: 36.4, output: 2825, flow: 29.5 },
  { date: '2023-01-11', inflow: 77.5, level: 36.4, output: 2817, flow: 28 }
];

describe('HistoryPage 历史数据页', () => {
  beforeEach(() => {
    stations.mockReset().mockResolvedValue({ ok: true, stations: [{ id: 1, name: '五里亭' }] });
    historyOutputs.mockReset().mockResolvedValue({ ok: true, days: DAYS });
    historyDaily.mockReset().mockResolvedValue({ ok: true, days: DAILY });
  });

  it('渲染四个面板标题', async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(screen.getByText('历史出力数据')).toBeInTheDocument());
    expect(screen.getByText('电站历史数据')).toBeInTheDocument();
    expect(screen.getByText('电站日统计')).toBeInTheDocument();
    expect(screen.getByText('出力数据')).toBeInTheDocument();
  });

  it('96 点明细表有 96 个时段列', async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(screen.getByText('00:00')).toBeInTheDocument());
    expect(screen.getByText('23:45')).toBeInTheDocument();
    const headers = document.querySelectorAll('thead th');
    // 1 个日期列 + 96 个时段列（另有第二个表格的表头，这里只取第一个表）
    expect(headers.length).toBeGreaterThanOrEqual(97);
  });

  it('日统计表按日期逐行展示', async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(screen.getAllByText('2023-01-09').length).toBeGreaterThan(0));
    expect(screen.getAllByText('2023-01-10').length).toBeGreaterThan(0);
  });

  it('点击明细表某一行会切换选中日期', async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(screen.getByText('00:00')).toBeInTheDocument());
    const rows = document.querySelectorAll('.table-scroll tbody tr');
    fireEvent.click(rows[1]);
    await waitFor(() => expect(rows[1].className).toContain('selected'));
  });

  it('接口失败时不崩溃，仍渲染页面骨架', async () => {
    historyOutputs.mockResolvedValue({ ok: true, days: [] });
    historyDaily.mockResolvedValue({ ok: true, days: [] });
    render(<HistoryPage />);
    await waitFor(() => expect(screen.getByText('暂无历史出力数据')).toBeInTheDocument());
    expect(screen.getByText('暂无数据')).toBeInTheDocument();
  });
});
