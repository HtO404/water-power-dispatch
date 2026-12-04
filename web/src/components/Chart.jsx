/**
 * ============================================================================
 * 文件：web/src/components/Chart.jsx
 * 作用：ECharts 的通用封装。所有页面的图都用它，省得每个页面重复写
 *       "初始化 → 监听尺寸变化 → 销毁"这一套。
 *
 * 为什么要包两层 div（重点，踩过坑）：
 *   <div 外层 position:relative overflow:hidden>
 *     <div 内层 position:absolute inset:0 />   ← ECharts 挂这里
 *   </div>
 *   如果直接把 ECharts 挂在 100% 宽高的 div 上，在 Grid / flex 布局里会出问题：
 *   容器宽度在初始化那一刻可能是被内容撑大的宽度，ECharts 按那个宽度画布，
 *   结果就是画布超宽、柱状图只看得到一根。
 *   外层固定尺寸 + 内层绝对定位铺满，能保证 ECharts 量到的永远是真实尺寸。
 *
 * 另外所有图都关掉动画（animation: false）：
 *   一是截图/自动化测试不会截到"动画播到一半"，二是首屏更快。
 * ============================================================================
 */
import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';

export default function Chart({ option, height, style }) {
  const ref = useRef(null);
  const inst = useRef(null);

  // 组件挂载时初始化一次；卸载时销毁，避免内存泄漏
  useEffect(() => {
    if (!ref.current) return;
    inst.current = echarts.init(ref.current, null, { renderer: 'canvas' });

    // 窗口/父容器尺寸变了要让图表重新排版
    const ro = new ResizeObserver(() => {
      if (inst.current && ref.current && ref.current.clientWidth > 0) inst.current.resize();
    });
    ro.observe(ref.current);

    return () => {
      ro.disconnect();
      if (inst.current) {
        inst.current.dispose();
        inst.current = null;
      }
    };
  }, []);

  // option 变了就整体替换（第二个参数 true 表示不要和旧配置合并）
  useEffect(() => {
    if (inst.current && option) inst.current.setOption(option, true);
  }, [option]);

  return (
    <div style={Object.assign({ position: 'relative', width: '100%', height: height || '100%', minHeight: 0, overflow: 'hidden' }, style || {})}>
      <div ref={ref} style={{ position: 'absolute', inset: 0 }} />
    </div>
  );
}

/**
 * 深色主题通用配置。所有深色页面用 Object.assign({}, darkBase, {...}) 拼自己的配置。
 */
export const darkBase = {
  backgroundColor: 'transparent',
  animation: false,
  textStyle: { color: '#eaf6ff', fontFamily: 'Microsoft YaHei' },
  tooltip: {
    trigger: 'axis',
    backgroundColor: 'rgba(9,36,50,0.94)',
    borderColor: '#4fd7e6',
    textStyle: { color: '#eaf6ff', fontSize: 12 }
  }
};

/** 图表内边距（四周留白，不然坐标轴文字会被裁掉）*/
export function gridStyle(extra) {
  return Object.assign({ left: 54, right: 22, top: 34, bottom: 34, containLabel: false }, extra || {});
}

/** 深色背景下的坐标轴样式：浅色轴线 + 半透明网格 */
export function axisLineStyle() {
  return {
    axisLine: { lineStyle: { color: '#cfe6f2' } },
    axisTick: { lineStyle: { color: '#cfe6f2' } },
    axisLabel: { color: '#eaf6ff', fontSize: 11 },
    splitLine: { lineStyle: { color: 'rgba(207,230,242,0.22)' } }
  };
}
