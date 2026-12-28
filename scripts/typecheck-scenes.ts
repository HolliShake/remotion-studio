/** Typechecks studio scenes with the app's own checker. Usage: tsx scripts/typecheck-scenes.ts <workspaceRoot> <slug...> */
import { createTypeChecker } from '../src/modules/agent/infrastructure/type-checker';

const main = async (): Promise<void> => {
  const root = process.argv[2]!;
  const slugs = process.argv.slice(3);
  let failed = false;
  for (const slug of slugs) {
    const result = await createTypeChecker().checkScene(root, slug);
    console.log(`${slug}: ${result.ok ? 'OK' : `${result.errors.length} error(s)`}`);
    for (const e of result.errors.slice(0, 12)) console.log(`  ${e.file}:${e.line} ${e.message}`);
    if (!result.ok) failed = true;
  }
  process.exit(failed ? 1 : 0);
};
void main();
