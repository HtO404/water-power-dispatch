/**
 * ============================================================================
 * 文件：web/src/pages/UploadPage.jsx
 * 作用：数据上传页，对应方案文档图 5-13 / 5-14 / 5-15 / 5-16。
 *
 * 三块内容：
 *   1. 左侧竖排导航（水务水情预测 / 厂内负荷分配 / 数据上传）—— 复刻图 5-13 的观感
 *   2. 主表单：日期、日均入库径流、水位、实际出力、实际发电流量
 *      + 「选择文件/日均」「选择文件/96」两个导入入口
 *   3. 预测模型区：下拉选模型 + 「选择模型文件」对话框 + 「加载模型」
 *
 * 最关键的是**上传前的两步校验**（图 5-15 那个弹窗就是它产生的）：
 *   第一步 precheck()：先调 /inflow/validate，不通过就直接弹出重复日期，不再往后走
 *   第二步 save()：校验通过才真正调 /inflow/save 入库
 *   两步都要处理"同一批里重复"和"库里已有"两种情况
 * ============================================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import Modal from '../components/Modal.jsx';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';

/** 取今天的日期字符串 YYYY-MM-DD，用来给日期输入框设默认值 */
function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/**
 * 解析 Excel/CSV：第一行是表头，第二行起 —— 第 1 列日期，第 2 列数值。
 * Excel 里的日期有两种形态：
 *   - 被解析成 Date 对象 → 自己拼成 YYYY-MM-DD
 *   - 被解析成字符串（如 2026/12/1）→ 统一成 2026-12-01
 * @returns {Promise<Array<{date:string, inflow:number}>>}
 */
function parseSheet(file) {
  return file.arrayBuffer().then((buf) => {
    const wb = XLSX.read(buf, { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });

    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r[0] === undefined || r[0] === null || r[0] === '') continue;

      let d = r[0];
      if (d instanceof Date) {
        d = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      } else {
        const s = String(d).trim().replace(/\//g, '-');
        const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        d = m ? m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0') : s;
      }
      out.push({ date: d, inflow: Number(r[1]) });
    }
    return out;
  });
}

// 左侧竖排导航（纯装饰，复刻图 5-13 的版式）
const NAV = [
  { key: 'hydro', label: '水务水情预测' },
  { key: 'load', label: '厂内负荷分配' },
  { key: 'upload', label: '数据上传' }
];

