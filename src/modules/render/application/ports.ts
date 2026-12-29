export interface PreviewSceneInput {
  sceneId: string;
  projectId: string;
  projectAbsPath: string;
  slug: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}

/**
 * The worker builds each scene with esbuild into a bundle that mounts
 * `@remotion/player`, served from the separate preview origin.
 */
export interface PreviewBuilder {
  build(input: PreviewSceneInput, onProgress?: (message: string) => Promise<void>): Promise<void>;
}

export interface RenderProgress {
  (value: number): void;
}

export interface VideoRenderer {
  /** Renders one scene to `<project>/renders/<sceneId>-<timestamp>.mp4`. */
  renderScene(input: {
    projectAbsPath: string;
    scene: PreviewSceneInput;
    onProgress: RenderProgress;
    /** Aborting stops the encoder instead of finishing a cancelled export. */
    signal?: AbortSignal;
  }): Promise<string>;
  /** Renders all scenes in `position` order as one video. */
  renderProject(input: {
    projectAbsPath: string;
    scenes: PreviewSceneInput[];
    onProgress: RenderProgress;
    /** Aborting stops the encoder instead of finishing a cancelled export. */
    signal?: AbortSignal;
  }): Promise<string>;
}
