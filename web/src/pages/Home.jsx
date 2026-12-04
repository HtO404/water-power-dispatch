/**
 * ============================================================================
 * 文件：web/src/pages/Home.jsx
 * 作用：首页，对应方案文档图 5-21「电站基本信息模块」。
 *
 * 左半边是一张水库大坝剖面示意图（纯 SVG 手绘，不依赖图片文件），
 * 右半边是梯级电站的参数表（两列 = 上游站 / 下游站）。
 *
 * 为什么用 SVG 而不是截图：
 *   截图不能改，SVG 改一个坐标就能调位置；而且体积小、清晰度无限。
 *   画法就是"叠图层"：先画山体，再画水面，再画大坝，最后画各种水位线。
 * ============================================================================
 */
import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 水库剖面示意图。
 * viewBox 是画布的"逻辑坐标系"，里面的数字都是相对坐标，
 * 实际显示大小由外层容器决定，所以能自适应缩放。
 */
function ProfileSvg() {
  return (
    <svg viewBox="0 0 760 470" preserveAspectRatio="xMidYMid meet">
      <defs>
        {/* 水面渐变：上浅下深，看起来像水体 */}
        <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#8fd4f2" />
          <stop offset="100%" stopColor="#2f7fbf" />
        </linearGradient>
        {/* 山体渐变 */}
        <linearGradient id="hill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#9b8a76" />
          <stop offset="100%" stopColor="#6d5f4f" />
        </linearGradient>
        {/* 大坝渐变（右侧偏暗，体现厚度）*/}
        <linearGradient id="dam" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#b3a795" />
          <stop offset="55%" stopColor="#8d8170" />
          <stop offset="100%" stopColor="#6b6152" />
        </linearGradient>
      </defs>

      {/* 左岸山体轮廓：一条折线到底 */}
      <path d="M40,42 L128,92 L206,140 L268,196 L318,246 L352,300 L376,352 L392,400 L392,432 L40,432 Z" fill="url(#hill)" opacity="0.95" />
      <path d="M40,42 L128,92 L206,140 L268,196 L318,246 L352,300 L376,352 L392,400" fill="none" stroke="#3c332a" strokeWidth="3" />

      {/* 水体 */}
      <path d="M120,300 L300,300 L392,300 L392,432 L120,432 Z" fill="url(#water)" opacity="0.92" />

      {/* 河床底 */}
      <path d="M392,432 L392,300 L420,300 L420,432 Z" fill="#5a544a" opacity="0.5" />

      {/* 大坝（梯形） */}
      <path d="M392,432 L432,96 L468,96 L496,432 Z" fill="url(#dam)" stroke="#3c332a" strokeWidth="2" />
      <path d="M462,96 L468,96 L470,432 L462,432 Z" fill="#5d5546" opacity="0.55" />

      {/* 五条洪水相关水位线：数组里放 [名称, y 坐标, 线的起点 x] */}
      {[
        ['校核洪水位', 122, 40],
        ['设计洪水位', 158, 40],
        ['防洪高水位', 196, 40],
        ['正常蓄水位', 236, 40],
        ['防洪限制水位', 276, 40]
      ].map(([label, y, x]) => (
        <g key={label}>
          <line x1={x} y1={y} x2={452} y2={y} stroke="#f2f7fb" strokeWidth="1.6" />
          {/* 小三角标记（指示符）*/}
          <polygon points={(x + 40) + ',' + (y - 9) + ' ' + (x + 50) + ',' + (y - 1) + ' ' + (x + 30) + ',' + (y - 1)} fill="#22303a" />
          <text x={x} y={y - 14} fill="#14202a" fontSize="15" fontWeight="700">{label}</text>
        </g>
      ))}

      {/* 死水位：虚线，代表不能再往下放水的底线 */}
      <g>
        <line x1="120" y1="300" x2="452" y2="300" stroke="#f2f7fb" strokeWidth="1.6" strokeDasharray="6 4" />
        <polygon points="162,291 172,299 152,299" fill="#22303a" />
        <text x="96" y="286" fill="#14202a" fontSize="15" fontWeight="700">死水位</text>
      </g>

      {/* 坝顶高程 */}
      <g>
        <line x1="424" y1="80" x2="506" y2="80" stroke="#f2f7fb" strokeWidth="1.4" />
        <polygon points="458,72 468,80 448,80" fill="#22303a" />
        <text x="470" y="72" fill="#14202a" fontSize="14" fontWeight="700">坝顶高程</text>
      </g>

      {/* 三处竖向标注（rotate(-90) 把文字转 90 度）*/}
      <text x="300" y="292" fill="#14202a" fontSize="14" fontWeight="700" transform="rotate(-90 300 292)">消落深度</text>
      <text x="358" y="392" fill="#0d2634" fontSize="14" fontWeight="700" transform="rotate(-90 358 392)">兴利库容</text>
      <text x="524" y="392" fill="#f2f7fb" fontSize="14" fontWeight="700" transform="rotate(-90 524 392)">总库容</text>

      {/* 右侧库容分区标注 */}
      <line x1="576" y1="96" x2="576" y2="432" stroke="#cfe6f2" strokeWidth="1.2" />
      <text x="596" y="150" fill="#f2f7fb" fontSize="14">调洪库容</text>
      <text x="596" y="196" fill="#f2f7fb" fontSize="14">防洪库容</text>
      <text x="596" y="330" fill="#f2f7fb" fontSize="14">死库容</text>

      {/* 底部地平线 */}
      <line x1="80" y1="432" x2="620" y2="432" stroke="#cfe6f2" strokeWidth="1.5" />
    </svg>
  );
}