export default function UploadPage() {
  const [sp] = useSearchParams();
  const [nav, setNav] = useState('upload');

  const [stations, setStations] = useState([]);
  const [stationId, setStationId] = useState(1);

  // 表单字段
  const [date, setDate] = useState(today());
  const [level, setLevel] = useState('36.20');
  const [output, setOutput] = useState('28.00');
  const [flow, setFlow] = useState('70.0');

  // 从文件解析出来的待入库数据
  const [records, setRecords] = useState([]);
  const [fileLabel, setFileLabel] = useState('');

  // 校验结果
  const [dupDates, setDupDates] = useState([]);   // 重复日期 → 弹窗
  const [invalid, setInvalid] = useState([]);     // 非法记录
  const [msg, setMsg] = useState('');
  const [lastSaved, setLastSaved] = useState(0);

  // 模型：picked 是用户在磁盘上选中的文件（还没发给后端），models 是后端已登记的
  const [models, setModels] = useState([]);
  const [modelId, setModelId] = useState('');
  const [picked, setPicked] = useState(null);
  const [loadingModel, setLoadingModel] = useState(false);

  // 隐藏的文件输入框：点击按钮才会被触发
  const dailyRef = useRef(null);
  const slotRef = useRef(null);
  const modelFileRef = useRef(null);

  useEffect(() => {
    api.stations().then((r) => setStations(r.stations)).catch(() => {});
    api.models().then((r) => setModels(r.models)).catch(() => {});
  }, []);

  /**
   * 演示 / 验收模式：网址加 ?demo=dup 时，
   * 自动填一批含重复日期的数据并触发校验，方便直接看到图 5-15 的弹窗。
   * 只在自动化截图和给老师演示时用，正常操作不会走到这里。
   */
  useEffect(() => {
    if (sp.get('demo') !== 'dup') return;
    const demo = [
      { date: '2026-02-08', inflow: 78.5 }, { date: '2026-02-06', inflow: 81.2 },
      { date: '2026-01-21', inflow: 74.6 }, { date: '2026-01-26', inflow: 70.3 },
      { date: '2016-01-28', inflow: 66.4 }, { date: '2016-01-23', inflow: 69.1 },
      { date: '2016-02-04', inflow: 72.5 }, { date: '2016-01-12', inflow: 80.0 },
      { date: '2016-02-07', inflow: 77.7 }, { date: '2016-01-28', inflow: 75.4 },
      { date: '2016-01-16', inflow: 73.2 }, { date: '2016-01-31', inflow: 71.8 },
      { date: '2016-01-17', inflow: 68.9 }, { date: '2016-01-27', inflow: 76.1 },
      { date: '2016-01-30', inflow: 79.4 }, { date: '2016-01-16', inflow: 73.2 },
      { date: '2016-01-11', inflow: 82.6 }, { date: '2016-01-19', inflow: 70.8 }
    ];
    setRecords(demo);
    setFileLabel('示例_日均入库径流.xlsx（演示：含重复日期）');

    const t = setTimeout(async () => {
      try {
        const r = await api.validateInflow(demo, 1);
        setDupDates([].concat(r.validation.dbDuplicates || [], r.validation.duplicates || []));
        setInvalid(r.validation.invalid || []);
        setMsg('上传失败：数据存在问题');
      } catch (e) {
        setMsg(e.message);
      }
    }, 350);
    return () => clearTimeout(t);
  }, []);

  /** 选「日均」文件：解析后只回显，不立即入库 */
  async function onPickDaily(file) {
    if (!file) return;
    const recs = await parseSheet(file);
    setRecords(recs);
    setFileLabel(file.name + '（日均，共 ' + recs.length + ' 条）');
    setMsg('已解析文件：' + file.name + '，共 ' + recs.length + ' 条日数据，点击“上传保存”入库');
  }

  /** 选「96 点」文件：同样是先解析回显 */
  async function onPickSlot(file) {
    if (!file) return;
    const recs = await parseSheet(file);
    setRecords(recs);
    setFileLabel(file.name + '（96点/日均，共 ' + recs.length + ' 条）');
    setMsg('已解析文件：' + file.name + '，共 ' + recs.length + ' 条记录');
  }

  /** 真正入库。没有文件时就用手填的这一天一条 */
  async function save() {
    setMsg('');
    setDupDates([]);
    setInvalid([]);
    const payload = records.length ? records : [{ date, inflow: Number(flow) }];
    const extra = { level: Number(level), output: Number(output), flow: Number(flow) };

    try {
      const r = await api.saveInflow({ stationId, records: payload, extra });
      setLastSaved(r.saved || 0);
      setMsg('上传成功：入库 ' + r.saved + ' 条，已写入数据库');
    } catch (e) {
      // 409 时后端会把重复/非法明细放在 e.data.validation 里
      if (e.data && e.data.validation) {
        setDupDates([].concat(e.data.validation.dbDuplicates || [], e.data.validation.duplicates || []));
        setInvalid(e.data.validation.invalid || []);
        setMsg('上传失败：数据存在问题');
      } else {
        setMsg(e.message);
      }
    }
  }

  /** 上传前预检：把重复日期先拿到手，弹窗展示 */
  async function precheck() {
    const payload = records.length ? records : [{ date, inflow: Number(flow) }];
    const r = await api.validateInflow(payload, stationId);
    setDupDates([].concat(r.validation.dbDuplicates || [], r.validation.duplicates || []));
    setInvalid(r.validation.invalid || []);
    setMsg(r.validation.ok ? '校验通过，共 ' + r.validation.records.length + ' 条可入库' : '校验发现问题，详见弹窗');
    return r.validation;
  }

  /**
   * 把文件读成 base64（后端按 base64 还原成原始字节）。
   * 用 FileReader 而不是 Blob.arrayBuffer()：前者在所有浏览器和测试环境（jsdom）里都稳定可用。
   */
  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const comma = s.indexOf(',');
        resolve(comma >= 0 ? s.slice(comma + 1) : s);
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  /**
   * 选中磁盘上的模型文件（只读取，不登记）。
   * 支持一次选多个：.onnx + 配套的 .json 配置要一起选；老的单 .json 模型照旧。
   */
  async function onPickModel(fileOrList) {
    const files = Array.isArray(fileOrList) ? fileOrList : (fileOrList ? [fileOrList] : []);
    if (!files.length) return;
    const list = [];
    try {
      for (const file of files) {
        const isOnnx = /\.onnx$/i.test(file.name);
        const limit = isOnnx ? 64 * 1024 * 1024 : 32 * 1024 * 1024;
        if (file.size > limit) {
          setMsg((isOnnx ? 'ONNX 模型文件' : '这个文件') + '超过 ' + (limit / 1024 / 1024) + ' MB，请确认选对了');
          return;
        }
        const content = await readAsBase64(file);
        list.push({ name: file.name, content, size: file.size });
      }
      setPicked(list);
      if (list.length === 1) {
        setMsg('已选择模型文件：' + list[0].name + '，点「加载模型」解析并登记');
      } else {
        setMsg('已选择 ' + list.length + ' 个文件：' + list.map((f) => f.name).join('、') + '，点「加载模型」解析并登记');
      }
    } catch (e) {
      setMsg('读取文件失败：' + e.message);
    }
  }

  /**
   * 把选中的文件发给后端解析。
   * 成功 = 文件内容真的存进库了，预报页下拉框立刻能选到；
   * 失败 = 直接把后端给的原因显示出来（缺哪个字段、格式哪里不对）。
   */
  async function loadModel() {
    const pickedList = Array.isArray(picked) ? picked : (picked ? [picked] : []);
    if (!pickedList.length) {
      setMsg('请先点「选择模型文件」，从磁盘选一个 .json 模型文件，或把 .onnx 和配套的 .json 配置一起选中');
      return;
    }
    const hasOnnx = pickedList.some((f) => /\.onnx$/i.test(f.name));
    if (!hasOnnx && pickedList.length > 1) {
      setMsg('一次只能加载一个 .json 模型；如果是 ONNX 模型，请选中 .onnx 文件和它配套的 .json 配置');
      return;
    }
    const onnxPicked = pickedList.find((f) => /\.onnx$/i.test(f.name));
    if (onnxPicked && !pickedList.some((f) => /\.json$/i.test(f.name))) {
      setMsg('缺少模型配套配置：请把「' + onnxPicked.name + '」和它的配置 JSON（例如 ' + onnxPicked.name + '.json）一起选中再点「加载模型」');
      return;
    }
    setLoadingModel(true);
    setMsg('');
    try {
      // ONNX 走 files（.onnx + 配套配置一起）；其它 JSON 模型保持原来的单文件请求体
      const payload = hasOnnx
        ? { files: pickedList.map((f) => ({ filename: f.name, content: f.content, encoding: 'base64' })) }
        : { filename: pickedList[0].name, content: pickedList[0].content, encoding: 'base64' };
      const r = await api.addModel(payload);
      const list = await api.models();
      setModels(list.models);
      setModelId(String(r.model.id));
      setPicked(null);
      setMsg('模型已加载：' + r.model.filename + ' · ' + r.model.meta.label + '（已同步到「径流预报服务」）');
    } catch (e) {
      setMsg('加载失败：' + e.message);
    } finally {
      setLoadingModel(false);
    }
  }

  return (
    <div style={{ display: 'flex', gap: 8, height: '100%', minHeight: 0 }}>
      {/* 左侧竖排导航 */}
      <div className="panel" style={{ flex: '0 0 150px' }}>
        <div className="panel-body" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {NAV.map((n) => (
            <button key={n.key} className={'btn ' + (nav === n.key ? '' : 'ghost')} style={{ height: 92, fontSize: 15 }} onClick={() => setNav(n.key)}>
              {n.label}
            </button>
          ))}
        </div>
      </div>

      {/* 右侧主表单 */}
      <div className="panel" style={{ flex: 1, minWidth: 0 }}>
        <div className="panel-head">数据上传<span className="spacer" /><span className="tiny muted">{fileLabel || '支持 Excel(.xlsx/.xls) 与 CSV'}</span></div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="form-row" style={{ marginBottom: 2 }}>
            <label>日期：</label>
            <input className="input" style={{ width: 150 }} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <select className="select" style={{ width: 140 }} value={stationId} onChange={(e) => setStationId(Number(e.target.value))}>
              {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {/* 先 precheck，不通过就直接返回，不进 save */}
            <button className="btn" onClick={async () => { const v = await precheck(); if (v && !v.ok) return; await save(); }}>上传保存</button>
            <button className="btn ghost" onClick={() => { setRecords([]); setFileLabel(''); setMsg('已清空待上传数据'); }}>清空</button>
          </div>

          {/* 四个指标：两列排布，和方案文档图 5-13 一致 */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px', maxWidth: 1020 }}>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>日均入库径流（m³/s）：</label>
              <input className="input" value={flow} onChange={(e) => setFlow(e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>水位（m）：</label>
              <input className="input" value={level} onChange={(e) => setLevel(e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>实际出力（15/min）：</label>
              <input className="input" value={output} onChange={(e) => setOutput(e.target.value)} />
            </div>
            <div className="form-row" style={{ marginBottom: 0 }}>
              <label>实际发电流量（m³/s）：</label>
              <input className="input" value={flow} onChange={(e) => setFlow(e.target.value)} />
            </div>
          </div>

          {/* 两个文件导入入口（按钮只是触发器，真正干活的是隐藏的 input）*/}
          <div className="row" style={{ gap: 26, marginTop: 6 }}>
            <button className="btn ghost" style={{ padding: '4px 18px' }} onClick={() => dailyRef.current && dailyRef.current.click()}>选择文件/日均</button>
            <input ref={dailyRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={(e) => onPickDaily(e.target.files && e.target.files[0])} />
            <button className="btn ghost" style={{ padding: '4px 18px' }} onClick={() => slotRef.current && slotRef.current.click()}>选择文件/96</button>
            <input ref={slotRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={(e) => onPickSlot(e.target.files && e.target.files[0])} />
            <span className="tiny muted">文件格式：第一列日期，第二列数值（日均）或 96 点出力</span>
          </div>

          {!!records.length && (
            <div className="tiny muted">
              待入库 <b style={{ color: '#fff' }}>{records.length}</b> 条，范围 {records[0].date} ~ {records[records.length - 1].date}
            </div>
          )}
          {msg && <div className="tiny" style={{ color: '#ffe08a' }}>{msg}</div>}
          {lastSaved > 0 && <div className="tiny" style={{ color: '#7ee787' }}>最近一次上传已入库 {lastSaved} 条</div>}

          {/* 预测模型区（图 5-16）*/}
          <div style={{ borderTop: '1px solid rgba(210,232,242,0.25)', paddingTop: 10, marginTop: 4 }}>
            <div className="row" style={{ gap: 14 }}>
              <span style={{ fontSize: 14, fontWeight: 700 }}>预测模型</span>
              <span className="muted">入库径流</span>
              <select className="select" style={{ width: 260, height: 26 }} value={modelId} onChange={(e) => setModelId(e.target.value)}>
                <option value="">（尚未加载模型）</option>
                {models.map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.filename}{m.format === 'wpd-onnx-v1' ? '（ONNX）' : ''}{m.runnable ? '' : '（旧记录，没有文件内容）'}
                  </option>
                ))}
              </select>
              <button className="btn ghost small" onClick={() => modelFileRef.current && modelFileRef.current.click()}>选择模型文件</button>
              <input ref={modelFileRef} type="file" multiple accept=".json,application/json,.onnx,model/onnx" style={{ display: 'none' }} onChange={(e) => onPickModel(Array.from(e.target.files || []))} />
              <button className="btn small" onClick={loadModel} disabled={loadingModel}>{loadingModel ? '加载中...' : '加载模型'}</button>
              <span className="tiny muted">
                {Array.isArray(picked) && picked.length
                  ? '已选：' + picked.map((f) => f.name + '（' + (f.size / 1024).toFixed(1) + ' KB）').join('、')
                  : (picked ? '已选：' + picked.name : '支持 XGBoost/自有格式 .json；或 .onnx + 配套 .onnx.json（RNN/LSTM/GRU/Transformer）一起选中')}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 重复提醒弹窗（图 5-15）*/}
      {!!dupDates.length && (
        <Modal title="上传失败" width={560} onClose={() => setDupDates([])}
          footer={<button className="btn" onClick={() => setDupDates([])}>OK</button>}>
          <div style={{ marginBottom: 8 }}>⚠ 以下日期已存在数据库中：</div>
          <div className="dup-dates">{dupDates.join(', ')}</div>
          {!!invalid.length && (
            <div style={{ marginTop: 10 }}>
              <div className="muted">无效记录：</div>
              <div className="dup-dates">{invalid.map((v) => (v.date || '') + '（' + v.reason + '）').join('；')}</div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
