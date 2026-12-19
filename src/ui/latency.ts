/**
 * 延迟徽标的展示规则：分档文案 + 估算值格式化。
 * 只做展示换算，不参与任何延迟计算，也不引入声学传播修正。
 */

export type LatencyTierKey = 'idle' | 'a' | 'b' | 'c' | 'd' | 'e';

export interface LatencyTier {
  key: LatencyTierKey;
  /** 徽标第二行的分档词，必须与需求 §4.1 一致 */
  label: string;
}

const TIERS: Array<LatencyTier & { max: number }> = [
  { key: 'a', label: '顺畅', max: 40 },
  { key: 'b', label: '可用', max: 70 },
  { key: 'c', label: '明显双声', max: 110 },
  { key: 'd', label: '严重延迟', max: 200 },
  { key: 'e', label: '不建议外放', max: Infinity },
];

const IDLE_TIER: LatencyTier = { key: 'idle', label: '未开始' };

/** 按端到端估算值取分档；没有数据时返回「未开始」 */
export function latencyTier(ms: number | null): LatencyTier {
  if (ms === null || !Number.isFinite(ms)) return IDLE_TIER;
  const matched = TIERS.find((tier) => ms <= tier.max) ?? TIERS[TIERS.length - 1];
  return { key: matched.key, label: matched.label };
}

/** 徽标第一行：`约 72 ms` / `— ms` */
export function formatLatencyBadgeValue(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '— ms';
  return `约 ${Math.round(ms)} ms`;
}

/** outputLatency 缺失时，徽标降级为区间：`约 48–63 ms` */
export function formatLatencyBadgeRange(min: number | null, max: number | null): string {
  if (min === null || max === null || !Number.isFinite(min) || !Number.isFinite(max)) {
    return '— ms';
  }
  const low = Math.round(min);
  const high = Math.round(max);
  return low === high ? `约 ${low} ms` : `约 ${low}–${high} ms`;
}

/** 单行摘要（诊断摘要与弹层共用）：`约 72 ms · 明显双声` / `—` */
export function formatLatencyEstimate(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  return `${formatLatencyBadgeValue(ms)} · ${latencyTier(ms).label}`;
}

/**
 * 端到端估算区间：渲染估算 + 采集常量区间，用于诊断区拆分展示。
 * 与徽标的分档值同源，不应再次叠加声学传播。
 */
export function formatLatencyRange(
  renderLatencyMs: number | null,
  captureMinMs: number,
  captureMaxMs: number,
): string {
  if (renderLatencyMs === null || !Number.isFinite(renderLatencyMs)) return '— ms';
  const min = Math.round(renderLatencyMs + captureMinMs);
  const max = Math.round(renderLatencyMs + captureMaxMs);
  return min === max ? `${min} ms` : `${min}–${max} ms`;
}
