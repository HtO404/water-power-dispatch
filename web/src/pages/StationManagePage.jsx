/**
 * ============================================================================
 * 文件：web/src/pages/StationManagePage.jsx
 * 作用：电站管理页——新增 / 修改 / 删除电站。
 *
 * 为什么要有这一页：
 *   系统原来只预置了「五里亭」「外雄」两座电站，用户拿到别的电站数据后
 *   没有入口加进去。这一页把"加电站"变成界面操作，不需要改代码或重新打包。
 *
 * 保存后会发生什么（新手最容易问的）：
 *   后端会顺手按公式生成这座站的 Z-V / N-H-Q / Z-Q 三条曲线，
 *   并把记录写进 stations 表。所以：
 *     - 「电站参数曲线」立刻能选到它、看到图
 *     - 「数据上传」「径流预报」「智能联合调度」「历史数据管理」的电站下拉框
 *       都是实时调用 /api/stations 的，刷新页面就能选到
 *     - 重启软件后数据还在（SQLite 文件持久化）
 * ============================================================================
 */
import React, { useEffect, useState } from 'react';
import Modal from '../components/Modal.jsx';
import { api } from '../api.js';

/** 空白表单：新增时用它铺底 */
const EMPTY = {
  code: '',
  name: '',
  capacityMw: '',
  normalLevel: '',
  deadLevel: '',
  ratedHead: '',
  efficiency: 0.85,
  installedUnits: 2,
  upStation: '',
  downStation: '',
  travelTimeMin: '',
  checkLevel: '',
  designFloodLevel: '',
  floodLevel: '',
  floodLimitLevel: ''
};

