import type {
  CaptureHandle,
  CaptureRequest,
  CaptureResult,
  CaptureSettings,
  ContextInfo,
  ContextState,
  NodeHandle,
  OutputHint,
  Platform,
} from '../types';

const DEFAULT_SETTINGS: CaptureSettings = {
  sampleRate: 48000,
  channelCount: 1,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  requested: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
  deviceLabel: 'Fake Mic',
  degraded: false,
};

/** 让出事件循环，等待 start/stop 内部的 await 链跑完 */
export function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 测试专用 Platform：完全脱离浏览器，可手动推进定时器、上下文状态与采集事件。
 * 这是核心唯一依赖的平台边界，因此足以覆盖状态机与音频图逻辑。
 */
export class FakePlatform implements Platform {
  readonly name = 'fake';

  supported = true;
  secure = true;
  allowResume = true;
  degraded = false;

  contextState: ContextState = 'running';
  sampleRate = 48000;
  baseLatencyMs: number | null = 10;
  outputLatencyMs: number | null = 30;
  analyseResult = { rmsDb: -60, peakDb: -60 };
  outputs: OutputHint[] = [];

  ensureContextCalls = 0;
  suspendCalls = 0;
  closeContextCalls = 0;
  openCaptureCalls: CaptureRequest[] = [];
  closedCaptures: CaptureHandle[] = [];

  /** 覆盖采集结果（抛错或挂起 Promise 都可用于测错误与竞态） */
  openCaptureImpl: ((request: CaptureRequest) => Promise<CaptureResult>) | null = null;

  private readonly contextHandlers = new Set<(state: ContextState) => void>();
  private readonly captureHandlers = new Map<CaptureHandle, Set<() => void>>();
  private readonly timers = new Set<() => void>();
  private readonly deviceHandlers = new Set<() => void>();

  private lastHandle: CaptureHandle | null = null;

  isSupported(): boolean {
    return this.supported;
  }

  isSecureContext(): boolean {
    return this.secure;
  }

  async ensureContext(): Promise<void> {
    this.ensureContextCalls += 1;
    if (this.contextState !== 'running' && this.allowResume) {
      this.setContextState('running');
    }
  }

  async suspendContext(): Promise<void> {
    this.suspendCalls += 1;
    if (this.contextState === 'running') this.setContextState('suspended');
  }

  async closeContext(): Promise<void> {
    this.closeContextCalls += 1;
    this.setContextState('closed');
  }

  contextInfo(): ContextInfo {
    return {
      sampleRate: this.sampleRate,
      baseLatencyMs: this.baseLatencyMs,
      outputLatencyMs: this.outputLatencyMs,
      state: this.contextState,
    };
  }

  onContextStateChange(handler: (state: ContextState) => void): () => void {
    this.contextHandlers.add(handler);
    return () => {
      this.contextHandlers.delete(handler);
    };
  }

  setContextState(state: ContextState): void {
    this.contextState = state;
    for (const handler of [...this.contextHandlers]) handler(state);
  }

  async openCapture(request: CaptureRequest): Promise<CaptureResult> {
    this.openCaptureCalls.push(request);
    if (this.openCaptureImpl) return this.openCaptureImpl(request);
    return this.createCaptureResult(
      { echoCancellation: request.echoCancellation },
      {
        echoCancellation: request.echoCancellation,
        noiseSuppression: false,
        autoGainControl: false,
      },
    );
  }

  createCaptureResult(
    overrides: Partial<CaptureSettings> = {},
    requested?: CaptureSettings['requested'],
  ): CaptureResult {
    const handle = Object.freeze({}) as CaptureHandle;
    this.lastHandle = handle;
    return {
      handle,
      settings: {
        ...DEFAULT_SETTINGS,
        degraded: this.degraded,
        ...overrides,
        requested: requested ?? {
          echoCancellation: overrides.echoCancellation ?? false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      },
    };
  }

  get lastCaptureHandle(): CaptureHandle | null {
    return this.lastHandle;
  }

  closeCapture(handle: CaptureHandle): void {
    this.closedCaptures.push(handle);
    this.captureHandlers.delete(handle);
  }

  onCaptureEnded(handle: CaptureHandle, handler: () => void): () => void {
    const set = this.captureHandlers.get(handle) ?? new Set<() => void>();
    set.add(handler);
    this.captureHandlers.set(handle, set);
    return () => {
      this.captureHandlers.get(handle)?.delete(handler);
    };
  }

  emitCaptureEnded(handle: CaptureHandle): void {
    for (const handler of [...(this.captureHandlers.get(handle) ?? [])]) handler();
  }

  createSource(_handle: CaptureHandle): NodeHandle {
    return Object.freeze({}) as NodeHandle;
  }

  createHighPass(_frequency: number): NodeHandle {
    return Object.freeze({}) as NodeHandle;
  }

  createGain(_value: number): NodeHandle {
    return Object.freeze({}) as NodeHandle;
  }

  createLimiter(_thresholdDb: number): NodeHandle {
    return Object.freeze({}) as NodeHandle;
  }

  createAnalyser(): NodeHandle {
    return Object.freeze({}) as NodeHandle;
  }

  connect(_from: NodeHandle, _to: NodeHandle | 'destination'): void {
    /* 测试不关心图的连接关系 */
  }

  disconnect(_node: NodeHandle): void {
    /* 测试不关心图的连接关系 */
  }

  rampGain(_node: NodeHandle, _value: number, _rampMs: number): void {
    /* 参数斜坡由适配器负责，核心只验证调用时机 */
  }

  setFilterFrequency(_node: NodeHandle, _frequency: number, _rampMs: number): void {
    /* 同上 */
  }

  analyse(_node: NodeHandle, _buffer: Float32Array): { rmsDb: number; peakDb: number } {
    return this.analyseResult;
  }

  schedule(handler: () => void, _intervalMs: number): () => void {
    this.timers.add(handler);
    return () => {
      this.timers.delete(handler);
    };
  }

  /** 手动触发一次所有已注册的定时任务（电平表 / 诊断轮询） */
  tick(): void {
    for (const handler of [...this.timers]) handler();
  }

  get timerCount(): number {
    return this.timers.size;
  }

  async listOutputs(): Promise<OutputHint[]> {
    return this.outputs;
  }

  onDeviceChange(handler: () => void): () => void {
    this.deviceHandlers.add(handler);
    return () => {
      this.deviceHandlers.delete(handler);
    };
  }

  emitDeviceChange(): void {
    for (const handler of [...this.deviceHandlers]) handler();
  }
}
