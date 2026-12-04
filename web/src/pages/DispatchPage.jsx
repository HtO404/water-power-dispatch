/**
 * ============================================================================
 * 文件：web/src/pages/DispatchPage.jsx
 * 作用：智能联合调度页，对应方案文档图 5-18（调度方案代码调试）和图 5-19（负荷分配）。
 *
 * 页面三段：
 *   上：参数区（可调 6 个参数）+ 7 个指标卡
 *   左下：曲线区（「出力方案 / 水位过程」两个视图切换）
 *   右下：求解日志台（像控制台一样一行行输出 PSO 迭代过程）
 *
 * 一次「开始调度计算」的完整链路见 docs/学生必读/05-一次点击到底发生了什么.md
 * ============================================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import Chart, { darkBase, gridStyle, axisLineStyle } from '../components/Chart.jsx';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';

export default function DispatchPage() {
  // ?auto=1 时进页面自动算一次（自动化截图 / 演示用）
  const [sp] = useSearchParams();
  const auto = sp.get('auto') === '1';

  const [stations, setStations] = useState([]);
  const [stationId, setStationId] = useState(1);
  // 六个可调参数，含义见 docs/学生必读/04-核心算法讲解.md
  const [params, setParams] = useState({ dailyInflow: 78, startLevel: 36.25, ecoFlow: 20, particles: 30, iterations: 100 });
  const [result, setResult] = useState(null);   // 后端返回的完整方案
  const [logs, setLogs] = useState([]);         // 日志行
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [tab, setTab] = useState('plan');       // 'plan' 出力 | 'level' 水位

  // 进页面先拉电站列表，并把起调水位默认设成「死水位和正常蓄水位的中点」
  useEffect(() => {
    api.stations().then((r) => {
      setStations(r.stations);
      const st = r.stations[0];
      if (st) setParams((p) => Object.assign({}, p, { startLevel: Number(((st.normalLevel + st.deadLevel) / 2).toFixed(2)) }));
    }).catch(() => {});
  }, []);

  // 换电站时恢复上次算好的方案（这样刷新页面不会丢现场）
  useEffect(() => {
    api.dispatchLatest(stationId).then((r) => {
      if (r.dispatch) {
        setResult(r.dispatch.result);
        setLogs(r.dispatch.result.logs || []);
      }
    }).catch(() => {});
  }, [stationId]);

  /**
   * 跑一次调度计算。
   * 注意先把日志重置成一行"正在读取..."，让用户知道点了有反应
   * （这个算法要算 1~2 秒，没有反馈会以为卡死）。
   */
  async function run() {
    setBusy(true);
    setMsg('');
    setLogs([{ level: 'info', message: '[开始] 正在读取电站参数曲线与最新入库径流...' }]);
    try {
      const r = await api.dispatchRun({ stationId, params: Object.assign({}, params) });
      setResult(r.result);
      setLogs(r.result.logs || []);
      setMsg('调度方案已生成并存储（编号 #' + r.dispatchId + '）');
    } catch (e) {
      setMsg(e.message);
      setLogs((prev) => prev.concat([{ level: 'error', message: '[失败] ' + e.message }]));
    } finally {
      setBusy(false);
    }
  }

  /** 左下第一个图：96 点出力（负荷分配）*/
  const planOption = useMemo(() => {
    if (!result) return null;
    return Object.assign({}, darkBase, {
      title: { text: '负荷分配', left: 'center', top: 4, textStyle: { color: '#fff', fontSize: 15 } },
      grid: gridStyle({ left: 56, right: 24, top: 34, bottom: 42 }),
      // 96 个时间点标签太密，interval: 7 表示每 8 个显示一个
      xAxis: Object.assign({ type: 'category', data: result.times, axisLabel: { color: '#eaf6ff', fontSize: 10, interval: 7 } }, axisLineStyle()),
      yAxis: Object.assign({ type: 'value', name: 'P(MW)', nameTextStyle: { color: '#eaf6ff' } }, axisLineStyle()),
      series: [{
        type: 'line', data: result.plan96, smooth: false, symbol: 'circle', symbolSize: 3,
        lineStyle: { color: '#5b6ff0', width: 1.6 }, itemStyle: { color: '#2a3bd6' }
      }]
    });
  }, [result]);

  /** 左下第二个图：调度过程水位 */
  const levelOption = useMemo(() => {
    if (!result) return null;
    return Object.assign({}, darkBase, {
      title: { text: '调度过程水位', left: 'center', top: 4, textStyle: { color: '#fff', fontSize: 15 } },
      grid: gridStyle({ left: 62, right: 24, top: 34, bottom: 42 }),
      xAxis: Object.assign({ type: 'category', data: result.times, axisLabel: { color: '#eaf6ff', fontSize: 10, interval: 7 } }, axisLineStyle()),
      // scale: true 让 Y 轴不从 0 开始（水位本来就只在很小的区间里变化）
      yAxis: Object.assign({ type: 'value', name: 'Z(m)', scale: true, nameTextStyle: { color: '#eaf6ff' } }, axisLineStyle()),
      series: [{
        type: 'line', data: result.levels, smooth: true, symbol: 'none',
        lineStyle: { color: '#4fd7e6', width: 1.8 }, areaStyle: { color: 'rgba(79,215,230,0.10)' }
      }]
    });
  }, [result]);

  // ?auto=1 且还没有方案时，进页面 400ms 后自动算一次
  useEffect(() => {
    if (!auto || result) return;
    const t = setTimeout(run, 400);
    return () => clearTimeout(t);
  }, [auto]);

  const s = result ? result.summary : null;

  return (
    <div className="stack" style={{ gap: 8 }}>
      {/* ---------------- 顶部：参数 + 指标卡 ---------------- */}
      <div className="panel" style={{ flex: '0 0 auto' }}>
        <div className="panel-head">智能联合调度</div>
        <div className="panel-body" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="row">
            <span>电站</span>
            <select className="select" style={{ width: 120, height: 26 }} value={stationId} onChange={(e) => setStationId(Number(e.target.value))}>
              {stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="row"><span>日均入库径流</span><input className="input" style={{ width: 84, height: 26 }} value={params.dailyInflow} onChange={(e) => setParams(Object.assign({}, params, { dailyInflow: Number(e.target.value) }))} /><span className="muted">m³/s</span></div>
          <div className="row"><span>起调水位</span><input className="input" style={{ width: 84, height: 26 }} value={params.startLevel} onChange={(e) => setParams(Object.assign({}, params, { startLevel: Number(e.target.value) }))} /><span className="muted">m</span></div>
          <div className="row"><span>生态流量</span><input className="input" style={{ width: 74, height: 26 }} value={params.ecoFlow} onChange={(e) => setParams(Object.assign({}, params, { ecoFlow: Number(e.target.value) }))} /><span className="muted">m³/s</span></div>
          <div className="row"><span>粒子数</span><input className="input" style={{ width: 62, height: 26 }} value={params.particles} onChange={(e) => setParams(Object.assign({}, params, { particles: Number(e.target.value) }))} /></div>
          <div className="row"><span>迭代次数</span><input className="input" style={{ width: 62, height: 26 }} value={params.iterations} onChange={(e) => setParams(Object.assign({}, params, { iterations: Number(e.target.value) }))} /></div>
          <button className="btn" onClick={run} disabled={busy}>{busy ? '优化计算中...' : '开始调度计算'}</button>
          {msg && <span className="tiny" style={{ color: '#ffe08a' }}>{msg}</span>}
        </div>

        {/* 指标卡：方案算完后才有内容 */}
        {s && (
          <div className="panel-body" style={{ paddingTop: 0 }}>
            <div className="kpis">
              <div className="kpi"><div className="label">总发电量</div><div className="value">{s.totalEnergy.toFixed(1)}<span className="unit">MW·h</span></div></div>
              <div className="kpi"><div className="label">最大出力</div><div className="value">{s.maxPower.toFixed(2)}<span className="unit">MW</span></div></div>
              <div className="kpi"><div className="label">平均出力</div><div className="value">{s.avgPower.toFixed(2)}<span className="unit">MW</span></div></div>
              <div className="kpi"><div className="label">末水位</div><div className="value">{s.endLevel.toFixed(2)}<span className="unit">m</span></div></div>
              <div className="kpi"><div className="label">水量平衡偏差</div><div className="value">{s.waterBalance.toFixed(2)}<span className="unit">%</span></div></div>
              <div className="kpi"><div className="label">弃水量</div><div className="value">{s.spillWan.toFixed(2)}<span className="unit">万m³</span></div></div>
              <div className="kpi"><div className="label">迭代 / 粒子</div><div className="value">{s.iterations}<span className="unit">/ {s.particles}</span></div></div>
            </div>
          </div>
        )}
      </div>

      {/* ---------------- 下部：曲线 + 日志 ---------------- */}
      <div className="layout-2" style={{ flex: 1, minHeight: 0, gridTemplateColumns: '1.15fr 1fr' }}>
        <div className="panel">
          <div className="panel-head">
            <button className={'btn small ' + (tab === 'plan' ? '' : 'ghost')} onClick={() => setTab('plan')}>出力方案</button>
            <button className={'btn small ' + (tab === 'level' ? '' : 'ghost')} onClick={() => setTab('level')}>水位过程</button>
            <div className="spacer" />
            <span className="tiny muted">决策维度 24 整点 → 96 点（15min）</span>
          </div>
          <div className="panel-body" style={{ padding: 4, display: 'flex', flexDirection: 'column' }}>
            <div className="grow" style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              {result
                ? <Chart option={tab === 'plan' ? planOption : levelOption} height="100%" />
                : <div className="center" style={{ height: '100%', color: '#b9d4e2' }}>尚未生成调度方案，点击“开始调度计算”</div>}
            </div>
          </div>
        </div>

        {/* 日志台：类名 lv-info / lv-debug / lv-ok / lv-error 决定颜色 */}
        <div className="panel">
          <div className="panel-head">调度方案代码调试<span className="spacer" /><span className="tiny muted">PSO 求解日志</span></div>
          <div className="panel-body" style={{ padding: 6 }}>
            <div className="console">
              {logs.map((l, i) => (
                <div key={i} className={'lv-' + l.level}>{(l.level || 'info').toUpperCase().padEnd(5, ' ')} {l.message}</div>
              ))}
              {!logs.length && <div className="lv-info">等待调度计算...</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
