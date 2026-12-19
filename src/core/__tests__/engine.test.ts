import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEngine, type AudioEngine } from '../engine';
import type {
  CaptureResult,
  EngineError,
  EngineNotice,
  EngineState,
  MeterFrame,
  ParamsSnapshot,
} from '../types';
import { FakePlatform, flush } from './fake-platform';

interface Harness {
  platform: FakePlatform;
  engine: AudioEngine;
  states: EngineState[];
  notices: EngineNotice[];
  params: ParamsSnapshot[];
  meters: MeterFrame[];
  errors: Array<EngineError | null>;
}

const engines: AudioEngine[] = [];

function setup(): Harness {
  const platform = new FakePlatform();
  const engine = createEngine({ platform });
  engines.push(engine);

  const harness: Harness = {
    platform,
    engine,
    states: [],
    notices: [],
    params: [],
    meters: [],
    errors: [],
  };

  engine.on('state', (event) => harness.states.push(event.state));
  engine.on('notice', (notice) => harness.notices.push(notice));
  engine.on('params', (params) => harness.params.push(params));
  engine.on('meters', (frame) => harness.meters.push(frame));
  engine.on('error', (error) => harness.errors.push(error));

  return harness;
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  vi.useRealTimers();
});

describe('状态机迁移', () => {
  it('start 依次进入 requesting / ready / running，stop 回到 idle 并释放采集', async () => {
    const { engine, platform, states } = setup();

    expect(engine.getDiagnostics().state).toBe('idle');
    await engine.start();
    expect(states).toEqual(['requesting', 'ready', 'running']);
    expect(engine.getDiagnostics().capture?.deviceLabel).toBe('Fake Mic');
    expect(platform.openCaptureCalls).toHaveLength(1);

    await engine.stop();
    expect(states).toEqual(['requesting', 'ready', 'running', 'idle']);
    expect(platform.closedCaptures).toHaveLength(1);
    expect(engine.getDiagnostics().capture).toBeNull();
    expect(platform.timerCount).toBe(0);
  });

  it('重复 start 幂等，不会重复申请采集', async () => {
    const { engine, platform } = setup();
    await engine.start();
    await engine.start();
    expect(platform.openCaptureCalls).toHaveLength(1);
  });

  it('dispose 后拒绝启动，且状态为 disposed', async () => {
    const { engine } = setup();
    engine.dispose();
    await expect(engine.start()).rejects.toMatchObject({ code: 'UNKNOWN' });
    expect(engine.getDiagnostics().state).toBe('disposed');
  });
});

describe('错误归一', () => {
  it('NotFoundError → NO_DEVICE 并进入 error', async () => {
    const { engine, platform, errors } = setup();
    platform.openCaptureImpl = async () => {
      const error = new Error('Requested device not found');
      error.name = 'NotFoundError';
      throw error;
    };

    await engine.start();
    expect(engine.getDiagnostics().state).toBe('error');
    expect(errors.at(-1)).toMatchObject({ code: 'NO_DEVICE', retryable: true });
  });

  it('非安全上下文阻断启动', async () => {
    const { engine, platform, errors } = setup();
    platform.secure = false;
    await engine.start();
    expect(errors.at(-1)?.code).toBe('INSECURE_CONTEXT');
    expect(engine.getDiagnostics().state).toBe('error');
    expect(platform.openCaptureCalls).toHaveLength(0);
  });

  it('不支持的浏览器阻断启动', async () => {
    const { engine, platform, errors } = setup();
    platform.supported = false;
    await engine.start();
    expect(errors.at(-1)?.code).toBe('UNSUPPORTED_BROWSER');
  });

  it('设备被占用归一到 DEVICE_BUSY', async () => {
    const { engine, platform, errors } = setup();
    platform.openCaptureImpl = async () => {
      const error = new Error('Device in use');
      error.name = 'NotReadableError';
      throw error;
    };
    await engine.start();
    expect(errors.at(-1)?.code).toBe('DEVICE_BUSY');
  });
});

