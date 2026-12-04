/**
 * 前端测试的全局初始化
 * 1）加载 jest-dom 的断言扩展（toBeInTheDocument 等）
 * 2）注册 ResizeObserver（jsdom 没有，Chart 组件会用到）
 * 3）每个用例前清空 localStorage，避免用例互相污染
 */
import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = globalThis.ResizeObserver || ResizeObserverStub;

beforeEach(() => {
  localStorage.clear();
});
