import type { AudioEngine } from '../core/engine';
import { levelToRatio } from '../core/params';
import { formatLatencyRange } from './latency';
import type {
  Diagnostics,
  EngineError,
  EngineState,
  MeterFrame,
  MonitorMode,
  ParamsSnapshot,
} from '../core/types';

const STATE_LABEL: Record<EngineState, string> = {
  idle: '未开始',
  requesting: '正在请求麦克风',
  ready: '正在建立链路',
  running: '监听中',
  suspended: '已挂起',
  error: '出错',
  disposed: '已释放',
};

const HINT: Record<EngineState, string> = {
  idle: '首次使用会弹出麦克风授权；建议佩戴耳机，避免形成声学反馈。',
  requesting: '等待浏览器授权，请在弹窗中选择「允许」。',
  ready: '正在建立音频链路…',
  running: '正在监听。建议从低音量开始，出现啸叫立即降低主增益。',
  suspended: '浏览器或系统暂停了音频上下文，点击「恢复监听」继续（需要一次用户手势）。',
  error: '启动失败，按上方提示处理后重试。',
  disposed: '音频核心已释放。',
};

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= -99.9) return '−∞';
  if (Math.abs(db) < 0.05) return '0.0';
  return `${db < 0 ? '−' : '+'}${Math.abs(db).toFixed(1)}`;
}

function formatMs(ms: number | null): string {
  return ms === null ? '—' : `${ms.toFixed(1)} ms`;
}

function formatBool(value: boolean | null | undefined): string {
  if (typeof value !== 'boolean') return '—';
  return value ? '开' : '关';
}

function contextLabel(state: string): string {
  const map: Record<string, string> = {
    running: 'running（运行中）',
    suspended: 'suspended（已挂起）',
    closed: 'closed（已关闭）',
    interrupted: 'interrupted（被系统中断）',
  };
  return map[state] ?? state;
}

