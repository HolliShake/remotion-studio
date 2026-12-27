import { describe, expect, it } from 'vitest';
import { previewSandboxForOrigins } from '@/modules/render/ui/preview-panel';

describe('preview iframe sandbox', () => {
  it('allows same-origin cookies for a separate preview origin', () => {
    expect(previewSandboxForOrigins('http://localhost:3057', 'http://localhost:3000')).toBe(
      'allow-scripts allow-pointer-lock allow-same-origin',
    );
  });

  it('does not add same-origin permission for a same-origin preview', () => {
    expect(previewSandboxForOrigins('', 'http://localhost:3000')).toBe(
      'allow-scripts allow-pointer-lock',
    );
    expect(previewSandboxForOrigins('http://localhost:3000', 'http://localhost:3000')).toBe(
      'allow-scripts allow-pointer-lock',
    );
  });
});
