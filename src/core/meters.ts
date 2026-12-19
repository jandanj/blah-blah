export interface GuardProfile {
  /** 输入峰值判定阈值（dBFS），越低越敏感 */
  inputPeakDb: number;
  /** 输出峰值判定阈值（dBFS） */
  outputPeakDb: number;
  /** 持续多久后标记风险 */
  holdMs: number;
  /** 电平回落后多久解除风险 */
  clearMs: number;
}

/**
 * 普通档：0.9 s 持续高电平后提示风险。
 * 增强档：阈值更低、0.45 s 即提示，用于更早暴露啸叫风险。
 * Gate 1 起守卫只提示，不再自动扣增益。
 */
export const GUARD_PROFILES: Record<'normal' | 'boost', GuardProfile> = {
  normal: {
    inputPeakDb: -4,
    outputPeakDb: -1,
    holdMs: 900,
    clearMs: 1500,
  },
  boost: {
    inputPeakDb: -7,
    outputPeakDb: -4,
    holdMs: 450,
    clearMs: 1000,
  },
};

export interface GuardResult {
  /** 是否处于「可能啸叫」的持续高电平状态 */
  risk: boolean;
  /** 本帧是否刚进入风险状态（用于只提示一次） */
  triggered: boolean;
}

/**
 * 啸叫风险守卫：只检测并提示，不再修改增益。
 * 真正的峰值保护交给限幅器与用户操作。
 */
export class FeedbackGuard {
  private profile: GuardProfile = GUARD_PROFILES.normal;
  private hotSince: number | null = null;
  private coolSince: number | null = null;
  private risk = false;

  configure(profile: GuardProfile): void {
    if (this.profile === profile) return;
    this.profile = profile;
    this.hotSince = null;
    this.coolSince = null;
    this.risk = false;
  }

  update(inputPeakDb: number, outputPeakDb: number, now: number): GuardResult {
    const wasRisk = this.risk;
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

    return { risk: this.risk, triggered: this.risk && !wasRisk };
  }

  reset(): void {
    this.hotSince = null;
    this.coolSince = null;
    this.risk = false;
  }
}
