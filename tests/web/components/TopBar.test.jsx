/**
 * 单元测试：web/src/components/TopBar.jsx
 * 覆盖：标题、实时时钟、当前用户、退出登录
 */
import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TopBar from '../../../web/src/components/TopBar.jsx';
import { setSession } from '../../../web/src/api.js';

describe('TopBar 组件', () => {
  beforeEach(() => localStorage.clear());

  it('显示软件全称', () => {
    render(<TopBar />);
    expect(screen.getByText(/区域小水电发电量预测与优化调度应用软件/)).toBeInTheDocument();
  });

  it('显示当前登录用户名', () => {
    setSession('tk', { username: 'tester' });
    render(<TopBar />);
    expect(screen.getByText(/用户：tester/)).toBeInTheDocument();
  });

  it('渲染日期与时间（格式 YYYY-MM-DD / HH:MM:SS）', () => {
    render(<TopBar />);
    const clock = document.querySelector('.clock');
    expect(clock.textContent).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(clock.textContent).toMatch(/\d{2}:\d{2}:\d{2}/);
  });

  it('点退出会清空本地会话并跳登录页', () => {
    setSession('tk', { username: 'tester' });
    render(<TopBar />);
    fireEvent.click(screen.getByText('退出'));
    expect(localStorage.getItem('wpd_token')).toBeNull();
    expect(location.hash).toBe('#/login');
  });
});