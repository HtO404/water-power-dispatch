/**
 * ============================================================================
 * 文件：web/src/pages/HistoryPage.jsx
 * 作用：历史数据管理页，对应方案文档图 5-26。
 *
 * 页面是四象限布局：
 *   左上：选中日期的 96 点出力曲线（橙线）
 *   右上：近 7 天出力明细表（每天 96 列，可横向滚动）
 *   左下：电站日统计表（总发电量 / 机组电量 / 日均入流）
 *   右下：日统计柱状图（总发电量、用水量、耗水率，双 Y 轴）
 *
 * 联动关系：点右上表格任意一行 → 左上曲线换成那一天的。
 * 数据来源两个接口：
 *   /history/outputs  每天 96 个出力值
 *   /history/daily    每天一条汇总（入库、水位、出力、流量）
 * ============================================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import Chart, { darkBase, gridStyle, axisLineStyle } from '../components/Chart.jsx';
import { api } from '../api.js';

/**
 * 生成 96 个时间标签：00:00、00:15、00:30 ... 23:45。
 * 第 s 个点对应「s/4 小时后」，分钟部分是 (s%4)*15。
 * 这段在模块加载时就执行一次，之后所有渲染复用。
 */
const SLOT_LABELS = [];
for (let s = 0; s < 96; s++) {
  SLOT_LABELS.push(String(Math.floor(s / 4)).padStart(2, '0') + ':' + String((s % 4) * 15).padStart(2, '0'));
}

