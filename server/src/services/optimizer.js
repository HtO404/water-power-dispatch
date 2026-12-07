/**
 * ============================================================================
 * 文件：server/src/services/optimizer.js
 * 作用：智能联合调度的核心算法。给定一座电站和一天的来水，算出 96 个时段
 *       （每 15 分钟一段）的机组出力方案，使发电量尽量大、同时水位不出界、
 *       水量保持平衡。
 *
 * 所在位置：后端 → 算法层。被 routes/dispatch.js 的 POST /api/dispatch/run 调用。
 *
 * 新人先看这 3 个概念：
 *   1）水电站发电三要素：流量 Q(m³/s)、水头 H(m)、效率 η。功率 P(MW) ≈ 9.81·Q·H·η / 1000
 *      反过来：想发 P 的电，需要放多少水？ Q = P·1000 / (9.81·η·H)。这是本文件的"耗水率"。
 *   2）水量平衡：放出去的水 + 存下来的水 = 流进来的水。
 *      ΔV = (入库流量 − 下泄流量) × 时段秒数。
 *   3）粒子群优化（PSO）：把"一天的 24 个整点出力"看成一个点，
 *      造一群随机点（粒子），让它们互相参考"历史最好"和"全群最好"不断移动，
 *      迭代若干轮后收敛到适应度最高的那个点。适合目标不能求导的场景。
 * ============================================================================
 */

/** 一天被切成多少个 15 分钟时段 */
export const SLOTS = 96;
/** 每个时段的秒数（15 分钟 = 900 秒） */
const SLOT_SECONDS = 900;

/**
 * 把 24 个"整点出力"线性插值成 96 个"15 分钟出力"。
 * 为什么要插值：决策变量取 24 维能让优化规模小 4 倍，但实际下发/画图要 96 点。
 *
 * @param {number[]} plan24 长度 24 的整点出力数组，单位 MW
 * @returns {number[]} 长度 96 的出力数组
 */
function interp24to96(plan24) {
  const out = new Array(SLOTS);
  for (let s = 0; s < SLOTS; s++) {
    const t = s / 4;                  // 第 s 个 15 分钟点对应的小数小时，例如 s=6 → 1.5 点
    const i0 = Math.floor(t) % 24;    // 左边整点
    const i1 = (i0 + 1) % 24;         // 右边整点（24 点回到 0 点）
    const frac = t - Math.floor(t);   // 落在两个整点之间的比例
    out[s] = plan24[i0] * (1 - frac) + plan24[i1] * frac;
  }
  return out;
}

/**
 * 确定性伪随机数（给定 i、j 永远返回同一个 0~1 的数）。
 * 为什么要自己写：Math.random() 每次运行结果都不同，会让同一份数据算出不同方案，
 * 既不好验收也没法给学生演示"为什么这次是这个结果"。
 */
function detRand(i, j) {
  const x = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * 用"水位—库容曲线"（Z-V 曲线）造一个双向查表器。
 * 曲线给的是若干离散点 [[水位, 库容], ...]，两两之间用直线近似：
 *   vAt(z) 给水位求库容；zAt(v) 给库容反查水位。
 *
 * @param {number[][]} points [[Z, V], ...] 按水位升序排列
 * @returns {{minZ:number,maxZ:number,vAt:(z:number)=>number,zAt:(v:number)=>number}}
 */
export function makeVolumeLookup(points) {
  const zs = [];
  const vs = [];
  for (const p of points) {
    zs.push(Number(p[0]));
    vs.push(Number(p[1]));
  }
  const n = zs.length;
  return {
    minZ: zs[0],
    maxZ: zs[n - 1],
    /** 水位 → 库容（线性插值） */
    vAt: (z) => {
      if (z <= zs[0]) return vs[0];
      if (z >= zs[n - 1]) return vs[n - 1];
      let i = 0;
      while (i < n - 2 && zs[i + 1] < z) i++;
      const f = (z - zs[i]) / (zs[i + 1] - zs[i] || 1);
      return vs[i] + (vs[i + 1] - vs[i]) * f;
    },
    /** 库容 → 水位（二分查找所在区间后线性插值） */
    zAt: (v) => {
      if (v <= vs[0]) return zs[0];
      if (v >= vs[n - 1]) return zs[n - 1];
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (vs[mid] < v) lo = mid;
        else hi = mid;
      }
      const f = (v - vs[lo]) / (vs[hi] - vs[lo] || 1);
      return zs[lo] + (zs[hi] - zs[lo]) * f;
    }
  };
}