describe('增益与反馈守卫', () => {
  it('按模式夹紧增益并发出 GAIN_LIMITED', async () => {
    const { engine, notices } = setup();
    await engine.start();

    engine.setGain(99);
    expect(engine.getDiagnostics().gainDb).toBe(6);
    expect(notices.map((notice) => notice.code)).toContain('GAIN_LIMITED');

    engine.setGain(-99);
    expect(engine.getDiagnostics().gainDb).toBe(-40);

    await engine.setMonitorMode('speaker');
    expect(notices.map((notice) => notice.code)).toContain('MODE_SPEAKER');
    expect(engine.getDiagnostics().maxGainDb).toBe(18);
    expect(engine.getDiagnostics().highPassHz).toBe(80);

    engine.setGain(99);
    expect(engine.getDiagnostics().gainDb).toBe(18);
  });

  it('持续高电平只提示，不自动扣增益', async () => {
    vi.useFakeTimers();
    const { engine, platform, notices, meters } = setup();
    platform.analyseResult = { rmsDb: -3, peakDb: -2 };

    await engine.start();
    const before = engine.getDiagnostics().gainDb;
    for (let index = 0; index < 40; index += 1) {
      vi.advanceTimersByTime(33);
      platform.tick();
    }

    expect(meters.at(-1)?.feedbackRisk).toBe(true);
    expect(engine.getDiagnostics().gainDb).toBe(before);
    expect(notices.map((notice) => notice.code)).toContain('FEEDBACK_GUARD');
  });

  it('电平低于阈值时不误触发守卫', async () => {
    vi.useFakeTimers();
    const { engine, platform, notices } = setup();
    platform.analyseResult = { rmsDb: -30, peakDb: -24 };

    await engine.start();
    for (let index = 0; index < 40; index += 1) {
      vi.advanceTimersByTime(33);
      platform.tick();
    }

    expect(engine.getDiagnostics().gainDb).toBe(-6);
    expect(notices.map((notice) => notice.code)).not.toContain('FEEDBACK_GUARD');
  });
});

describe('token 竞态', () => {
  it('start 进行中 stop，迟到的采集结果会被关闭且不进入 running', async () => {
    const { engine, platform, states } = setup();
    let resolveCapture: ((result: CaptureResult) => void) | null = null;
    platform.openCaptureImpl = () =>
      new Promise<CaptureResult>((resolve) => {
        resolveCapture = resolve;
      });

    const startPromise = engine.start();
    await flush();
    expect(platform.openCaptureCalls).toHaveLength(1);

    await engine.stop();
    const late = platform.createCaptureResult();
    resolveCapture!(late);
    await startPromise;

    expect(engine.getDiagnostics().state).toBe('idle');
    expect(platform.closedCaptures).toContain(late.handle);
    expect(states).not.toContain('running');
  });

  it('stop 后旧的采集结束事件不再触发恢复', async () => {
    const { engine, platform } = setup();
    await engine.start();
    const handle = platform.lastCaptureHandle!;
    await engine.stop();

    platform.emitCaptureEnded(handle);
    await flush();

    expect(platform.openCaptureCalls).toHaveLength(1);
    expect(engine.getDiagnostics().state).toBe('idle');
  });
});

describe('挂起自愈', () => {
  it('上下文 suspended 时真正进入 suspended，resume 后增益与诊断延续', async () => {
    const { engine, platform, states } = setup();
    await engine.start();
    engine.setGain(-12);
    const gainBefore = engine.getDiagnostics().gainDb;

    platform.allowResume = false;
    platform.setContextState('suspended');

    expect(states).toContain('suspended');
    expect(engine.getDiagnostics().state).toBe('suspended');
    expect(engine.getDiagnostics().contextState).toBe('suspended');
    expect(engine.getDiagnostics().capture?.deviceLabel).toBe('Fake Mic');
    expect(engine.getDiagnostics().gainDb).toBe(gainBefore);
    expect(platform.timerCount).toBe(0);

    platform.allowResume = true;
    await expect(engine.resume()).resolves.toBe(true);
    expect(engine.getDiagnostics().state).toBe('running');
    expect(engine.getDiagnostics().gainDb).toBe(gainBefore);
    expect(platform.closedCaptures).toHaveLength(0);
  });

  it('即便浏览器允许恢复，也不会自动恢复，必须用户手势 resume', async () => {
    const { engine, platform, states } = setup();
    await engine.start();

    platform.allowResume = true;
    platform.setContextState('suspended');
    await flush();

    expect(states).toContain('suspended');
    expect(states.at(-1)).toBe('suspended');
    expect(engine.getDiagnostics().state).toBe('suspended');

    // 上下文自行回到 running 也不得触发状态自动前进（F-8.1-02）
    platform.setContextState('running');
    expect(engine.getDiagnostics().state).toBe('suspended');

    await expect(engine.resume()).resolves.toBe(true);
    expect(engine.getDiagnostics().state).toBe('running');
  });

  it('interrupted 状态同样进入 suspended，并保留可恢复入口', async () => {
    const { engine, platform } = setup();
    await engine.start();
    platform.allowResume = false;
    platform.setContextState('interrupted');

    expect(engine.getDiagnostics().state).toBe('suspended');
    expect(engine.getDiagnostics().contextState).toBe('interrupted');

    platform.allowResume = true;
    await expect(engine.resume()).resolves.toBe(true);
    expect(engine.getDiagnostics().state).toBe('running');
  });

  it('挂起时调用 start 等价于恢复，不会重建采集', async () => {
    const { engine, platform } = setup();
    await engine.start();
    platform.allowResume = false;
    platform.setContextState('suspended');
    const callsBefore = platform.openCaptureCalls.length;

    platform.allowResume = true;
    await engine.start();

    expect(engine.getDiagnostics().state).toBe('running');
    expect(platform.openCaptureCalls).toHaveLength(callsBefore);
  });
});

