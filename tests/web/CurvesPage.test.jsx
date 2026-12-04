/**
 * 单元测试：web/src/pages/CurvesPage.jsx
 * 覆盖：三个页签渲染与切换、曲线数据加载、电站切换重新请求
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const stations = vi.fn();
const curves = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: { stations: (...a) => stations(...a), curves: (...a) => curves(...a) }
}));
vi.mock('echarts-gl', () => ({}));
vi.mock('../../web/src/components/Chart.jsx', () => ({
  default: () => <div data-testid="chart" />,
  darkBase: {},
  gridStyle: () => ({}),
  axisLineStyle: () => ({})
}));

import CurvesPage from '../../web/src/pages/CurvesPage.jsx';

const CURVES = {
  ok: true,
  station: { id: 1, name: '五里亭' },
  curves: {
    zv: { xName: 'Z(m)', yName: 'V(10^6m3)', title: 'Z-V曲线', points: [[36, 95], [36.5, 108]] },
    nhq: { xName: 'h(m)', yName: 'Q(m3/s)', zName: 'P(MW)', title: 'N-H-Q曲线', points: [[10, 50, 1], [10, 220, 2]] },
    zq: { xName: 'Z(m)', yName: 'Q(m3/s)', title: 'Z-Q曲线', points: [[35, 0], [42, 2700]] }
  }
};

function renderPage(entry = '/curves') {
  return render(<MemoryRouter initialEntries={[entry]}><CurvesPage /></MemoryRouter>);
}

describe('CurvesPage 参数曲线页', () => {
  beforeEach(() => {
    stations.mockReset().mockResolvedValue({ ok: true, stations: [{ id: 1, name: '五里亭' }, { id: 2, name: '外雄' }] });
    curves.mockReset().mockResolvedValue(CURVES);
  });

  it('渲染三个页签', async () => {
    renderPage();
    expect(screen.getByText('水位库容曲线')).toBeInTheDocument();
    expect(screen.getByText('N-H-Q曲线')).toBeInTheDocument();
    expect(screen.getByText('下游水位-下泄流量')).toBeInTheDocument();
  });

  it('默认选中水位库容页签并加载数据', async () => {
    renderPage();
    await waitFor(() => expect(curves).toHaveBeenCalledWith(1));
    expect(screen.getByTestId('chart')).toBeInTheDocument();
  });

  it('切换页签后高亮跟着变', async () => {
    renderPage();
    const nhq = screen.getByText('N-H-Q曲线');
    fireEvent.click(nhq);
    expect(nhq.className).toContain('active');
    expect(screen.getByText('水位库容曲线').className).not.toContain('active');
  });

  it('支持 ?tab=nhq 直接打开指定页签', async () => {
    renderPage('/curves?tab=nhq');
    expect(screen.getByText('N-H-Q曲线').className).toContain('active');
  });

  it('切换电站会重新拉取曲线', async () => {
    renderPage();
    await waitFor(() => expect(curves).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } });
    await waitFor(() => expect(curves).toHaveBeenCalledWith(2));
  });

  it('接口失败时显示错误信息', async () => {
    curves.mockRejectedValue(new Error('曲线加载失败'));
    renderPage();
    await waitFor(() => expect(screen.getByText('曲线加载失败')).toBeInTheDocument());
  });
});
