const RISK_INPUT_DB = -4;
const RISK_OUTPUT_DB = -1;
const RISK_HOLD_MS = 900;
const RISK_CLEAR_MS = 1500;
const GUARD_COOLDOWN_MS = 5000;
const MAX_AUTO_CUTS = 3;

export interface GuardResult {
  /** 是否处于「可能啸叫」的持续高电平状态 */
  risk: boolean;
  /** 本帧是否建议自动回调增益 */
  cut: boolean;
}

/**
 * 啸叫风险守卫：软件无法消除声学闭环，
 * 这里只在输入/输出持续贴近满刻度时给出风险标记并触发一次小幅回调。
 */
export class FeedbackGuard {
  private hotSince: number | null = null;
  private coolSince: number | null = null;
  private lastCutAt = -Infinity;
  private cuts = 0;
  private risk = false;

  update(inputPeakDb: number, outputPeakDb: number, now: number): GuardResult {
    const hot = inputPeakDb >= RISK_INPUT_DB || outputPeakDb >= RISK_OUTPUT_DB;

    if (hot) {
      this.coolSince = null;
      if (this.hotSince === null) this.hotSince = now;
      if (now - this.hotSince >= RISK_HOLD_MS) this.risk = true;
    } else {
      this.hotSince = null;
      if (this.coolSince === null) this.coolSince = now;
      if (this.risk && now - this.coolSince >= RISK_CLEAR_MS) this.risk = false;
    }

    let cut = false;
    if (this.risk && this.cuts < MAX_AUTO_CUTS && now - this.lastCutAt >= GUARD_COOLDOWN_MS) {
      cut = true;
      this.lastCutAt = now;
      this.cuts += 1;
    }
    return { risk: this.risk, cut };
  }

  reset(): void {
    this.hotSince = null;
    this.coolSince = null;
    this.lastCutAt = -Infinity;
    this.cuts = 0;
    this.risk = false;
  }
}
