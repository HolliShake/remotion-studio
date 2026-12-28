/** Renders one still via the app's own renderer. Usage: tsx scripts/render-still.ts <workspaceRoot> <slug> <sceneId> <frame> */
import { createStillRenderer } from '../src/modules/agent/infrastructure/remotion-renderers';

const main = async (): Promise<void> => {
  const [root, slug, sceneId, frameArg] = process.argv.slice(2);
  const out = await createStillRenderer().renderStill({
    projectAbsPath: root!,
    sceneSlug: slug!,
    sceneId: sceneId!,
    frame: Number(frameArg),
  });
  console.log('STILL:', out);
};
void main();
