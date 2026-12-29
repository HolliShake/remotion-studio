import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import stylistic from '@stylistic/eslint-plugin';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/semi': ['error', 'always'],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
      '@stylistic/jsx-quotes': ['error', 'prefer-single'],
    },
  },
  {
    // The domain and application layers must stay framework- and database-agnostic.
    files: ['src/modules/*/domain/**', 'src/modules/*/application/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: ['next', 'next/*', 'react', 'react-dom', 'drizzle-orm', 'drizzle-orm/*', '**/infrastructure/**', '**/ui/**'],
      }],
    },
  },
  {
    // Server-only infrastructure and composition code must never leak into client bundles.
    files: ['src/server/**', 'worker/**', 'src/modules/*/infrastructure/**/*.server.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['next/navigation'] }],
    },
  },
  {
    files: ['tests/**', 'playwright.config.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },
  // The teaser's clip files are template fragments composed by
  // scripts/teaser/build.mjs; the studio's own typechecker verifies the
  // composed components when they are submitted over MCP.
  globalIgnores([
    '.next/**',
    'next-env.d.ts',
    'drizzle/**',
    'data/**',
    '.tmp/**',
    'node_modules/**',
    'scripts/teaser/clips/**',
    'scripts/teaser/prelude.ts',
    'scripts/teaser/output/**',
  ]),
]);
