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
} from '../core/types';
import { LIMITER_ATTACK_S, LIMITER_RATIO } from '../core/params';
import { linearToDb } from '../core/params';

interface CaptureRecord {
  stream: MediaStream;
  track: MediaStreamTrack;
  settings: CaptureSettings;
}

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;
type LatencyContext = AudioContext & { outputLatency?: number };

const BLUETOOTH_LABEL = /bluetooth|蓝牙|airpods|buds|beats|jbl|bose|soundcore|freebuds|wh-\d|wf-\d/i;

function asNode(handle: NodeHandle): AudioNode {
  return handle as unknown as AudioNode;
}

function toHandle(node: AudioNode): NodeHandle {
  return node as unknown as NodeHandle;
}

function numOrNull(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function boolOrNull(value: boolean | undefined): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function toDb(value: number): number {
  const db = linearToDb(value);
  return Number.isFinite(db) ? Math.max(-100, db) : -100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeContextState(state: string): ContextState {
  switch (state) {
    case 'running':
    case 'suspended':
    case 'interrupted':
    case 'closed':
      return state;
    default:
      return 'unknown';
  }
}

/**
 * WebAudioAdapter：唯一直接接触 AudioContext / getUserMedia 的模块。
 * 对外只返回不透明句柄，核心与 UI 都拿不到 AudioNode。
 */
export class WebAudioPlatform implements Platform {
  readonly name = 'web-audio';

  private context: AudioContext | null = null;
  private readonly captures = new Map<CaptureHandle, CaptureRecord>();
  private readonly deviceHandlers = new Set<() => void>();
  private readonly contextHandlers = new Set<(state: ContextState) => void>();
  private deviceListenerAttached = false;
  private contextListenerAttached = false;

  isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function' &&
      this.audioContextCtor() !== null
    );
  }

  isSecureContext(): boolean {
    return typeof window !== 'undefined' && window.isSecureContext === true;
  }

  async ensureContext(): Promise<void> {
    if (!this.context) {
      const Ctor = this.audioContextCtor();
      if (!Ctor) throw new DOMException('Web Audio is not supported', 'NotSupportedError');
      try {
        this.context = new Ctor({ latencyHint: 'interactive', sampleRate: 48000 });
      } catch {
        this.context = new Ctor({ latencyHint: 'interactive' });
      }
      this.contextListenerAttached = false;
    }
    this.attachContextListener();
    if (this.context.state !== 'running') await this.context.resume();
    this.emitContextState();
  }

  async suspendContext(): Promise<void> {
    if (this.context && this.context.state === 'running') await this.context.suspend();
  }

  async closeContext(): Promise<void> {
    const context = this.context;
    this.context = null;
    if (context) {
      if (this.contextListenerAttached) {
        context.removeEventListener('statechange', this.handleContextStateChange);
        this.contextListenerAttached = false;
      }
      if (context.state !== 'closed') await context.close();
    }
    this.emitContextState();
  }

  contextInfo(): ContextInfo {
    const context = this.context;
    if (!context) {
      return { sampleRate: 0, baseLatencyMs: null, outputLatencyMs: null, state: 'closed' };
    }
    try {
      const base = typeof context.baseLatency === 'number' ? context.baseLatency * 1000 : null;
      const output = (context as LatencyContext).outputLatency;
      return {
        sampleRate: context.sampleRate,
        baseLatencyMs: base === null ? null : round1(base),
        outputLatencyMs: typeof output === 'number' ? round1(output * 1000) : null,
        state: normalizeContextState(context.state),
      };
    } catch {
      return { sampleRate: 0, baseLatencyMs: null, outputLatencyMs: null, state: 'unknown' };
    }
  }

  onContextStateChange(handler: (state: ContextState) => void): () => void {
    this.contextHandlers.add(handler);
    return () => {
      this.contextHandlers.delete(handler);
    };
  }

  async openCapture(request: CaptureRequest): Promise<CaptureResult> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new DOMException('getUserMedia is unavailable', 'NotSupportedError');
    }

    const strictAudio: MediaTrackConstraints & { latency?: number } = {
      echoCancellation: request.echoCancellation,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      sampleRate: 48000,
      latency: 0.01,
    };
    if (request.deviceId) strictAudio.deviceId = { exact: request.deviceId };

    let degraded = false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: strictAudio, video: false });
    } catch (error) {
      // 约束不满足时按方案降级一次：放弃 48 kHz / 单声道 / 指定设备的硬约束
      const name = error instanceof Error ? error.name : '';
      const retryable = name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'TypeError';
      if (!retryable) throw error;
      degraded = true;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: request.echoCancellation,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
    }

    const track = stream.getAudioTracks()[0];
    if (!track) {
      for (const item of stream.getTracks()) item.stop();
      throw new DOMException('No audio track in stream', 'NotFoundError');
    }

    const settings = track.getSettings();
    const handle: CaptureHandle = Object.freeze({}) as CaptureHandle;
    const captureSettings: CaptureSettings = {
      sampleRate: numOrNull(settings.sampleRate),
      channelCount: numOrNull(settings.channelCount),
      echoCancellation: boolOrNull(settings.echoCancellation),
      noiseSuppression: boolOrNull(settings.noiseSuppression),
      autoGainControl: boolOrNull(settings.autoGainControl),
      requested: {
        echoCancellation: request.echoCancellation,
        noiseSuppression: false,
        autoGainControl: false,
      },
      deviceLabel: await this.describeInput(settings.deviceId),
      degraded,
    };

    this.captures.set(handle, { stream, track, settings: captureSettings });
    return { handle, settings: captureSettings };
  }

  closeCapture(handle: CaptureHandle): void {
    const record = this.captures.get(handle);
    if (!record) return;
    this.captures.delete(handle);
    for (const track of record.stream.getTracks()) track.stop();
  }

  onCaptureEnded(handle: CaptureHandle, handler: () => void): () => void {
    const record = this.captures.get(handle);
    if (!record) return () => undefined;
    const listener = () => handler();
    record.track.addEventListener('ended', listener);
    return () => record.track.removeEventListener('ended', listener);
  }

  createSource(handle: CaptureHandle): NodeHandle {
    const context = this.requireContext();
    const record = this.captures.get(handle);
    if (!record) throw new DOMException('Capture is not available', 'InvalidStateError');
    return toHandle(context.createMediaStreamSource(record.stream));
  }

  createHighPass(frequency: number): NodeHandle {
    const context = this.requireContext();
    const filter = context.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = frequency;
    filter.Q.value = Math.SQRT1_2;
    return toHandle(filter);
  }

  createGain(value: number): NodeHandle {
    const gain = this.requireContext().createGain();
    gain.gain.value = value;
    return toHandle(gain);
  }

  createLimiter(thresholdDb: number): NodeHandle {
    const limiter = this.requireContext().createDynamicsCompressor();
    limiter.threshold.value = thresholdDb;
    limiter.knee.value = 0;
    limiter.ratio.value = LIMITER_RATIO;
    limiter.attack.value = LIMITER_ATTACK_S;
    limiter.release.value = 0.25;
    return toHandle(limiter);
  }

  createAnalyser(): NodeHandle {
    const analyser = this.requireContext().createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    return toHandle(analyser);
  }

  connect(from: NodeHandle, to: NodeHandle | 'destination'): void {
    const context = this.requireContext();
    const source = asNode(from);
    if (to === 'destination') source.connect(context.destination);
    else source.connect(asNode(to));
  }

  disconnect(node: NodeHandle): void {
    try {
      asNode(node).disconnect();
    } catch {
      /* 已经断开的情况忽略 */
    }
  }

  rampGain(node: NodeHandle, value: number, rampMs: number): void {
    const context = this.requireContext();
    const param = (asNode(node) as GainNode).gain;
    const now = context.currentTime;
    const seconds = Math.max(0, rampMs) / 1000;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    if (seconds === 0) param.setValueAtTime(value, now);
    else param.linearRampToValueAtTime(value, now + seconds);
  }

  setFilterFrequency(node: NodeHandle, frequency: number, rampMs: number): void {
    const context = this.requireContext();
    const param = (asNode(node) as BiquadFilterNode).frequency;
    const now = context.currentTime;
    const seconds = Math.max(0, rampMs) / 1000;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    if (seconds === 0) param.setValueAtTime(frequency, now);
    else param.linearRampToValueAtTime(frequency, now + seconds);
  }

  analyse(node: NodeHandle, buffer: Float32Array): { rmsDb: number; peakDb: number } {
    const analyser = asNode(node) as AnalyserNode;
    analyser.getFloatTimeDomainData(buffer as Float32Array<ArrayBuffer>);
    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < buffer.length; i += 1) {
      const sample = buffer[i];
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSquares += sample * sample;
    }
    return { rmsDb: toDb(Math.sqrt(sumSquares / buffer.length)), peakDb: toDb(peak) };
  }

  schedule(handler: () => void, intervalMs: number): () => void {
    const timer = window.setInterval(handler, intervalMs);
    return () => window.clearInterval(timer);
  }

  async listOutputs(): Promise<OutputHint[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const context = this.contextInfo();
    const latencyHigh = context.outputLatencyMs !== null && context.outputLatencyMs >= 60;
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === 'audiooutput')
      .map((device) => ({
        deviceId: device.deviceId,
        label: device.label || '输出设备（未授权显示名称）',
        suspectedBluetooth:
          BLUETOOTH_LABEL.test(device.label) || (latencyHigh && device.label === ''),
      }));
  }

  onDeviceChange(handler: () => void): () => void {
    if (!navigator.mediaDevices?.addEventListener) return () => undefined;
    this.deviceHandlers.add(handler);
    if (!this.deviceListenerAttached) {
      navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChange);
      this.deviceListenerAttached = true;
    }
    return () => {
      this.deviceHandlers.delete(handler);
      if (this.deviceHandlers.size === 0 && this.deviceListenerAttached) {
        navigator.mediaDevices.removeEventListener('devicechange', this.handleDeviceChange);
        this.deviceListenerAttached = false;
      }
    };
  }

  private readonly handleDeviceChange = (): void => {
    for (const handler of [...this.deviceHandlers]) handler();
  };

  private attachContextListener(): void {
    if (!this.context || this.contextListenerAttached) return;
    this.context.addEventListener('statechange', this.handleContextStateChange);
    this.contextListenerAttached = true;
  }

  private readonly handleContextStateChange = (): void => {
    this.emitContextState();
  };

  private emitContextState(): void {
    if (this.contextHandlers.size === 0) return;
    const state = this.contextInfo().state;
    for (const handler of [...this.contextHandlers]) handler(state);
  }

  private requireContext(): AudioContext {
    if (!this.context) throw new DOMException('AudioContext is not initialized', 'InvalidStateError');
    return this.context;
  }

  private audioContextCtor(): AudioContextCtor | null {
    if (typeof window === 'undefined') return null;
    const legacy = (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
    return window.AudioContext ?? legacy ?? null;
  }

  private async describeInput(deviceId: string | undefined): Promise<string> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const match = devices.find(
        (device) => device.kind === 'audioinput' && device.deviceId === deviceId,
      );
      return match?.label || '系统默认输入设备';
    } catch {
      return '系统默认输入设备';
    }
  }
}
