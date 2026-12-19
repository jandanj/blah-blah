import { describe, expect, it } from 'vitest';
import { createError, normalizeError } from '../errors';
import type { ErrorCode } from '../types';

function namedError(name: string, message = 'test failure'): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe('normalizeError', () => {
  const cases: Array<[string, ErrorCode]> = [
    ['NotAllowedError', 'PERMISSION_DENIED'],
    ['SecurityError', 'PERMISSION_DENIED'],
    ['NotFoundError', 'NO_DEVICE'],
    ['DevicesNotFoundError', 'NO_DEVICE'],
    ['NotReadableError', 'DEVICE_BUSY'],
    ['TrackStartError', 'DEVICE_BUSY'],
    ['OverconstrainedError', 'CONSTRAINT_UNSATISFIED'],
    ['AbortError', 'ABORTED'],
    ['SomethingElseError', 'UNKNOWN'],
  ];

  it.each(cases)('%s → %s', (name, code) => {
    expect(normalizeError(namedError(name)).code).toBe(code);
  });

  it('保留原始错误名作为诊断信息', () => {
    const normalized = normalizeError(namedError('NotAllowedError', 'permission blocked'));
    expect(normalized.cause).toContain('NotAllowedError');
    expect(normalized.detail).toContain('permission blocked');
  });

  it('已经是归一化错误时原样返回', () => {
    const error = createError('DEVICE_BUSY');
    expect(normalizeError(error)).toBe(error);
  });

  it('非 Error 值归一到 UNKNOWN', () => {
    expect(normalizeError('boom').code).toBe('UNKNOWN');
  });
});

describe('createError', () => {
  it('权限类错误可重试，且有下一步动作', () => {
    const error = createError('PERMISSION_DENIED');
    expect(error.retryable).toBe(true);
    expect(error.action.length).toBeGreaterThan(0);
  });

  it('部署类错误不可重试', () => {
    expect(createError('INSECURE_CONTEXT').retryable).toBe(false);
    expect(createError('UNSUPPORTED_BROWSER').retryable).toBe(false);
  });

  it('设备被占用可重试', () => {
    expect(createError('DEVICE_BUSY').retryable).toBe(true);
  });
});
