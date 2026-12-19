export interface GuardProfile {
  /** 输入峰值判定阈值（dBFS），越低越敏感 */
  inputPeakDb: number;
  /** 输出峰值判定阈值（dBFS） */
  outputPeakDb: number;
  /** 持续多久后标记风险 */
  holdMs: number;
  /** 电平回落后多久解除风险 */
  clearMs: number;
  /** 两次自动回调之间的冷却 */
  cooldownMs: number;
  /** 单次会话最多自动回调次数 */
  maxCuts: number;
  /** 单次自动回调的增益量 */
  cutDb: number;
}

/**
 * 普通档：0.9 s 持续高电平后标记风险，回调 3 dB。
 * 增强档：阈值更低、0.45 s 即判定，回调 4 dB 且冷却更短，用于更快压住啸叫。
 */
export const GUARD_PROFILES: Record<'normal' | 'boost', GuardProfile> = {
  normal: {
    inputPeakDb: -4,
    outputPeakDb: -1,
    holdMs: 900,
    clearMs: 1500,
    cooldownMs: 5000,
    maxCuts: 3,
    cutDb: 3,
  },
  boost: {
    inputPeakDb: -7,
    outputPeakDb: -4,
    holdMs: 450,
    clearMs: 1000,
    cooldownMs: 3000,
    maxCuts: 6,
    cutDb: 4,
  },
};

export interface GuardResult {
  /** 是否处于「可能啸叫」的持续高电平状态 */
  risk: boolean;
  /** 本帧是否建议自动回调增益 */
  cut: boolean;
  /** 建议回调的增益量，未触发回调时为 0 */
  cutDb: number;
}

/**
 * 啸叫风险守卫：软件无法消除声学闭环，
 * 这里只在输入/输出持续贴近满刻度时给出风险标记并触发一次小幅回调。
 */
export class FeedbackGuard {
  private profile: GuardProfile = GUARD_PROFILES.normal;
  private hotSince: number | null = null;
  private coolSince: number | null = null;
  private lastCutAt = -Infinity;
  private cuts = 0;
  private risk = false;

  configure(profile: GuardProfile): void {
    if (this.profile === profile) return;
    this.profile = profile;
    this.hotSince = null;
    this.coolSince = null;
    this.lastCutAt = -Infinity;
    this.cuts = 0;
    this.risk = false;
  }

  update(inputPeakDb: number, outputPeakDb: number, now: number): GuardResult {
    const { inputPeakDb: inputThreshold, outputPeakDb: outputThreshold } = this.profile;
    const hot = inputPeakDb >= inputThreshold || outputPeakDb >= outputThreshold;

    if (hot) {
      this.coolSince = null;
      if (this.hotSince === null) this.hotSince = now;
      if (now - this.hotSince >= this.profile.holdMs) this.risk = true;
    } else {
      this.hotSince = null;
      if (this.coolSince === null) this.coolSince = now;
      if (this.risk && now - this.coolSince >= this.profile.clearMs) this.risk = false;
    }

    let cut = false;
    if (
      this.risk &&
      this.cuts < this.profile.maxCuts &&
      now - this.lastCutAt >= this.profile.cooldownMs
    ) {
      cut = true;
      this.lastCutAt = now;
      this.cuts += 1;
    }
    return { risk: this.risk, cut, cutDb: cut ? this.profile.cutDb : 0 };
  }

  reset(): void {
    this.hotSince = null;
    this.coolSince = null;
    this.lastCutAt = -Infinity;
    this.cuts = 0;
    this.risk = false;
  }
}
