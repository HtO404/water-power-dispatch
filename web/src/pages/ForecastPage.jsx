/**
 * ============================================================================
 * 文件：web/src/pages/ForecastPage.jsx
 * 作用：径流预报服务页，对应方案文档图 5-25。
 *
 * 页面分两栏：
 *   左栏：量程设置（改 Y 轴范围）+ 实际值/预测值双曲线 + 误差指标
 *   右栏：「历史径流与预报值」31 天明细表 + 从 Excel 读一批数据显示
 *
 * 两个容易混的操作：
 *   「确认设置」——只改图表的显示范围，不重新预测
 *   「重新预测」——真的调后端跑一遍算法，图和表都会变
 * ============================================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import Chart, { darkBase, gridStyle, axisLineStyle } from '../components/Chart.jsx';
import { api } from '../api.js';

export default function ForecastPage() {
  const [stationId, setStationId] = useState(1);
  const [stations, setStations] = useState([]);
  const [model, setModel] = useState('xgboost_model');
  const [models, setModels] = useState([]);       // 四个可选模型
  const [series, setSeries] = useState([]);       // [{ date, actual, predicted }]
  const [metrics, setMetrics] = useState(null);   // MAE / RMSE / MAPE ...
  const [ymax, setYmax] = useState(300);          // 输入框里的值
  const [ymin, setYmin] = useState(0);
  const [range, setRange] = useState([0, 300]);   // 真正生效的 Y 轴范围
  const [selRow, setSelRow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const fileRef = useRef(null);                   // 用来偷偷点隐藏的 <input type=file>

  useEffect(() => {
    api.stations().then((r) => setStations(r.stations)).catch(() => {});
    api.forecastModels().then((r) => setModels(r.models)).catch(() => {});
  }, []);

  /** 读已有的预测结果（不重新计算）*/
  async function load() {
    setBusy(true);
    setMsg('');
    try {
      const r = await api.forecastGet(stationId, model);
      setSeries(r.series || []);
      if (r.metrics) setMetrics(r.metrics);
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  // 换电站或换模型都重新读一次
  useEffect(() => {
    load();
  }, [stationId, model]);

  /** 真正跑一次预测（会写库）*/
  async function runForecast() {
    setBusy(true);
    setMsg('');
    setMetrics(null);
    try {
      const r = await api.forecastRun({ stationId, model, horizon: 3 });
      setSeries(r.series || []);
      setMetrics(r.metrics);
      // ONNX 模型的 modelLabel 自带「（ONNX · 架构 · …）」，不再重复追加来源说明
      const source = r.format === 'wpd-onnx-v1' ? '' : (r.format && r.format !== 'builtin' ? '（来自模型文件）' : '');
      setMsg('预测完成：' + r.modelLabel + source + '，平均绝对百分比误差 ' + r.metrics.mape + '%' + (r.note ? '。' + r.note : ''));
    } catch (e) {
      // 失败时清掉上一次的结果，避免误把旧模型的曲线/指标当成这次的结果
      setSeries([]);
      setMetrics(null);
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * 从用户选的 Excel 里读数据，替换表格内容。
   * 约定格式：第一行表头，从第二行起 —— 第 1 列日期，第 2 列实际值，第 3 列（可选）预测值。
   */
  async function readExcel(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });

    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[0]) continue;
      let d = r[0];
      // Excel 里的日期会被解析成 Date 对象，统一转成 YYYY-MM-DD
      if (d instanceof Date) d = d.toISOString().slice(0, 10);
      out.push({ date: String(d).slice(0, 10), actual: Number(r[1]), predicted: r[2] !== undefined ? Number(r[2]) : null });
    }

    if (out.length) {
      setSeries(out.slice(0, 31));
      setMsg('Excel 读取成功：共 ' + out.length + ' 条记录');
    } else {
      setMsg('Excel 中未解析到有效数据（需两列：日期、数值）');
    }
  }

  /** 组装图表配置（series 或 range 变了才重算）*/
  const option = useMemo(() => {
    const dates = series.map((s) => s.date.slice(5));   // 只显示月-日，省空间
    const actual = series.map((s) => s.actual);
    const pred = series.map((s) => s.predicted);

    return Object.assign({}, darkBase, {
      grid: gridStyle({ left: 58, right: 20, top: 20, bottom: 42 }),
      legend: { show: false },      // 自己画了图例（在标题下面那排），关掉 ECharts 自带的
      xAxis: Object.assign({ type: 'category', data: dates }, axisLineStyle()),
      yAxis: Object.assign({ type: 'value', name: 'Q(m3/s)', nameLocation: 'middle', nameGap: 44, min: range[0], max: range[1], nameTextStyle: { color: '#eaf6ff' } }, axisLineStyle()),
      series: [
        { name: '实际值', type: 'line', data: actual, smooth: false, symbol: 'circle', symbolSize: 3, lineStyle: { color: '#6fa8ff', width: 1.6 }, itemStyle: { color: '#6fa8ff' } },
        { name: '预测值', type: 'line', data: pred, smooth: false, symbol: 'circle', symbolSize: 3, lineStyle: { color: '#f5a623', width: 1.6 }, itemStyle: { color: '#f5a623' } }
      ]
    });
  }, [series, range]);

  return (
    <div className="layout-2-wide" style={{ gridTemplateColumns: '1.05fr 1fr' }}>
      {/* ---------------- 左栏：量程 + 曲线 ---------------- */}
      <div className="panel">
        <div className="panel-head">
          <span style={{ fontSize: 14 }}>量程范围设置</span>
          <div className="spacer" />
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row">
            <span>最大值</span>
            <input className="input" style={{ width: 92, height: 24 }} value={ymax} onChange={(e) => setYmax(Number(e.target.value))} />
            <span style={{ marginLeft: 12 }}>最小值</span>
            <input className="input" style={{ width: 92, height: 24 }} value={ymin} onChange={(e) => setYmin(Number(e.target.value))} />
            <button className="btn small" style={{ marginLeft: 10 }} onClick={() => setRange([ymin, ymax])}>确认设置</button>

            <div className="spacer" />

            {/* 电站下拉：换电站后重新读该站的预测结果 */}
            <span>电站</span>
            <select className="select" style={{ width: 110, height: 26 }} value={stationId} onChange={(e) => setStationId(Number(e.target.value))}>
              {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>

            {/* 模型下拉：内置 4 个 + 「数据上传」页加载过的模型文件 */}
            <select
              className="select"
              style={{ width: 190, height: 26 }}
              value={model}
              title={(models.find((m) => m.key === model) || {}).label || ''}
              onChange={(e) => setModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m.key} value={m.key}>{m.shortLabel || m.label}</option>
              ))}
              {!models.length && <option value="xgboost_model">XGBoost 回归树</option>}
            </select>
            <button className="btn small" onClick={runForecast} disabled={busy}>{busy ? '计算中...' : '重新预测'}</button>
          </div>

          <div style={{ textAlign: 'center', fontSize: 20, fontWeight: 700, color: '#ffffff', letterSpacing: 2 }}>
            日入库径流预测可视化
          </div>

          <div className="legend" style={{ marginTop: 2, marginBottom: 2 }}>
            <span><i style={{ background: '#6fa8ff' }} />实际值</span>
            <span><i style={{ background: '#f5a623' }} />预测值</span>
          </div>

          <div className="grow" style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Chart option={option} height="100%" />
          </div>

          {metrics && (
            <div className="tiny muted">
              MAE {metrics.mae} m³/s · RMSE {metrics.rmse} · MAPE {metrics.mape}% · 拟合准确度 {metrics.accuracy}% · 样本 {metrics.n}
            </div>
          )}
          {msg && <div className="tiny" style={{ color: '#ffe08a' }}>{msg}</div>}
        </div>
      </div>

      {/* ---------------- 右栏：明细表 ---------------- */}
      <div className="panel">
        <div className="panel-head">
          <div className="spacer" />
          <span style={{ fontSize: 19 }}>历史径流与预报值</span>
          <div className="spacer" />
          <button className="btn small" onClick={() => fileRef.current && fileRef.current.click()}>Excel读取</button>
          {/* 隐藏的文件选择框：点上面的按钮才会被触发 */}
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={(e) => readExcel(e.target.files && e.target.files[0])} />
        </div>
        <div className="panel-body" style={{ padding: 0 }}>
          <div className="table-scroll" style={{ height: '100%' }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th style={{ width: '32%' }}>日期</th>
                  <th>日入库径流实际值（m3/s）</th>
                  <th>日入库径流预报值（m3/s）</th>
                </tr>
              </thead>
              <tbody>
                {series.map((s, i) => (
                  <tr key={s.date + i} className={i === selRow ? 'selected' : ''} onClick={() => setSelRow(i)}>
                    <td>{s.date}</td>
                    <td>{s.actual !== null && s.actual !== undefined ? Number(s.actual).toFixed(1) : '-'}</td>
                    <td>{s.predicted !== null && s.predicted !== undefined ? Number(s.predicted).toFixed(6) : '-'}</td>
                  </tr>
                ))}
                {!series.length && <tr><td colSpan={3} style={{ padding: 24 }}>暂无数据，请先在“数据上传”中上传径流数据</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