describe('外放增强', () => {
  it('耳机模式忽略增强请求，上限仍为 +6 dB', () => {
    const { engine } = setup();

    engine.setMonitorBoost(true);

    expect(engine.getDiagnostics().monitorBoost).toBe(false);
    expect(engine.getDiagnostics().maxGainDb).toBe(6);
  });

  it('增强开关切换上限 +18 / +24 dB，并把当前增益夹紧', async () => {
    const { engine, notices, params } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');
    expect(engine.getDiagnostics().maxGainDb).toBe(18);
    expect(engine.getDiagnostics().gainDb).toBe(0);

    engine.setMonitorBoost(true);
    expect(engine.getDiagnostics().monitorBoost).toBe(true);
    expect(engine.getDiagnostics().maxGainDb).toBe(24);
    expect(params.at(-1)).toMatchObject({ monitorBoost: true, maxGainDb: 24 });

    engine.setGain(99);
    expect(engine.getDiagnostics().gainDb).toBe(24);
    expect(notices.map((notice) => notice.code)).toContain('MONITOR_BOOST_ON');

    engine.setMonitorBoost(false);
    expect(engine.getDiagnostics().monitorBoost).toBe(false);
    expect(engine.getDiagnostics().maxGainDb).toBe(18);
    expect(engine.getDiagnostics().gainDb).toBe(18);
    expect(notices.map((notice) => notice.code)).toContain('MONITOR_BOOST_OFF');
  });

  it('普通档对 −5 dBFS 持续电平不告警，增强档更早提示但不改增益', async () => {
    vi.useFakeTimers();
    const normal = setup();
    normal.platform.analyseResult = { rmsDb: -8, peakDb: -5 };
    await normal.engine.start();
    await normal.engine.setMonitorMode('speaker');
    for (let index = 0; index < 20; index += 1) {
      vi.advanceTimersByTime(33);
      normal.platform.tick();
    }
    expect(normal.meters.at(-1)?.feedbackRisk).toBe(false);
    expect(normal.engine.getDiagnostics().gainDb).toBe(0);
    expect(normal.notices.map((notice) => notice.code)).not.toContain('FEEDBACK_GUARD');

    const boost = setup();
    boost.platform.analyseResult = { rmsDb: -8, peakDb: -5 };
    await boost.engine.start();
    await boost.engine.setMonitorMode('speaker');
    boost.engine.setMonitorBoost(true);
    for (let index = 0; index < 20; index += 1) {
      vi.advanceTimersByTime(33);
      boost.platform.tick();
    }
    expect(boost.meters.at(-1)?.feedbackRisk).toBe(true);
    expect(boost.engine.getDiagnostics().gainDb).toBe(0);
    const guardNotice = boost.notices.find((notice) => notice.code === 'FEEDBACK_GUARD');
    expect(guardNotice?.detail).toContain('不会自动降低增益');
  });

  it('切回耳机时自动关闭增强并恢复上限', async () => {
    const { engine, notices } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');
    engine.setMonitorBoost(true);
    engine.setGain(0);

    await engine.setMonitorMode('headphone');

    expect(engine.getDiagnostics().monitorBoost).toBe(false);
    expect(engine.getDiagnostics().maxGainDb).toBe(6);
    expect(engine.getDiagnostics().gainDb).toBe(0);
    expect(notices.map((notice) => notice.code)).toContain('MONITOR_BOOST_OFF');
  });

  it('停止监听会关闭增强档并夹回标准上限', async () => {
    const { engine } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');
    engine.setMonitorBoost(true);
    engine.setGain(24);

    await engine.stop();

    const diag = engine.getDiagnostics();
    expect(diag.state).toBe('idle');
    expect(diag.monitorBoost).toBe(false);
    expect(diag.maxGainDb).toBe(18);
    expect(diag.gainDb).toBe(18);
  });

  it('从挂起恢复后增强自动关闭，需重新确认', async () => {    const { engine, platform, notices } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');
    engine.setMonitorBoost(true);
    engine.setGain(21);

    platform.allowResume = false;
    platform.setContextState('suspended');
    platform.allowResume = true;
    await expect(engine.resume()).resolves.toBe(true);

    const diag = engine.getDiagnostics();
    expect(diag.state).toBe('running');
    expect(diag.monitorBoost).toBe(false);
    expect(diag.maxGainDb).toBe(18);
    expect(diag.gainDb).toBe(18);
    expect(notices.map((notice) => notice.code)).toContain('MONITOR_BOOST_OFF');
  });
});

