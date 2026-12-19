import { createError, normalizeError } from './errors';
import { AudioChain } from './graph';
import { FeedbackGuard, GUARD_PROFILES } from './meters';
import {
  CAPTURE_LATENCY_MAX_MS,
  CAPTURE_LATENCY_MIN_MS,
  clampGain,
  GAIN_DEFAULT_DB,
  GAIN_DRIFT_WINDOW_MS,
  GAIN_MIN_DB,
  GAIN_RAMP_MS,
  HIGH_PASS_HZ,
  LIMITER_THRESHOLD_DB,
  maxGainDb,
  MODE_RAMP_MS,
} from './params';
import type {
  CaptureHandle,
  CaptureSettings,
  ContextState,
  Diagnostics,
  EngineEventMap,
  EngineNotice,
  EngineOptions,
  EngineState,
  MeterFrame,
  MonitorMode,
  NoticeCode,
  OutputHint,
  ParamsSnapshot,
  Platform,
} from './types';

const STATE_TRANSITIONS: Record<EngineState, EngineState[]> = {
  idle: ['requesting', 'disposed'],
  requesting: ['ready', 'error', 'idle', 'disposed'],
  ready: ['running', 'error', 'idle', 'disposed'],
  running: ['suspended', 'error', 'idle', 'disposed'],
  suspended: ['running', 'requesting', 'error', 'idle', 'disposed'],
  error: ['requesting', 'idle', 'disposed'],
  disposed: [],
};

const METER_INTERVAL_MS = 33;
const DIAGNOSTICS_INTERVAL_MS = 2000;

type Listener = (payload: unknown) => void;

export class AudioEngine {
  private readonly platform: Platform;
  private readonly options: EngineOptions;
  private readonly listeners = new Map<keyof EngineEventMap, Set<Listener>>();
  private readonly guard = new FeedbackGuard();

  private state: EngineState = 'idle';
  private mode: MonitorMode = 'headphone';
  private monitorBoost = false;
  private gainDb = GAIN_DEFAULT_DB.headphone;
  private chain: AudioChain | null = null;
  private capture: CaptureHandle | null = null;
  private settings: CaptureSettings | null = null;
  private outputHints: OutputHint[] = [];
  private lastDeviceId: string | undefined;
  private echoCancellationEnabled = false;
  private gainAdjusted = false;

  private meterStop: (() => void) | null = null;
  private diagnosticsStop: (() => void) | null = null;
  private captureEndedStop: (() => void) | null = null;
  private deviceChangeStop: (() => void) | null = null;
  private contextStateStop: (() => void) | null = null;

  private token = 0;
  private disposed = false;
  private recovering = false;
  private lastGainNoticeAt = 0;
  /** 增益漂移窗口起点；用户改增益或重新开始时重置 */
  private gainWindowStart = 0;
  /** 最近 5 分钟窗口内的增益采样，用于计算非用户操作引起的漂移 */
  private gainWindow: Array<{ at: number; db: number }> = [];
  /** 增益实现度滑动平均（输出 − 输入 − 设定） */
  private gainAccuracyEma: number | null = null;
  private outputSignature = '';

  constructor(options: EngineOptions) {
    this.platform = options.platform;
    this.options = options;
    this.contextStateStop = this.platform.onContextStateChange((state) => {
      this.handleContextState(state);
    });
  }

  on<K extends keyof EngineEventMap>(
    event: K,
    handler: (payload: EngineEventMap[K]) => void,
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const listener = handler as Listener;
    set.add(listener);
    return () => {
      this.listeners.get(event)?.delete(listener);
    };
  }

