import { describe, expect, it } from 'vitest';
import { formatLatencyRange } from '../latency';

describe('formatLatencyRange', () => {
  it('没有渲染数据时显示占位', () => {
    expect(formatLatencyRange(null, 30, 45)).toBe('— ms');
  });

  it('渲染估算与采集区间相加后取整', () => {
    expect(formatLatencyRange(40, 30, 45)).toBe('70–85 ms');
    expect(formatLatencyRange(40.4, 30, 45)).toBe('70–85 ms');
  });

  it('区间上下限相同时只显示一个值', () => {
    expect(formatLatencyRange(40, 30, 30)).toBe('70 ms');
  });

  it('非有限数值按无数据处理', () => {
    expect(formatLatencyRange(Number.NaN, 30, 45)).toBe('— ms');
  });
});
