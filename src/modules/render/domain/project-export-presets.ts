export const PROJECT_EXPORT_PRESET_IDS = ['desktop', 'reels'] as const;

export type ProjectExportPresetId = (typeof PROJECT_EXPORT_PRESET_IDS)[number];

export const PROJECT_EXPORT_PRESETS = {
  desktop: {
    label: 'Desktop — 2K (2560×1440)',
    width: 2560,
    height: 1440,
  },
  reels: {
    label: 'Reels (mobile) — 2K (1440×2560)',
    width: 1440,
    height: 2560,
  },
} as const satisfies Record<
  ProjectExportPresetId,
  { label: string; width: number; height: number }
>;
