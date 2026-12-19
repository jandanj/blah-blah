import { Capacitor, registerPlugin } from '@capacitor/core';

/** 与 ios/App/App/MegaphoneAudioPlugin.swift 返回结构保持一致（字段名不要单方面改） */
interface RouteSnapshot {
  portType: string;
  portName: string;
  portTypes: string[];
  isBuiltInSpeaker: boolean;
  isReceiver: boolean;
  isExternal: boolean;
  category: string;
  mode: string;
  sampleRate: number;
  ioBufferDuration: number;
  outputChannels: number;
  outputVolume: number;
}

interface EnsureSpeakerResult extends RouteSnapshot {
  options: string[];
  overrideApplied: boolean;
}

interface RouteChangeEvent extends RouteSnapshot {
  reason: string;
}

interface MegaphoneAudioPlugin {
  ensureSpeaker(): Promise<EnsureSpeakerResult>;
  getOutputRoute(): Promise<RouteSnapshot>;
  releaseSession(): Promise<void>;
  addListener(
    eventName: 'routeChange',
    listener: (data: RouteChangeEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const MegaphoneAudio = registerPlugin<MegaphoneAudioPlugin>('MegaphoneAudio');

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
};

const el = {
  platform: $('envPlatform'),
  plugin: $('envPlugin'),
  ua: $('envUA'),
  verdictCard: $('verdictCard'),
  verdictPort: $('verdictPort'),
  verdictFlag: $('verdictFlag'),
  btnMic: $<HTMLButtonElement>('btnMic'),
  btnTone: $<HTMLButtonElement>('btnTone'),
  btnLoop: $<HTMLButtonElement>('btnLoop'),
  btnRoute: $<HTMLButtonElement>('btnRoute'),
  btnStop: $<HTMLButtonElement>('btnStop'),
  dPortType: $('dPortType'),
  dPortName: $('dPortName'),
  dCategory: $('dCategory'),
  dMode: $('dMode'),
  dOverride: $('dOverride'),
  dSampleRate: $('dSampleRate'),
  dIOBuffer: $('dIOBuffer'),
  dChannels: $('dChannels'),
  dVolume: $('dVolume'),
  dMic: $('dMic'),
  dCtx: $('dCtx'),
  log: $('log'),
};

const PORT_LABELS: Record<string, string> = {
  Speaker: '内置扬声器（底部/正面）',
  Receiver: '听筒',
  Headphones: '有线耳机',
  HeadsetMic: '有线耳机麦克风',
  LineOut: 'Line Out',
  BluetoothA2DPOutput: '蓝牙 A2DP',
  BluetoothHFP: '蓝牙 HFP',
  BluetoothLE: '蓝牙 LE',
  AirPlay: 'AirPlay',
  HDMI: 'HDMI',
  USBAudio: 'USB 音频',
  CarAudio: '车载音频',
  Virtual: '虚拟音频',
};

const ROUTE_REASONS: Record<string, string> = {
  '1': '新设备接入',
  '2': '设备移除',
  '3': '类别切换',
  '4': '端口覆盖（override）',
  '5': '唤醒',
  '6': '无匹配路由',
  '7': '路由配置变化',
};

let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let loopSource: MediaStreamAudioSourceNode | null = null;
let toneOsc: OscillatorNode | null = null;
let toneTimer: number | null = null;
let routeSub: { remove: () => Promise<void> } | null = null;
let lastEnsure: EnsureSpeakerResult | null = null;
let passthrough = false;

function log(message: string): void {
  const li = document.createElement('li');
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  li.textContent = `${time} ${message}`;
  el.log.prepend(li);
  while (el.log.children.length > 60) el.log.lastElementChild?.remove();
}

function errText(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

function renderRoute(route: RouteSnapshot, overrideNote?: string): void {
  el.dPortType.textContent = route.portType || '—';
  el.dPortName.textContent = route.portName || '—';
  el.dCategory.textContent = `${route.category} / ${route.mode}`;
  el.dMode.textContent = route.mode || '—';
  el.dOverride.textContent = overrideNote ?? '—';
  el.dSampleRate.textContent = route.sampleRate ? `${route.sampleRate} Hz` : '—';
  el.dIOBuffer.textContent = route.ioBufferDuration
    ? `${(route.ioBufferDuration * 1000).toFixed(1)} ms`
    : '—';
  el.dChannels.textContent = String(route.outputChannels ?? '—');
  el.dVolume.textContent =
    typeof route.outputVolume === 'number' ? route.outputVolume.toFixed(2) : '—';

  const label = PORT_LABELS[route.portType] ?? route.portType ?? '未知';
  el.verdictPort.textContent = `${route.portType || 'unknown'} · ${label}`;

  if (route.isBuiltInSpeaker) {
    el.verdictCard.dataset.state = 'ok';
    el.verdictFlag.textContent = '是否走底部扬声器：是';
  } else if (route.isReceiver || route.isExternal) {
    el.verdictCard.dataset.state = 'bad';
    el.verdictFlag.textContent = route.isReceiver
      ? '是否走底部扬声器：否（听筒）'
      : '是否走底部扬声器：否（外接输出）';
  } else {
    el.verdictCard.dataset.state = 'unknown';
    el.verdictFlag.textContent = '是否走底部扬声器：未知';
  }
}

function renderMicState(): void {
  const track = stream?.getAudioTracks()[0];
  if (!track) {
    el.dMic.textContent = '未开启';
    return;
  }
  const s = track.getSettings();
  el.dMic.textContent = `${track.readyState} · ${s.sampleRate ?? '?'} Hz · ${
    s.echoCancellation ? 'EC on' : 'EC off'
  }`;
}

function renderCtxState(): void {
  if (!ctx) {
    el.dCtx.textContent = '未创建';
    return;
  }
  const extra = typeof ctx.baseLatency === 'number' ? ` · base ${(ctx.baseLatency * 1000).toFixed(1)} ms` : '';
  el.dCtx.textContent = `${ctx.state} · ${ctx.sampleRate} Hz${extra}`;
}

async function startMic(): Promise<void> {
  el.btnMic.disabled = true;
  stopAudioNodes();
  if (stream) stopStream();

  log('请求麦克风（EC off / NS off / AGC off）');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
  } catch (err) {
    log(`麦克风授权/开启失败：${errText(err)}`);
    renderMicState();
    el.btnMic.disabled = false;
    return;
  }
  const track = stream.getAudioTracks()[0];
  log(`麦克风已开启：${track.readyState}`);
  renderMicState();

  if (!Capacitor.isNativePlatform()) {
    log('非原生环境：Web 无 defaultToSpeaker 等价 API，无法保证扬声器');
    el.btnTone.disabled = false;
    el.btnMic.disabled = false;
    return;
  }

  // 顺序很重要：先让 WKWebView 用 getUserMedia 建会话，再用原生覆盖类别与路由。
  log('调用 MegaphoneAudio.ensureSpeaker()');
  try {
    const result = await MegaphoneAudio.ensureSpeaker();
    lastEnsure = result;
    log(
      `ensureSpeaker: category=${result.category} mode=${result.mode} options=[${result.options.join(
        ',',
      )}] override=${result.overrideApplied}`,
    );
    renderRoute(result, result.overrideApplied ? '已 override → speaker' : '未生效');
    // route change 通知是异步的，稍后再回读一次，避免只看到设置瞬间的旧路由
    window.setTimeout(() => {
      void refreshRoute('ensureSpeaker 后回读');
    }, 400);
    el.btnTone.disabled = false;
  } catch (err) {
    log(`ensureSpeaker 失败：${errText(err)}`);
  } finally {
    el.btnMic.disabled = false;
  }
}

async function refreshRoute(note?: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    log('非原生环境，跳过原生路由查询');
    return;
  }
  try {
    const route = await MegaphoneAudio.getOutputRoute();
    el.plugin.textContent = 'MegaphoneAudio · 可用';
    renderRoute(route, lastEnsure ? (lastEnsure.overrideApplied ? '已 override → speaker' : '未生效') : '—');
    log(`${note ?? '查询路由'}：${route.portType}（${PORT_LABELS[route.portType] ?? route.portType}）`);
  } catch (err) {
    el.plugin.textContent = 'MegaphoneAudio · 调用失败';
    log(`查询路由失败：${errText(err)}`);
  }
}

function ensureCtx(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    log(`创建 AudioContext：${ctx.sampleRate} Hz`);
    ctx.addEventListener('statechange', renderCtxState);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  renderCtxState();
  return ctx;
}

async function playTone(): Promise<void> {
  const ac = ensureCtx();
  await ac.resume();
  stopTone();
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = 'sine';
  osc.frequency.value = 1000;
  gain.gain.value = 0.1; // ≈ −20 dBFS 峰值
  osc.connect(gain).connect(ac.destination);
  osc.start();
  toneOsc = osc;
  log('播放 1 kHz / −20 dBFS / 3 s 测试音');
  toneTimer = window.setTimeout(() => {
    stopTone();
    log('测试音结束');
  }, 3000);
}

function stopTone(): void {
  if (toneTimer !== null) {
    window.clearTimeout(toneTimer);
    toneTimer = null;
  }
  if (toneOsc) {
    try {
      toneOsc.stop();
    } catch {
      /* 已停止 */
    }
    toneOsc.disconnect();
    toneOsc = null;
  }
}

function toggleLoop(): void {
  if (!stream) {
    log('请先开启麦克风');
    return;
  }
  const ac = ensureCtx();
  if (passthrough) {
    loopSource?.disconnect();
    loopSource = null;
    passthrough = false;
    el.btnLoop.textContent = '3. 麦克风直通';
    log('直通已关闭');
    return;
  }
  loopSource = ac.createMediaStreamSource(stream);
  const gain = ac.createGain();
  gain.gain.value = 1.0;
  loopSource.connect(gain).connect(ac.destination);
  passthrough = true;
  el.btnLoop.textContent = '3. 关闭直通';
  log('直通已开启（mic → destination，0 dB）');
}

function stopAudioNodes(): void {
  stopTone();
  if (loopSource) {
    loopSource.disconnect();
    loopSource = null;
  }
  passthrough = false;
  el.btnLoop.textContent = '3. 麦克风直通';
  if (ctx) {
    const dying = ctx;
    ctx = null;
    void dying.close().catch(() => undefined);
  }
  renderCtxState();
}

function stopStream(): void {
  if (!stream) return;
  stream.getTracks().forEach((t) => t.stop());
  stream = null;
  renderMicState();
  log('麦克风已释放');
}

async function stopAll(): Promise<void> {
  stopAudioNodes();
  stopStream();
  lastEnsure = null;
  el.btnTone.disabled = true;
  el.dOverride.textContent = '—';
  if (Capacitor.isNativePlatform()) {
    try {
      await MegaphoneAudio.releaseSession();
      log('原生音频会话已释放');
    } catch (err) {
      log(`释放原生会话失败：${errText(err)}`);
    }
  }
  el.verdictCard.dataset.state = 'unknown';
  el.verdictPort.textContent = '已停止';
  el.verdictFlag.textContent = '是否走底部扬声器：未知';
}

function initEnv(): void {
  el.ua.textContent = navigator.userAgent;
  if (!Capacitor.isNativePlatform()) {
    el.platform.textContent = `Web · ${Capacitor.getPlatform()}（Android 试点路径）`;
    el.plugin.textContent = '不可用（非原生环境）';
    el.btnRoute.disabled = true;
    log('Web 模式：iOS 上无法保证扬声器，需装 App 验证');
    return;
  }
  el.platform.textContent = `Native · ${Capacitor.getPlatform()}`;
  el.plugin.textContent = 'MegaphoneAudio · 查询中…';

  MegaphoneAudio.addListener('routeChange', (data) => {
    const reason = ROUTE_REASONS[data.reason] ?? `reason=${data.reason}`;
    log(`routeChange(${reason}) → ${data.portType}`);
    renderRoute(data, lastEnsure ? (lastEnsure.overrideApplied ? '已 override → speaker' : '未生效') : '—');
  })
    .then((sub) => {
      routeSub = sub;
      log('已订阅原生 routeChange');
    })
    .catch((err: unknown) => log(`订阅 routeChange 失败：${errText(err)}`));

  void refreshRoute('启动时查询');
}

el.btnMic.addEventListener('click', () => void startMic());
el.btnTone.addEventListener('click', () => void playTone());
el.btnLoop.addEventListener('click', toggleLoop);
el.btnRoute.addEventListener('click', () => void refreshRoute());
el.btnStop.addEventListener('click', () => void stopAll());

el.btnTone.disabled = true;
renderMicState();
renderCtxState();
initEnv();

window.addEventListener('pagehide', () => {
  stopAudioNodes();
  stopStream();
  if (routeSub) void routeSub.remove();
});
