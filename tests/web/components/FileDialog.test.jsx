/**
 * 单元测试：web/src/components/FileDialog.jsx
 * 覆盖：文件列表渲染、默认选中第一个、切换选中、打开回调、取消回调、空列表禁用打开
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FileDialog from '../../../web/src/components/FileDialog.jsx';

const FILES = [
  { name: 'xgboost_model', size: 'xgboost' },
  { name: 'lstm_model.h5', size: 'lstm' }
];

describe('FileDialog 组件', () => {
  it('渲染全部文件与文件类型提示', () => {
    render(<FileDialog files={FILES} onPick={() => {}} onClose={() => {}} accept="*.h5" />);
    expect(screen.getByText('xgboost_model')).toBeInTheDocument();
    expect(screen.getByText('lstm_model.h5')).toBeInTheDocument();
    expect(screen.getByText(/文件名类型：\*\.h5/)).toBeInTheDocument();
  });

  it('默认选中第一个文件，直接点打开返回它', () => {
    const onPick = vi.fn();
    render(<FileDialog files={FILES} onPick={onPick} onClose={() => {}} />);
    fireEvent.click(screen.getByText('打开(O)'));
    expect(onPick).toHaveBeenCalledWith('xgboost_model');
  });

  it('切换选中后打开的是新选中的文件', () => {
    const onPick = vi.fn();
    render(<FileDialog files={FILES} onPick={onPick} onClose={() => {}} />);
    fireEvent.click(screen.getByText('lstm_model.h5'));
    fireEvent.click(screen.getByText('打开(O)'));
    expect(onPick).toHaveBeenCalledWith('lstm_model.h5');
  });

  it('没有文件时打开按钮禁用并给出提示', () => {
    render(<FileDialog files={[]} onPick={() => {}} onClose={() => {}} />);
    expect(screen.getByText('打开(O)')).toBeDisabled();
    expect(screen.getByText('该目录下没有匹配的文件')).toBeInTheDocument();
  });

  it('点取消触发 onClose', () => {
    const onClose = vi.fn();
    render(<FileDialog files={FILES} onPick={() => {}} onClose={onClose} />);
    fireEvent.click(screen.getByText('取消'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