  async start(deviceId?: string): Promise<void> {
    if (this.disposed) throw createError('UNKNOWN', 'engine disposed');
    if (this.state === 'running' || this.state === 'requesting') return;
    if (this.state === 'suspended') {
      await this.resume();
      return;
    }

    const token = ++this.token;
    this.setState('requesting');
    this.emit('error', null);

    try {
      if (!this.platform.isSecureContext()) throw createError('INSECURE_CONTEXT');
      if (!this.platform.isSupported()) throw createError('UNSUPPORTED_BROWSER');

      await this.platform.ensureContext();
      if (token !== this.token) return;

      if (!this.gainAdjusted) this.gainDb = GAIN_DEFAULT_DB[this.mode];
      this.resetGainWindow();
      this.gainAccuracyEma = null;
      this.emitParams();
      const wantEchoCancellation = this.mode === 'speaker' && this.echoCancellationEnabled;
      const result = await this.platform.openCapture({
        deviceId,
        echoCancellation: wantEchoCancellation,
        monitorMode: this.mode,
      });
      if (token !== this.token) {
        this.platform.closeCapture(result.handle);
        return;
      }

      this.capture = result.handle;
      this.settings = result.settings;
      this.lastDeviceId = deviceId;

      this.chain = new AudioChain(
        this.platform,
        result.handle,
        HIGH_PASS_HZ[this.mode],
        this.gainDb,
      );
      this.chain.build();
      this.setState('ready');

      this.bindCapture();
      this.subscribeDeviceChange();

      await this.platform.ensureContext();
      if (token !== this.token) return;

      this.setState('running');
      this.startMeterLoop();
      void this.refreshOutputHints();

      if (result.settings.degraded) {
        this.notice(
          'CONSTRAINT_DEGRADED',
          '采集参数已降级',
          '设备不接受 48 kHz / 单声道等严格约束，已使用设备支持的参数，实际值见诊断。',
        );
      }
      this.emitDiagnostics();
    } catch (error) {
      if (token !== this.token) return;
      await this.failWith(error);
    }
  }

  async stop(): Promise<void> {
    if (this.disposed) return;
    this.token += 1;
    this.releaseResources();
    // F-2.1-04：停止后不保留高风险增强档，重启必须重新确认
    if (this.monitorBoost) {
      this.monitorBoost = false;
      this.applyGuardProfile();
      this.gainDb = clampGain(this.mode, this.gainDb, false);
      this.emitParams();
    }
    this.resetGainWindow();
    if (this.state !== 'idle') this.setState('idle');
    try {
      await this.platform.suspendContext();
    } catch {
      /* 挂起失败不影响停止流程 */
    }
    this.emitDiagnostics();
  }

