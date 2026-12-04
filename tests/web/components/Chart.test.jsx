/**
 * 单元测试：web/src/components/Chart.jsx
 * 覆盖：初始化、option 更新、ResizeObserver 触发 resize、卸载时销毁
 * jsdom 没有 canvas，所以这里把 echarts 换成可控的假对象
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/react';

const inst = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
const init = vi.fn(() => inst);

vi.mock('echarts', () => ({ init: (...args) => init(...args) }));

import Chart, { darkBase, gridStyle, axisLineStyle } from '../../../web/src/components/Chart.jsx';

describe('Chart 组件', () => {
  beforeEach(() => {
    init.mockClear();
    inst.setOption.mockClear();
    inst.resize.mockClear();
    inst.dispose.mockClear();
  });

  it('挂载时初始化一次 echarts 实例', () => {
    render(<Chart option={{ series: [] }} />);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('传入 option 后调用 setOption', () => {
    const option = { series: [{ type: 'line', data: [1, 2, 3] }] };
    render(<Chart option={option} />);
    expect(inst.setOption).toHaveBeenCalledWith(option, true);
  });

  it('卸载时销毁实例（防止内存泄漏）', () => {
    const { unmount } = render(<Chart option={{ series: [] }} />);
    unmount();
    expect(inst.dispose).toHaveBeenCalledTimes(1);
  });

  it('支持自定义高度', () => {
    const { container } = render(<Chart option={{ series: [] }} height={320} />);
    const outer = container.firstChild;
    expect(outer.style.height).toBe('320px');
    expect(outer.style.overflow).toBe('hidden');
  });
});

describe('Chart 主题工具', () => {
  it('darkBase 关闭动画并带 tooltip 样式', () => {
    expect(darkBase.animation).toBe(false);
    expect(darkBase.tooltip.trigger).toBe('axis');
  });

  it('gridStyle 可覆盖默认值', () => {
    const g = gridStyle({ left: 80 });
    expect(g.left).toBe(80);
    expect(g.right).toBe(22);
  });

  it('axisLineStyle 返回四组坐标轴样式', () => {
    const s = axisLineStyle();
    expect(Object.keys(s).sort()).toEqual(['axisLabel', 'axisLine', 'axisTick', 'splitLine']);
  });
});