describe('增益健康度', () => {
  it('5 分钟窗口未满时漂移为 null，满窗口后输出极差', async () => {
    vi.useFakeTimers();
    const { engine, platform } = setup();
    platform.analyseResult = { rmsDb: -30, peakDb: -20 };

    await engine.start();
    await engine.setMonitorMode('speaker');
    for (let index = 0; index < 10; index += 1) {
      vi.advanceTimersByTime(33);
      platform.tick();
    }

    const early = engine.getDiagnostics();
    expect(early.gainAccuracyDb).not.toBeNull();
    expect(early.gainDriftDb).toBeNull();
    expect(early.gainDriftElapsedMs).toBeGreaterThan(0);
    expect(early.gainDriftElapsedMs).toBeLessThan(5 * 60 * 1000);

    for (let index = 0; index < 160; index += 1) {
      vi.advanceTimersByTime(2000);
      platform.tick();
    }

    const full = engine.getDiagnostics();
    expect(full.gainDriftElapsedMs).toBe(5 * 60 * 1000);
    expect(full.gainDriftDb).toBe(0);
  });

  it('用户改增益会重置漂移窗口', async () => {
    vi.useFakeTimers();
    const { engine, platform } = setup();
    await engine.start();
    for (let index = 0; index < 20; index += 1) {
      vi.advanceTimersByTime(2000);
      platform.tick();
    }
    expect(engine.getDiagnostics().gainDriftElapsedMs).toBeGreaterThan(0);

    engine.setGain(-20);
    expect(engine.getDiagnostics().gainDriftElapsedMs).toBe(0);
    expect(engine.getDiagnostics().gainDriftDb).toBeNull();
  });

  it('诊断同时暴露采集请求值与实际值', async () => {
    const { engine } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');

    const before = engine.getDiagnostics().capture;
    expect(before?.requested).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });

    await engine.setEchoCancellation(true);
    const after = engine.getDiagnostics().capture;
    expect(after?.requested.echoCancellation).toBe(true);
    expect(after?.echoCancellation).toBe(true);
  });

  it('outputLatency 缺失时降级为区间', async () => {
    const { engine, platform } = setup();
    platform.baseLatencyMs = 10;
    platform.outputLatencyMs = null;

    await engine.start();
    const diag = engine.getDiagnostics();
    expect(diag.latencyDegraded).toBe(true);
    expect(diag.outputLatencyMs).toBeNull();
    expect(diag.estimatedLatencyMinMs).toBe(40);
    expect(diag.estimatedLatencyMaxMs).toBe(55);
  });

  it('设备变化时刷新输出提示并发出 OUTPUT_CHANGED', async () => {
    const { engine, platform, notices } = setup();
    platform.outputs = [{ deviceId: 'a', label: 'Speaker', suspectedBluetooth: false }];
    await engine.start();
    await flush();

    platform.outputs = [{ deviceId: 'b', label: 'BT Speaker', suspectedBluetooth: true }];
    platform.emitDeviceChange();
    await flush();
    await flush();

    expect(notices.map((notice) => notice.code)).toContain('OUTPUT_CHANGED');
    expect(engine.getDiagnostics().bluetoothSuspected).toBe(true);
  });
});

