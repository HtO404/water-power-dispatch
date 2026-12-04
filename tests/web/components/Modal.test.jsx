/**
 * 单元测试：web/src/components/Modal.jsx
 * 覆盖：标题/正文渲染、自定义页脚、点遮罩关闭、点内容不关闭、默认 OK 按钮
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Modal from '../../../web/src/components/Modal.jsx';

describe('Modal 组件', () => {
  it('渲染标题与正文', () => {
    render(<Modal title="上传失败" onClose={() => {}}>以下日期已存在数据库中</Modal>);
    expect(screen.getByText('上传失败')).toBeInTheDocument();
    expect(screen.getByText('以下日期已存在数据库中')).toBeInTheDocument();
  });

  it('未传 footer 时显示默认 OK 按钮，点击触发关闭', () => {
    const onClose = vi.fn();
    render(<Modal title="提示" onClose={onClose}>内容</Modal>);
    fireEvent.click(screen.getByText('OK'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击遮罩关闭，点击弹窗内容不关闭', () => {
    const onClose = vi.fn();
    const { container } = render(<Modal title="提示" onClose={onClose}>内容</Modal>);
    const mask = container.querySelector('.modal-mask');
    const box = container.querySelector('.modal');

    fireEvent.click(box);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(mask);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击右上角 × 关闭', () => {
    const onClose = vi.fn();
    render(<Modal title="提示" onClose={onClose}>内容</Modal>);
    fireEvent.click(screen.getByText('×'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('支持自定义宽度与自定义页脚', () => {
    const { container } = render(
      <Modal title="t" width={560} onClose={() => {}} footer={<button>确定</button>}>内容</Modal>
    );
    expect(container.querySelector('.modal').style.width).toBe('560px');
    expect(screen.getByText('确定')).toBeInTheDocument();
    expect(screen.queryByText('OK')).toBeNull();
  });
});
