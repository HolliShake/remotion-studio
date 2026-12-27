import { describe, expect, it } from 'vitest';
import { storageWriteFailure } from '@/modules/agent/application/orchestrator';

describe('generation storage write errors', () => {
  it('explains Linux per-user quota error -122', () => {
    const error = Object.assign(new Error('Unknown system error -122'), {
      code: 'UNKNOWN',
      errno: -122,
    });

    expect(storageWriteFailure(error)?.message).toContain('filesystem quota was exceeded');
  });

  it('explains a full filesystem', () => {
    const error = Object.assign(new Error('no space'), {
      code: 'ENOSPC',
      errno: -28,
    });

    expect(storageWriteFailure(error)?.message).toContain('filesystem is out of space');
  });

  it('leaves unrelated rendering errors eligible for repair attempts', () => {
    expect(storageWriteFailure(new Error('invalid composition'))).toBeNull();
  });
});
