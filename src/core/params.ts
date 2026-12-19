import type { MonitorMode } from './types';

/** 主增益安全上限：外放模式比耳机模式低 8 dB */
export const GAIN_MIN_DB = -40;
export const GAIN_MAX_DB: Record<MonitorMode, number> = {
  headphone: 6,
  speaker: -2,
};

/** 外放增强档把上限放宽到 0 dB，啸叫风险显著升高 */
export const SPEAKER_BOOST_MAX_DB = 0;

export function maxGainDb(mode: MonitorMode, boost = false): number {
  return mode === 'speaker' && boost ? SPEAKER_BOOST_MAX_DB : GAIN_MAX_DB[mode];
}
export const GAIN_DEFAULT_DB: Record<MonitorMode, number> = {
  headphone: -6,
  speaker: -12,
};

/** 高通截止频率：外放模式抬高，压掉最容易自激的低频 */
export const HIGH_PASS_HZ: Record<MonitorMode, number> = {
  headphone: 100,
  speaker: 120,
};

/** 限幅器：阈值 -6 dBFS、20:1、3 ms 起音 */
export const LIMITER_THRESHOLD_DB = -6;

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
