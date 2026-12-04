/**
 * 单元测试：web/src/pages/Login.jsx
 * 覆盖：表单渲染、登录成功/失败提示、注册模式切换、提交调用接口
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const login = vi.fn();
const register = vi.fn();
const setSession = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: { login: (...a) => login(...a), register: (...a) => register(...a) },
  setSession: (...a) => setSession(...a),
  getToken: () => '',
  getUser: () => ({}),
  clearSession: () => {}
}));

import Login from '../../web/src/pages/Login.jsx';

function renderLogin() {
  return render(<MemoryRouter><Login /></MemoryRouter>);
}

describe('Login 登录页', () => {
  beforeEach(() => {
    login.mockReset();
    register.mockReset();
    setSession.mockReset();
  });

  it('渲染软件标题、用户名密码框与确认按钮', () => {
    renderLogin();
    expect(screen.getByText(/区域小水电发电量预测与/)).toBeInTheDocument();
    expect(screen.getByLabelText('用户名：')).toBeInTheDocument();
    expect(screen.getByLabelText('密码：')).toBeInTheDocument();
    expect(screen.getByText('登 录')).toBeInTheDocument();
    expect(screen.getByText('账号登录')).toBeInTheDocument();
  });

  it('默认填入 admin / admin123', () => {
    const { container } = renderLogin();
    const inputs = container.querySelectorAll('input');
    expect(inputs[0].value).toBe('admin');
    expect(inputs[1].value).toBe('admin123');
  });

  it('登录成功后保存会话并提示', async () => {
    login.mockResolvedValue({ token: 'tk-1', user: { username: 'admin', id: 1 } });
    renderLogin();
    fireEvent.click(screen.getByText('登 录'));
    await waitFor(() => expect(login).toHaveBeenCalledWith('admin', 'admin123'));
    expect(setSession).toHaveBeenCalledWith('tk-1', { username: 'admin', id: 1 });
    await waitFor(() => expect(screen.getByText(/登录成功/)).toBeInTheDocument());
  });

  it('登录失败时显示后端返回的错误', async () => {
    login.mockRejectedValue(new Error('用户名或密码错误'));
    renderLogin();
    fireEvent.click(screen.getByText('登 录'));
    await waitFor(() => expect(screen.getByText('用户名或密码错误')).toBeInTheDocument());
    expect(setSession).not.toHaveBeenCalled();
  });

  it('切换到注册模式后提交调用注册接口', async () => {
    register.mockResolvedValue({ token: 'tk-2', user: { username: 'newbie', id: 2 } });
    const { container } = renderLogin();
    fireEvent.click(screen.getByText('没有账号？点这里注册'));

    // 切到注册模式：标题变化、默认账号被清空（避免直接撞"该用户名已注册"）
    expect(screen.getByText('注册新账号')).toBeInTheDocument();
    let inputs = container.querySelectorAll('input');
    expect(inputs[0].value).toBe('');
    expect(inputs[1].value).toBe('');

    inputs = container.querySelectorAll('input');
    fireEvent.change(inputs[0], { target: { value: 'newbie' } });
    fireEvent.change(inputs[1], { target: { value: 'pass1234' } });
    fireEvent.click(screen.getByText('注 册'));
    await waitFor(() => expect(register).toHaveBeenCalledWith('newbie', 'pass1234'));
    expect(login).not.toHaveBeenCalled();
  });

  it('输入框内容会同步到提交参数', async () => {
    login.mockResolvedValue({ token: 'tk', user: {} });
    const { container } = renderLogin();
    const inputs = container.querySelectorAll('input');
    fireEvent.change(inputs[0], { target: { value: 'zhangsan' } });
    fireEvent.change(inputs[1], { target: { value: 'pwd999' } });
    fireEvent.click(screen.getByText('登 录'));
    await waitFor(() => expect(login).toHaveBeenCalledWith('zhangsan', 'pwd999'));
  });
});