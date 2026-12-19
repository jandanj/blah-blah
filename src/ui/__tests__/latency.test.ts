import { describe, expect, it } from 'vitest';
import {
  formatLatencyBadgeRange,
  formatLatencyBadgeValue,
  formatLatencyEstimate,
  formatLatencyRange,
  latencyTier,
} from '../latency';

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

describe('latencyTier', () => {
  it('按需求 §4.1 的阈值分档', () => {
    expect(latencyTier(40).label).toBe('顺畅');
    expect(latencyTier(41).label).toBe('可用');
    expect(latencyTier(70).label).toBe('可用');
    expect(latencyTier(71).label).toBe('明显双声');
    expect(latencyTier(110).label).toBe('明显双声');
    expect(latencyTier(111).label).toBe('严重延迟');
    expect(latencyTier(200).label).toBe('严重延迟');
    expect(latencyTier(201).label).toBe('不建议外放');
  });

  it('边界档位带稳定的 key，便于着色', () => {
    expect(latencyTier(58).key).toBe('b');
    expect(latencyTier(96).key).toBe('c');
    expect(latencyTier(250).key).toBe('e');
  });

  it('无数据时回退到「未开始」', () => {
    expect(latencyTier(null)).toEqual({ key: 'idle', label: '未开始' });
    expect(latencyTier(Number.NaN).key).toBe('idle');
  });
});

describe('徽标文案', () => {
  it('有数据时显示约数与分档词', () => {
    expect(formatLatencyBadgeValue(72.4)).toBe('约 72 ms');
    expect(formatLatencyEstimate(72.4)).toBe('约 72 ms · 明显双声');
  });

  it('无数据时显示占位', () => {
    expect(formatLatencyBadgeValue(null)).toBe('— ms');
    expect(formatLatencyEstimate(null)).toBe('—');
  });

  it('outputLatency 缺失时徽标降级为区间', () => {
    expect(formatLatencyBadgeRange(40, 55)).toBe('约 40–55 ms');
    expect(formatLatencyBadgeRange(40.4, 55.4)).toBe('约 40–55 ms');
    expect(formatLatencyBadgeRange(50, 50)).toBe('约 50 ms');
    expect(formatLatencyBadgeRange(null, 55)).toBe('— ms');
  });
});