export default function Home() {
  const [stations, setStations] = useState([]);
  const [err, setErr] = useState('');

  // 进页面拉一次电站清单（这是最典型的"加载数据"写法）
  // alive 标志防止组件已卸载还 setState（React 会告警）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await api.stations();
        if (!alive) return;
        if (!r || !Array.isArray(r.stations)) {
          setErr('电站数据格式异常，请检查后端服务');
          return;
        }
        setStations(r.stations);
      } catch (e) {
        if (alive) setErr(e.message);
      }
    })();
    return () => { alive = false; };
  }, []);

  const a = stations[0] || {};
  const b = stations[1] || {};

  // 参数表的内容：每一行 = [字段名, 上游站的值, 下游站的值]
  const rows = [
    ['电站名称：', a.name, b.name || ''],
    ['装机容量：', a.capacityMw ? a.capacityMw + 'MW' : '-', b.capacityMw ? b.capacityMw + 'MW' : '-'],
    ['正常蓄水位：', a.normalLevel ? a.normalLevel + 'm' : '-', b.normalLevel ? b.normalLevel + 'm' : '-'],
    ['死水位：', a.deadLevel ? a.deadLevel + 'm' : '-', b.deadLevel ? b.deadLevel + 'm' : '-'],
    ['上级电站：', a.upStation || '-', b.upStation || '-'],
    ['下级电站：', a.downStation || '-', b.downStation || '-'],
    ['梯级流量传播时间：', a.travelTimeMin ? a.travelTimeMin + 'min' : '-', b.travelTimeMin ? b.travelTimeMin + 'min' : '-']
  ];

  return (
    <div className="home-wrap">
      <div className="panel">
        <div className="panel-body" style={{ padding: 6 }}>
          <div className="profile-box">
            <ProfileSvg />
          </div>
        </div>
      </div>
      <div className="panel">
        <div className="panel-body">
          {err && <div style={{ color: '#ffb4b4' }}>{err}</div>}
          <div className="param-head">梯级电站基本信息</div>
          <div className="param-list">
            {/* React 里列表要 key，用 Fragment 把三列包起来 */}
            {rows.map((r) => (
              <React.Fragment key={r[0]}>
                <span className="k">{r[0]}</span>
                <span className="v">{r[1] || '—'}</span>
                <span className="v2">{r[2] || '—'}</span>
              </React.Fragment>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