/**
 * 适应度函数（评价一个方案好不好）。
 * PSO 只会"爬坡"，所以要把"多个目标 + 多条约束"折算成一个可比较的数：
 *
 *   适应度 = 发电量
 *          − 水位越界惩罚 × 8      （出界越多扣得越狠，等于硬约束）
 *          − 水量不平衡惩罚 × 25   （末库容和初库容差得越多扣得越多）
 *          − 缺水惩罚 × 2          （水不够还要硬发，记下来）
 *          − 出力波动惩罚 × 0.06   （相邻时段忽高忽低扣分，保证方案能真正执行）
 *
 * 这就是方案里写的"以发电量最大化与水量平衡为目标，以水位、库容限制为约束"。
 *
 * @param {number[]} plan24 24 维出力
 * @param {object} ctx 上下文：电站参数、查表器、96 点入库流量、起调水位、生态流量
 * @returns {object} 包含发电量、水位过程、罚项与最终适应度
 */
function evaluate(plan24, ctx) {
  const st = ctx.station;
  const lk = ctx.lookup;
  const p96 = interp24to96(plan24);

  const zCap = st.normal_level;   // 正常蓄水位（上限）
  const zDead = st.dead_level;    // 死水位（下限）
  const vCap = lk.vAt(zCap);
  const vDead = lk.vAt(zDead);
  const head = st.rated_head || 20;     // 额定水头
  const eta = st.efficiency || 0.85;    // 综合效率

  let v = lk.vAt(ctx.startLevel);       // 当前库容
  let energy = 0;                        // 累计发电量 MW·h
  let spill = 0;                         // 弃水量 m³
  let shortage = 0;                      // 缺水量（水不够发的部分）
  let violation = 0;                     // 水位越界量
  let minLevel = ctx.startLevel;
  let maxLevel = ctx.startLevel;
  const levels = new Array(SLOTS);
  const flows = new Array(SLOTS);

  for (let s = 0; s < SLOTS; s++) {
    // ① 计划出力先夹到 [0, 装机容量]
    let p = Math.max(0, Math.min(st.capacity_mw, p96[s]));

    // ② 发这么多电要放多少水（耗水率）
    const qNeed = (p * 1000) / (9.81 * eta * head);

    // ③ 下泄流量不能低于生态流量
    let qOut = Math.max(qNeed, ctx.ecoFlow);

    // ④ 但库里没水就不能硬放：可用水量 = 当前库容 − 死库容，再加本时段入库
    const qAvail = ((v - vDead) * 1e6) / SLOT_SECONDS + ctx.inflow96[s];
    if (qOut > qAvail) {
      const lost = qOut - qAvail;
      qOut = Math.max(0, qAvail);
      // 水不够 → 按实际能放的水反算出力（被迫少发）
      p = Math.min(p, Math.max(0, (qOut * 9.81 * eta * head) / 1000));
      shortage += lost * SLOT_SECONDS;
    }

    // ⑤ 超过发电需要的那部分水是弃水
    if (qOut > qNeed) spill += (qOut - qNeed) * SLOT_SECONDS;

    // ⑥ 水量平衡：这个时段结束时的库容
    let vNext = v + ((ctx.inflow96[s] * SLOT_SECONDS) - qOut * SLOT_SECONDS) / 1e6;

    // ⑦ 库容顶到上限就溢流（多余的水弃掉），落到底就停在死库容
    if (vNext > vCap) {
      spill += (vNext - vCap) * 1e6;
      vNext = vCap;
    }
    if (vNext < vDead) vNext = vDead;

    const zNext = lk.zAt(vNext);
    energy += p * 0.25;   // 出力(MW) × 0.25 小时 = MW·h
    levels[s] = zNext;
    flows[s] = qOut;
    if (zNext > zCap + 1e-9 || zNext < zDead - 1e-9) violation += Math.abs(zNext - Math.min(zCap, Math.max(zDead, zNext))) * 500;
    if (zNext < minLevel) minLevel = zNext;
    if (zNext > maxLevel) maxLevel = zNext;
    v = vNext;
  }

  // ⑧ 出力波动：相邻时段差的绝对值之和
  let ramp = 0;
  for (let s = 1; s < SLOTS; s++) ramp += Math.abs(p96[s] - p96[s - 1]);

  // ⑨ 水量平衡：末库容相对初库容的偏差比例
  const vStart = lk.vAt(ctx.startLevel);
  const balance = Math.abs(v - vStart) / Math.max(vStart, 1);

  const fitness = energy - violation * 8 - balance * 25 - shortage * 2 - ramp * 0.06;
  return {
    plan96: p96,
    levels,
    flows,
    energy,
    spill,
    shortage,
    violation,
    balance,
    minLevel,
    maxLevel,
    endLevel: levels[SLOTS - 1],
    fitness
  };
}

