/**
 * 单元测试：web/src/pages/Home.jsx
 * 覆盖：电站参数加载与渲染、剖面示意图、接口失败提示
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const stations = vi.fn();
vi.mock('../../web/src/api.js', () => ({ api: { stations: (...a) => stations(...a) } }));

import Home from '../../web/src/pages/Home.jsx';

const DATA = {
  ok: true,
  stations: [
    { id: 1, name: '五里亭', capacityMw: 42, normalLevel: 36.5, deadLevel: 36, upStation: '开谭', downStation: '外雄', travelTimeMin: 30 },
    { id: 2, name: '外雄', capacityMw: 48, normalLevel: 28, deadLevel: 27.5, upStation: '五里亭', downStation: '/', travelTimeMin: 20 }
  ]
};

/** 首页里有「+ 新增电站」按钮，用了 useNavigate，所以必须包在 Router 里 */
function renderPage() {
  return render(<MemoryRouter><Home /></MemoryRouter>);
}

describe('Home 首页', () => {
  beforeEach(() => stations.mockReset());

  it('加载并渲染两座电站的参数', async () => {
    stations.mockResolvedValue(DATA);
    renderPage();
    // 站名在"电站名称"和"上级/下级电站"里都会出现，用 getAllByText
    await waitFor(() => expect(screen.getAllByText('五里亭').length).toBeGreaterThan(0));
    expect(screen.getAllByText('外雄').length).toBeGreaterThan(0);
    // 表格列头已经写了单位，单元格里只放数值
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('48')).toBeInTheDocument();
    expect(screen.getByText('36.5')).toBeInTheDocument();
    expect(screen.getByText('30')).toBeInTheDocument();
  });

  it('渲染梯级标题与剖面示意图（SVG）', async () => {
    stations.mockResolvedValue(DATA);
    const { container } = renderPage();
    await waitFor(() => expect(screen.getByText('梯级电站基本信息')).toBeInTheDocument());
    expect(container.querySelector('svg')).toBeTruthy();
    expect(screen.getByText('正常蓄水位')).toBeInTheDocument();
    expect(screen.getByText('死水位')).toBeInTheDocument();
  });

  it('后端返回结构异常时给出提示而不是白屏', async () => {
    // 真实场景里"失败"不只是抛异常，也可能是返回了没有 stations 字段的对象
    stations.mockResolvedValue({ ok: true });
    renderPage();
    await waitFor(() => expect(screen.getByText('电站数据格式异常，请检查后端服务')).toBeInTheDocument());
  });

  it('返回空电站列表时页面骨架仍然完整（不白屏）', async () => {
    stations.mockResolvedValue({ ok: true, stations: [] });
    const { container } = renderPage();
    await waitFor(() => expect(screen.getByText('梯级电站基本信息')).toBeInTheDocument());
    expect(container.querySelector('svg')).toBeTruthy();
  });
});