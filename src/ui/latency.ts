/**
 * 端到端延迟徽标的展示格式：渲染估算 + 采集常量区间。
 * 仅负责格式化，不参与任何延迟计算。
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
