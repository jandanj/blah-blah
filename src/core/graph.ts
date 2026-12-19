import type { CaptureHandle, NodeHandle, Platform } from './types';
import { dbToLinear, LIMITER_THRESHOLD_DB } from './params';

/**
 * 首版信号链：
 * 采集 → 高通 → 主增益 → 限幅 → 输出
 *               ↘ 输入电平抽头        ↘ 输出电平抽头
 * 所有节点由 Platform 创建，核心不接触 AudioNode。
 */
export class AudioChain {
  private source: NodeHandle | null = null;
  private highPass: NodeHandle | null = null;
  private masterGain: NodeHandle | null = null;
  private limiter: NodeHandle | null = null;
  private inputAnalyser: NodeHandle | null = null;
  private outputAnalyser: NodeHandle | null = null;
  private readonly buffer = new Float32Array(1024);

  constructor(
    private readonly platform: Platform,
    private capture: CaptureHandle,
    private highPassHz: number,
    private gainDb: number,
  ) {}

  build(): void {
    const platform = this.platform;
    this.highPass = platform.createHighPass(this.highPassHz);
    this.masterGain = platform.createGain(dbToLinear(this.gainDb));
    this.limiter = platform.createLimiter(LIMITER_THRESHOLD_DB);
    this.inputAnalyser = platform.createAnalyser();
    this.outputAnalyser = platform.createAnalyser();
    this.source = platform.createSource(this.capture);

    platform.connect(this.source, this.highPass);
    platform.connect(this.highPass, this.inputAnalyser);
    platform.connect(this.highPass, this.masterGain);
    platform.connect(this.masterGain, this.limiter);
    platform.connect(this.limiter, this.outputAnalyser);
    platform.connect(this.limiter, 'destination');
  }

  /** 切换外放/耳机时需要重新采集，用新 source 替换旧 source */
  replaceCapture(capture: CaptureHandle): void {
    const platform = this.platform;
    if (this.source) platform.disconnect(this.source);
    this.capture = capture;
    this.source = platform.createSource(capture);
    if (this.highPass) platform.connect(this.source, this.highPass);
  }

  setGainDb(db: number, rampMs: number): void {
    if (this.masterGain) this.platform.rampGain(this.masterGain, dbToLinear(db), rampMs);
  }

  setHighPass(hz: number, rampMs = 0): void {
    this.highPassHz = hz;
    if (this.highPass) this.platform.setFilterFrequency(this.highPass, hz, rampMs);
  }

  readInput(): { rmsDb: number; peakDb: number } {
    if (!this.inputAnalyser) return { rmsDb: -Infinity, peakDb: -Infinity };
    return this.platform.analyse(this.inputAnalyser, this.buffer);
  }

  readOutput(): { rmsDb: number; peakDb: number } {
    if (!this.outputAnalyser) return { rmsDb: -Infinity, peakDb: -Infinity };
    return this.platform.analyse(this.outputAnalyser, this.buffer);
  }

  teardown(): void {
    const platform = this.platform;
    for (const node of [
      this.source,
      this.highPass,
      this.masterGain,
      this.limiter,
      this.inputAnalyser,
      this.outputAnalyser,
    ]) {
      if (node) platform.disconnect(node);
    }
    this.source = null;
    this.highPass = null;
    this.masterGain = null;
    this.limiter = null;
    this.inputAnalyser = null;
    this.outputAnalyser = null;
  }
}
