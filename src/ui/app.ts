import type { AudioEngine } from '../core/engine';
import { levelToRatio } from '../core/params';
import {
  formatLatencyBadgeRange,
  formatLatencyBadgeValue,
  formatLatencyEstimate,
  latencyTier,
} from './latency';
import type {
  Diagnostics,
  EngineError,
  EngineState,
  ErrorCode,
  MeterFrame,
  MonitorMode,
  ParamsSnapshot,
} from '../core/types';

const STATE_LABEL: Record<EngineState, string> = {
  idle: '未开始',
  requesting: '正在请求麦克风',
  ready: '正在建立链路',
  running: '监听中',
  suspended: '已暂停',
  error: '启动失败',
  disposed: '已释放',
};

interface ErrorCopy {
  title: string;
  desc: string;
  paths: Array<[string, string]>;
  hint: string;
  retry: boolean;
}

const ERROR_COPY: Record<ErrorCode, ErrorCopy> = {
  PERMISSION_DENIED: {
    title: '麦克风权限被拒绝',
    desc: '浏览器没有把麦克风交给页面。点「重试」会再次弹出系统授权框。',
    paths: [
      ['iPhone / iPad', '设置 › Safari › 麦克风'],
      ['Android', 'Chrome › 网站设置 › 麦克风'],
    ],
    hint: '如果系统里已关闭本站麦克风，重试不会绕过权限，需要先在系统设置里恢复。',
    retry: true,
  },
  NO_DEVICE: {
    title: '未检测到麦克风',
    desc: '系统里没有可用的输入设备。插入耳麦或检查系统声音输入设置后再试。',
    paths: [
      ['系统设置', '声音输入 › 选择可用麦克风'],
      ['外接设备', '重新插拔后点「重试」'],
    ],
    hint: '若设备已断开，重新连接后点「重试」；连续失败 2 次建议刷新页面。',
    retry: true,
  },
  DEVICE_BUSY: {
    title: '麦克风被占用',
    desc: '另一个应用正在使用麦克风。关闭会议、录音或直播软件后再重试。',
    paths: [
      ['常见占用', '会议 / 录音 / 直播 / 通话应用'],
      ['排查', '关闭后台应用后点「重试」'],
    ],
    hint: '可重试；连续失败 2 次建议刷新页面。',
    retry: true,
  },
  CONSTRAINT_UNSATISFIED: {
    title: '设备不支持请求的音频参数',
    desc: '浏览器拒绝了 48 kHz / 单声道等严格约束。',
    paths: [['降级策略', '重试会以设备支持的参数重新申请']],
    hint: '降级后实际采样率、声道数以诊断回读值为准。',
    retry: true,
  },
  ABORTED: {
    title: '启动被中断',
    desc: '授权流程被系统或页面切换打断。',
    paths: [],
    hint: '请重新点击「重试」；避免在授权弹窗出现时切换应用。',
    retry: true,
  },
  INSECURE_CONTEXT: {
    title: '需要通过 HTTPS 打开',
    desc: '当前地址不是安全上下文，浏览器不会开放麦克风。',
    paths: [
      ['正确做法', '用 https:// 或 localhost 访问本页'],
      ['本地调试', 'http://localhost 视为安全上下文'],
    ],
    hint: '这是部署问题，重试无效。',
    retry: false,
  },
  UNSUPPORTED_BROWSER: {
    title: '当前浏览器不支持所需能力',
    desc: '页面需要 getUserMedia 与 Web Audio。',
    paths: [['建议', '近两年的 Safari / Chrome / Edge']],
    hint: '请更换系统浏览器后重新打开。',
    retry: false,
  },
  DEVICE_LOST: {
    title: '麦克风连接中断',
    desc: '采集设备已断开，自动重连没有成功。',
    paths: [['检查', '重新插拔麦克风或耳麦'], ['恢复', '检查后点「重试」重新开始监听']],
    hint: '本次失败已释放麦克风，不会残留占用。',
    retry: true,
  },
  UNKNOWN: {
    title: '启动失败',
    desc: '没有拿到可用的麦克风输入。',
    paths: [],
    hint: '请重试；若持续失败，检查系统麦克风权限与设备占用情况。',
    retry: true,
  },
};

interface RiskItem {
  tone: 'danger' | 'warn' | 'info';
  icon: string;
  title: string;
  body: string;
  action?: string;
  act?: string;
}

/** 切换采集链路的最小可见时长，保证「正在切换」不会一闪而过 */
const SWITCH_VISIBLE_MS = 450;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

function formatLevel(db: number): string {
  if (!Number.isFinite(db) || db <= -99.9) return '−∞';
  return `${db < 0 ? '−' : '+'}${Math.abs(db).toFixed(1)}`;
}

function formatGain(db: number): string {
  if (!Number.isFinite(db)) return '—';
  if (Math.abs(db) < 0.05) return '0.0';
  return `${db < 0 ? '−' : '+'}${Math.abs(db).toFixed(1)}`;
}

