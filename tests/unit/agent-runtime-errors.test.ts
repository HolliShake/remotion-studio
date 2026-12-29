import { describe, expect, it } from 'vitest';
import { isAuthorizationFailure } from '@/modules/agent/application/runtime-errors';

describe('isAuthorizationFailure', () => {
  it('recognizes the Copilot authorization message', () => {
    expect(
      isAuthorizationFailure(
        new Error('Authorization error. Your credentials may be expired or invalid.'),
      ),
    ).toBe(true);
  });

  it('recognizes an HTTP 401 wrapped as a cause', () => {
    expect(
      isAuthorizationFailure(new Error('Request failed', { cause: { statusCode: 401 } })),
    ).toBe(true);
  });

  it('does not classify unrelated generation errors as authorization failures', () => {
    expect(isAuthorizationFailure(new Error('The model request timed out.'))).toBe(false);
  });
});