  /**
   * 从挂起态恢复。必须在用户手势内调用（iOS/Safari 的自动播放策略要求）。
   * 音频图与增益在挂起期间保持不动，恢复后参数与诊断延续。
   */
  async resume(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.state === 'running') return true;
    if (this.state !== 'suspended') return false;
    try {
      await this.platform.ensureContext();
    } catch {
      this.emitDiagnostics();
      return false;
    }
    if (this.platform.contextInfo().state !== 'running') {
      this.emitDiagnostics();
      return false;
    }
    if (this.state === 'suspended') {
      this.setState('running');
      this.startMeterLoop();
      this.resetGainWindow();
      // F-5.1-04：从挂起恢复后增强档必须自动关闭，需用户重新确认才能再开
      if (this.monitorBoost) {
        const before = this.gainDb;
        this.monitorBoost = false;
        this.applyGuardProfile();
        this.gainDb = clampGain(this.mode, this.gainDb, false);
        if (this.gainDb !== before) this.chain?.setGainDb(this.gainDb, MODE_RAMP_MS);
        this.resetGainWindow();
        this.emitParams();
        this.emitDiagnostics();
        this.notice(
          'MONITOR_BOOST_OFF',
          '外放增强已自动关闭',
          `从挂起恢复后不会保留高风险档位，主增益上限回到 ${maxGainDb(this.mode, false).toFixed(1)} dB，需要重新确认才能再开增强。`,
        );
      }
    }
    return true;
  }

  setGain(db: number, rampMs = GAIN_RAMP_MS): void {
    if (this.disposed) return;
    this.gainAdjusted = true;
    const max = maxGainDb(this.mode, this.monitorBoost);
    const clamped = clampGain(this.mode, db, this.monitorBoost);
    if (db > max) {
      const now = Date.now();
      if (now - this.lastGainNoticeAt > 1500) {
        this.lastGainNoticeAt = now;
        const modeLabel =
          this.mode === 'speaker'
            ? this.monitorBoost
              ? '外放增强档'
              : '外放'
            : '耳机';
        this.notice(
          'GAIN_LIMITED',
          '已到安全上限',
          `${modeLabel}主增益上限 ${max.toFixed(1)} dB。继续增大只会增加啸叫与破音风险。`,
        );
      }
    }
    if (clamped === this.gainDb) {
      this.resetGainWindow();
      return;
    }
    this.gainDb = clamped;
    this.resetGainWindow();
    this.chain?.setGainDb(clamped, rampMs);
    this.emitParams();
  }

  /**
   * 外放增强：仅在外放模式下生效，把主增益上限从 +18 dB 放宽到 +24 dB。
   * 开启后啸叫守卫切换到更敏感的档位；耳机模式调用无效。
   */
  setMonitorBoost(enabled: boolean): void {
    if (this.disposed) return;
    if (this.mode !== 'speaker') return;
    if (this.monitorBoost === enabled) return;

    this.monitorBoost = enabled;
    this.applyGuardProfile();
    const before = this.gainDb;
    this.gainDb = clampGain(this.mode, this.gainDb, this.monitorBoost);
    this.resetGainWindow();
    if (this.gainDb !== before) this.chain?.setGainDb(this.gainDb, MODE_RAMP_MS);
    this.emitParams();
    this.emitDiagnostics();

    if (enabled) {
      this.notice(
        'MONITOR_BOOST_ON',
        '外放增强已开启',
        `主增益上限提高到 ${maxGainDb(this.mode, true).toFixed(1)} dB，啸叫风险显著升高。请降低系统音量，并让扬声器与麦克风保持 1.5 m 以上。`,
      );
      return;
    }
    const adjusted =
      this.gainDb !== before ? `主增益已从 ${before.toFixed(1)} dB 回调到 ${this.gainDb.toFixed(1)} dB。` : '';
    this.notice(
      'MONITOR_BOOST_OFF',
      '外放增强已关闭',
      `${adjusted}主增益上限恢复 ${maxGainDb(this.mode, false).toFixed(1)} dB。`,
    );
  }

  async setMonitorMode(mode: MonitorMode): Promise<void> {
    if (this.disposed || mode === this.mode) return;
    const previousMode = this.mode;
    const previousBoost = this.monitorBoost;
    const previousEchoCancellation = this.echoCancellationEnabled;
    const wasBoost = this.monitorBoost;
    this.mode = mode;
    if (mode === 'headphone') {
      this.monitorBoost = false;
      this.echoCancellationEnabled = false;
    }
    this.applyGuardProfile();

    if (!this.gainAdjusted) this.gainDb = GAIN_DEFAULT_DB[mode];
    const before = this.gainDb;
    this.gainDb = clampGain(mode, this.gainDb, this.monitorBoost);
    this.resetGainWindow();
    this.chain?.setGainDb(this.gainDb, MODE_RAMP_MS);
    this.chain?.setHighPass(HIGH_PASS_HZ[mode], MODE_RAMP_MS);
    this.emitParams();

    if (mode === 'speaker') {
      this.notice(
        'MODE_SPEAKER',
        '已切到外放模式',
        '外放默认关闭回声消除（EC），音色更接近原声；若回声明显，可在下方按需开启 EC。麦克风与扬声器至少保持 1.5 m，仍建议戴耳机。',
      );
    }
    if (wasBoost && !this.monitorBoost) {
      this.notice(
        'MONITOR_BOOST_OFF',
        '外放增强已自动关闭',
        '切回耳机模式后不再生效，主增益上限恢复 +6.0 dB。',
      );
    }
    if (this.gainDb < before) {
      this.notice(
        'GAIN_LIMITED',
        '增益已下调',
        `${mode === 'speaker' ? '外放' : '耳机'}模式安全上限为 ${maxGainDb(mode, this.monitorBoost).toFixed(1)} dB，主增益已从 ${before.toFixed(1)} dB 调整到 ${this.gainDb.toFixed(1)} dB。`,
      );
    }

    if (!this.capture || !this.settings) {
      this.emitDiagnostics();
      return;
    }

    const wantEchoCancellation = mode === 'speaker' && this.echoCancellationEnabled;

    try {
      const result = await this.platform.openCapture({
        deviceId: this.lastDeviceId,
        echoCancellation: wantEchoCancellation,
        monitorMode: mode,
      });
      if (this.disposed || this.mode !== mode) {
        this.platform.closeCapture(result.handle);
        return;
      }
      const previous = this.capture;
      this.capture = result.handle;
      this.settings = result.settings;
      this.chain?.replaceCapture(result.handle);
      this.bindCapture();
      this.platform.closeCapture(previous);
      this.emitDiagnostics();
    } catch (error) {
      const normalized = normalizeError(error);
      this.mode = previousMode;
      this.monitorBoost = previousBoost;
      this.echoCancellationEnabled = previousEchoCancellation;
      this.applyGuardProfile();
      if (!this.gainAdjusted) this.gainDb = GAIN_DEFAULT_DB[previousMode];
      this.gainDb = clampGain(previousMode, this.gainDb, this.monitorBoost);
      this.resetGainWindow();
      this.chain?.setGainDb(this.gainDb, MODE_RAMP_MS);
      this.chain?.setHighPass(HIGH_PASS_HZ[previousMode], MODE_RAMP_MS);
      this.emitParams();
      this.emitDiagnostics();
      this.notice(
        'MODE_EC_FAILED',
        '未能重新申请麦克风',
        `回声消除未切换成功（${normalized.title}），已回到${previousMode === 'speaker' ? '外放' : '耳机'}模式，监听未中断。`,
      );
    }
  }

  /**
   * 外放模式的可选回声消除。默认关闭；开启会带来更小声、更闷、略增延迟。
   */
  async setEchoCancellation(enabled: boolean): Promise<void> {
    if (this.disposed || this.mode !== 'speaker') return;
    if (this.echoCancellationEnabled === enabled) return;

    const previous = this.echoCancellationEnabled;
    this.echoCancellationEnabled = enabled;
    this.emitParams();

    if (!this.capture || !this.chain || this.state !== 'running') {
      this.emitDiagnostics();
      return;
    }

    const requestId = ++this.token;
    try {
      const result = await this.platform.openCapture({
        deviceId: this.lastDeviceId,
        echoCancellation: enabled,
        monitorMode: this.mode,
      });
      if (
        this.disposed ||
        requestId !== this.token ||
        this.mode !== 'speaker' ||
        this.echoCancellationEnabled !== enabled
      ) {
        this.platform.closeCapture(result.handle);
        return;
      }
      const previousCapture = this.capture;
      this.capture = result.handle;
      this.settings = result.settings;
      this.chain.replaceCapture(result.handle);
      this.bindCapture();
      this.platform.closeCapture(previousCapture);
      this.emitDiagnostics();
    } catch (error) {
      if (this.disposed || requestId !== this.token) return;
      const normalized = normalizeError(error);
      this.echoCancellationEnabled = previous;
      this.emitParams();
      this.emitDiagnostics();
      this.notice(
        'MODE_EC_FAILED',
        '回声消除切换失败',
        `未能按新设置重新申请麦克风（${normalized.title}），已恢复原来的采集设置，监听未中断。`,
      );
    }
  }

  getDiagnostics(): Diagnostics {
    return this.buildDiagnostics();
  }

  dispose(): void {
    if (this.disposed) return;
    this.token += 1;
    this.releaseResources();
    this.contextStateStop?.();
    this.contextStateStop = null;
    this.emit('state', { state: 'disposed', previous: this.state });
    this.state = 'disposed';
    this.disposed = true;
    this.listeners.clear();
    void this.platform.closeContext().catch(() => undefined);
  }

  private setState(next: EngineState): void {
    const previous = this.state;
    if (previous === next) return;
    if (!STATE_TRANSITIONS[previous].includes(next)) {
      throw new Error(`illegal state transition: ${previous} -> ${next}`);
    }
    this.state = next;
    this.emit('state', { state: next, previous });
    if (next !== 'disposed') this.emitDiagnostics();
  }

  private releaseResources(): void {
    this.stopLoops();
    this.captureEndedStop?.();
    this.captureEndedStop = null;
    this.deviceChangeStop?.();
    this.deviceChangeStop = null;
    this.chain?.teardown();
    this.chain = null;
    if (this.capture) this.platform.closeCapture(this.capture);
    this.capture = null;
    this.settings = null;
    this.guard.reset();
    this.gainWindowStart = 0;
    this.gainWindow = [];
    this.gainAccuracyEma = null;
  }

  private async failWith(error: unknown): Promise<void> {
    const normalized = normalizeError(error);
    this.stopLoops();
    this.captureEndedStop?.();
    this.captureEndedStop = null;
    this.deviceChangeStop?.();
    this.deviceChangeStop = null;
    this.chain?.teardown();
    this.chain = null;
    if (this.capture) this.platform.closeCapture(this.capture);
    this.capture = null;
    this.settings = null;
    this.guard.reset();
    this.gainWindowStart = 0;
    this.gainWindow = [];
    this.gainAccuracyEma = null;
    if (this.state !== 'error') this.setState('error');
    this.emit('error', normalized);
    try {
      await this.platform.suspendContext();
    } catch {
      /* 挂起失败不影响错误态展示 */
    }
    this.emitDiagnostics();
  }

  private handleContextState(state: ContextState): void {
    if (this.disposed) return;

    if (state === 'suspended' || state === 'interrupted') {
      if (this.state !== 'running') return;
      this.stopLoops();
      this.setState('suspended');
      return;
    }

    if (state === 'running') {
      // F-8.1-02：不得自动恢复。suspended → running 只能由用户手势触发 resume()。
      if (this.state !== 'suspended') return;
      this.emitDiagnostics();
      return;
    }

    if (state === 'closed' && (this.state === 'running' || this.state === 'suspended')) {
      void this.failWith(createError('DEVICE_LOST', 'AudioContext 已被浏览器关闭'));
    }
  }

  private bindCapture(): void {
    this.captureEndedStop?.();
    this.captureEndedStop = null;
    if (!this.capture) return;
    this.captureEndedStop = this.platform.onCaptureEnded(this.capture, () => {
      void this.recoverCapture();
    });
  }

  /** 运行中设备被拔出/被占用：自动用默认设备恢复一次 */
  private async recoverCapture(): Promise<void> {
    if (this.disposed || this.recovering) return;
    if (this.state !== 'running' && this.state !== 'ready') return;
    this.recovering = true;
    const token = ++this.token;
    try {
      const wantEchoCancellation = this.mode === 'speaker' && this.echoCancellationEnabled;
      const result = await this.platform.openCapture({
        echoCancellation: wantEchoCancellation,
        monitorMode: this.mode,
      });
      if (token !== this.token || this.disposed) {
        this.platform.closeCapture(result.handle);
        return;
      }
      const previous = this.capture;
      this.capture = result.handle;
      this.settings = result.settings;
      this.lastDeviceId = undefined;
      this.chain?.replaceCapture(result.handle);
      this.bindCapture();
      if (previous) this.platform.closeCapture(previous);
      void this.refreshOutputHints();
      this.notice('CAPTURE_RECOVERED', '麦克风已重新连接', '已自动切换到系统默认输入设备，可继续监听。');
      this.emitDiagnostics();
    } catch (error) {
      const normalized = normalizeError(error);
      await this.failWith(createError('DEVICE_LOST', normalized.detail));
    } finally {
      this.recovering = false;
    }
  }

  private subscribeDeviceChange(): void {
    if (this.deviceChangeStop) return;
    this.deviceChangeStop = this.platform.onDeviceChange(() => {
      void this.handleDeviceChange();
    });
  }

  /** 设备热插拔：刷新输出提示；运行中把增益夹到当前上限并提示输出已切换 */
  private async handleDeviceChange(): Promise<void> {
    if (this.disposed) return;
    const before = this.outputSignature;
    await this.refreshOutputHints();
    if (this.disposed) return;

    const max = maxGainDb(this.mode, this.monitorBoost);
    if (this.state === 'running' && this.gainDb > max) {
      this.gainDb = max;
      this.chain?.setGainDb(max, MODE_RAMP_MS);
      this.recordGainSample();
      this.emitParams();
    }
    if (before !== '' && before !== this.outputSignature) {
      this.notice(
        'OUTPUT_CHANGED',
        '输出已切换',
        '检测到音频设备变化，主增益已按当前模式上限重新夹紧。请确认声音从预期设备放出，出现啸叫立即降低增益。',
      );
    }
    this.emitDiagnostics();
  }

  private async refreshOutputHints(): Promise<void> {
    try {
      this.outputHints = await this.platform.listOutputs();
    } catch {
      this.outputHints = [];
    }
    this.outputSignature = this.outputHints
      .map((hint) => `${hint.deviceId}:${hint.suspectedBluetooth ? 1 : 0}`)
      .join('|');
    if (!this.disposed) this.emitDiagnostics();
  }

  private startMeterLoop(): void {
    this.stopLoops();
    this.meterStop = this.platform.schedule(() => this.tickMeters(), METER_INTERVAL_MS);
    this.diagnosticsStop = this.platform.schedule(() => {
      if (this.state === 'running') this.emitDiagnostics();
    }, DIAGNOSTICS_INTERVAL_MS);
  }

  private stopLoops(): void {
    this.meterStop?.();
    this.meterStop = null;
    this.diagnosticsStop?.();
    this.diagnosticsStop = null;
  }

  private tickMeters(): void {
    const chain = this.chain;
    if (!chain) return;
    const input = chain.readInput();
    const output = chain.readOutput();
    const now = Date.now();
    const guarded = this.guard.update(input.peakDb, output.peakDb, now);

    // 增益实现度：仅在输入可测、且预计不会被限幅压缩时采样，避免把限幅当成「偷吃增益」
    if (
      input.rmsDb > -60 &&
      input.peakDb > -45 &&
      input.peakDb + this.gainDb < LIMITER_THRESHOLD_DB - 1 &&
      output.peakDb < LIMITER_THRESHOLD_DB
    ) {
      const delta = output.peakDb - input.peakDb - this.gainDb;
      if (Number.isFinite(delta)) {
        this.gainAccuracyEma =
          this.gainAccuracyEma === null ? delta : this.gainAccuracyEma * 0.85 + delta * 0.15;
      }
    }

    // Gate 1：守卫只提示，不再自动扣增益；峰值保护交给限幅器
    if (guarded.triggered) {
      this.notice(
        'FEEDBACK_GUARD',
        this.monitorBoost ? '增强档检测到持续高电平' : '检测到持续高电平',
        `可能正在啸叫。请立即降低主增益、拉大麦克风与扬声器距离，或改用耳机。软件不会自动降低增益，限幅器仅在 ${LIMITER_THRESHOLD_DB.toFixed(1)} dBFS 兜底。`,
      );
    }

    const frame: MeterFrame = {
      inputDb: input.rmsDb,
      inputPeakDb: input.peakDb,
      outputDb: output.rmsDb,
      outputPeakDb: output.peakDb,
      clipping: output.peakDb >= -0.2,
      feedbackRisk: guarded.risk,
      at: now,
    };
    this.emit('meters', frame);
  }

  private buildDiagnostics(): Diagnostics {
    const context = this.platform.contextInfo();
    const baseLatencyMs = context.baseLatencyMs;
    const outputLatencyMs = context.outputLatencyMs;
    const renderLatencyMs =
      baseLatencyMs === null && outputLatencyMs === null
        ? null
        : Math.round(((baseLatencyMs ?? 0) + (outputLatencyMs ?? 0)) * 10) / 10;
    const estimatedLatencyMs =
      renderLatencyMs === null
        ? null
        : Math.round(
            (renderLatencyMs + (CAPTURE_LATENCY_MIN_MS + CAPTURE_LATENCY_MAX_MS) / 2) * 10,
          ) / 10;
    const estimatedLatencyMinMs =
      renderLatencyMs === null
        ? null
        : Math.round((renderLatencyMs + CAPTURE_LATENCY_MIN_MS) * 10) / 10;
    const estimatedLatencyMaxMs =
      renderLatencyMs === null
        ? null
        : Math.round((renderLatencyMs + CAPTURE_LATENCY_MAX_MS) * 10) / 10;
    // 浏览器不提供 outputLatency 时，端到端只能给区间，不能冒充单点估算
    const latencyDegraded = outputLatencyMs === null && baseLatencyMs !== null;
    const drift = this.gainDrift();

    const bluetoothSuspected = this.outputHints.some((hint) => hint.suspectedBluetooth);
    const latencyRisk =
      bluetoothSuspected || (outputLatencyMs !== null && outputLatencyMs >= 60);

    return {
      state: this.state,
      mode: this.mode,
      monitorBoost: this.monitorBoost,
      supported: this.platform.isSupported(),
      secureContext: this.platform.isSecureContext(),
      sampleRate: context.sampleRate || this.settings?.sampleRate || null,
      baseLatencyMs,
      outputLatencyMs,
      renderLatencyMs,
      captureLatencyMinMs: CAPTURE_LATENCY_MIN_MS,
      captureLatencyMaxMs: CAPTURE_LATENCY_MAX_MS,
      estimatedLatencyMs,
      estimatedLatencyMinMs,
      estimatedLatencyMaxMs,
      latencyDegraded,
      capture: this.settings,
      contextState: context.state,
      echoCancellation: this.echoCancellationEnabled,
      bluetoothSuspected,
      latencyRisk,
      gainDb: this.gainDb,
      maxGainDb: maxGainDb(this.mode, this.monitorBoost),
      gainAccuracyDb:
        this.gainAccuracyEma === null ? null : Math.round(this.gainAccuracyEma * 10) / 10,
      gainDriftDb: drift.drift,
      gainDriftElapsedMs: drift.elapsed,
      limiterEnabled: true,
      highPassHz: HIGH_PASS_HZ[this.mode],
    };
  }

  private emitDiagnostics(): void {
    if (this.disposed) return;
    this.recordGainSample();
    this.emit('diagnostics', this.buildDiagnostics());
  }

  /** 用户改增益 / 模式 / 增强，或重新开始时重置漂移窗口 */
  private resetGainWindow(): void {
    const now = Date.now();
    this.gainWindowStart = now;
    this.gainWindow = [{ at: now, db: this.gainDb }];
  }

  private recordGainSample(): void {
    if (this.state !== 'running' || this.gainWindowStart === 0) return;
    const now = Date.now();
    const last = this.gainWindow[this.gainWindow.length - 1];
    if (!last || now - last.at >= 1000) this.gainWindow.push({ at: now, db: this.gainDb });
    const cutoff = now - GAIN_DRIFT_WINDOW_MS;
    while (this.gainWindow.length > 1 && this.gainWindow[0].at < cutoff) this.gainWindow.shift();
  }

  /** 最近 5 分钟窗口内的增益极差；窗口未满 5 分钟时 drift 为 null */
  private gainDrift(): { drift: number | null; elapsed: number } {
    if (this.gainWindowStart === 0) return { drift: null, elapsed: 0 };
    const elapsed = Math.min(
      GAIN_DRIFT_WINDOW_MS,
      Math.max(0, Date.now() - this.gainWindowStart),
    );
    if (elapsed < GAIN_DRIFT_WINDOW_MS) return { drift: null, elapsed };
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const sample of this.gainWindow) {
      min = Math.min(min, sample.db);
      max = Math.max(max, sample.db);
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { drift: null, elapsed };
    return { drift: Math.round((max - min) * 10) / 10, elapsed };
  }

  private emitParams(): void {
    const params: ParamsSnapshot = {
      mode: this.mode,
      monitorBoost: this.monitorBoost,
      echoCancellation: this.echoCancellationEnabled,
      gainDb: this.gainDb,
      maxGainDb: maxGainDb(this.mode, this.monitorBoost),
      minGainDb: GAIN_MIN_DB,
    };
    this.emit('params', params);
  }

  private applyGuardProfile(): void {
    this.guard.configure(this.monitorBoost ? GUARD_PROFILES.boost : GUARD_PROFILES.normal);
  }

  private notice(code: NoticeCode, title: string, detail: string): void {
    const payload: EngineNotice = { code, title, detail, at: Date.now() };
    this.emit('notice', payload);
  }

  private emit<K extends keyof EngineEventMap>(event: K, payload: EngineEventMap[K]): void {
    this.options.onEvent?.(event, payload);
    const listeners = this.listeners.get(event);
    if (!listeners) return;
    for (const listener of [...listeners]) listener(payload);
  }
}

export function createEngine(options: EngineOptions): AudioEngine {
  return new AudioEngine(options);
}