function formatSignedDb(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${formatGain(value)} dB`;
}

function formatMs(ms: number | null): string {
  return ms === null || !Number.isFinite(ms) ? '—' : `${ms.toFixed(1)} ms`;
}

function formatBool(value: boolean | null | undefined): string {
  if (typeof value !== 'boolean') return '—';
  return value ? '开' : '关';
}

function contextLabel(state: string): string {
  const map: Record<string, string> = {
    running: 'running（运行中）',
    suspended: 'suspended（已挂起）',
    interrupted: 'interrupted（被系统中断）',
    closed: 'closed（已关闭）',
  };
  return map[state] ?? state;
}

function clockText(startedAt: number | null): string {
  if (startedAt === null) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes < 10 ? '0' : ''}${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  return `${minutes < 10 ? '0' : ''}${minutes}:${String(total % 60).padStart(2, '0')}`;
}

export function mountApp(engine: AudioEngine): void {
  const app = $('app');
  const statusText = $('statusText');
  const statusMeta = $('statusMeta');
  const content = $('content');

  const latencyBtn = $<HTMLButtonElement>('latencyBtn');
  const latVal = $('latVal');
  const latTier = $('latTier');

  const viewSetup = $('viewSetup');
  const viewLive = $('viewLive');
  const viewError = $('viewError');

  const bannerSlot = $('bannerSlot');

  const setupPostureTag = $('setupPostureTag');
  const setupPostureNote = $('setupPostureNote');
  const postureTag = $('postureTag');
  const postureNote = $('postureNote');

  const deltaChip = $('deltaChip');
  const inFill = $('inFill');
  const inVal = $('inVal');
  const outFill = $('outFill');
  const outVal = $('outVal');
  const proofText = $('proofText');
  const pushGainBtn = $<HTMLButtonElement>('pushGain');

  const boostRow = $('boostRow');
  const boostSwitch = $<HTMLInputElement>('boostSwitch');
  const ecRow = $('ecRow');
  const ecSwitch = $<HTMLInputElement>('ecSwitch');
  const capStaticVal = $('capStaticVal');
  const capStatic = $('capStatic');

  const briefLatency = $('briefLatency');
  const briefConstraints = $('briefConstraints');
  const briefRate = $('briefRate');
  const diagMoreBtn = $<HTMLButtonElement>('diagMore');

  const errCode = $('errCode');
  const errTitle = $('errTitle');
  const errDesc = $('errDesc');
  const errPaths = $('errPaths');
  const errHint = $('errHint');
  const errFootNote = $('errFootNote');

  const pauseVeil = $('pauseVeil');
  const veilResume = $<HTMLButtonElement>('veilResume');
  const veilStop = $<HTMLButtonElement>('veilStop');
  const waitVeil = $('waitVeil');
  const waitTitle = $('waitTitle');
  const waitDesc = $('waitDesc');

  const bottom = $('bottom');
  const gainBlock = $('gainBlock');
  const gainReadout = $('gainReadout');
  const sliderWrap = $('sliderWrap');
  const gainSlider = $<HTMLInputElement>('gain');
  const scaleEl = document.querySelector<HTMLElement>('.slider-scale');
  const scaleMax = $('scaleMax');
  const riskLine = $('riskLine');
  const btnPrimary = $<HTMLButtonElement>('btnPrimary');
  const btnSecondary = $<HTMLButtonElement>('btnSecondary');
  const hintLine = $('hintLine');

  const postureInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="posture"], input[name="posture2"]'),
  );

  const boostSheet = $('boostSheet');
  const boostCancel = $<HTMLButtonElement>('boostCancel');
  const boostConfirm = $<HTMLButtonElement>('boostConfirm');
  const latencySheet = $('latencySheet');
  const ecMismatch = $('ecMismatch');
  const diagSheet = $('diagSheet');
  const dEst = $('dEst');
  const dRender = $('dRender');
  const dCapture = $('dCapture');
  const dBase = $('dBase');
  const dOutput = $('dOutput');
  const dEc = $('dEc');
  const dNs = $('dNs');
  const dAgc = $('dAgc');
  const dAgcRow = $('dAgcRow');
  const agcForceTag = $('agcForceTag');
  const dCh = $('dCh');
  const dCapRate = $('dCapRate');
  const dDevice = $('dDevice');
  const dHp = $('dHp');
  const dCtx = $('dCtx');
  const dAccuracy = $('dAccuracy');
  const dDrift = $('dDrift');
  const toasts = $('toasts');

  let engineState: EngineState = 'idle';
  let params: ParamsSnapshot = {
    mode: 'headphone',
    monitorBoost: false,
    echoCancellation: false,
    gainDb: -6,
    maxGainDb: 6,
    minGainDb: -40,
  };
  let diag: Diagnostics = engine.getDiagnostics();
  let latestError: EngineError | null = null;
  let recoveryError: EngineError | null = null;
  let busyLabel: string | null = null;
  let sessionStartedAt: number | null = null;
  let resumeFailures = 0;
  let feedbackRisk = false;
  let expandedBanners = false;
  let bluetoothDismissed = false;
  let latencyExplained = false;
  let noticeSeq = 0;

  const envBlocked = (): boolean => !diag.secureContext || !diag.supported;

  function errorView(): { copy: ErrorCopy; code: ErrorCode } | null {
    if (recoveryError) {
      return {
        code: recoveryError.code,
        copy: {
          title: recoveryError.title,
          desc: recoveryError.detail,
          paths: [],
          hint: recoveryError.action,
          retry: false,
        },
      };
    }
    if (engineState !== 'error' || !latestError) return null;
    const copy = ERROR_COPY[latestError.code] ?? {
      title: latestError.title,
      desc: latestError.detail || '没有拿到可用的麦克风输入。',
      paths: [],
      hint: latestError.action,
      retry: latestError.retryable,
    };
    return { code: latestError.code, copy };
  }

  function viewName(): 'setup' | 'live' | 'error' {
    if (recoveryError) return 'error';
    if (busyLabel) return 'live';
    if (engineState === 'error') return 'error';
    if (engineState === 'running' || engineState === 'suspended') return 'live';
    return 'setup';
  }

  function appState(): string {
    if (busyLabel) return 'switching';
    if (engineState === 'requesting' || engineState === 'ready') return 'requesting';
    return engineState;
  }

  function renderStatus(): void {
    const view = viewName();
    const state = appState();
    app.dataset.state = state;
    app.dataset.posture = params.mode;

    statusText.textContent = busyLabel
      ? busyLabel.replace('…', '')
      : recoveryError
        ? '恢复失败'
        : view === 'error'
          ? '启动失败'
          : STATE_LABEL[engineState] ?? '';

    const parts: string[] = [params.mode === 'speaker' ? '外放' : '耳机优先'];
    if ((engineState === 'running' || busyLabel !== null) && sessionStartedAt !== null) {
      parts.push(clockText(sessionStartedAt));
    }
    if (engineState === 'suspended') parts.push('需手动恢复');
    statusMeta.textContent = parts.join(' · ');

    viewSetup.hidden = view !== 'setup';
    viewLive.hidden = view !== 'live';
    viewError.hidden = view !== 'error';
    pauseVeil.hidden = !(engineState === 'suspended' && !busyLabel && !recoveryError);
    waitVeil.hidden = busyLabel === null;
  }

  function renderLatencyBadge(): void {
    const live = engineState === 'running' || engineState === 'suspended' || busyLabel !== null;
    const ms = live ? diag.estimatedLatencyMs : null;
    const tier = latencyTier(ms);
    latencyBtn.dataset.tier = tier.key;
    const degraded = live && diag.latencyDegraded;
    latVal.textContent = degraded
      ? formatLatencyBadgeRange(diag.estimatedLatencyMinMs, diag.estimatedLatencyMaxMs)
      : formatLatencyBadgeValue(ms);
    latTier.textContent =
      ms === null ? (viewName() === 'error' ? '未启动' : '未开始') : tier.label;
    const degradeNote = degraded ? '（outputLatency 缺失，已降级为区间）' : '';
    latencyBtn.title = ms === null
      ? '端到端延迟估算：开始监听后可用（估算，未含声学传播，非实测）'
      : `端到端延迟估算 ${
          degraded
            ? `${formatLatencyBadgeRange(diag.estimatedLatencyMinMs, diag.estimatedLatencyMaxMs)} · ${tier.label}`
            : formatLatencyEstimate(ms)
        }${degradeNote}；渲染 ${formatMs(diag.renderLatencyMs)} + 采集 ${diag.captureLatencyMinMs}–${diag.captureLatencyMaxMs} ms，未含声学传播，非实测`;
    latencyBtn.setAttribute(
      'aria-label',
      ms === null
        ? '端到端延迟估算：尚未开始监听；点击查看诊断'
        : `端到端延迟估算 ${
            degraded
              ? `${formatLatencyBadgeRange(diag.estimatedLatencyMinMs, diag.estimatedLatencyMaxMs)} · ${tier.label}`
              : formatLatencyEstimate(ms)
          }；点击查看诊断`,
    );
  }

  function renderBottom(): void {
    const view = viewName();
    const blocked = envBlocked();
    const error = errorView();

    btnSecondary.hidden = true;
    btnPrimary.disabled = false;
    btnPrimary.dataset.kind = 'start';
    hintLine.hidden = false;

    if (blocked) {
      btnPrimary.disabled = true;
      btnPrimary.textContent = diag.secureContext ? '浏览器不支持' : '需要 HTTPS 打开';
      hintLine.textContent = diag.secureContext
        ? '当前浏览器缺少 getUserMedia 或 Web Audio，请更换系统浏览器。'
        : '当前地址不是安全上下文。请用 https 或 localhost 打开，浏览器才会开放麦克风。';
    } else if (busyLabel) {
      btnPrimary.disabled = true;
      btnPrimary.dataset.kind = 'stop';
      btnPrimary.innerHTML = '<span class="spinner" aria-hidden="true"></span>正在切换…';
      hintLine.hidden = true;
    } else if (error) {
      btnPrimary.dataset.kind = 'start';
      btnPrimary.textContent = error.copy.retry ? '重试' : '刷新页面';
      if (error.copy.retry) {
        btnSecondary.hidden = false;
        btnSecondary.textContent = '刷新页面';
        hintLine.textContent = '重试不会绕过系统权限';
      } else {
        hintLine.textContent = '刷新页面后重新开始监听';
      }
    } else if (engineState === 'requesting' || engineState === 'ready') {
      btnPrimary.disabled = true;
      btnPrimary.dataset.kind = 'start';
      btnPrimary.innerHTML =
        '<span class="spinner" aria-hidden="true"></span>正在请求麦克风…';
      hintLine.textContent = '请在系统弹窗中选择「允许」；没有弹窗就点地址栏的麦克风图标';
    } else if (engineState === 'running') {
      btnPrimary.dataset.kind = 'stop';
      btnPrimary.textContent = '停止监听';
      hintLine.textContent = '拉到 0 dB 以上会出现常驻啸叫提示';
    } else if (engineState === 'suspended') {
      btnPrimary.dataset.kind = 'resume';
      btnPrimary.textContent = '恢复监听';
      btnSecondary.hidden = false;
      btnSecondary.textContent = '停止';
      hintLine.textContent = '必须点一次「恢复」，页面不会自己偷偷恢复';
    } else {
      btnPrimary.dataset.kind = 'start';
      btnPrimary.textContent = '开始监听';
      hintLine.textContent = '首次会弹出麦克风授权；建议先戴上耳机';
    }

    if (view !== 'live') btnPrimary.dataset.kind = btnPrimary.dataset.kind ?? 'start';

    gainBlock.hidden = view !== 'live' || engineState === 'suspended';
    bottom.hidden = false;

    const editable = engineState === 'running' && !busyLabel;
    gainSlider.disabled = !editable;
    boostSwitch.disabled = !editable;
    ecSwitch.disabled = !editable;
    for (const input of postureInputs) {
      input.disabled = busyLabel !== null || engineState === 'requesting' || engineState === 'ready';
    }

    // toast 贴着底部控制区上沿，避免增高后的风险行被遮挡
    const bottomHeight = bottom.hidden ? 0 : bottom.offsetHeight;
    app.style.setProperty('--bottom-h', `${bottomHeight}px`);
  }

  function renderGain(): void {
    const max = params.maxGainDb;
    const min = params.minGainDb;
    gainSlider.min = String(min);
    gainSlider.max = String(max);
    gainSlider.value = String(params.gainDb);
    gainSlider.setAttribute(
      'aria-valuetext',
      `${formatGain(params.gainDb)} dB，安全上限 +${max} dB`,
    );

    const span = max - min || 1;
    const fill = ((params.gainDb - min) / span) * 100;
    const zero = ((0 - min) / span) * 100;
    sliderWrap.style.setProperty('--fill', `${Math.min(100, Math.max(0, fill))}%`);
    sliderWrap.style.setProperty('--zero', `${Math.min(100, zero)}%`);
    scaleEl?.style.setProperty('--zero', `${Math.min(100, zero)}%`);
    scaleMax.textContent = `上限 +${max}`;

    gainReadout.textContent = `${formatGain(params.gainDb)} dB`;
    gainReadout.dataset.risk = params.gainDb > 0 ? '1' : '0';

    const atCap = Math.abs(params.gainDb - max) < 0.01;
    const lines: Array<{ tone: 'danger' | 'warn' | ''; text: string; action?: string; act?: string }> = [];

    // 超过 0 dB 的高啸叫风险必须常驻，即使已经推到上限也不能被上限提示顶掉
    if (params.gainDb > 0) {
      lines.push({
        tone: 'danger',
        text: '已超过 0 dB · 高啸叫风险',
        action: '回到 0 dB',
        act: 'zero',
      });
    }
    if (atCap) {
      const action =
        params.mode === 'speaker' && !params.monitorBoost
          ? '开增强'
          : params.mode !== 'speaker'
            ? '换外放'
            : undefined;
      const act =
        params.mode === 'speaker' && !params.monitorBoost
          ? 'boost'
          : params.mode !== 'speaker'
            ? 'speaker'
            : undefined;
      lines.push({
        tone: params.gainDb > 0 ? 'warn' : '',
        text: `已达安全上限 +${max} dB`,
        action,
        act,
      });
    }

    riskLine.hidden = lines.length === 0;
    riskLine.innerHTML = '';
    for (const line of lines) {
      const row = document.createElement('div');
      row.className = 'riskline';
      row.dataset.tone = line.tone;
      const dot = document.createElement('span');
      dot.className = 'rl-dot';
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = line.text;
      row.append(dot, label);
      if (line.action && line.act) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.act = line.act;
        button.textContent = line.action;
        row.append(button);
      }
      riskLine.append(row);
    }
  }

  function renderParams(next: ParamsSnapshot): void {
    params = next;
    for (const input of postureInputs) input.checked = input.value === next.mode;
    boostSwitch.checked = next.monitorBoost;
    ecSwitch.checked = next.echoCancellation;
    boostRow.hidden = next.mode !== 'speaker';
    ecRow.hidden = next.mode !== 'speaker';
    capStatic.hidden = next.mode === 'speaker';
    capStaticVal.textContent = `+${next.maxGainDb.toFixed(1)} dB（耳机固定）`;

    setupPostureTag.textContent = next.mode === 'speaker' ? '外放 · 高风险' : '耳机最稳';
    setupPostureTag.dataset.tone = next.mode === 'speaker' ? 'danger' : 'safe';
    setupPostureNote.innerHTML =
      next.mode === 'speaker'
        ? '外放时手机与麦克风要<strong>保持 1.5 m 以上</strong>，并对准听众而不是自己。声音越大越容易啸叫。'
        : '戴上<strong>有线耳机</strong>后开始，啸叫回路被物理切断。无法检测你是否真的戴着耳机，只能靠你确认。';
    postureTag.textContent = next.mode === 'speaker' ? '外放' : '耳机优先';
    postureNote.dataset.tone = next.mode === 'speaker' ? 'warn' : '';
    postureNote.innerHTML =
      next.mode === 'speaker'
        ? '<span><b>外放模式</b>：手机与麦克风保持 1.5 m 以上，并对准听众而不是自己。声音越大越容易啸叫。</span>'
        : '<span>已选择耳机：声学闭环被物理切断，是首版最稳的用法。</span>';

    renderGain();
    renderBottom();
    renderStatus();
  }

  function renderDiagnostics(next: Diagnostics): void {
    diag = next;
    const capture = next.capture;

    renderLatencyBadge();

    briefLatency.textContent = next.latencyDegraded
      ? `${formatLatencyBadgeRange(next.estimatedLatencyMinMs, next.estimatedLatencyMaxMs)} · ${latencyTier(next.estimatedLatencyMs).label}`
      : formatLatencyEstimate(next.estimatedLatencyMs);
    briefConstraints.textContent = `${formatBool(capture?.echoCancellation)} / ${formatBool(capture?.noiseSuppression)} / ${formatBool(capture?.autoGainControl)}`;
    briefRate.textContent = next.sampleRate
      ? `${Math.round(next.sampleRate / 1000)} kHz · −1 dBFS 12:1`
      : '—';

    dEst.textContent = next.latencyDegraded
      ? `${formatLatencyBadgeRange(next.estimatedLatencyMinMs, next.estimatedLatencyMaxMs)} · ${latencyTier(next.estimatedLatencyMs).label}（outputLatency 缺失，已降级为区间）`
      : formatLatencyEstimate(next.estimatedLatencyMs);
    dRender.textContent = formatMs(next.renderLatencyMs);
    dCapture.textContent = `${next.captureLatencyMinMs}–${next.captureLatencyMaxMs} ms（常量）`;
    dBase.textContent = formatMs(next.baseLatencyMs);
    dOutput.textContent = next.outputLatencyMs === null ? '—' : formatMs(next.outputLatencyMs);

    const requested = capture?.requested;
    const ecActual = capture?.echoCancellation ?? null;
    const ecForced = requested ? requested.echoCancellation === false && ecActual === true : false;
    const ecRejected = requested ? requested.echoCancellation === true && ecActual === false : false;
    dEc.textContent = ecForced
      ? '开（浏览器强制，与设置不一致）'
      : ecRejected
        ? '关（已请求，设备未接受）'
        : `${formatBool(ecActual)}（请求 ${formatBool(requested?.echoCancellation)}）`;
    setRowAlert(dEc, ecForced || ecRejected);

    const nsForced = requested
      ? requested.noiseSuppression === false && capture?.noiseSuppression === true
      : false;
    dNs.textContent = nsForced
      ? '开（浏览器强制）'
      : `${formatBool(capture?.noiseSuppression)}（请求 ${formatBool(requested?.noiseSuppression)}）`;
    setRowAlert(dNs, nsForced);

    const agcForced = requested
      ? requested.autoGainControl === false && capture?.autoGainControl === true
      : capture?.autoGainControl === true;
    dAgc.textContent = agcForced
      ? '开（浏览器强制）'
      : `${formatBool(capture?.autoGainControl)}（请求 ${formatBool(requested?.autoGainControl)}）`;
    dAgcRow.dataset.alert = agcForced ? '1' : '0';
    agcForceTag.hidden = !agcForced;

    ecMismatch.hidden = !(ecForced || ecRejected);
    ecMismatch.textContent = ecForced
      ? '实际生效：开（浏览器强制）。开关显示与系统行为不一致，遇到回声请改用有线耳机。'
      : '实际生效：关（设备未接受 EC 请求）。此时回声可能更明显，请降低增益或改用有线耳机。';

    dCh.textContent = capture
      ? `${capture.channelCount ?? '—'} 声道 · ${capture.sampleRate ?? '—'} Hz`
      : '—';
    dCapRate.textContent = capture?.sampleRate ? `${capture.sampleRate} Hz` : '—';
    dDevice.textContent = capture?.deviceLabel ?? '—';
    dHp.textContent = `${next.highPassHz} Hz · −1 dBFS 12:1`;
    dCtx.textContent = contextLabel(next.contextState);

    dAccuracy.textContent = formatSignedDb(next.gainAccuracyDb);
    dDrift.textContent =
      next.gainDriftDb === null
        ? next.gainDriftElapsedMs > 0
          ? `采集中 ${formatElapsed(next.gainDriftElapsedMs)} / 05:00`
          : '—（需连续监听 5 分钟）'
        : formatSignedDb(next.gainDriftDb);
    setRowAlert(dAccuracy, next.gainAccuracyDb !== null && Math.abs(next.gainAccuracyDb) > 1.5);
    setRowAlert(dDrift, next.gainDriftDb !== null && next.gainDriftDb > 2);

    // D 档（111–200 ms）首次进入时给一次性说明，不重复打扰
    const tier = latencyTier(next.estimatedLatencyMs);
    if (
      next.state === 'running' &&
      tier.key === 'd' &&
      !latencyExplained &&
      activeSheet === null
    ) {
      latencyExplained = true;
      openSheet(latencySheet, '.sheet-actions .btn');
    }

    renderBottom();
    renderStatus();
    renderBanners();
  }

  function setRowAlert(node: HTMLElement, alert: boolean): void {
    const row = node.closest('.diag-row');
    if (row instanceof HTMLElement) row.dataset.alert = alert ? '1' : '0';
  }

  function buildRisks(): RiskItem[] {
    if (engineState === 'error' || recoveryError) return [];
    const risks: RiskItem[] = [];
    const live = viewName() === 'live';

    if (!diag.secureContext || !diag.supported) {
      risks.push({
        tone: 'danger',
        icon: '!',
        title: '环境不可用',
        body: diag.secureContext
          ? '当前浏览器缺少 getUserMedia 或 Web Audio，请更换系统浏览器。'
          : '需要通过 https 或 localhost 访问，浏览器才会开放麦克风。',
      });
    }
    if (engineState === 'requesting' || engineState === 'ready') {
      risks.push({
        tone: 'info',
        icon: '…',
        title: '正在请求麦克风',
        body: '请在系统弹窗中选择「允许」。若没有弹窗，点地址栏的麦克风图标查看是否被拦截。',
      });
    }
    if (live && params.monitorBoost) {
      risks.push({
        tone: 'danger',
        icon: '!',
        title: '外放增强已开启',
        body: '上限 +24 dB。请把系统音量降到 50% 以下、保持 1.5 m 以上；出现尖啸立即关闭。',
        action: feedbackRisk ? '降 6 dB' : '关闭增强',
        act: feedbackRisk ? 'minus6' : 'boostOff',
      });
    }
    if (live && feedbackRisk) {
      risks.push({
        tone: 'danger',
        icon: '!',
        title: '疑似啸叫',
        body: '检测到持续高电平。请立即降低增益或改用耳机；软件只提示，不会自动降增益。',
        action: '降 6 dB',
        act: 'minus6',
      });
    }
    const tier = live ? latencyTier(diag.estimatedLatencyMs) : latencyTier(null);
    if (tier.key === 'e') {
      risks.push({
        tone: 'danger',
        icon: '!',
        title: '延迟过高（E 档）',
        body: `端到端估算约 ${Math.round(diag.estimatedLatencyMs ?? 0)} ms，不建议外放使用，请改用有线耳机或降低使用预期。`,
        action: '换耳机',
        act: 'headphones',
      });
    } else if (tier.key === 'd') {
      risks.push({
        tone: 'warn',
        icon: '!',
        title: '延迟严重（D 档）',
        body: '双声与拖尾明显。建议放慢语速，能换有线耳机就换。',
        action: '换耳机',
        act: 'headphones',
      });
    } else if (tier.key === 'c' && params.mode === 'speaker') {
      risks.push({
        tone: 'warn',
        icon: '!',
        title: '延迟明显（C 档）',
        body: '外放会同时听到自己的原声与放大声，建议改用有线耳机。',
        action: '换耳机',
        act: 'headphones',
      });
    }
    if (live && diag.latencyRisk && !bluetoothDismissed) {
      risks.push({
        tone: 'warn',
        icon: '!',
        title: '检测到蓝牙或高延迟输出',
        body: '端到端通常 100–300 ms，监听会明显拖尾。建议改用有线耳机。',
        action: '知道了',
        act: 'dismissBt',
      });
    }
    if (live && params.mode === 'speaker' && !params.monitorBoost) {
      risks.push({
        tone: 'info',
        icon: 'i',
        title: '外放模式',
        body: '让手机与麦克风保持 1.5 m 以上，并对准听众而不是自己。',
      });
    }
    return risks;
  }

  function renderBanners(): void {
    const risks = buildRisks();
    bannerSlot.innerHTML = '';
    bannerSlot.hidden = risks.length === 0;
    if (risks.length === 0) return;

    const shown = expandedBanners ? risks : risks.slice(0, 1);
    for (const risk of shown) {
      const banner = document.createElement('div');
      banner.className = 'banner';
      banner.dataset.tone = risk.tone;
      banner.setAttribute('role', risk.tone === 'danger' ? 'alert' : 'status');

      const icon = document.createElement('span');
      icon.className = 'b-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = risk.icon;

      const body = document.createElement('div');
      body.className = 'b-body';
      const title = document.createElement('strong');
      title.textContent = risk.title;
      const text = document.createElement('p');
      text.textContent = risk.body;
      body.append(title, text);

      banner.append(icon, body);
      if (risk.action && risk.act) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'b-action';
        action.dataset.act = risk.act;
        action.textContent = risk.action;
        banner.append(action);
      }
      bannerSlot.append(banner);
    }

    if (risks.length > 1) {
      const more = document.createElement('p');
      more.className = 'banner-more';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.dataset.act = 'toggleBanners';
      toggle.textContent = expandedBanners ? '收起' : `还有 ${risks.length - 1} 条提示`;
      more.append(toggle);
      bannerSlot.append(more);
    }
  }

  function renderErrorView(): void {
    const error = errorView();
    if (!error) return;
    errCode.textContent = error.code;
    errTitle.textContent = error.copy.title;
    errDesc.textContent = error.copy.desc;
    errHint.textContent = error.copy.hint;
    errFootNote.textContent = error.copy.retry
      ? '本次失败没有采集或播放任何音频，麦克风保持关闭。检查设置后可直接重试，不需要刷新页面。'
      : '本次失败已停止监听并释放麦克风，不会残留占用。请刷新页面后重新开始监听。';

    errPaths.innerHTML = '';
    errPaths.hidden = error.copy.paths.length === 0;
    if (error.copy.paths.length > 0) {
      const heading = document.createElement('p');
      heading.className = 'step-title';
      heading.textContent = '恢复路径';
      errPaths.append(heading);
      for (const [label, path] of error.copy.paths) {
        const row = document.createElement('div');
        row.className = 'path-row';
        const name = document.createElement('b');
        name.textContent = label;
        const value = document.createElement('span');
        value.textContent = path;
        row.append(name, value);
        errPaths.append(row);
      }
    }
  }

  function renderMeters(next: MeterFrame | null): void {
    const inputDb = next ? next.inputDb : -100;
    const outputDb = next ? next.outputDb : -100;

    const silent = !next || inputDb <= -60;
    inFill.style.clipPath = `inset(0 ${Math.round((1 - levelToRatio(inputDb)) * 100)}% 0 0)`;
    outFill.style.clipPath = `inset(0 ${Math.round((1 - levelToRatio(outputDb)) * 100)}% 0 0)`;
    inVal.textContent = formatLevel(inputDb);
    outVal.textContent = formatLevel(outputDb);

    const limited = Boolean(next?.clipping);
    if (limited) {
      deltaChip.textContent = '限幅中';
      deltaChip.dataset.tone = 'warn';
    } else if (next && inputDb > -60) {
      deltaChip.textContent = formatSignedDb(outputDb - inputDb);
      deltaChip.dataset.tone = params.gainDb > 0 ? '' : 'muted';
    } else {
      deltaChip.textContent = '— dB';
      deltaChip.dataset.tone = 'muted';
    }

    pushGainBtn.hidden = !(engineState === 'running' && params.gainDb <= 0);
    pushGainBtn.textContent = `推到上限 +${params.maxGainDb} dB 试听`;

    proofText.textContent = limited
      ? '输出已接近满刻度，限幅器正在工作：听到的是被压住的峰值，不是更大的声音。'
      : silent
        ? '输入接近静音，电平表归零；这不代表链路故障，靠近麦克风说话即可。'
        : params.gainDb <= 0
          ? '当前设定 ≤ 0 dB，输出比输入更小——这时候只会更轻，不是放大。往右推过 0 dB 才会明显变大。'
          : '输出电平高于输入，说明放大真的发生了。偏差超过 1.5 dB 说明限幅或 EC 在吃增益。';

    const risk = Boolean(next?.feedbackRisk);
    if (risk !== feedbackRisk) {
      feedbackRisk = risk;
      renderBanners();
      renderBottom();
    }
  }

  function renderAll(): void {
    renderStatus();
    renderLatencyBadge();
    renderGain();
    renderBottom();
    renderBanners();
    renderErrorView();
  }

  function showToast(title: string, detail: string): void {
    while (toasts.children.length >= 2) toasts.firstElementChild?.remove();
    const toast = document.createElement('div');
    toast.className = 'toast';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const paragraph = document.createElement('p');
    paragraph.textContent = detail;
    toast.append(strong, paragraph);
    toasts.append(toast);
    window.setTimeout(() => {
      toast.style.transition = 'opacity .2s';
      toast.style.opacity = '0';
      window.setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  // ---------- 弹层 ----------
  let activeSheet: { layer: HTMLElement; close: () => void } | null = null;

  function closeSheet(): void {
    activeSheet?.close();
  }

  function openSheet(layer: HTMLElement, focusSelector: string): void {
    closeSheet();
    layer.hidden = false;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTarget =
      layer.querySelector<HTMLElement>(focusSelector) ?? layer.querySelector<HTMLElement>('button');
    focusTarget?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const nodes = Array.from(
        layer.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => !node.hidden && !node.hasAttribute('disabled'));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    function close(): void {
      layer.hidden = true;
      document.removeEventListener('keydown', onKeyDown);
      activeSheet = null;
      previous?.focus();
    }

    document.addEventListener('keydown', onKeyDown);
    activeSheet = { layer, close };
  }

  for (const layer of document.querySelectorAll<HTMLElement>('.sheet-layer')) {
    layer.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.dataset.close === '1') closeSheet();
    });
  }

  // ---------- 动作 ----------
  async function startListening(): Promise<void> {
    recoveryError = null;
    resumeFailures = 0;
    latestError = null;
    await engine.start();
  }

  async function stopListening(): Promise<void> {
    recoveryError = null;
    resumeFailures = 0;
    busyLabel = null;
    await engine.stop();
  }

  async function resumeListening(): Promise<void> {
    if (engineState !== 'suspended') return;
    const ok = await engine.resume();
    if (ok) {
      resumeFailures = 0;
      recoveryError = null;
      renderAll();
      return;
    }
    resumeFailures += 1;
    if (resumeFailures >= 2) {
      toasts.innerHTML = '';
      recoveryError = {
        code: 'DEVICE_LOST',
        title: '恢复失败',
        detail: '连续两次恢复失败。请刷新页面后重新开始监听；麦克风已释放。',
        action: '刷新页面后重新开始监听',
        retryable: false,
      };
      await engine.stop();
      renderAll();
      return;
    }
    showToast('恢复失败', '请再点一次「恢复监听」；连续失败两次会提示刷新页面并释放麦克风。');
    renderAll();
  }

  async function changePosture(next: MonitorMode): Promise<void> {
    if (busyLabel || next === params.mode) return;
    if (engineState === 'requesting' || engineState === 'ready') {
      renderParams({ ...params });
      return;
    }
    if (engineState !== 'running') {
      await engine.setMonitorMode(next);
      return;
    }
    const seqBefore = noticeSeq;
    busyLabel = '正在切换采集设置…';
    waitTitle.textContent = '正在切换采集设置…';
    waitDesc.textContent = '切换期间会静音约 1 秒，这是重建麦克风采集链路的正常现象。';
    renderAll();
    const startedAt = Date.now();
    try {
      await engine.setMonitorMode(next);
    } finally {
      // 即使设备切换很快，也要让「正在切换」可见，避免用户以为点击无效
      const remain = SWITCH_VISIBLE_MS - (Date.now() - startedAt);
      if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
      busyLabel = null;
      renderAll();
    }
    if (noticeSeq === seqBefore) {
      showToast(
        next === 'speaker' ? '已切到外放' : '已切到耳机优先',
        next === 'speaker'
          ? '请保持 1.5 m 以上；EC 默认关闭，回声明显时再开。'
          : '声学闭环被物理切断，是最稳的用法。',
      );
    }
  }

  async function toggleEchoCancellation(enabled: boolean): Promise<void> {
    if (busyLabel || engineState !== 'running') {
      ecSwitch.checked = params.echoCancellation;
      return;
    }
    const seqBefore = noticeSeq;
    busyLabel = '正在切换采集设置…';
    waitTitle.textContent = '正在切换采集设置…';
    waitDesc.textContent = 'EC 属于采集期约束，切换会重建麦克风链路并静音约 1 秒。';
    renderAll();
    const startedAt = Date.now();
    try {
      await engine.setEchoCancellation(enabled);
    } finally {
      const remain = SWITCH_VISIBLE_MS - (Date.now() - startedAt);
      if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
      busyLabel = null;
      renderAll();
    }
    if (noticeSeq === seqBefore) {
      const actual = engine.getDiagnostics().capture?.echoCancellation;
      showToast(
        enabled ? 'EC 已开启' : 'EC 已关闭',
        `实际生效：${actual === true ? '开' : actual === false ? '关' : '未知'}。${
          enabled ? '声音会更小更闷、延迟略增。' : '放大更明显，但更容易啸叫。'
        }`,
      );
    }
  }

  function pushGainToLimit(): void {
    engine.setGain(params.maxGainDb);
    showToast(
      `已推到上限 +${params.maxGainDb} dB`,
      params.mode === 'speaker'
        ? '现在能听出放大了。若出现尖啸，立即降低或改用耳机。'
        : '耳机模式没有声学闭环，可以放心听。',
    );
  }

  function lowerBy6(): void {
    engine.setGain(params.gainDb - 6);
    showToast('已降低 6 dB', `当前 ${formatGain(params.gainDb)} dB。若仍啸叫，继续降低或改戴耳机。`);
  }

  // ---------- 事件绑定 ----------
  btnPrimary.addEventListener('click', () => {
    if (busyLabel || envBlocked()) return;
    const error = errorView();
    if (error && !error.copy.retry) {
      window.location.reload();
      return;
    }
    if (engineState === 'running') {
      void stopListening();
      return;
    }
    if (engineState === 'suspended') {
      void resumeListening();
      return;
    }
    if (error) {
      void startListening();
      return;
    }
    if (engineState === 'idle') void startListening();
  });

  btnSecondary.addEventListener('click', () => {
    if (engineState === 'suspended') {
      void stopListening();
      return;
    }
    window.location.reload();
  });

  veilResume.addEventListener('click', () => {
    void resumeListening();
  });

  veilStop.addEventListener('click', () => {
    void stopListening();
  });

  gainSlider.addEventListener('input', () => {
    engine.setGain(Number(gainSlider.value));
  });

  for (const input of postureInputs) {
    input.addEventListener('change', () => {
      if (input.checked) void changePosture(input.value as MonitorMode);
    });
  }

  boostSwitch.addEventListener('change', () => {
    if (!boostSwitch.checked) {
      engine.setMonitorBoost(false);
      return;
    }
    boostSwitch.checked = false;
    openSheet(boostSheet, '#boostCancel');
  });

  boostCancel.addEventListener('click', () => {
    closeSheet();
    boostSwitch.checked = params.monitorBoost;
  });

  boostConfirm.addEventListener('click', () => {
    closeSheet();
    engine.setMonitorBoost(true);
  });

  ecSwitch.addEventListener('change', () => {
    void toggleEchoCancellation(ecSwitch.checked);
  });

  latencyBtn.addEventListener('click', () => {
    openSheet(diagSheet, '.sheet');
  });

  diagMoreBtn.addEventListener('click', () => {
    openSheet(diagSheet, '.sheet');
  });

  pushGainBtn.addEventListener('click', pushGainToLimit);

  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLElement>('[data-act]');
    if (!button) return;
    switch (button.dataset.act) {
      case 'boost':
        openSheet(boostSheet, '#boostCancel');
        break;
      case 'boostOff':
        engine.setMonitorBoost(false);
        break;
      case 'minus6':
        lowerBy6();
        break;
      case 'zero':
        engine.setGain(0);
        break;
      case 'speaker':
        void changePosture('speaker');
        break;
      case 'headphones':
        void changePosture('headphone');
        break;
      case 'dismissBt':
        bluetoothDismissed = true;
        renderBanners();
        break;
      case 'toggleBanners':
        expandedBanners = !expandedBanners;
        renderBanners();
        break;
      default:
        break;
    }
  });

  // ---------- 引擎事件 ----------
  engine.on('state', ({ state, previous }) => {
    engineState = state;
    if (state === 'running') {
      sessionStartedAt = Date.now();
      resumeFailures = 0;
      recoveryError = null;
    } else if (state === 'idle' || state === 'error') {
      sessionStartedAt = null;
      feedbackRisk = false;
      bluetoothDismissed = false;
      expandedBanners = false;
      // 恢复失败后的错误出口不能被 stop() 触发的 idle 清掉，只能由用户重试 / 刷新
      renderMeters(null);
    }
    if (previous === 'suspended' && state === 'running') {
      resumeFailures = 0;
    }
    renderAll();
  });

  engine.on('params', (next) => {
    renderParams(next);
  });

  engine.on('diagnostics', (next) => {
    renderDiagnostics(next);
  });

  engine.on('meters', (next) => {
    renderMeters(next);
  });

  engine.on('error', (error) => {
    latestError = error;
    renderAll();
  });

  engine.on('notice', (notice) => {
    noticeSeq += 1;
    // 这两类已经有常驻风险条/姿势卡说明，不再叠一条 toast 遮挡控件
    if (notice.code === 'MODE_SPEAKER' || notice.code === 'MONITOR_BOOST_ON') return;
    showToast(notice.title, notice.detail);
  });

  window.setInterval(() => {
    if (engineState === 'running' && sessionStartedAt !== null) {
      statusMeta.textContent = `${params.mode === 'speaker' ? '外放' : '耳机优先'} · ${clockText(sessionStartedAt)}`;
    }
  }, 1000);

  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) engine.dispose();
  });

  // ---------- 初始渲染 ----------
  engineState = diag.state;
  renderParams({
    mode: diag.mode,
    monitorBoost: diag.monitorBoost,
    echoCancellation: diag.echoCancellation,
    gainDb: diag.gainDb,
    maxGainDb: diag.maxGainDb,
    minGainDb: -40,
  });
  renderDiagnostics(diag);
  renderMeters(null);
  renderAll();
  content.scrollTop = 0;
}
