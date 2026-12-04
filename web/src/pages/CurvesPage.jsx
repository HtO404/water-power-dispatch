/**
 * ============================================================================
 * 文件：web/src/pages/CurvesPage.jsx
 * 作用：电站参数曲线页，对应方案文档图 5-22 / 5-23 / 5-24。
 *
 * 三个页签共用同一份接口数据（一次请求拿全部三类曲线），
 * 切换页签只是换一种画法，不会再发请求。
 *
 * 三类曲线：
 *   zv  水位—库容：一条二维折线
 *   nhq 水头—流量—出力：三维曲面（需要 echarts-gl 扩展）
 *   zq  下游水位—下泄流量：一条二维折线
 *
 * 注意：这个页面的图板是白底的（和其他页的深色图表不同），
 * 因为方案文档里这三张图就是白底示意图，复刻时保持一致。
 * ============================================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import 'echarts-gl';                         // 注册 3D 图表类型（surface）
import Chart from '../components/Chart.jsx';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';

// 三个页签的配置，改这里就能加/减页签
const TABS = [
  { key: 'zv', label: '水位库容曲线' },
  { key: 'nhq', label: 'N-H-Q曲线' },
  { key: 'zq', label: '下游水位-下泄流量' }
];

export default function CurvesPage() {
  // 支持 ?tab=nhq 直接打开某个页签（自动化截图、分享链接用）
  const [sp] = useSearchParams();
  const initTab = sp.get('tab') || 'zv';
  const [tab, setTab] = useState(initTab);
  const [data, setData] = useState(null);      // 后端返回的 { station, curves }
  const [stationId, setStationId] = useState(1);
  const [stations, setStations] = useState([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.stations().then((r) => setStations(r.stations)).catch(() => {});
  }, []);

  // 换电站就重新拉曲线
  useEffect(() => {
    api.curves(stationId).then(setData).catch((e) => setErr(e.message));
  }, [stationId]);

  /**
   * 把后端数据翻译成 ECharts 配置。
   * useMemo 的意义：只有 data 或 tab 变了才重算，避免每次渲染都重建整个配置对象。
   */
  const option = useMemo(() => {
    if (!data) return null;
    const c = data.curves[tab];
    if (!c) return null;

    // ---------- N-H-Q：三维曲面 ----------
    if (tab === 'nhq') {
      // 先取出所有不同的水头值和流量值，用来定坐标轴范围
      const hs = Array.from(new Set(c.points.map((p) => p[0]))).sort((a, b) => a - b);
      const qs = Array.from(new Set(c.points.map((p) => p[1]))).sort((a, b) => a - b);
      // 每个点是 [水头, 流量, 出力]
      const pts = c.points.map((p) => [p[0], p[1], p[2]]);

      return {
        backgroundColor: '#ffffff',
        animation: false,
        title: { text: c.title, left: 'center', top: 6, textStyle: { color: '#222', fontSize: 15 } },
        tooltip: { formatter: (p) => 'h=' + p.value[0] + 'm<br/>Q=' + p.value[1] + 'm³/s<br/>P=' + Number(p.value[2]).toFixed(2) + 'MW' },
        // visualMap：按第 3 个维度（出力）上色，蓝→绿→黄→橙的色带
        visualMap: {
          show: false, dimension: 2, min: 0, max: 23,
          inRange: { color: ['#2b4fd8', '#2b9bd8', '#3fd0b0', '#c9e04a', '#f4c72a', '#e8651f'] }
        },
        xAxis3D: {
          type: 'value', name: 'h(m)', min: hs[0], max: hs[hs.length - 1],
          nameTextStyle: { color: '#333' }, axisLabel: { color: '#333' },
          axisLine: { lineStyle: { color: '#666' } }, splitLine: { lineStyle: { color: '#ededed' } }
        },
        yAxis3D: {
          type: 'value', name: 'Q(m3/s)', min: qs[0], max: qs[qs.length - 1],
          nameTextStyle: { color: '#333' }, axisLabel: { color: '#333' },
          axisLine: { lineStyle: { color: '#666' } }, splitLine: { lineStyle: { color: '#ededed' } }
        },
        zAxis3D: {
          type: 'value', name: 'P(MW)', min: 0, max: 25,
          nameTextStyle: { color: '#333' }, axisLabel: { color: '#333' },
          axisLine: { lineStyle: { color: '#666' } }, splitLine: { lineStyle: { color: '#ededed' } }
        },
        // 三维场景：box* 是三个方向的长宽高，viewControl 是视角
        grid3D: {
          boxWidth: 150, boxDepth: 120, boxHeight: 95,
          viewControl: { alpha: 18, beta: 32, distance: 240, autoRotate: false },
          light: { main: { intensity: 1.15, shadow: false }, ambient: { intensity: 0.55 } },
          axisPointer: { show: false }
        },
        series: [{
          type: 'surface',       // 曲面
          data: pts,
          shading: 'color',      // 按 visualMap 上色
          smooth: true,
          itemStyle: { opacity: 0.98 },
          wireframe: { show: false }
        }]
      };
    }

    // ---------- Z-V / Z-Q：普通二维折线 ----------
    const first = c.points.length ? c.points[0][0] : 0;
    return {
      backgroundColor: '#ffffff',
      title: { text: c.title, left: 'center', top: 6, textStyle: { color: '#222', fontSize: 15 } },
      tooltip: { trigger: 'axis' },
      grid: { left: 66, right: 26, top: 46, bottom: 46 },
      xAxis: {
        type: 'value', name: c.xName, nameLocation: 'middle', nameGap: 28,
        min: Math.floor(first), axisLabel: { color: '#222' }, nameTextStyle: { color: '#222' },
        axisLine: { lineStyle: { color: '#333' } }, splitLine: { lineStyle: { color: '#e2e2e2' } }
      },
      yAxis: {
        type: 'value', name: c.yName, nameLocation: 'middle', nameGap: 46,
        axisLabel: { color: '#222' }, nameTextStyle: { color: '#222' },
        axisLine: { lineStyle: { color: '#333' } }, splitLine: { lineStyle: { color: '#e8e8e8' } }
      },
      series: [{
        type: 'line',
        data: c.points,
        smooth: false,
        symbol: 'circle',        // 每个控制点画一个小圆
        symbolSize: 4,
        lineStyle: { color: '#1f3fd0', width: 1.6 },
        itemStyle: { color: '#d63b3b' },   // 红点，和方案文档的示意图一致
        areaStyle: tab === 'zv' ? { color: 'rgba(80,140,220,0.06)' } : undefined
      }]
    };
  }, [data, tab]);

  return (
    <div className="stack">
      {/* 三个页签 */}
      <div className="tab-strip">
        {TABS.map((t) => (
          <button key={t.key} className={'tab' + (tab === t.key ? ' active' : '')} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {/* 电站切换 */}
      <div className="row" style={{ padding: '0 40px' }}>
        <span className="tiny muted">当前电站：</span>
        <select className="select" style={{ width: 150, height: 24 }} value={stationId} onChange={(e) => setStationId(Number(e.target.value))}>
          {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {err && <span style={{ color: '#ffb4b4' }}>{err}</span>}
      </div>

      {/* 图表区：白底图板 */}
      <div className="panel" style={{ flex: 1, minHeight: 0 }}>
        <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div className="chart-frame" style={{ flex: 1, minHeight: 0, background: '#ffffff' }}>
            {option ? <Chart option={option} height="100%" /> : <span style={{ color: '#666' }}>曲线数据加载中...</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
