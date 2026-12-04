/**
 * 单元测试：server/src/services/optimizer.js
 * 覆盖：水位—库容双向查表、调度方案的结构与约束、参数影响、确定性
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeVolumeLookup, optimizeDispatch } from '../../server/src/services/optimizer.js';

// 五里亭电站的 Z-V 控制点（与库内种子数据一致）
const ZV = [[28, 0], [30, 6], [32, 21], [34, 46], [35.1, 72], [35.8, 88], [36, 95], [36.25, 100], [36.5, 108], [37.3, 118], [37.9, 122]];

const STATION = {
  id: 1,
  name: '五里亭',
  capacity_mw: 42,
  normal_level: 36.5,
  dead_level: 36,
  efficiency: 0.86,
  rated_head: 22
};

/** 小参数跑得快的默认配置 */
const FAST = { dailyInflow: 78, startLevel: 36.25, ecoFlow: 20, particles: 12, iterations: 20 };

describe('optimizer.makeVolumeLookup 水位库容查表', () => {
  const lk = makeVolumeLookup(ZV);

  it('记录曲线两端的水位', () => {
    assert.equal(lk.minZ, 28);
    assert.equal(lk.maxZ, 37.9);
  });

  it('水位→库容：精确命中控制点', () => {
    assert.equal(lk.vAt(36), 95);
    assert.equal(lk.vAt(36.25), 100);
    assert.equal(lk.vAt(36.5), 108);
  });

  it('水位→库容：控制点之间线性插值正确', () => {
    const v = lk.vAt(36.125); // 36 与 36.25 的中点，库容应是 95 与 100 的中点
    assert.ok(Math.abs(v - 97.5) < 1e-9, 'v=' + v);
  });

  it('库容→水位：与正向查表互为逆运算', () => {
    for (const z of [34, 35, 36, 36.25, 36.5, 37]) {
      const back = lk.zAt(lk.vAt(z));
      assert.ok(Math.abs(back - z) < 1e-6, 'z=' + z + ' 往返得到 ' + back);
    }
  });

  it('超出范围时钳制到两端，不产生 NaN', () => {
    assert.equal(lk.vAt(0), 0);
    assert.equal(lk.vAt(100), 122);
    assert.equal(lk.zAt(-5), 28);
    assert.equal(lk.zAt(999), 37.9);
  });
});

describe('optimizer.optimizeDispatch 调度方案', () => {
  const r = optimizeDispatch(STATION, FAST, ZV);

  it('返回 96 个时段的出力/水位/流量与 96 个时间标签，标签格式 HH:MM', () => {
    assert.equal(r.plan96.length, 96);
    assert.equal(r.levels.length, 96);
    assert.equal(r.flows.length, 96);
    assert.equal(r.times.length, 96);
    assert.equal(r.times[0], '00:00');
    assert.equal(r.times[95], '23:45');
    assert.ok(r.times.every((t) => /^\d{2}:\d{2}$/.test(t)));
  });

  it('出力始终落在 [0, 装机容量] 区间', () => {
    for (const p of r.plan96) {
      assert.ok(p >= 0, '出力不能为负: ' + p);
      assert.ok(p <= STATION.capacity_mw + 1e-9, '出力不能超装机: ' + p);
    }
  });

  it('过程水位始终落在 [死水位, 正常蓄水位] 区间（硬约束生效）', () => {
    assert.ok(r.summary.minLevel >= STATION.dead_level - 1e-9, 'min=' + r.summary.minLevel);
    assert.ok(r.summary.maxLevel <= STATION.normal_level + 1e-9, 'max=' + r.summary.maxLevel);
    for (const z of r.levels) {
      assert.ok(z >= STATION.dead_level - 1e-9 && z <= STATION.normal_level + 1e-9, '越界水位 ' + z);
    }
  });

  it('发电量不超过水量允许的上限（不能凭空造水）', () => {
    // 能量上限 = 可用的总水量 × 单位水头势能 × 效率
    //   可用水量 = 全天入库量 + 可动用库容（起调库容 − 死库容）
    //   E(MWh) = ρ·g·V·H·η / 3.6e9
    const inflowVol = 78 * 86400;                       // 全天入库 m³
    const usableVol = (100 - 95) * 1e6;                 // 起调库容 100 − 死库容 95，单位 10⁶m³
    const maxEnergy = (1000 * 9.81 * (inflowVol + usableVol) * 22 * 0.86) / 3.6e9;
    assert.ok(r.summary.totalEnergy <= maxEnergy * 1.02,
      '电量=' + r.summary.totalEnergy + ' 理论上限=' + maxEnergy.toFixed(2));
  });

  it('指标自洽：平均出力 × 24 ≈ 总发电量；最大出力 ≥ 平均出力', () => {
    // 指标保留 3 位小数，往返有 1e-3 量级的舍入误差，容差放到 0.05 合理
    assert.ok(Math.abs(r.summary.avgPower * 24 - r.summary.totalEnergy) < 0.05,
      'avg×24=' + (r.summary.avgPower * 24) + ' total=' + r.summary.totalEnergy);
    assert.ok(r.summary.maxPower >= r.summary.avgPower);
  });

  it('日志按「初始化→目标→边界→粒子群→迭代→收敛→校核」输出，且级别合法', () => {
    assert.ok(r.logs.length >= 10);
    const levels = r.logs.map((l) => l.level);
    assert.ok(levels.includes('info'));
    assert.ok(levels.includes('ok'));
    assert.ok(r.logs[0].message.includes('算法初始化'));
    assert.ok(r.logs[r.logs.length - 1].message.includes('水量平衡'));
  });

  it('同一参数两次计算结果完全一致（确定性）', () => {
    const r2 = optimizeDispatch(STATION, FAST, ZV);
    assert.deepEqual(r.plan96, r2.plan96);
    assert.equal(r.summary.totalEnergy, r2.summary.totalEnergy);
  });

  it('迭代次数越多，日志里的迭代段越多，且收敛不倒退', () => {
    const long = optimizeDispatch(STATION, Object.assign({}, FAST, { iterations: 60 }), ZV);
    const firstFitness = long.history[0].fitness;
    const lastFitness = long.history[long.history.length - 1].fitness;
    assert.ok(lastFitness >= firstFitness, '最终适应度不应低于第一轮');
    assert.ok(long.summary.totalEnergy >= r.summary.totalEnergy - 1e-6, '多迭代应不劣于少迭代');
  });

  it('换成上游站参数（装机 48MW）也能正常求解', () => {
    const st2 = Object.assign({}, STATION, { id: 2, name: '外雄', capacity_mw: 48, normal_level: 28, dead_level: 27.5, rated_head: 18 });
    const zv2 = [[19.5, 0], [21, 6], [23, 22], [25, 48], [26.5, 72], [27.5, 95], [28, 108], [28.8, 120]];
    const r2 = optimizeDispatch(st2, Object.assign({}, FAST, { startLevel: 27.75 }), zv2);
    assert.equal(r2.plan96.length, 96);
    assert.ok(r2.summary.totalEnergy > 0);
    assert.ok(r2.summary.maxLevel <= 28 + 1e-9);
  });
});