/**
 * 对外主函数：跑一次粒子群优化，返回完整的调度方案。
 *
 * @param {object} station 电站参数 { id, name, capacity_mw, normal_level, dead_level, efficiency, rated_head }
 * @param {object} params  可调参数 { dailyInflow, startLevel, ecoFlow, particles, iterations }
 * @param {number[][]} zvPoints Z-V 曲线控制点
 * @returns {object} { times, plan96, levels, flows, summary, history, logs }
 */
export function optimizeDispatch(station, params, zvPoints, inflow96Override) {
  // 参数默认值：前端没传就用这套
  const cfg = Object.assign({
    startLevel: station.normal_level - (station.normal_level - station.dead_level) * 0.5,
    dailyInflow: 78,
    particles: 30,
    iterations: 100,
    ecoFlow: 20
  }, params || {});

  const lookup = makeVolumeLookup(zvPoints);
  // 默认一天按日均入库处理；梯级联合调度时由上层传入"逐时段入库过程"
  // （上游下泄按传播时间平移后叠加到区间入流）
  const inflow96 = Array.isArray(inflow96Override) && inflow96Override.length === SLOTS
    ? inflow96Override.map(Number)
    : new Array(SLOTS).fill(cfg.dailyInflow);
  const ctx = { station, lookup, inflow96, startLevel: cfg.startLevel, ecoFlow: cfg.ecoFlow };
  const meanInflow = inflow96.reduce((s, v) => s + v, 0) / SLOTS;

  const dim = 24;              // 决策变量维度
  const NP = cfg.particles;    // 粒子个数
  const ITER = cfg.iterations; // 迭代次数
  const vmax = station.capacity_mw;

  // 只靠来水能发的功率上限，用来生成"像样"的初始粒子
  const pCap = Math.min(vmax, (meanInflow * 9.81 * (station.efficiency || 0.85) * (station.rated_head || 20)) / 1000);

  const pos = [];       // 粒子位置（方案）
  const vel = [];       // 粒子速度（每次移动多少）
  const pbest = [];     // 每个粒子历史最好位置
  const pbestVal = [];  // 每个粒子历史最好适应度

  // ---------- 初始化：撒一群"白天多、夜里少"的随机方案 ----------
  for (let i = 0; i < NP; i++) {
    const x = new Array(dim).fill(0).map((_, k) => {
      const wave = 0.55 + 0.45 * Math.pow(Math.sin(((k - 6) / 24) * Math.PI * 2), 2);
      return Math.min(vmax, pCap * wave * (0.72 + 0.5 * detRand(i, k)));
    });
    pos.push(x);
    vel.push(new Array(dim).fill(0).map((_, k) => (detRand(i + 7, k) - 0.5) * vmax * 0.15));
    const ev = evaluate(x, ctx);
    pbest.push(x.slice());
    pbestVal.push(ev.fitness);
  }

  let gbest = pbest[0].slice();       // 全群最优位置
  let gbestVal = pbestVal[0];
  let gbestEval = evaluate(gbest, ctx);
  const history = [];                  // 每轮最优适应度，给前端画收敛曲线/写日志

  // ---------- 迭代：按 PSO 速度公式更新位置 ----------
  for (let it = 0; it < ITER; it++) {
    for (let i = 0; i < NP; i++) {
      for (let k = 0; k < dim; k++) {
        const r1 = detRand(it * 131 + i, k);
        const r2 = detRand(it * 197 + i + 3, k + 11);
        // 速度 = 惯性 × 旧速度 + 个体认知 + 群体认知
        vel[i][k] = 0.72 * vel[i][k] + 1.6 * r1 * (pbest[i][k] - pos[i][k]) + 1.6 * r2 * (gbest[k] - pos[i][k]);
        const lim = vmax * 0.25;    // 限速，避免一步跳太远
        vel[i][k] = Math.max(-lim, Math.min(lim, vel[i][k]));
        // 位置更新后夹回 [0, 装机]
        pos[i][k] = Math.max(0, Math.min(vmax, pos[i][k] + vel[i][k]));
      }
      const ev = evaluate(pos[i], ctx);
      if (ev.fitness > pbestVal[i]) {
        pbestVal[i] = ev.fitness;
        pbest[i] = pos[i].slice();
        if (ev.fitness > gbestVal) {
          gbestVal = ev.fitness;
          gbest = pos[i].slice();
          gbestEval = ev;
        }
      }
    }
    history.push({
      iter: it + 1,
      fitness: Number(gbestVal.toFixed(6)),
      energy: Number(gbestEval.energy.toFixed(4)),
      maxPower: Number(Math.max.apply(null, gbest).toFixed(4))
    });
  }

  // ---------- 收尾：把最优方案再算一遍，生成给人看的日志 ----------
  const finalEval = evaluate(gbest, ctx);
  const maxP = Math.max.apply(null, finalEval.plan96);
  const logs = [];
  logs.push({ level: 'info', message: '[算法初始化] 电站=' + station.name + ' 装机=' + station.capacity_mw + 'MW 额定水头=' + (station.rated_head || 20) + 'm 决策维度=' + dim + '(整点出力) 插值至96点(15min)' });
  logs.push({ level: 'info', message: '[目标函数] max E=ΣP(t)·Δt ；约束 ' + station.dead_level + 'm≤Z(t)≤' + station.normal_level + 'm ；出库≥生态流量 ' + cfg.ecoFlow + ' m3/s' });
  logs.push({ level: 'info', message: '[边界条件] 逐时段入库均值=' + meanInflow.toFixed(2) + ' m3/s（' + (Array.isArray(inflow96Override) ? '梯级叠加后' : '按日均入库') + '），起调水位=' + cfg.startLevel.toFixed(2) + ' m ，径流可发功率上限≈' + pCap.toFixed(2) + ' MW' });
  logs.push({ level: 'info', message: '[粒子群] 种群=' + NP + ' 迭代=' + ITER + ' w=0.72 c1=1.6 c2=1.6' });
  const show = [0, 1, 2, 4, 9, 19, 39, ITER - 1].filter((v, i, a) => v < ITER && a.indexOf(v) === i);
  for (const idx of show) {
    const h = history[idx];
    logs.push({ level: 'debug', message: '[第' + h.iter + '次] 全局最优适应度 = ' + h.fitness + ' ，总发电量 = ' + h.energy + ' MW·h ，最大出力 = ' + h.maxPower + ' MW' });
  }
  logs.push({ level: 'ok', message: '[收敛] 出力方案生成完成：总发电量 ' + finalEval.energy.toFixed(2) + ' MW·h ，最大出力 ' + maxP.toFixed(2) + ' MW ，平均出力 ' + (finalEval.energy / 24).toFixed(2) + ' MW' });
  logs.push({ level: 'ok', message: '[水位约束] 过程水位 [' + finalEval.minLevel.toFixed(3) + ', ' + finalEval.maxLevel.toFixed(3) + '] m ，末水位 ' + finalEval.endLevel.toFixed(3) + ' m' });
  logs.push({ level: 'ok', message: '[水量平衡] 偏差 ' + (finalEval.balance * 100).toFixed(2) + '% ，弃水 ' + (finalEval.spill / 1e4).toFixed(3) + ' 万m3 ，缺水 ' + (finalEval.shortage / 1e4).toFixed(3) + ' 万m3' });

  // 生成 96 个时间标签：00:00, 00:15, ... 23:45
  const times = [];
  for (let s = 0; s < SLOTS; s++) {
    const hh = Math.floor(s / 4);
    const mm = (s % 4) * 15;
    times.push(String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'));
  }

  return {
    stationId: station.id,
    stationName: station.name,
    times,
    plan96: finalEval.plan96.map((v) => Number(v.toFixed(3))),
    levels: finalEval.levels.map((v) => Number(v.toFixed(3))),
    flows: finalEval.flows.map((v) => Number(v.toFixed(3))),
    params: cfg,
    summary: {
      totalEnergy: Number(finalEval.energy.toFixed(3)),
      avgPower: Number((finalEval.energy / 24).toFixed(3)),
      maxPower: Number(maxP.toFixed(3)),
      minLevel: Number(finalEval.minLevel.toFixed(3)),
      maxLevel: Number(finalEval.maxLevel.toFixed(3)),
      endLevel: Number(finalEval.endLevel.toFixed(3)),
      spillWan: Number((finalEval.spill / 1e4).toFixed(4)),
      shortageWan: Number((finalEval.shortage / 1e4).toFixed(4)),
      waterBalance: Number((finalEval.balance * 100).toFixed(3)),
      fitness: Number(finalEval.fitness.toFixed(4)),
      iterations: ITER,
      particles: NP,
      powerCap: Number(pCap.toFixed(3))
    },
    history,
    logs
  };
}
