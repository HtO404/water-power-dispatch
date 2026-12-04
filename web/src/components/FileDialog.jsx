/**
 * ============================================================================
 * 文件：web/src/components/FileDialog.jsx
 * 作用：仿 Windows 文件选择框，对应方案文档图 5-16「预测模型选择」。
 *
 * 为什么不用浏览器原生的 <input type="file">？
 *   原生控件打开的是操作系统的文件对话框，样式没法改，也没法在网页里演示。
 *   所以这里用 div + 列表"装作"一个文件选择框，纯前端演示用。
 *   真正解析用户本地文件的地方在 UploadPage（那里用的是原生 input）。
 * ============================================================================
 */
import React, { useState } from 'react';

export default function FileDialog({ title, defaultPath, files, accept, onPick, onClose }) {
  // 当前选中的文件名，默认选第一个
  const [sel, setSel] = useState(files.length ? files[0].name : '');

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="file-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title"><span>{title || '选择模型文件'}</span><span className="x" onClick={onClose}>×</span></div>
        <div className="path-row">
          <span>路径:</span>
          <input value={defaultPath || '此电脑 › 文档 (E:) › 预测模型'} readOnly />
          <button className="btn ghost small">返回</button>
        </div>
        <div className="file-list">
          {files.map((f) => (
            <div key={f.name} className={sel === f.name ? 'sel' : ''} onClick={() => setSel(f.name)}>
              <span>📄</span>
              <span>{f.name}</span>
              <span className="grow" />
              <span className="mono">{f.size || ''}</span>
            </div>
          ))}
          {!files.length && <div className="muted" style={{ color: '#888' }}>该目录下没有匹配的文件</div>}
        </div>
        <div className="foot">
          <span className="grow tiny" style={{ color: '#555' }}>文件名类型：{accept || '*.*'}</span>
          <button className="btn" disabled={!sel} onClick={() => onPick(sel)}>打开(O)</button>
          <button className="btn ghost" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  );
}