export default function HistoryPage() {
  const [stationId, setStationId] = useState(1);
  const [stations, setStations] = useState([]);
  const [outputs, setOutputs] = useState([]);      // [{ date, powers: [96] }]
  const [daily, setDaily] = useState([]);          // [{ date, inflow, level, output, flow }]
  const [selDate, setSelDate] = useState('');      // 当前选中的日期（联动左上曲线）
  const [selDaily, setSelDaily] = useState(0);     // 左下表格选中行号

  useEffect(() => {
    api.stations().then((r) => setStations(r.stations)).catch(() => {});
  }, []);

  useEffect(() => {
    api.historyOutputs(stationId, 7).then((r) => {
      setOutputs(r.days);
      if (r.days.length) setSelDate(r.days[0].date);
    }).catch(() => {});
    api.historyDaily(stationId, 7).then((r) => setDaily(r.days)).catch(() => {});
  }, [stationId]);

  // 找到当前选中的那一天（找不到就用第一天兜底）
  const selected = outputs.find((d) => d.date === selDate) || outputs[0];

  /** 左上：96 点出力折线 */
  const lineOption = useMemo(() => {
    if (!selected) return null;
    // 横轴用 1~96 的点序号，比用时间字符串更省空间
    const data = selected.powers.map((v, i) => [i + 1, Number(v.toFixed(2))]);
    return Object.assign({}, darkBase, {
      grid: gridStyle({ left: 46, right: 18, top: 34, bottom: 30 }),
      legend: { top: 2, textStyle: { color: '#eaf6ff' }, data: ['出力数据'], icon: 'rect', itemWidth: 22, itemHeight: 3 },
      xAxis: Object.assign({ type: 'value', min: 1, max: 96, interval: 5 }, axisLineStyle()),
      yAxis: Object.assign({ type: 'value', name: 'MW', nameTextStyle: { color: '#eaf6ff' } }, axisLineStyle()),
      series: [{
        name: '出力数据', type: 'line', data, smooth: false, symbol: 'none',
        lineStyle: { color: '#e07b39', width: 1.4 }
      }]
    });
  }, [selected]);

  /**
   * 把 daily 数组转成 { 日期: 那一行 } 的字典，
   * 这样表格里查"这天的入库径流"不用每次 find 一遍（O(1) vs O(n)）。
   */
  const dailyMap = useMemo(() => {
    const m = {};
    for (const d of daily) m[d.date] = d;
    return m;
  }, [daily]);

  /** 右下：日统计柱状图（三个系列，两个 Y 轴）*/
  const barOption = useMemo(() => {
    if (!outputs.length) return null;
    // reverse() 让日期从左到右是"旧→新"
    const rows = outputs.slice().reverse();
    const dates = rows.map((d) => d.date);
    // 每天 96 个 15 分钟出力求和再 ÷4 = 当天发电量（MW·h）
    const energy = rows.map((d) => Number(((d.powers || []).reduce((s, v) => s + v, 0) / 4).toFixed(1)));
    const water = rows.map((d) => Number(((dailyMap[d.date] && dailyMap[d.date].flow) || 0).toFixed(2)));
    // 耗水率 = 用水量 / 平均出力，单位换成"每 MW 用多少水"，×10 只是为了数值好看
    const rate = rows.map((d, i) => Number((water[i] / Math.max(energy[i] / 24, 1) * 10).toFixed(2)));

    return Object.assign({}, darkBase, {
      grid: gridStyle({ left: 58, right: 56, top: 34, bottom: 34 }),
      legend: { top: 2, textStyle: { color: '#eaf6ff' }, itemWidth: 12, itemHeight: 12, data: ['总发电量', '用水量', '耗水率'] },
      xAxis: Object.assign({ type: 'category', data: dates, axisLabel: { color: '#eaf6ff', fontSize: 10, interval: 0 } }, axisLineStyle()),
      // 两个 Y 轴：左轴给发电量（数字大），右轴给用水量和耗水率（数字小）
      yAxis: [
        Object.assign({ type: 'value', name: 'MW·h / 万m³', nameTextStyle: { color: '#eaf6ff', fontSize: 10 }, nameGap: 16 }, axisLineStyle()),
        Object.assign({ type: 'value', name: '万m³ / 耗水率', nameTextStyle: { color: '#eaf6ff', fontSize: 10 }, nameGap: 16, splitLine: { show: false } }, axisLineStyle())
      ],
      series: [
        { name: '总发电量', type: 'bar', barWidth: 10, itemStyle: { color: '#4a86c8' }, data: energy },
        { name: '用水量', type: 'bar', barWidth: 10, yAxisIndex: 1, itemStyle: { color: '#d4691e' }, data: water },
        { name: '耗水率', type: 'bar', barWidth: 10, yAxisIndex: 1, itemStyle: { color: '#c9c94a' }, data: rate }
      ]
    });
  }, [outputs, dailyMap]);

  /** 单个日期 96 点的合计电量：求和 ÷ 4（因为每点是 15 分钟 = 0.25 小时）*/
  const totalOf = (d) => (d.powers || []).reduce((s, v) => s + v, 0) / 4;

  return (
    <div className="stack">
      <div className="row" style={{ flex: '0 0 auto' }}>
        <span className="tiny muted">当前电站：</span>
        <select className="select" style={{ width: 140, height: 24 }} value={stationId} onChange={(e) => setStationId(Number(e.target.value))}>
          {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <span className="tiny muted">近 7 天出力与电站历史数据</span>
      </div>

      {/* 四象限：minmax(0,1fr) 是为了防止表格把格子撑宽（踩过的坑）*/}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gridTemplateRows: 'minmax(0,1fr) minmax(0,1fr)', gap: 8, flex: 1, minHeight: 0 }}>
        {/* 左上：出力曲线 */}
        <div className="panel">
          <div className="panel-head">出力数据<span className="spacer" /><span className="tiny muted">{selDate} · 96 点</span></div>
          <div className="panel-body" style={{ padding: 4 }}>
            {lineOption ? <Chart option={lineOption} height="100%" /> : <div className="center" style={{ height: '100%' }}>加载中...</div>}
          </div>
        </div>

        {/* 右上：96 点明细表（列很多，横向滚动）*/}
        <div className="panel">
          <div className="panel-head"><div className="spacer" /><span style={{ fontSize: 19 }}>历史出力数据</span><div className="spacer" /></div>
          <div className="panel-body" style={{ padding: 0 }}>
            <div className="table-scroll" style={{ height: '100%' }}>
              <table className="grid-table" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th style={{ width: 96 }}>日期</th>
                    {SLOT_LABELS.map((l) => <th key={l}>{l}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {outputs.map((d) => (
                    <tr key={d.date} className={d.date === selDate ? 'selected' : ''} onClick={() => setSelDate(d.date)}>
                      <td style={{ whiteSpace: 'nowrap' }}>{d.date}</td>
                      {d.powers.map((v, i) => <td key={i} style={{ fontSize: 11 }}>{Number(v).toFixed(3)}</td>)}
                    </tr>
                  ))}
                  {!outputs.length && <tr><td colSpan={97} style={{ padding: 20 }}>暂无历史出力数据</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* 左下：日统计表 */}
        <div className="panel">
          <div className="panel-head"><div className="spacer" /><span style={{ fontSize: 19 }}>电站历史数据</span><div className="spacer" /></div>
          <div className="panel-body" style={{ padding: 0 }}>
            <div className="table-scroll" style={{ height: '100%' }}>
              <table className="grid-table">
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>日期</th>
                    <th>总发电量（MW·h）</th>
                    <th>1号机组发电量（MW·h）</th>
                    <th>2号机组发电量（MW·h）</th>
                    <th>日均入库径流（m³/s）</th>
                  </tr>
                </thead>
                <tbody>
                  {outputs.map((d, i) => {
                    const t = totalOf(d);
                    return (
                      <tr key={d.date} className={i === selDaily ? 'selected' : ''} onClick={() => setSelDaily(i)}>
                        <td style={{ whiteSpace: 'nowrap' }}>{d.date}</td>
                        <td>{t.toFixed(2)}</td>
                        <td>{(t / 2).toFixed(2)}</td>
                        <td>{(t / 2).toFixed(2)}</td>
                        <td>{((dailyMap[d.date] && dailyMap[d.date].inflow) || 0).toFixed(1)}</td>
                      </tr>
                    );
                  })}
                  {!outputs.length && <tr><td colSpan={5} style={{ padding: 20 }}>暂无数据</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* 右下：日统计柱状图 */}
        <div className="panel">
          <div className="panel-head">电站日统计</div>
          <div className="panel-body" style={{ padding: 4, display: 'flex', minHeight: 0 }}>
            {barOption ? <Chart option={barOption} height="100%" /> : <div className="center" style={{ height: '100%', width: '100%' }}>加载中...</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
