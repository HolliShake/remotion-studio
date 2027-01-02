import { getDatabase, type Db } from '@/server/db/db';
import type { Actor } from '@/shared/types';
import type { CommandResult } from '@/shared/result';
import { createJobQueue, type JobQueue } from '@/server/jobs/queue';
import { createJobEventStore, type JobEventStore } from '@/server/jobs/events';
import { createFileWorkspace } from '@/modules/projects/infrastructure/file-workspace';
import { createProjectRepository } from '@/modules/projects/infrastructure/project-repository';
import {
  createProject as createProjectCommand,
  updateProject as updateProjectCommand,
  deleteProject as deleteProjectCommand,
  exportProject as exportProjectCommand,
} from '@/modules/projects/application/commands';
import { listProjects, getProject } from '@/modules/projects/application/queries';
import { createSceneRepository } from '@/modules/scenes/infrastructure/scene-repository';
import {
  createScene as createSceneCommand,
  updateScene as updateSceneCommand,
  deleteScene as deleteSceneCommand,
} from '@/modules/scenes/application/commands';
import {
  listScenes,
  getScene,
  listSceneFiles,
  getSceneFileContent,
} from '@/modules/scenes/application/queries';
import { createTrackRepository } from '@/modules/timeline/infrastructure/track-repository';
import { createTrackItemRepository } from '@/modules/timeline/infrastructure/track-item-repository';
import { createTimelineService } from '@/modules/timeline/infrastructure/timeline-compiler';
import {
  createTrack,
  updateTrack,
  deleteTrack,
  createTrackItem,
  moveTrackItem,
  resizeTrackItem,
  updateTrackItemPrompt,
  updateTrackItemEffects,
  updateTrackItemSettings,
  deleteTrackItem,
} from '@/modules/timeline/application/commands';
import { getSceneTimeline, getTrackItem } from '@/modules/timeline/application/queries';
import { createAssetRepository } from '@/modules/assets/infrastructure/asset-repository';
import {
  createAssetStore,
  createAssetInspector,
} from '@/modules/assets/infrastructure/asset-store';
import { uploadAsset, deleteAsset } from '@/modules/assets/application/commands';
import { createWaveformComputer } from '@/modules/assets/infrastructure/asset-store';
import { getAssetContent, listAssets } from '@/modules/assets/application/queries';
import {
  attachAudioToScene,
  speakInScene,
  speechStatus,
  synthesizeSpeech,
} from '@/modules/assets/application/speech';
import { createAudioGenerator } from '@/modules/assets/infrastructure/qvac-tts-client';
import type { AudioGenerator } from '@/modules/assets/application/ports';
import { queueGenerateItem } from '@/modules/agent/application/commands';
import { createJobLookup } from '@/modules/render/infrastructure/job-lookup';
import {
  queuePreview,
  queueRender,
  queueStill,
  cancelJob,
} from '@/modules/render/application/commands';
import { getJob, listJobs } from '@/modules/render/application/queries';
import { createCopilotConnectionStore } from '@/modules/copilot/infrastructure/copilot-connection-store';
import { createGithubAccountStore } from '@/modules/ai-settings/infrastructure/github-account-repository';
import {
  createMcpTokenStore,
  createProviderConfigStore,
  generateMcpToken,
} from '@/modules/ai-settings/infrastructure/ai-settings-repositories';
import { createProviderModelLister } from '@/modules/ai-settings/infrastructure/provider-model-lister';
import { getAiSettings, getOrCreateMcpToken } from '@/modules/ai-settings/application/queries';
import {
  deleteProviderConfig,
  regenerateMcpToken,
  saveProviderConfig,
} from '@/modules/ai-settings/application/commands';
import { createCopilotTokenInspector } from '@/modules/copilot/infrastructure/copilot-hub';
import { selectCopilotModel } from '@/modules/copilot/application/commands';
import { decryptToken, encryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';
import { queueProjectAutopilot } from '@/modules/autopilot/application/autopilot';
import { getCopilotConnection, getCopilotModels } from '@/modules/copilot/application/queries';
import { env } from '@/env';
import { err, ok } from 'neverthrow';
import { DomainError } from '@/shared/errors';
import { recoverFailedJobsForUser } from '@/server/jobs/recovery';
import { logger } from '@/server/logger';

export interface StudioContainer {
  db: Db;
  queue: JobQueue;
  events: JobEventStore;
  commands: {
    createProject: ReturnType<typeof createProjectCommand>;
    updateProject: ReturnType<typeof updateProjectCommand>;
    deleteProject: ReturnType<typeof deleteProjectCommand>;
    exportProject: ReturnType<typeof exportProjectCommand>;
    createScene: ReturnType<typeof createSceneCommand>;
    updateScene: ReturnType<typeof updateSceneCommand>;
    deleteScene: ReturnType<typeof deleteSceneCommand>;
    createTrack: ReturnType<typeof createTrack>;
    updateTrack: ReturnType<typeof updateTrack>;
    deleteTrack: ReturnType<typeof deleteTrack>;
    createTrackItem: ReturnType<typeof createTrackItem>;
    moveTrackItem: ReturnType<typeof moveTrackItem>;
    resizeTrackItem: ReturnType<typeof resizeTrackItem>;
    updateTrackItemPrompt: ReturnType<typeof updateTrackItemPrompt>;
    updateTrackItemEffects: ReturnType<typeof updateTrackItemEffects>;
    updateTrackItemSettings: ReturnType<typeof updateTrackItemSettings>;
    deleteTrackItem: ReturnType<typeof deleteTrackItem>;
    uploadAsset: ReturnType<typeof uploadAsset>;
    deleteAsset: ReturnType<typeof deleteAsset>;
    queueGenerateItem: ReturnType<typeof queueGenerateItem>;
    synthesizeSpeech: ReturnType<typeof synthesizeSpeech>;
    attachAudioToScene: ReturnType<typeof attachAudioToScene>;
    speakInScene: ReturnType<typeof speakInScene>;
    speechStatus: () => ReturnType<typeof speechStatus>;
    queuePreview: ReturnType<typeof queuePreview>;
    queueRender: ReturnType<typeof queueRender>;
    queueStill: ReturnType<typeof queueStill>;
    cancelJob: ReturnType<typeof cancelJob>;
    selectCopilotModel: ReturnType<typeof selectCopilotModel>;
    saveProviderConfig: ReturnType<typeof saveProviderConfig>;
    queueProjectAutopilot: ReturnType<typeof queueProjectAutopilot>;
    deleteProviderConfig: ReturnType<typeof deleteProviderConfig>;
    regenerateMcpToken: ReturnType<typeof regenerateMcpToken>;
    recoverFailedJobs: (
      actor: Actor,
    ) => Promise<CommandResult<{ jobs: Awaited<ReturnType<typeof recoverFailedJobsForUser>> }>>;
  };
  queries: {
    listProjects: ReturnType<typeof listProjects>;
    getProject: ReturnType<typeof getProject>;
    listScenes: ReturnType<typeof listScenes>;
    getScene: ReturnType<typeof getScene>;
    listSceneFiles: ReturnType<typeof listSceneFiles>;
    getSceneFileContent: ReturnType<typeof getSceneFileContent>;
    getSceneTimeline: ReturnType<typeof getSceneTimeline>;
    getTrackItem: ReturnType<typeof getTrackItem>;
    listAssets: ReturnType<typeof listAssets>;
    getAssetContent: ReturnType<typeof getAssetContent>;
    getJob: ReturnType<typeof getJob>;
    listJobs: ReturnType<typeof listJobs>;
    getCopilotConnection: ReturnType<typeof getCopilotConnection>;
    getCopilotModels: ReturnType<typeof getCopilotModels>;
    getAiSettings: ReturnType<typeof getAiSettings>;
    getOrCreateMcpToken: ReturnType<typeof getOrCreateMcpToken>;
    listProviderModels: ReturnType<typeof createProviderModelLister>['list'];
  };
  /** Copilot connection storage shared by the routes and the worker runtime. */
  copilot: {
    connections: ReturnType<typeof createCopilotConnectionStore>;
  };
  workspace: ReturnType<typeof createFileWorkspace>;
  timeline: ReturnType<typeof createTimelineService>;
  /** Login-method policy stores (GitHub account, custom provider, MCP token). */
  aiSettings: {
    githubAccounts: ReturnType<typeof createGithubAccountStore>;
    providerConfigs: ReturnType<typeof createProviderConfigStore>;
    mcpTokens: ReturnType<typeof createMcpTokenStore>;
    resolveMcpActor: ReturnType<typeof createMcpTokenStore>['findActor'];
  };
}

/**
 * Composition root: wires ports to adapters. Both the Next.js app and the
 * worker reuse these handlers; the worker adds the render/agent adapters.
 */
export type ContainerOverrides = {
  /** Replaces the configured speech provider (tests inject a fake one). */
  audioGenerator?: AudioGenerator;
};

export const createContainer = (db: Db, overrides: ContainerOverrides = {}): StudioContainer => {
  const workspace = createFileWorkspace();
  const queue = createJobQueue(db);
  const events = createJobEventStore(db);

  const projects = createProjectRepository(db);
  const scenes = createSceneRepository(db);
  const tracks = createTrackRepository(db);
  const items = createTrackItemRepository(db);
  const assets = createAssetRepository(db);
  const assetStore = createAssetStore();
  const inspector = createAssetInspector();
  const jobs = createJobLookup(db);
  const copilotConnections = createCopilotConnectionStore(db);
  const copilotInspector = createCopilotTokenInspector();
  const tokenCipher = { encrypt: encryptToken, decrypt: decryptToken };
  const githubAccounts = createGithubAccountStore(db);
  const providerConfigs = createProviderConfigStore(db, tokenCipher);
  const mcpTokens = createMcpTokenStore(db);
  const providerModelLister = createProviderModelLister();
  /** The speech provider (local GGUF engine or OpenAI-compatible endpoint). */
  const audioGenerator = overrides.audioGenerator ?? createAudioGenerator();

  const timeline = createTimelineService({ db, workspace, queue });

  const speechDeps = {
    generator: audioGenerator,
    waveform: createWaveformComputer(),
    inspector,
    assets,
    store: assetStore,
    projects,
    scenes,
    tracks,
    items,
    timeline,
  };

  return {
    db,
    queue,
    events,
    workspace,
    timeline,
    commands: {
      createProject: createProjectCommand({ projects, workspace }),
      updateProject: updateProjectCommand({ projects }),
      deleteProject: deleteProjectCommand({ projects, workspace }),
      exportProject: exportProjectCommand({ projects, queue }),
      createScene: createSceneCommand({ scenes, projects, workspace, timeline }),
      updateScene: updateSceneCommand({ scenes, workspace, timeline }),
      deleteScene: deleteSceneCommand({ scenes, projects, workspace }),
      createTrack: createTrack({ tracks }),
      updateTrack: updateTrack({ tracks, timeline }),
      deleteTrack: deleteTrack({ tracks, items, workspace, timeline }),
      createTrackItem: createTrackItem({ tracks, items, scenes, assets, timeline }),
      moveTrackItem: moveTrackItem({ tracks, items, timeline }),
      resizeTrackItem: resizeTrackItem({ tracks, items, timeline }),
      updateTrackItemPrompt: updateTrackItemPrompt({ tracks, items, assets, timeline }),
      updateTrackItemEffects: updateTrackItemEffects({ tracks, items, timeline }),
      updateTrackItemSettings: updateTrackItemSettings({ tracks, items, timeline }),
      deleteTrackItem: deleteTrackItem({ tracks, items, workspace, timeline }),
      uploadAsset: uploadAsset({
        assets,
        projects,
        store: assetStore,
        inspector,
        maxUploadMb: env.MAX_UPLOAD_MB,
      }),
      deleteAsset: deleteAsset({ assets, projects, store: assetStore }),
      queueGenerateItem: queueGenerateItem({ items, queue }),
      synthesizeSpeech: synthesizeSpeech(speechDeps),
      attachAudioToScene: attachAudioToScene(speechDeps),
      speakInScene: speakInScene(speechDeps),
      speechStatus: () => speechStatus(audioGenerator),
      queuePreview: queuePreview({ scenes, queue }),
      queueRender: queueRender({ scenes, queue }),
      queueStill: queueStill({ scenes, queue }),
      cancelJob: cancelJob({ queue, jobs }),
      selectCopilotModel: selectCopilotModel({
        connections: copilotConnections,
        cipher: tokenCipher,
        simulation: { enabled: env.AGENT_RUNTIME === 'copilot-sim' },
      }),
      queueProjectAutopilot: queueProjectAutopilot({ projects, queue }),
      saveProviderConfig: saveProviderConfig({
        githubAccounts,
        providerConfigs,
        lister: providerModelLister,
        cipher: tokenCipher,
      }),
      deleteProviderConfig: deleteProviderConfig({ providerConfigs }),
      regenerateMcpToken: regenerateMcpToken({
        mcpTokens,
        generate: generateMcpToken,
      }),
      recoverFailedJobs: async (actor) => {
        try {
          const jobs = await recoverFailedJobsForUser(
            {
              db,
              appendEvent: events.append,
              log: (message, data) => logger.info(data ?? {}, message),
            },
            actor.userId,
          );
          return ok({ jobs });
        } catch (error) {
          return err(error as DomainError);
        }
      },
    },
    queries: {
      listProjects: listProjects({ projects }),
      getProject: getProject({ projects }),
      listScenes: listScenes({ scenes, projects }),
      getScene: getScene({ scenes }),
      listSceneFiles: listSceneFiles({ scenes, projects, workspace }),
      getSceneFileContent: getSceneFileContent({ scenes, projects, workspace }),
      getSceneTimeline: getSceneTimeline({ tracks, items }),
      getTrackItem: getTrackItem({ tracks, items }),
      listAssets: listAssets({ assets, projects }),
      getAssetContent: getAssetContent({ assets, projects, store: assetStore }),
      getJob: getJob({ jobs }),
      listJobs: listJobs({ jobs }),
      getCopilotConnection: getCopilotConnection({ connections: copilotConnections }),
      getAiSettings: getAiSettings({
        githubAccounts,
        copilotConnections,
        inspector: copilotInspector,
        cipher: tokenCipher,
        providerConfigs,
        mcpTokens,
      }),
      getOrCreateMcpToken: getOrCreateMcpToken({
        mcpTokens,
        generate: generateMcpToken,
      }),
      listProviderModels: providerModelLister.list,
      getCopilotModels: getCopilotModels({
        connections: copilotConnections,
        inspector: copilotInspector,
        simulation: { enabled: env.AGENT_RUNTIME === 'copilot-sim' },
      }),
    },
    copilot: {
      connections: copilotConnections,
    },
    aiSettings: {
      githubAccounts,
      providerConfigs,
      mcpTokens,
      resolveMcpActor: mcpTokens.findActor,
    },
  };
};

let singleton: StudioContainer | undefined;

/** The web app's container (one per process; dev HMR-safe via globalThis). */
export const getContainer = (): StudioContainer => {
  const globalStore = globalThis as { __studioContainer?: StudioContainer };
  if (!singleton) {
    singleton = globalStore.__studioContainer ?? createContainer(getDatabase().db);
    globalStore.__studioContainer = singleton;
  }
  return singleton;
};
