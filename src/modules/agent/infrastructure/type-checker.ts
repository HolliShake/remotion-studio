import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import type { TypeCheckResult, TypeChecker } from '../application/ports';

/** Only these imports may appear in generated item code. */
const ALLOWED_IMPORTS = new Set([
  'remotion',
  'react',
  'react-dom',
  // 3D: three.js core, its React renderer, and Remotion's three integration.
  'three',
  '@react-three/fiber',
  '@remotion/three',
]);
const isAllowedImport = (specifier: string): boolean => {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return true;
  if (ALLOWED_IMPORTS.has(specifier)) return true;
  if (specifier.startsWith('@remotion/')) return true;
  return false;
};

const collectSourceFiles = async (srcDir: string): Promise<string[]> => {
  const entries = await fs.readdir(srcDir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const abs = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(abs)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(abs);
    }
  }
  return files;
};

/**
 * Typechecks a scene with the project's TypeScript and restricts bundle
 * imports to an allowed package list (remotion, @remotion/*, react, relative
 * files). Resolution walks the workspace's node_modules symlink, so scenes
 * never need their own install.
 */
export const createTypeChecker = (): TypeChecker => ({
  async checkScene(projectAbsPath, sceneSlug): Promise<TypeCheckResult> {
    const srcDir = path.join(projectAbsPath, 'scenes', sceneSlug, 'src');
    const rootNames = await collectSourceFiles(srcDir);
    if (rootNames.length === 0) {
      return { ok: true, errors: [] };
    }

    const config: ts.CompilerOptions = {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
      isolatedModules: true,
      forceConsistentCasingInFileNames: true,
    };

    const program = ts.createProgram(rootNames, config);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const errors: TypeCheckResult['errors'] = [];
    for (const diagnostic of diagnostics) {
      if (!diagnostic.file) continue;
      if (!diagnostic.file.fileName.startsWith(srcDir)) continue;
      const line = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1;
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
      errors.push({
        file: path.relative(srcDir, diagnostic.file.fileName),
        line,
        message,
      });
      if (errors.length >= 50) break;
    }

    // Import allowlist: a scene must not reach other users' files or
    // arbitrary packages.
    const importErrors: TypeCheckResult['errors'] = [];
    for (const file of rootNames) {
      const sourceFile = program.getSourceFile(file);
      if (!sourceFile) continue;
      sourceFile.forEachChild(function walk(node) {
        const specifiers: { text: string; line: number }[] = [];
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          specifiers.push({
            text: node.moduleSpecifier.text,
            line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          });
        }
        if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push({
            text: node.moduleSpecifier.text,
            line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          });
        }
        if (
          ts.isCallExpression(node) &&
          node.expression.getText() === 'require' &&
          node.arguments.length === 1
        ) {
          const argument = node.arguments[0];
          if (argument && ts.isStringLiteral(argument)) {
            specifiers.push({
              text: argument.text,
              line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            });
          }
        }
        for (const spec of specifiers) {
          if (!isAllowedImport(spec.text)) {
            importErrors.push({
              file: path.relative(srcDir, file),
              line: spec.line,
              message: `Import "${spec.text}" is not allowed. Only remotion, @remotion/*, react, three, @react-three/fiber and relative files can be imported.`,
            });
          }
        }
        node.forEachChild(walk);
      });
    }

    const all = [...errors, ...importErrors];
    return { ok: all.length === 0, errors: all };
  },
});
