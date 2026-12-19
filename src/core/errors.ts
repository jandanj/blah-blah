import type { EngineError, ErrorCode } from './types';

const CATALOG: Record<ErrorCode, { title: string; action: string; retryable: boolean }> = {
  PERMISSION_DENIED: {
    title: '麦克风权限被拒绝',
    action: '点击地址栏的站点图标 → 站点设置 → 将「麦克风」改为允许，然后重试。',
    retryable: true,
  },
  NO_DEVICE: {
    title: '未检测到麦克风',
    action: '连接耳麦或麦克风后重试，并检查系统声音输入设置。',
    retryable: true,
  },
  DEVICE_BUSY: {
    title: '麦克风被占用',
    action: '关闭正在使用麦克风的会议、录音或直播软件，然后重试。',
    retryable: true,
  },
  CONSTRAINT_UNSATISFIED: {
    title: '设备不支持请求的音频参数',
    action: '可重试；核心会自动降级到设备支持的参数。',
    retryable: true,
  },
  ABORTED: {
    title: '启动被中断',
    action: '请重新点击「开始监听」。',
    retryable: true,
  },
  INSECURE_CONTEXT: {
    title: '当前不是安全上下文',
    action: '请通过 https 或 localhost 访问本页面，浏览器才会开放麦克风。',
    retryable: false,
  },
  UNSUPPORTED_BROWSER: {
    title: '浏览器不支持所需能力',
    action: '请使用近两年的 Chrome、Edge、Firefox 或 Safari 桌面版打开。',
    retryable: false,
  },
  DEVICE_LOST: {
    title: '麦克风连接中断',
    action: '自动恢复未成功，请检查设备连接后重新开始监听。',
    retryable: true,
  },
  UNKNOWN: {
    title: '启动失败',
    action: '请重新尝试；若持续失败，检查系统麦克风权限与设备占用情况。',
    retryable: true,
  },
};

const NAME_MAP: Record<string, ErrorCode> = {
  NotAllowedError: 'PERMISSION_DENIED',
  SecurityError: 'PERMISSION_DENIED',
  PermissionDeniedError: 'PERMISSION_DENIED',
  NotFoundError: 'NO_DEVICE',
  DevicesNotFoundError: 'NO_DEVICE',
  NotReadableError: 'DEVICE_BUSY',
  TrackStartError: 'DEVICE_BUSY',
  OverconstrainedError: 'CONSTRAINT_UNSATISFIED',
  ConstraintNotSatisfiedError: 'CONSTRAINT_UNSATISFIED',
  AbortError: 'ABORTED',
};

export function createError(code: ErrorCode, cause?: string): EngineError {
  const meta = CATALOG[code];
  return {
    code,
    title: meta.title,
    detail: cause ?? '',
    action: meta.action,
    retryable: meta.retryable,
    cause,
  };
}

/** 把浏览器/适配器抛出的异常归一成有限错误码 */
export function normalizeError(error: unknown): EngineError {
  if (isEngineError(error)) return error;
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  const code = NAME_MAP[name] ?? 'UNKNOWN';
  return createError(code, name ? `${name}: ${message}` : message);
}

function isEngineError(value: unknown): value is EngineError {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<EngineError>;
  return typeof candidate.code === 'string' && typeof candidate.title === 'string';
}