describe('Gate 1 参数', () => {
  it('外放默认 0 dB、上限 +18 dB，切外放不会自动开启 EC', async () => {
    const { engine, platform } = setup();
    await engine.start();
    expect(platform.openCaptureCalls[0].echoCancellation).toBe(false);

    await engine.setMonitorMode('speaker');

    expect(engine.getDiagnostics().gainDb).toBe(0);
    expect(engine.getDiagnostics().maxGainDb).toBe(18);
    expect(engine.getDiagnostics().highPassHz).toBe(80);
    expect(engine.getDiagnostics().echoCancellation).toBe(false);
    // 姿势变化必须重建采集链路（即使 EC 请求值未变）
    expect(platform.openCaptureCalls).toHaveLength(2);
    expect(platform.openCaptureCalls.at(-1)?.monitorMode).toBe('speaker');
  });

  it('外放切回耳机同样重建采集并关闭 EC 请求', async () => {
    const { engine, platform } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');
    await engine.setEchoCancellation(true);
    const before = platform.openCaptureCalls.length;

    await engine.setMonitorMode('headphone');

    expect(platform.openCaptureCalls).toHaveLength(before + 1);
    expect(platform.openCaptureCalls.at(-1)?.monitorMode).toBe('headphone');
    expect(platform.openCaptureCalls.at(-1)?.echoCancellation).toBe(false);
  });

  it('EC 可按需开启和关闭，并回读实际采集约束', async () => {
    const { engine, platform } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');

    await engine.setEchoCancellation(true);
    expect(platform.openCaptureCalls).toHaveLength(3);
    expect(platform.openCaptureCalls.at(-1)?.echoCancellation).toBe(true);
    expect(engine.getDiagnostics().echoCancellation).toBe(true);
    expect(engine.getDiagnostics().capture?.echoCancellation).toBe(true);

    await engine.setEchoCancellation(false);
    expect(platform.openCaptureCalls).toHaveLength(4);
    expect(platform.openCaptureCalls.at(-1)?.echoCancellation).toBe(false);
    expect(engine.getDiagnostics().capture?.echoCancellation).toBe(false);
  });

  it('延迟诊断分列渲染估算与采集常量区间', () => {
    const { engine } = setup();
    const diag = engine.getDiagnostics();

    expect(diag.renderLatencyMs).toBe(40);
    expect(diag.captureLatencyMinMs).toBe(30);
    expect(diag.captureLatencyMaxMs).toBe(45);
    expect(diag.estimatedLatencyMs).toBe(77.5);
  });

  it('空闲时切到外放也应用 0 dB 默认值', async () => {
    const { engine } = setup();
    await engine.setMonitorMode('speaker');
    expect(engine.getDiagnostics().gainDb).toBe(0);
    expect(engine.getDiagnostics().highPassHz).toBe(80);
  });
});

describe('模式切换与通知码', () => {
  it('开启 EC 重新申请失败时恢复原设置并发出 MODE_EC_FAILED', async () => {
    const { engine, platform, notices } = setup();
    await engine.start();
    await engine.setMonitorMode('speaker');

    platform.openCaptureImpl = async () => {
      const error = new Error('permission denied');
      error.name = 'NotAllowedError';
      throw error;
    };

    await engine.setEchoCancellation(true);

    expect(engine.getDiagnostics().mode).toBe('speaker');
    expect(engine.getDiagnostics().echoCancellation).toBe(false);
    expect(engine.getDiagnostics().state).toBe('running');
    expect(notices.map((notice) => notice.code)).toContain('MODE_EC_FAILED');
  });

  it('采集约束降级时发出 CONSTRAINT_DEGRADED', async () => {
    const { engine, platform, notices } = setup();
    platform.degraded = true;

    await engine.start();

    expect(notices.map((notice) => notice.code)).toContain('CONSTRAINT_DEGRADED');
    expect(engine.getDiagnostics().capture?.degraded).toBe(true);
  });

  it('设备中断后自动恢复采集并发出 CAPTURE_RECOVERED', async () => {
    const { engine, platform, notices } = setup();
    await engine.start();
    const first = platform.lastCaptureHandle!;

    platform.emitCaptureEnded(first);
    await flush();

    expect(platform.openCaptureCalls).toHaveLength(2);
    expect(platform.closedCaptures).toContain(first);
    expect(notices.map((notice) => notice.code)).toContain('CAPTURE_RECOVERED');
    expect(engine.getDiagnostics().state).toBe('running');
  });
});
