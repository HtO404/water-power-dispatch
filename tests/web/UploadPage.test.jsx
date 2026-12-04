/**
 * 单元测试：web/src/pages/UploadPage.jsx
 * 覆盖：表单渲染、上传保存调用链、重复数据弹窗、模型选择区
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const stations = vi.fn();
const models = vi.fn();
const validateInflow = vi.fn();
const saveInflow = vi.fn();
const addModel = vi.fn();

vi.mock('../../web/src/api.js', () => ({
  api: {
    stations: (...a) => stations(...a),
    models: (...a) => models(...a),
    validateInflow: (...a) => validateInflow(...a),
    saveInflow: (...a) => saveInflow(...a),
    addModel: (...a) => addModel(...a)
  }
}));

import UploadPage from '../../web/src/pages/UploadPage.jsx';

function renderPage(entry = '/upload') {
  return render(<MemoryRouter initialEntries={[entry]}><UploadPage /></MemoryRouter>);
}

describe('UploadPage 数据上传页', () => {
  beforeEach(() => {
    stations.mockReset().mockResolvedValue({ ok: true, stations: [{ id: 1, name: '五里亭' }] });
    models.mockReset().mockResolvedValue({ ok: true, models: [{ id: 1, name: '入库径流-xgboost', filename: 'xgboost_model', kind: 'xgboost' }] });
    validateInflow.mockReset().mockResolvedValue({ ok: true, validation: { ok: true, records: [{ date: '2026-12-04', inflow: 70 }], duplicates: [], invalid: [], dbDuplicates: [] } });
    saveInflow.mockReset().mockResolvedValue({ ok: true, saved: 1 });
    addModel.mockReset().mockResolvedValue({ ok: true, model: { id: 9, name: '入库径流-m', filename: 'm.h5', kind: 'lstm' } });
  });

  it('渲染左侧导航与主表单字段', async () => {
    renderPage();
    expect(screen.getByText('水务水情预测')).toBeInTheDocument();
    expect(screen.getByText('厂内负荷分配')).toBeInTheDocument();
    // "数据上传" 同时出现在左侧导航按钮和面板标题上
    expect(screen.getAllByText('数据上传').length).toBe(2);
    expect(screen.getByText('日均入库径流（m³/s）：')).toBeInTheDocument();
    expect(screen.getByText('水位（m）：')).toBeInTheDocument();
    expect(screen.getByText('实际出力（15/min）：')).toBeInTheDocument();
    expect(screen.getByText('实际发电流量（m³/s）：')).toBeInTheDocument();
  });

  it('渲染两个文件导入入口与模型区', async () => {
    renderPage();
    expect(screen.getByText('选择文件/日均')).toBeInTheDocument();
    expect(screen.getByText('选择文件/96')).toBeInTheDocument();
    expect(screen.getByText('预测模型')).toBeInTheDocument();
    expect(screen.getByText('选择模型文件')).toBeInTheDocument();
    expect(screen.getByText('加载模型')).toBeInTheDocument();
  });

  it('点上传保存：先校验通过，再入库', async () => {
    renderPage();
    fireEvent.click(screen.getByText('上传保存'));
    await waitFor(() => expect(validateInflow).toHaveBeenCalled());
    await waitFor(() => expect(saveInflow).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(/上传成功/)).toBeInTheDocument());
  });

  it('校验发现重复时不入库，并弹出重复提醒', async () => {
    validateInflow.mockResolvedValue({
      ok: true,
      validation: { ok: false, records: [], duplicates: ['2026-12-01'], invalid: [], dbDuplicates: ['2026-12-02'] }
    });
    renderPage();
    fireEvent.click(screen.getByText('上传保存'));
    await waitFor(() => expect(screen.getByText('上传失败')).toBeInTheDocument());
    expect(screen.getByText(/以下日期已存在数据库中/)).toBeInTheDocument();
    expect(screen.getByText(/2026-12-02/)).toBeInTheDocument();
    expect(saveInflow).not.toHaveBeenCalled();
  });

  it('入库返回 409 时也弹出重复提醒', async () => {
    const err = new Error('上传失败');
    err.status = 409;
    err.data = { validation: { duplicates: [], invalid: [], dbDuplicates: ['2016-01-28'] } };
    saveInflow.mockRejectedValue(err);
    renderPage();
    fireEvent.click(screen.getByText('上传保存'));
    await waitFor(() => expect(screen.getByText(/2016-01-28/)).toBeInTheDocument());
  });

  it('点加载模型会登记模型并提示', async () => {
    renderPage();
    fireEvent.click(screen.getByText('加载模型'));
    await waitFor(() => expect(addModel).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(/模型已加载/)).toBeInTheDocument());
  });

  it('演示模式 ?demo=dup 会自动弹出重复提醒', async () => {
    validateInflow.mockResolvedValue({
      ok: true,
      validation: { ok: false, records: [], duplicates: ['2016-01-28'], invalid: [], dbDuplicates: ['2016-02-04'] }
    });
    renderPage('/upload?demo=dup');
    await waitFor(() => expect(screen.getByText('上传失败')).toBeInTheDocument(), { timeout: 2000 });
  });
});
