/**
 * ============================================================================
 * 文件：server/src/services/onnx-runtime.js
 * 作用：加载 ONNX Runtime（onnxruntime-node）唯一入口。
 *
 * 为什么单独一个文件？
 *   - 开发时：node_modules 里按普通依赖解析。
 *   - 打包后：onnxruntime-node 带原生 .dll/.node，放在 resources/onnxruntime-node；
 *     由 electron/main.cjs 通过 WPD_ORT_DIR 告诉这里去哪找。
 *   esbuild 打包时把 onnxruntime-node 标成 external，不把二进制塞进 bundle。
 * ============================================================================
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let cached = null;

/** 当前模块所在的绝对路径（ESM 源码用 import.meta.url；打成 CJS bundle 后用 __filename） */
function hereFile() {
  if (typeof __filename === 'string' && __filename) return __filename;
  try {
    return fileURLToPath(import.meta.url);
  } catch (e) {
    return path.join(process.cwd(), 'index.js');
  }
}

/**
 * 取 ONNX Runtime 模块（带缓存）。找不到时给出可操作的中文原因。
 * 查找顺序：WPD_ORT_DIR → 打包资源目录 resources/onnxruntime-node → 普通依赖名。
 */
export function loadOnnxRuntime() {
  if (cached) return cached;
  const req = createRequire(hereFile());
  const candidates = [];
  if (process.env.WPD_ORT_DIR) candidates.push(path.resolve(process.env.WPD_ORT_DIR));
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'onnxruntime-node'));
  candidates.push('onnxruntime-node');
  let lastErr = null;
  for (const c of candidates) {
    try {
      const mod = req(c);
      if (mod && mod.InferenceSession && mod.Tensor) {
        cached = mod;
        return mod;
      }
      lastErr = new Error('模块 ' + c + ' 没有导出 InferenceSession/Tensor');
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error('ONNX 推理运行库未安装或无法加载（onnxruntime-node）：' + (lastErr && lastErr.message ? lastErr.message : '未知原因'));
}

/** 把 ORT 抛出的长英文错误翻成「一句中文结论 + 可操作提示 + 原文」 */
export function describeOrtError(e) {
  const raw = String((e && e.message) || e || '').trim();
  const lower = raw.toLowerCase();
  let hint = '';
  if (lower.includes('external data') || lower.includes('.data')) {
    hint = '模型使用了外部权重文件（.onnx.data），请导出为单文件 ONNX 再导入。';
  } else if (lower.includes('opset') || lower.includes('since version')) {
    hint = '模型的 opset 版本或算子本机 ONNX Runtime 1.31.1 不支持，请降低 opset（推荐 17）重新导出。';
  } else if (lower.includes('no op registered') || lower.includes('not implemented') || lower.includes('not_implemented')) {
    hint = '模型图里有本机 CPU 推理不支持的算子，请改用标准算子重新导出。';
  } else if (lower.includes('invalid') && lower.includes('protobuf')) {
    hint = '文件不是有效的 ONNX 模型（可能选错文件或下载不完整）。';
  } else if (lower.includes('data type') || lower.includes('type error') || lower.includes('unexpected tensor type')) {
    hint = '模型输入/输出数据类型不符合约定（只支持 float32）。';
  } else if (lower.includes('shape') || lower.includes('dimension')) {
    hint = '模型输入/输出形状与配置不一致。';
  }
  return (hint ? hint + ' ' : '') + (raw ? 'ONNX Runtime 原文：' + raw : '');
}

/** 创建一个 CPU 推理 session（传入模型字节或文件路径） */
export async function createOnnxSession(model) {
  const ort = loadOnnxRuntime();
  const options = {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    // 单线程：自动化验收要求同一输入结果可复现，几十 KB 的小模型单线程足够快
    intraOpNumThreads: 1,
    interOpNumThreads: 1
  };
  return ort.InferenceSession.create(model, options);
}
