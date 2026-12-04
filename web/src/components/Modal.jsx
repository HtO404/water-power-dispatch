/**
 * ============================================================================
 * 文件：web/src/components/Modal.jsx
 * 作用：通用弹窗，故意做成 Windows 消息框的样子——对应方案文档图 5-15
 *       「信息重复提醒」那一张。
 *
 * 用法：
 *   <Modal title="上传失败" onClose={关闭函数} footer={<button>OK</button>}>
 *     弹窗正文
 *   </Modal>
 *
 * 细节：点遮罩关闭、点弹窗内容不关闭（e.stopPropagation()），
 *      这是最常见的交互约定。
 * ============================================================================
 */
import React from 'react';

export default function Modal({ title, children, footer, onClose, width }) {
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" style={{ width: width || 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">
          <span className="warn-icon">⚠</span>
          <span>{title}</span>
          <span className="x" onClick={onClose}>×</span>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{footer || <button className="btn" onClick={onClose}>OK</button>}</div>
      </div>
    </div>
  );
}