export function mountApp(engine: AudioEngine): void {
  const status = $('status');
  const statusText = $('statusText');
  const latencyBadge = $('latencyBadge');
  const latencyValue = $('latencyValue');
  const startBtn = $<HTMLButtonElement>('startBtn');
  const startLabel = $('startLabel');
  const startHint = $('startHint');

  const modeBadge = $('modeBadge');
  const gainSlider = $<HTMLInputElement>('gainSlider');
  const gainValue = $('gainValue');
  const gainLimit = $('gainLimit');
  const gainRisk = $('gainRisk');
  const modeNote = $('modeNote');
  const modeInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="monitorMode"]'),
  );
  const boostBlock = $('boostBlock');
  const boostToggle = $<HTMLInputElement>('boostToggle');
  const boostWarn = $('boostWarn');
  const ecBlock = $('ecBlock');
  const ecToggle = $<HTMLInputElement>('ecToggle');
  const boostDialog = $<HTMLDialogElement>('boostDialog');
  const boostConfirmBtn = $<HTMLButtonElement>('boostConfirmBtn');
  const boostCancelBtn = $<HTMLButtonElement>('boostCancelBtn');

  const errorPanel = $('errorPanel');
  const errorCode = $('errorCode');
  const errorTitle = $('errorTitle');
  const errorDetail = $('errorDetail');
  const errorAction = $('errorAction');
  const retryBtn = $<HTMLButtonElement>('retryBtn');

  const inputMeter = $('inputMeter');
  const inputFill = $('inputFill');
  const inputPeak = $('inputPeak');
  const inputDb = $('inputDb');
  const inputPeakText = $('inputPeakText');
  const outputMeter = $('outputMeter');
  const outputFill = $('outputFill');
  const outputDbEl = $('outputDb');
  const clipTag = $('clipTag');

  const bannerEnv = $('bannerEnv');
  const bannerEnvText = $('bannerEnvText');
  const bannerFeedback = $('bannerFeedback');
  const bannerLatency = $('bannerLatency');
  const bannerLatencyText = $('bannerLatencyText');
  const bannerSpeaker = $('bannerSpeaker');
  const bannerSpeakerText = $('bannerSpeakerText');

  const diagNote = $('diagNote');
  const diagSampleRate = $('diagSampleRate');
  const diagCaptureRate = $('diagCaptureRate');
  const diagBaseLatency = $('diagBaseLatency');
  const diagOutputLatency = $('diagOutputLatency');
  const diagRenderLatency = $('diagRenderLatency');
  const diagCaptureLatency = $('diagCaptureLatency');
  const diagEstLatency = $('diagEstLatency');
  const diagContextState = $('diagContextState');
  const diagEC = $('diagEC');
  const diagNS = $('diagNS');
  const diagAGC = $('diagAGC');
  const diagChannels = $('diagChannels');
  const diagDevice = $('diagDevice');
  const diagHighPass = $('diagHighPass');
  const toasts = $('toasts');

  let currentState: EngineState = 'idle';
  let environmentReady = false;
  let heldPeakDb = -100;
  let heldPeakAt = 0;

  function syncStartButton(): void {
    startBtn.disabled = !environmentReady || currentState === 'requesting';
    startBtn.dataset.running = currentState === 'running' ? 'true' : 'false';
    startLabel.textContent =
      currentState === 'running'
        ? '停止监听'
        : currentState === 'suspended'
          ? '恢复监听'
          : currentState === 'requesting'
            ? '正在启动…'
            : '开始监听';
  }

  function renderState(state: EngineState): void {
    currentState = state;
    status.dataset.state = state;
    document.body.dataset.engineState = state;
    statusText.textContent = STATE_LABEL[state];
    startHint.textContent = HINT[state];
    syncStartButton();
    if (state !== 'running') {
      bannerFeedback.hidden = true;
      if (state === 'idle' || state === 'error' || state === 'suspended') {
        heldPeakDb = -100;
        renderMeters(null);
      }
    }
  }

  function renderParams(params: ParamsSnapshot): void {
    const max = params.maxGainDb;
    gainSlider.min = String(params.minGainDb);
    gainSlider.max = String(max);
    gainSlider.value = String(params.gainDb);
    gainValue.textContent = `${formatDb(params.gainDb)} dB`;
    gainLimit.textContent = `安全上限 ${formatDb(max)} dB`;
    gainRisk.hidden = params.gainDb <= 0;
    gainValue.classList.toggle('is-risk', params.gainDb > 0);
    modeBadge.textContent = params.mode === 'speaker' ? '外放模式' : '耳机优先';
    modeNote.textContent =
      params.mode === 'speaker'
        ? params.monitorBoost
          ? '外放增强已开启：上限 +24 dB，请降低系统音量并拉开距离；出现啸叫立即关闭。'
          : '外放默认关闭 EC（音色更接近原声），上限 +18 dB；回声明显时可在下方手动开启 EC。'
        : '耳机模式切断了声学闭环，是首版最安全的用法。';
    boostBlock.hidden = params.mode !== 'speaker';
    boostToggle.checked = params.monitorBoost;
    boostWarn.hidden = !params.monitorBoost;
    ecBlock.hidden = params.mode !== 'speaker';
    ecToggle.checked = params.echoCancellation;
    const percent = ((params.gainDb - params.minGainDb) / (max - params.minGainDb)) * 100;
    gainSlider.style.setProperty('--fill', `${Math.min(100, Math.max(0, percent))}%`);
    for (const input of modeInputs) {
      input.checked = input.value === params.mode;
    }
  }

  function renderDiagnostics(diag: Diagnostics): void {
    const capture = diag.capture;
    diagSampleRate.textContent = diag.sampleRate ? `${diag.sampleRate} Hz` : '—';
    diagCaptureRate.textContent = capture?.sampleRate ? `${capture.sampleRate} Hz` : '—';
    diagBaseLatency.textContent = formatMs(diag.baseLatencyMs);
    diagOutputLatency.textContent =
      diag.outputLatencyMs === null
        ? diag.contextState === 'closed'
          ? '—'
          : '浏览器未提供'
        : formatMs(diag.outputLatencyMs);
    const latencyText = formatLatencyRange(
      diag.renderLatencyMs,
      diag.captureLatencyMinMs,
      diag.captureLatencyMaxMs,
    );
    const hasLatency = diag.renderLatencyMs !== null;
    latencyBadge.dataset.ready = hasLatency ? 'true' : 'false';
    latencyValue.textContent = hasLatency ? `≈ ${latencyText}` : latencyText;
    latencyBadge.title = hasLatency
      ? `端到端延迟估算 ≈ ${latencyText}（渲染 ${formatMs(diag.renderLatencyMs)} + 采集 ${diag.captureLatencyMinMs}–${diag.captureLatencyMaxMs} ms），未含声学传播`
      : '尚未建立音频上下文；开始监听后显示端到端延迟估算，未含声学传播';

    diagEstLatency.textContent = hasLatency ? `${latencyText}（未含实测）` : '—';
    diagRenderLatency.textContent = formatMs(diag.renderLatencyMs);
    diagCaptureLatency.textContent = `${diag.captureLatencyMinMs}–${diag.captureLatencyMaxMs} ms（常量）`;
    diagContextState.textContent = contextLabel(diag.contextState);
    diagEC.textContent = formatBool(capture?.echoCancellation);
    diagNS.textContent = formatBool(capture?.noiseSuppression);
    diagAGC.textContent = formatBool(capture?.autoGainControl);
    diagChannels.textContent = capture?.channelCount ? `${capture.channelCount} 声道` : '—';
    diagDevice.textContent = capture?.deviceLabel ?? '—';
    diagHighPass.textContent = `${diag.highPassHz} Hz`;

    const notes: string[] = [];
    if (capture?.degraded) {
      notes.push('设备拒绝了 48 kHz / 单声道等严格约束，已降级采集；实际参数以上表回读值为准。');
    }
    if (capture?.sampleRate && diag.sampleRate && capture.sampleRate !== diag.sampleRate) {
      notes.push(
        `采集采样率 ${capture.sampleRate} Hz 与音频上下文 ${diag.sampleRate} Hz 不一致，浏览器会隐式重采样，可能增加少量延迟。`,
      );
    }
    if (diag.estimatedLatencyMs !== null && diag.estimatedLatencyMs > 80) {
      notes.push('估算延迟偏高，优先改用有线耳机/扬声器；蓝牙设备无法通过软件降低延迟。');
    }
    if (capture === null) {
      notes.push('尚未开始监听，采集约束与采集采样率暂不可用。');
    }
    diagNote.textContent =
      notes.length > 0
        ? notes.join(' ')
        : '约束是「请求」不是「保证」，以上为 track.getSettings() 回读的实际值；outputLatency 部分浏览器不提供。';
    diagNote.classList.toggle(
      'is-warn',
      Boolean(capture?.degraded) ||
        (capture?.sampleRate != null &&
          diag.sampleRate != null &&
          capture.sampleRate !== diag.sampleRate) ||
        (diag.estimatedLatencyMs !== null && diag.estimatedLatencyMs > 80),
    );

    const blocked = !diag.secureContext || !diag.supported;
    bannerEnv.hidden = !blocked;
    if (blocked) {
      bannerEnvText.textContent = !diag.secureContext
        ? '当前页面不是安全上下文。请通过 https 或 localhost 访问，浏览器才会开放麦克风。'
        : '当前浏览器不支持 Web Audio 或 getUserMedia，请更换近两年的 Chrome / Edge / Firefox / Safari。';
    }

    environmentReady = !blocked;
    syncStartButton();

    bannerLatency.hidden = !diag.latencyRisk;
    if (diag.latencyRisk) {
      bannerLatencyText.textContent = diag.bluetoothSuspected
        ? '检测到蓝牙输出设备或高延迟输出（outputLatency 偏高）。蓝牙端到端延迟通常 100–300 ms，建议改用有线耳机。'
        : `检测到输出延迟偏高（outputLatency ${formatMs(diag.outputLatencyMs)}），监听可能有拖尾。`;
    }

    bannerSpeaker.hidden = diag.mode !== 'speaker';
    if (diag.mode === 'speaker') {
      const ec = capture?.echoCancellation;
      if (diag.monitorBoost) {
        bannerSpeakerText.textContent =
          '外放增强已开启（上限 +24 dB），啸叫风险显著升高。请把系统音量降到 50% 以下、让扬声器与麦克风保持 1.5 m 以上；出现啸叫立即关闭增强或改用耳机。';
      } else if (diag.echoCancellation && ec === false) {
        bannerSpeakerText.textContent =
          '已请求开启回声消除，但设备未接受（实际仍关闭）。请保持 1.5 m 以上距离，或改用耳机。';
      } else if (ec === true) {
        bannerSpeakerText.textContent =
          '回声消除已开启（会压低声量、音色发闷并略增延迟）。请让麦克风与扬声器保持 1.5 m 以上，仍建议戴耳机。';
      } else if (ec === false) {
        bannerSpeakerText.textContent =
          '外放默认关闭回声消除，声音更接近原声，但更容易啸叫。请保持 1.5 m 以上距离；回声明显时可手动开启 EC。';
      } else {
        bannerSpeakerText.textContent =
          '外放默认关闭 EC，上限 +18 dB。请让麦克风与扬声器保持 1.5 m 以上，仍建议戴耳机。';
      }
    }
  }

  function renderMeters(frame: MeterFrame | null): void {
    const inputDbValue = frame ? frame.inputDb : -100;
    const inputPeakDb = frame ? frame.inputPeakDb : -100;
    const outputDbValue = frame ? frame.outputDb : -100;

    if (frame) {
      const boundedPeak = Math.min(0, inputPeakDb);
      if (boundedPeak >= heldPeakDb) {
        heldPeakDb = boundedPeak;
        heldPeakAt = frame.at;
      } else if (frame.at - heldPeakAt > 1200) {
        heldPeakDb = Math.max(boundedPeak, heldPeakDb - 0.6);
      }
    }

    const inputRatio = levelToRatio(inputDbValue);
    const peakRatio = levelToRatio(heldPeakDb);
    const outputRatio = levelToRatio(outputDbValue);

    inputFill.style.clipPath = `inset(0 ${Math.round((1 - inputRatio) * 100)}% 0 0)`;
    outputFill.style.clipPath = `inset(0 ${Math.round((1 - outputRatio) * 100)}% 0 0)`;
    inputPeak.style.left = `${Math.round(peakRatio * 100)}%`;
    inputMeter.classList.toggle('has-peak', heldPeakDb > -60);
    inputMeter.classList.toggle('is-hot', inputPeakDb >= -3);
    inputMeter.setAttribute('aria-valuenow', Math.max(-60, inputDbValue).toFixed(0));
    outputMeter.setAttribute('aria-valuenow', Math.max(-60, outputDbValue).toFixed(0));

    inputDb.textContent = `${formatDb(inputDbValue)} dBFS`;
    inputPeakText.textContent = `峰值 ${formatDb(heldPeakDb)} dBFS`;
    outputDbEl.textContent = `${formatDb(outputDbValue)} dBFS`;
    clipTag.hidden = !frame?.clipping;

    bannerFeedback.hidden = !frame?.feedbackRisk;
  }

  function renderError(error: EngineError | null): void {
    errorPanel.hidden = error === null;
    if (!error) return;
    errorCode.textContent = error.code;
    errorTitle.textContent = error.title;
    errorDetail.textContent = error.detail;
    errorAction.textContent = error.action;
    retryBtn.hidden = !error.retryable;
  }

  function showToast(title: string, detail: string): void {
    while (toasts.children.length >= 3) toasts.firstElementChild?.remove();
    const toast = document.createElement('div');
    toast.className = 'toast';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const paragraph = document.createElement('p');
    paragraph.textContent = detail;
    toast.append(strong, paragraph);
    toasts.append(toast);
    window.setTimeout(() => {
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 220);
    }, 5200);
  }

  const initial = engine.getDiagnostics();
  renderState(initial.state);
  renderParams({
    mode: initial.mode,
    monitorBoost: initial.monitorBoost,
    echoCancellation: initial.echoCancellation,
    gainDb: initial.gainDb,
    maxGainDb: initial.maxGainDb,
    minGainDb: -40,
  });
  renderDiagnostics(initial);
  renderError(null);
  renderMeters(null);

  startBtn.addEventListener('click', () => {
    if (currentState === 'running') {
      void engine.stop();
    } else if (currentState === 'suspended') {
      void engine.resume();
    } else {
      void engine.start();
    }
  });

  retryBtn.addEventListener('click', () => {
    renderError(null);
    void engine.start();
  });

  gainSlider.addEventListener('input', () => {
    engine.setGain(Number(gainSlider.value));
  });

  for (const input of modeInputs) {
    input.addEventListener('change', () => {
      if (input.checked) void engine.setMonitorMode(input.value as MonitorMode);
    });
  }

  boostToggle.addEventListener('change', () => {
    if (!boostToggle.checked) {
      engine.setMonitorBoost(false);
      return;
    }
    // 先恢复视觉状态，用户确认后再真正开启
    boostToggle.checked = false;
    if (typeof boostDialog.showModal === 'function') {
      boostDialog.showModal();
    } else {
      engine.setMonitorBoost(true);
    }
  });

  boostConfirmBtn.addEventListener('click', () => {
    boostDialog.close();
    engine.setMonitorBoost(true);
  });

  boostCancelBtn.addEventListener('click', () => {
    boostDialog.close();
  });

  ecToggle.addEventListener('change', () => {
    void engine.setEchoCancellation(ecToggle.checked);
  });

  engine.on('state', ({ state }) => renderState(state));
  engine.on('params', renderParams);
  engine.on('diagnostics', renderDiagnostics);
  engine.on('meters', renderMeters);
  engine.on('error', renderError);
  engine.on('notice', (notice) => showToast(notice.title, notice.detail));

  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) engine.dispose();
  });
}
