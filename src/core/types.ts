/**
 * 音频核心对外契约。
 * 本目录不得 import 任何 UI 框架、DOM 查询或 AudioContext 具体类型；
 * 平台能力一律通过 Platform 注入。
 */

export type EngineState =
  | 'idle'
  | 'requesting'
  | 'ready'
  | 'running'
  | 'suspended'
  | 'error'
  | 'disposed';

export type MonitorMode = 'headphone' | 'speaker';

export type ErrorCode =
  | 'PERMISSION_DENIED'
  | 'NO_DEVICE'
  | 'DEVICE_BUSY'
  | 'CONSTRAINT_UNSATISFIED'
  | 'ABORTED'
  | 'INSECURE_CONTEXT'
  | 'UNSUPPORTED_BROWSER'
  | 'DEVICE_LOST'
  | 'UNKNOWN';

export interface EngineError {
  code: ErrorCode;
  title: string;
  detail: string;
  action: string;
  retryable: boolean;
  cause?: string;
}

export interface MeterFrame {
  inputDb: number;
  inputPeakDb: number;
  outputDb: number;
  outputPeakDb: number;
  clipping: boolean;
  feedbackRisk: boolean;
  at: number;
}

/** 采集侧回读的实际约束（getSettings 结果，非请求值） */
export interface CaptureSettings {
  sampleRate: number | null;
  channelCount: number | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  deviceLabel: string;
  /** 浏览器拒绝了严格约束、已自动降级 */
  degraded: boolean;
}

export type ContextState = 'running' | 'suspended' | 'interrupted' | 'closed' | 'unknown';

export interface ContextInfo {
  sampleRate: number;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  state: ContextState;
}

export interface OutputHint {
  label: string;
  suspectedBluetooth: boolean;
  deviceId: string;
}

export interface Diagnostics {
  state: EngineState;
  mode: MonitorMode;
  monitorBoost: boolean;
  supported: boolean;
  secureContext: boolean;
  sampleRate: number | null;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  /** 渲染侧估算：baseLatency + outputLatency */
  renderLatencyMs: number | null;
  /** 采集侧固定附加延迟估算区间（常量，未实测） */
  captureLatencyMinMs: number;
  captureLatencyMaxMs: number;
  /** 端到端估算中值，未含实测 */
  estimatedLatencyMs: number | null;
  capture: CaptureSettings | null;
  contextState: ContextState;
  echoCancellation: boolean;
  bluetoothSuspected: boolean;
  latencyRisk: boolean;
  gainDb: number;
  maxGainDb: number;
  /** 增益实现度：实测输出 dBFS − 实测输入 dBFS − 设定增益；样本不足时为 null */
  gainAccuracyDb: number | null;
  /** 5 分钟增益漂移：当前增益 − 用户最后一次设定值（非用户操作变化） */
  gainDriftDb: number;
  limiterEnabled: boolean;
  highPassHz: number;
}

export interface ParamsSnapshot {
  mode: MonitorMode;
  monitorBoost: boolean;
  echoCancellation: boolean;
  gainDb: number;
  maxGainDb: number;
  minGainDb: number;
}

export type NoticeCode =
  | 'GAIN_LIMITED'
  | 'FEEDBACK_GUARD'
  | 'MODE_SPEAKER'
  | 'MODE_EC_FAILED'
  | 'MONITOR_BOOST_ON'
  | 'MONITOR_BOOST_OFF'
  | 'OUTPUT_CHANGED'
  | 'CAPTURE_RECOVERED'
  | 'CONSTRAINT_DEGRADED';

export interface EngineNotice {
  code: NoticeCode;
  title: string;
  detail: string;
  at: number;
}

export interface EngineEventMap {
  state: { state: EngineState; previous: EngineState };
  meters: MeterFrame;
  params: ParamsSnapshot;
  diagnostics: Diagnostics;
  error: EngineError | null;
  notice: EngineNotice;
}

export interface CaptureRequest {
  deviceId?: string;
  echoCancellation: boolean;
  monitorMode: MonitorMode;
}

declare const nodeBrand: unique symbol;
/** 不透明句柄：核心与 UI 都拿不到 AudioNode */
export interface NodeHandle {
  readonly [nodeBrand]: 'audio-node';
}

declare const captureBrand: unique symbol;
export interface CaptureHandle {
  readonly [captureBrand]: 'capture';
}

export interface CaptureResult {
  handle: CaptureHandle;
  settings: CaptureSettings;
}

export interface Platform {
  readonly name: string;
  isSupported(): boolean;
  isSecureContext(): boolean;

  ensureContext(): Promise<void>;
  suspendContext(): Promise<void>;
  closeContext(): Promise<void>;
  contextInfo(): ContextInfo;
  onContextStateChange(handler: (state: ContextState) => void): () => void;

  openCapture(request: CaptureRequest): Promise<CaptureResult>;
  closeCapture(handle: CaptureHandle): void;
  onCaptureEnded(handle: CaptureHandle, handler: () => void): () => void;

  createSource(handle: CaptureHandle): NodeHandle;
  createHighPass(frequency: number): NodeHandle;
  createGain(value: number): NodeHandle;
  createLimiter(thresholdDb: number): NodeHandle;
  createAnalyser(): NodeHandle;

  connect(from: NodeHandle, to: NodeHandle | 'destination'): void;
  disconnect(node: NodeHandle): void;
  rampGain(node: NodeHandle, value: number, rampMs: number): void;
  setFilterFrequency(node: NodeHandle, frequency: number, rampMs: number): void;

  analyse(node: NodeHandle, buffer: Float32Array): { rmsDb: number; peakDb: number };
  schedule(handler: () => void, intervalMs: number): () => void;
  listOutputs(): Promise<OutputHint[]>;
  onDeviceChange(handler: () => void): () => void;
}

export interface EngineOptions {
  platform: Platform;
  onEvent?: <K extends keyof EngineEventMap>(event: K, payload: EngineEventMap[K]) => void;
}
