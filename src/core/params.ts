import type { MonitorMode } from './types';

/** 主增益安全上限：耳机保守；外放恢复"可放大"语义，由限幅与提示兜底 */
export const GAIN_MIN_DB = -40;
export const GAIN_MAX_DB: Record<MonitorMode, number> = {
  headphone: 6,
  speaker: 18,
};

/** 外放增强档上限 +24 dB，啸叫风险显著升高 */
export const SPEAKER_BOOST_MAX_DB = 24;

export function maxGainDb(mode: MonitorMode, boost = false): number {
  return mode === 'speaker' && boost ? SPEAKER_BOOST_MAX_DB : GAIN_MAX_DB[mode];
}

/** 外放默认 0 dB，不预衰减；用户手动调整后按用户值保留 */
export const GAIN_DEFAULT_DB: Record<MonitorMode, number> = {
  headphone: -6,
  speaker: 0,
};

/** 高通截止频率：外放保留男声基频，整体下移到 80 Hz */
export const HIGH_PASS_HZ: Record<MonitorMode, number> = {
  headphone: 100,
  speaker: 80,
};

/** 限幅器：阈值 −1 dBFS、12:1、1 ms 起音，释放 5 dB 天花板 */
export const LIMITER_THRESHOLD_DB = -1;
export const LIMITER_RATIO = 12;
export const LIMITER_ATTACK_S = 0.001;

/** 采集侧固定附加延迟估算（MediaStream 桥接 + 帧对齐），只能给区间 */
export const CAPTURE_LATENCY_MIN_MS = 30;
export const CAPTURE_LATENCY_MAX_MS = 45;

export const GAIN_RAMP_MS = 50;
export const MODE_RAMP_MS = 120;

export function clampGain(mode: MonitorMode, db: number, boost = false): number {
  const bounded = Math.min(maxGainDb(mode, boost), Math.max(GAIN_MIN_DB, db));
  return Math.round(bounded * 2) / 2;
}

export function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}

export function linearToDb(value: number): number {
  return value <= 0 ? -Infinity : 20 * Math.log10(value);
}

/** 电平表归一化：-60 dBFS → 0，0 dBFS → 1，保留对数手感 */
export function levelToRatio(db: number): number {
  if (!Number.isFinite(db)) return 0;
  const floor = -60;
  if (db <= floor) return 0;
  return Math.min(1, (db - floor) / -floor);
}

/** 增益漂移统计窗口：满 5 分钟才输出漂移值 */
export const GAIN_DRIFT_WINDOW_MS = 5 * 60 * 1000;
