import { TOOL_SCHEMAS, ITEM_ENTRY_FILE } from '../domain/agent';
import type { AgentTool, SceneContext } from './ports';
import { describeEffectsForPrompt } from '@/modules/effects/domain/effects-catalog';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { StillRenderer, TypeChecker } from './ports';

/** A verbose log entry for one system command the agent ran (tsc, stills…). */
export interface AgentCommandEvent {
  command: string;
  durationMs: number;
  ok: boolean;
  error?: string;
}

/**
 * The safe tool set, defined once and mapped by each runtime adapter.
 * All paths are resolved with realpath and rejected outside the project,
 * including symlinks; writes are limited to the item's folder.
 */
export const buildAgentTools = (deps: {
  workspace: FileWorkspace;
  typeChecker: TypeChecker;
  stillRenderer: StillRenderer;
  context: SceneContext;
  /** Verbose activity logging: called for every expensive tool command. */
  onCommand?: (event: AgentCommandEvent) => Promise<void>;
}): AgentTool[] => {
  const { workspace, typeChecker, stillRenderer, context } = deps;
  const { projectAbsPath, scene } = context;
  const slug = scene.slug;

  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    // Workspace methods already enforce the guards; this wrapper is the
    // single place to add cross-cutting tool behavior later.
    return fn();
  };

  /** Runs a command-shaped tool call, timed and logged for the verbose feed. */
  const timed = async <T>(command: string, fn: () => Promise<T>): Promise<T> => {
    if (!deps.onCommand) return fn();
    const startedAt = Date.now();
    try {
      const result = await fn();
      await deps.onCommand({ command, durationMs: Date.now() - startedAt, ok: true });
      return result;
    } catch (error) {
      await deps.onCommand({
        command,
        durationMs: Date.now() - startedAt,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  const tool = (
    name: keyof typeof TOOL_SCHEMAS,
    description: string,
    execute: (args: unknown, signal: AbortSignal) => Promise<unknown>,
  ): AgentTool => ({
    name,
    description,
    inputSchema: TOOL_SCHEMAS[name],
    execute: (args, signal) => guard(() => execute(args, signal)),
  });

  return [
    tool(
      'list_files',
      'List files inside the scene source folder (relative paths).',
      async (args) => {
        const { path } = TOOL_SCHEMAS.list_files.parse(args ?? {});
        const files = await workspace.listSceneFiles(projectAbsPath, slug);
        return path ? files.filter((f) => f.startsWith(path)) : files;
      },
    ),
    tool('read_file', 'Read one source file from the scene folder.', async (args) => {
      const { path } = TOOL_SCHEMAS.read_file.parse(args);
      const content = await workspace.readSceneFile(projectAbsPath, slug, path);
      return content ?? null;
    }),
    tool(
      'search_files',
      'Search the scene sources for a text pattern; returns path, line and text.',
      async (args) => {
        const { pattern, path } = TOOL_SCHEMAS.search_files.parse(args);
        const hits = await workspace.searchSceneFiles(projectAbsPath, slug, pattern);
        return path ? hits.filter((h) => h.path.startsWith(path)) : hits;
      },
    ),
    tool(
      'write_file',
      `Create or overwrite a file inside the current item's folder (src/items/${context.item.id}/). The entry file must be ${ITEM_ENTRY_FILE}.`,
      async (args) => {
        const { path, content } = TOOL_SCHEMAS.write_file.parse(args);
        await workspace.writeItemFile(projectAbsPath, slug, context.item.id, path, content);
        return { written: path };
      },
    ),
    tool(
      'edit_file',
      "Replace the first occurrence of `find` with `replace` inside a file of the current item's folder.",
      async (args) => {
        const { path, find, replace } = TOOL_SCHEMAS.edit_file.parse(args);
        const content = await workspace.readSceneFile(projectAbsPath, slug, path);
        if (content === undefined) throw new Error(`File not found: ${path}`);
        if (!content.includes(find)) throw new Error(`Text not found in ${path}.`);
        await workspace.writeItemFile(
          projectAbsPath,
          slug,
          context.item.id,
          path,
          // A replacer function: `$&`, `$$`… in source code must stay literal.
          content.replace(find, () => replace),
        );
        return { edited: path };
      },
    ),
    tool(
      'create_directory',
      "Create a directory inside the current item's folder.",
      async (args) => {
        const { path } = TOOL_SCHEMAS.create_directory.parse(args);
        await workspace.createItemDirectory(projectAbsPath, slug, context.item.id, path);
        return { created: path };
      },
    ),
    tool('move_path', "Move or rename a file within the current item's folder.", async (args) => {
      const { from, to } = TOOL_SCHEMAS.move_path.parse(args);
      await workspace.moveItemPath(projectAbsPath, slug, context.item.id, from, to);
      return { moved: `${from} -> ${to}` };
    }),
    tool(
      'delete_path',
      "Delete a file or folder inside the current item's folder.",
      async (args) => {
        const { path } = TOOL_SCHEMAS.delete_path.parse(args);
        await workspace.deleteItemPath(projectAbsPath, slug, context.item.id, path);
        return { deleted: path };
      },
    ),
    tool(
      'get_scene_context',
      'Get the scene size, fps, duration, neighboring items and mentioned assets as JSON.',
      // Only what helps design the clip: no owner ids or server paths, and
      // fewer tokens on every later model turn.
      async () => ({
        scene: {
          title: scene.title,
          description: scene.description,
          width: scene.width,
          height: scene.height,
          fps: scene.fps,
          durationInFrames: scene.durationInFrames,
        },
        item: context.item,
        trackType: context.trackType,
        neighbors: context.neighbors,
        mentionedAssets: context.mentionedAssets,
        itemAsset: context.itemAsset,
      }),
    ),
    tool('typecheck_scene', 'Typecheck the scene sources; returns compiler errors.', async () => {
      return timed(`tsc --noEmit scenes/${slug}/src`, () =>
        typeChecker.checkScene(projectAbsPath, slug),
      );
    }),
    tool(
      'render_still',
      'Render one frame of the scene to a PNG (path is returned) so you can inspect it.',
      async (args, signal) => {
        if (signal.aborted) throw new Error('Cancelled.');
        const { frame } = TOOL_SCHEMAS.render_still.parse(args ?? {});
        const targetFrame = frame ?? Math.floor(context.item.durationInFrames / 2);
        const outPath = await timed(`remotion still scenes/${slug} --frame=${targetFrame}`, () =>
          stillRenderer.renderStill({
            projectAbsPath,
            sceneSlug: slug,
            sceneId: scene.id,
            frame: targetFrame,
          }),
        );
        return { rendered: outPath, frame: targetFrame };
      },
    ),
  ];
};

/** Composes the user prompt for the first agent attempt. */
export const buildUserPrompt = (context: SceneContext): string => {
  const lines: string[] = [];
  lines.push(
    `Implement the track item "${context.item.id}" of scene "${context.scene.title}" (${context.scene.width}x${context.scene.height} @ ${context.scene.fps} fps, ${context.scene.durationInFrames} frames).`,
  );
  lines.push(
    `The item plays at frame ${context.item.startFrame} for ${context.item.durationInFrames} frames on a ${context.trackType} track.`,
  );
  lines.push('');
  lines.push(`Creative brief: ${context.item.prompt ?? '(no prompt)'}`);
  const effectsBrief = describeEffectsForPrompt(context.effects);
  if (effectsBrief) {
    lines.push('');
    lines.push(effectsBrief);
  }
  if (context.neighbors.length > 0) {
    lines.push('');
    lines.push('Neighboring items on this track:');
    for (const neighbor of context.neighbors) {
      const kind =
        neighbor.source === 'scene'
          ? 'nested scene'
          : neighbor.source === 'asset'
            ? 'asset'
            : `prompt: ${neighbor.prompt?.slice(0, 80) ?? ''}`;
      lines.push(
        `- frames ${neighbor.startFrame}–${neighbor.startFrame + neighbor.durationInFrames}: ${kind}`,
      );
    }
  }
  if (context.mentionedAssets.length > 0) {
    lines.push('');
    lines.push(
      'Assets mentioned in the brief (copy-free: load them via the helper the timeline provides or staticFile):',
    );
    for (const asset of context.mentionedAssets) {
      lines.push(
        `- ${asset.name} (${asset.kind}${asset.durationMs ? `, ${(asset.durationMs / 1000).toFixed(1)}s` : ''}) at ${asset.relativePath}`,
      );
    }
  }
  lines.push('');
  lines.push(
    `Write the component now. Create src/items/${context.item.id}/${ITEM_ENTRY_FILE} with a default export, then call typecheck_scene and fix any errors.`,
  );
  return lines.join('\n');
};