export default function StationManagePage() {
  const [stations, setStations] = useState([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState(null);      // null = 表单关闭；有值 = 正在编辑
  const [saving, setSaving] = useState(false);

  /** 重新拉一次电站清单 */
  async function reload() {
    try {
      const r = await api.stations();
      setStations(r.stations);
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    reload();
  }, []);

  function openNew() {
    setForm(Object.assign({}, EMPTY));
    setMsg('');
  }

  function openEdit(s) {
    setForm({
      id: s.id,
      code: s.code,
      name: s.name,
      capacityMw: s.capacityMw,
      normalLevel: s.normalLevel,
      deadLevel: s.deadLevel,
      ratedHead: s.ratedHead == null ? '' : s.ratedHead,
      efficiency: s.efficiency == null ? 0.85 : s.efficiency,
      installedUnits: s.installedUnits == null ? 2 : s.installedUnits,
      // 数据库里下游可能存的是 "/"，表示没有，这里统一成空字符串
      upStation: s.upStation && s.upStation !== '/' ? s.upStation : '',
      downStation: s.downStation && s.downStation !== '/' ? s.downStation : '',
      travelTimeMin: s.travelTimeMin == null ? '' : s.travelTimeMin,
      checkLevel: s.checkLevel == null ? '' : s.checkLevel,
      designFloodLevel: s.designFloodLevel == null ? '' : s.designFloodLevel,
      floodLevel: s.floodLevel == null ? '' : s.floodLevel,
      floodLimitLevel: s.floodLimitLevel == null ? '' : s.floodLimitLevel
    });
    setMsg('');
  }

  function set(k, v) {
    setForm((prev) => Object.assign({}, prev, { [k]: v }));
  }

  /** 提交：字段校验以后端为准，前端只把错误原样显示出来 */
  async function submit() {
    setSaving(true);
    setMsg('');
    try {
      const payload = Object.assign({}, form);
      delete payload.id;
      const r = form.id ? await api.updateStation(form.id, payload) : await api.createStation(payload);
      await reload();
      setForm(null);
      setMsg((form.id ? '已保存修改：' : '新增成功：') + r.station.name + (form.id ? '' : '（已自动生成三条参数曲线）'));
    } catch (e) {
      setMsg('保存失败：' + e.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(s) {
    if (!window.confirm('确定删除电站「' + s.name + '」吗？\n如有上传数据或调度方案，系统会拒绝删除。')) return;
    try {
      await api.deleteStation(s.id);
      await reload();
      setMsg('已删除电站：' + s.name);
    } catch (e) {
      setMsg('删除失败：' + e.message);
    }
  }

  /** 上下游下拉的候选：除自己以外的所有电站 */
  const otherStations = stations.filter((s) => !form || s.id !== form.id);

  return (
    <div className="stack">
      <div className="row" style={{ flex: '0 0 auto' }}>
        <span style={{ fontSize: 16, fontWeight: 700 }}>电站管理</span>
        <span className="tiny muted">新增的电站会立刻出现在参数曲线、数据上传、径流预报、智能联合调度与历史数据管理里</span>
        <div className="spacer" />
        <button className="btn" onClick={openNew}>+ 新增电站</button>
      </div>

      {err && <div style={{ color: '#ffb4b4' }}>{err}</div>}
      {msg && <div className="tiny" style={{ color: '#ffe08a' }}>{msg}</div>}

      <div className="panel" style={{ flex: 1, minHeight: 0 }}>
        <div className="panel-head">电站列表<span className="spacer" /><span className="tiny muted">共 {stations.length} 座</span></div>
        <div className="panel-body" style={{ padding: 0 }}>
          <div className="table-scroll" style={{ height: '100%' }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>编码</th>
                  <th>名称</th>
                  <th>装机容量（MW）</th>
                  <th>正常蓄水位（m）</th>
                  <th>死水位（m）</th>
                  <th>上游电站</th>
                  <th>下游电站</th>
                  <th>传播时间（min）</th>
                  <th style={{ width: 130 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {stations.map((s) => (
                  <tr key={s.id}>
                    <td>{s.code}</td>
                    <td>{s.name}</td>
                    <td>{s.capacityMw}</td>
                    <td>{s.normalLevel}</td>
                    <td>{s.deadLevel}</td>
                    <td>{s.upStation || '—'}</td>
                    <td>{s.downStation || '—'}</td>
                    <td>{s.travelTimeMin == null ? '—' : s.travelTimeMin}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn small ghost" style={{ marginRight: 6 }} onClick={() => openEdit(s)}>编辑</button>
                      <button className="btn small ghost" onClick={() => remove(s)}>删除</button>
                    </td>
                  </tr>
                ))}
                {!stations.length && <tr><td colSpan={9} style={{ padding: 24 }}>还没有电站，点右上角「新增电站」</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {form && (
        <Modal
          title={form.id ? '编辑电站' : '新增电站'}
          width={720}
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setForm(null)} disabled={saving}>取消</button>
              <button className="btn" onClick={submit} disabled={saving}>{saving ? '保存中...' : '保存'}</button>
            </>
          }
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 20px' }}>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>电站编码：</label>
              <input className="input" value={form.code} onChange={(e) => set('code', e.target.value)} placeholder="如 XSD（2~16 位字母数字）" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>电站名称：</label>
              <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="如 小水电站" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>装机容量（MW）：</label>
              <input className="input" value={form.capacityMw} onChange={(e) => set('capacityMw', e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>额定水头（m）：</label>
              <input className="input" value={form.ratedHead} onChange={(e) => set('ratedHead', e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>正常蓄水位（m）：</label>
              <input className="input" value={form.normalLevel} onChange={(e) => set('normalLevel', e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>死水位（m）：</label>
              <input className="input" value={form.deadLevel} onChange={(e) => set('deadLevel', e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>综合效率：</label>
              <input className="input" value={form.efficiency} onChange={(e) => set('efficiency', e.target.value)} placeholder="0.85" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>机组台数：</label>
              <input className="input" value={form.installedUnits} onChange={(e) => set('installedUnits', e.target.value)} placeholder="2" />
            </div>

            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>上游电站：</label>
              <select className="select" value={form.upStation} onChange={(e) => set('upStation', e.target.value)}>
                <option value="">（无）</option>
                {otherStations.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>下游电站：</label>
              <select className="select" value={form.downStation} onChange={(e) => set('downStation', e.target.value)}>
                <option value="">（无）</option>
                {otherStations.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>流量传播时间（min）：</label>
              <input className="input" value={form.travelTimeMin} onChange={(e) => set('travelTimeMin', e.target.value)} placeholder="如 30" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>校核洪水位（m）：</label>
              <input className="input" value={form.checkLevel} onChange={(e) => set('checkLevel', e.target.value)} placeholder="可留空" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>设计洪水位（m）：</label>
              <input className="input" value={form.designFloodLevel} onChange={(e) => set('designFloodLevel', e.target.value)} placeholder="可留空" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>防洪高水位（m）：</label>
              <input className="input" value={form.floodLevel} onChange={(e) => set('floodLevel', e.target.value)} placeholder="可留空" />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>防洪限制水位（m）：</label>
              <input className="input" value={form.floodLimitLevel} onChange={(e) => set('floodLimitLevel', e.target.value)} placeholder="可留空" />
            </div>
          </div>
          <div className="tiny muted" style={{ marginTop: 12 }}>
            提示：死水位必须低于正常蓄水位；上下游要选已有电站。保存后系统会按这些参数自动生成 Z-V / N-H-Q / Z-Q 三条曲线。
          </div>
        </Modal>
      )}
    </div>
  );
}
