/**
 * The catalog of built-in Remotion effects users can attach to prompt items
 * (kind: 'item') or to a whole track (kind: 'transition').
 *
 * Each entry carries the agent-facing instructions (`prompt`) and a compact
 * usage snippet. When an item has effects selected, `buildUserPrompt` appends
 * them so the writing agent implements the item with those effects, and the
 * timeline compiler renders track-level transitions with @remotion/transitions.
 *
 * Keep every effect implementable with the Remotion packages installed in this
 * repo — anything added here must resolve from the scene's node_modules.
 */

export type EffectKind = 'item' | 'transition';

export type EffectCategory =
  | 'Motion'
  | 'Motion blur'
  | 'Noise & grain'
  | 'Path animation'
  | 'Camera'
  | 'Text & typography'
  | 'Visual style'
  | 'Audio';

export interface EffectSpec {
  /** Stable id persisted on track_item.effects / track.transition. */
  readonly id: string;
  readonly name: string;
  readonly kind: EffectKind;
  readonly category: EffectCategory;
  /** One-line human description shown in the UI. */
  readonly description: string;
  /** Remotion packages the generated code must import. */
  readonly packages: string[];
  /** Agent instructions, appended to the creative brief. */
  readonly prompt: string;
  /** Compact usage snippet for the agent. */
  readonly snippet: string;
}

export const EFFECT_CATALOG: readonly EffectSpec[] = [
  // ── Item effects: Motion ─────────────────────────────────────────────────
  {
    id: 'spring-entrance',
    name: 'Spring entrance',
    kind: 'item',
    category: 'Motion',
    description: 'Elements pop in with Remotion spring() physics.',
    packages: ['remotion'],
    prompt:
      'Use spring() from remotion for every entrance: drive opacity and a scale/translation with the spring value so elements overshoot slightly and settle naturally. Stagger multiple elements by offsetting the spring frame delay.',
    snippet: 'const scale = spring({ frame, fps, config: { damping: 12 } });',
  },
  {
    id: 'eased-exit',
    name: 'Eased exit',
    kind: 'item',
    category: 'Motion',
    description: 'Fade/slide out through interpolate with easing.',
    packages: ['remotion'],
    prompt:
      'Add an eased exit near the end of the item: interpolate the last ~20% of frames with Easing.bezier or Easing.inOut(Easing.cubic), always with extrapolateLeft/Right clamping.',
    snippet: `const opacity = interpolate(frame, [duration - 15, duration], [1, 0], {
  extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  easing: Easing.bezier(0.4, 0, 0.2, 1),
});`,
  },
  {
    id: 'parallax',
    name: 'Parallax layers',
    kind: 'item',
    category: 'Motion',
    description: 'Layered depths moving at different speeds.',
    packages: ['remotion'],
    prompt:
      'Compose at least two AbsoluteFill layers moving at different interpolate() speeds to create parallax depth; derive speeds from useVideoConfig() so a resize rescales them.',
    snippet: `const back = interpolate(frame, [0, duration], [0, -80]);
const front = interpolate(frame, [0, duration], [0, -220]);`,
  },
  {
    id: 'stagger-reveal',
    name: 'Staggered reveal',
    kind: 'item',
    category: 'Motion',
    description: 'Children appear one after another with delay.',
    packages: ['remotion'],
    prompt:
      'Reveal child elements in a stagger: compute a per-index delay (e.g. i * 4 frames) and drive each child with its own spring or interpolated progress.',
    snippet: `const delay = i * 4;
const p = spring({ frame: frame - delay, fps, config: { damping: 200 } });`,
  },

  // ── Item effects: Motion blur ────────────────────────────────────────────
  {
    id: 'motion-blur',
    name: 'Motion blur',
    kind: 'item',
    category: 'Motion blur',
    description: 'Real motion blur from @remotion/motion-blur.',
    packages: ['@remotion/motion-blur'],
    prompt:
      'Wrap the moving content in <MotionBlur> from @remotion/motion-blur so fast motion smears realistically; keep blurAmount modest (e.g. 0.8) to stay performant.',
    snippet: `import { MotionBlur } from '@remotion/motion-blur';
<MotionBlur blurAmount={0.8} style={{ flex: 1 }}>{children}</MotionBlur>`,
  },
  {
    id: 'trail-blur',
    name: 'Trail blur',
    kind: 'item',
    category: 'Motion blur',
    description: 'Ghosted trails behind moving elements.',
    packages: ['@remotion/motion-blur'],
    prompt:
      'Use <TrailBlur> from @remotion/motion-blur to leave ghosted trails behind the main moving element (e.g. a logo or title).',
    snippet: `import { TrailBlur } from '@remotion/motion-blur';
<TrailBlur style={{ flex: 1 }}>{children}</TrailBlur>`,
  },

  // ── Item effects: Noise & grain ──────────────────────────────────────────
  {
    id: 'film-grain',
    name: 'Film grain',
    kind: 'item',
    category: 'Noise & grain',
    description: 'Animated monochrome grain overlay.',
    packages: ['@remotion/noise'],
    prompt:
      'Add a film grain overlay: use noise from @remotion/noise (e.g. noise2d) sampled per frame, rendered as an SVG turbulence filter or a tiled overlay with low opacity (≤ 0.08) so it reads as texture, not static.',
    snippet: `import { noise2d } from '@remotion/noise';
const grain = noise2d('grain', frame, 0);`,
  },
  {
    id: 'noise-wobble',
    name: 'Noise wobble',
    kind: 'item',
    category: 'Noise & grain',
    description: 'Organic wobble driven by smooth noise.',
    packages: ['@remotion/noise'],
    prompt:
      'Drive an organic wobble (position, rotation or scale) with noise3d from @remotion/noise so the element drifts smoothly instead of linearly.',
    snippet: `import { noise3d } from '@remotion/noise';
const wobble = noise3d('wobble', frame / 10, 0, 0) * 12;`,
  },
  {
    id: 'glitch',
    name: 'Glitch',
    kind: 'item',
    category: 'Noise & grain',
    description: 'Digital glitch: displacement + RGB split.',
    packages: ['@remotion/noise'],
    prompt:
      'Create a digital glitch: at noise-driven intervals (use noise from @remotion/noise to pick glitch frames), displace slices of the composition horizontally and briefly split red/blue channels with offset copies.',
    snippet: `const g = noise2d('glitch', frame, 0);
const glitching = g > 0.55;`,
  },

  // ── Item effects: Path animation ─────────────────────────────────────────
  {
    id: 'path-draw',
    name: 'Path draw-on',
    kind: 'item',
    category: 'Path animation',
    description: 'SVG paths draw themselves via evolvePath.',
    packages: ['@remotion/paths'],
    prompt:
      'Animate SVG paths drawing on: use evolvePath(progress, pathD) from @remotion/paths with a spring- or interpolate-driven progress and the original path data; set the result as the <path d>.',
    snippet: `import { evolvePath } from '@remotion/paths';
const d = evolvePath(progress, 'M0,100 L200,0').path;`,
  },
  {
    id: 'path-dash-reveal',
    name: 'Stroke dash reveal',
    kind: 'item',
    category: 'Path animation',
    description: 'Reveal strokes via dash offset and getLength.',
    packages: ['@remotion/paths'],
    prompt:
      'Reveal strokes with a dash animation: getLength from @remotion/paths, then animate strokeDasharray/strokeDashoffset with interpolate().',
    snippet: `import { getLength } from '@remotion/paths';
const len = getLength(d);`,
  },

  // ── Item effects: Camera ─────────────────────────────────────────────────
  {
    id: 'camera-zoom',
    name: 'Camera zoom',
    kind: 'item',
    category: 'Camera',
    description: 'Slow push-in / pull-out on the whole item.',
    packages: ['remotion'],
    prompt:
      'Apply a slow camera zoom: scale the root AbsoluteFill from e.g. 1.0 to 1.12 with a smooth interpolate over the whole item duration; combine with a slight translate for a Ken Burns feel.',
    snippet: 'const scale = interpolate(frame, [0, duration], [1, 1.12]);',
  },
  {
    id: 'camera-shake',
    name: 'Camera shake',
    kind: 'item',
    category: 'Camera',
    description: 'Impact shake driven by springs.',
    packages: ['remotion'],
    prompt:
      'Add an impact camera shake at a chosen beat: translate the root by damped springs (spring with low damping, high mass) on x/y that decay within ~15 frames; keep the amplitude ≤ 1% of width.',
    snippet:
      'const dx = spring({ frame: frame - hit, fps, config: { damping: 10, mass: 0.5 } }) * 8;',
  },
  {
    id: 'pan',
    name: 'Pan',
    kind: 'item',
    category: 'Camera',
    description: 'Horizontal or vertical pan across the item.',
    packages: ['remotion'],
    prompt:
      'Pan across the content with a linear or eased translate driven by interpolate(); keep the content larger than the viewport so edges never show.',
    snippet: 'const x = interpolate(frame, [0, duration], [0, -width * 0.15]);',
  },

  // ── Item effects: Text & typography ──────────────────────────────────────
  {
    id: 'typewriter',
    name: 'Typewriter',
    kind: 'item',
    category: 'Text & typography',
    description: 'Text appears character by character.',
    packages: ['remotion'],
    prompt:
      'Reveal text like a typewriter: slice the string by Math.floor(frame / cps) with a characters-per-second rate (e.g. 18) and keep a blinking caret (opacity toggling every 8 frames).',
    snippet: 'const visible = text.slice(0, Math.floor(frame / 60 * 18));',
  },
  {
    id: 'letter-stagger',
    name: 'Letter stagger',
    kind: 'item',
    category: 'Text & typography',
    description: 'Per-letter springs cascade through the word.',
    packages: ['remotion'],
    prompt:
      'Split the text into letters and animate each with its own delayed spring (delay = index * 2–3 frames), driving opacity plus a y-offset or rotation.',
    snippet: 'letters.map((ch, i) => spring({ frame: frame - i * 2, fps }));',
  },
  {
    id: 'text-reveal-mask',
    name: 'Masked text reveal',
    kind: 'item',
    category: 'Text & typography',
    description: 'Text rises out of a clip mask.',
    packages: ['remotion'],
    prompt:
      'Reveal text lines by sliding them up out of an overflow-hidden clip container, staggered per line.',
    snippet: "overflow: 'hidden' + translateY: interpolate(p, [0, 1], ['100%', '0%'])",
  },

  // ── Item effects: Visual style ───────────────────────────────────────────
  {
    id: 'vignette',
    name: 'Vignette',
    kind: 'item',
    category: 'Visual style',
    description: 'Darkened radial edges focusing the center.',
    packages: ['remotion'],
    prompt:
      'Add a vignette: an AbsoluteFill overlay with a radial-gradient background (transparent center to rgba(0,0,0,0.5) corners), pointer-events none.',
    snippet: "background: 'radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,0.5))'",
  },
  {
    id: 'letterbox',
    name: 'Letterbox',
    kind: 'item',
    category: 'Visual style',
    description: 'Cinematic black bars top and bottom.',
    packages: ['remotion'],
    prompt:
      'Frame the item with cinematic letterbox bars (black AbsoluteFills at top and bottom, each ~10% of height).',
    snippet:
      "<AbsoluteFill style={{ position: 'absolute', top: 0, height: '10%', background: '#000' }} />",
  },
  {
    id: 'scanlines',
    name: 'Scanlines',
    kind: 'item',
    category: 'Visual style',
    description: 'CRT-style horizontal scanlines.',
    packages: ['remotion'],
    prompt:
      'Add subtle CRT scanlines: a repeating-linear-gradient overlay with low opacity (≤ 0.15), 2–3px line spacing.',
    snippet:
      "background: 'repeating-linear-gradient(0deg, rgba(0,0,0,0.25) 0 1px, transparent 1px 3px)'",
  },
  {
    id: 'chromatic-aberration',
    name: 'Chromatic aberration',
    kind: 'item',
    category: 'Visual style',
    description: 'RGB channel split, strongest at edges.',
    packages: ['remotion'],
    prompt:
      'Apply chromatic aberration: render the content twice more with mix-blend-mode screen, isolating red and blue channels via CSS filters, offset by a few pixels that grow toward the edges or on beats.',
    snippet: "filter: 'url(#red-only)', transform: 'translateX(3px)', mixBlendMode: 'screen'",
  },
  {
    id: 'duotone',
    name: 'Duotone',
    kind: 'item',
    category: 'Visual style',
    description: 'Two-tone color grade via CSS filters.',
    packages: ['remotion'],
    prompt:
      'Grade the item as a duotone: use CSS grayscale(1) plus a colored overlay with mix-blend-mode (multiply/screen) to map tones to two colors.',
    snippet: "filter: 'grayscale(1)', overlay with mixBlendMode: 'screen'",
  },
  {
    id: 'blur-pulse',
    name: 'Blur pulse',
    kind: 'item',
    category: 'Visual style',
    description: 'Focus breathes in and out on a beat.',
    packages: ['remotion'],
    prompt:
      'Pulse a blur on the beat: animate CSS filter blur() with interpolate() between 0 and ~8px in short cycles synced to the fps.',
    snippet: 'filter: `blur(${interpolate(frame % 30, [0, 15, 30], [0, 8, 0])}px)`',
  },
  {
    id: 'flash',
    name: 'Flash frames',
    kind: 'item',
    category: 'Visual style',
    description: 'Quick white/color flashes on cuts or beats.',
    packages: ['remotion'],
    prompt:
      'Insert 2-frame white or colored flashes at chosen beats with an AbsoluteFill overlay; never flash faster than 3 Hz.',
    snippet: 'const flash = frame % 30 < 2;',
  },

  // ── Item effects: Audio ──────────────────────────────────────────────────
  {
    id: 'audio-fade-in',
    name: 'Audio fade in',
    kind: 'item',
    category: 'Audio',
    description: 'Volume ramps up over the first seconds.',
    packages: ['remotion'],
    prompt:
      "Ramp the audio volume in over the first ~1 second: use the volume prop with interpolate(frame, [0, fps], [0, 1], { extrapolateRight: 'clamp' }).",
    snippet: "volume={(f) => interpolate(f, [0, 30], [0, 1], { extrapolateRight: 'clamp' })}",
  },
  {
    id: 'audio-fade-out',
    name: 'Audio fade out',
    kind: 'item',
    category: 'Audio',
    description: 'Volume ramps down before the item ends.',
    packages: ['remotion'],
    prompt:
      'Ramp the audio volume down over the last ~1 second with interpolate() and clamping so it ends at silence.',
    snippet:
      "volume={(f) => interpolate(f, [duration - 30, duration], [1, 0], { extrapolateLeft: 'clamp' })}",
  },

  // ── Track transitions (@remotion/transitions) ────────────────────────────
  // Every presentation shipped by the installed @remotion/transitions build,
  // in the order the package documents them.
  {
    id: 'transition-fade',
    name: 'Fade',
    kind: 'transition',
    category: 'Motion',
    description: 'Cross-fade between the items on the track.',
    packages: ['@remotion/transitions'],
    prompt: 'Cross-fade transition.',
    snippet: "import { fade } from '@remotion/transitions/fade';",
  },
  {
    id: 'transition-slide',
    name: 'Slide',
    kind: 'transition',
    category: 'Motion',
    description: 'Items slide in from the side.',
    packages: ['@remotion/transitions'],
    prompt: 'Slide transition.',
    snippet: "import { slide } from '@remotion/transitions/slide';",
  },
  {
    id: 'transition-wipe',
    name: 'Wipe',
    kind: 'transition',
    category: 'Motion',
    description: 'Edge wipe from one item to the next.',
    packages: ['@remotion/transitions'],
    prompt: 'Wipe transition.',
    snippet: "import { wipe } from '@remotion/transitions/wipe';",
  },
  {
    id: 'transition-cube',
    name: 'Cube',
    kind: 'transition',
    category: 'Motion',
    description: 'Rotating 3D cube face carries items across.',
    packages: ['@remotion/transitions'],
    prompt: 'Cube transition.',
    snippet: "import { cube } from '@remotion/transitions/cube';",
  },
  {
    id: 'transition-flip',
    name: 'Flip',
    kind: 'transition',
    category: 'Motion',
    description: '3D flip from one item to the next.',
    packages: ['@remotion/transitions'],
    prompt: 'Flip transition.',
    snippet: "import { flip } from '@remotion/transitions/flip';",
  },
  {
    id: 'transition-clock-wipe',
    name: 'Clock wipe',
    kind: 'transition',
    category: 'Motion',
    description: 'Radial clock-hand wipe between items.',
    packages: ['@remotion/transitions'],
    prompt: 'Clock wipe transition.',
    snippet: "import { clockWipe } from '@remotion/transitions/clock-wipe';",
  },
  {
    id: 'transition-book-flip',
    name: 'Book flip',
    kind: 'transition',
    category: 'Motion',
    description: 'Page turns like a book.',
    packages: ['@remotion/transitions'],
    prompt: 'Book flip transition.',
    snippet: "import { bookFlip } from '@remotion/transitions/book-flip';",
  },
  {
    id: 'transition-iris',
    name: 'Iris',
    kind: 'transition',
    category: 'Motion',
    description: 'Circular iris opening/closing reveal.',
    packages: ['@remotion/transitions'],
    prompt: 'Iris transition.',
    snippet: "import { iris } from '@remotion/transitions/iris';",
  },
  {
    id: 'transition-dissolve',
    name: 'Dissolve',
    kind: 'transition',
    category: 'Motion',
    description: 'Film-like dissolve with organic noise.',
    packages: ['@remotion/transitions'],
    prompt: 'Dissolve transition.',
    snippet: "import { dissolve } from '@remotion/transitions/dissolve';",
  },
  {
    id: 'transition-ripple',
    name: 'Ripple',
    kind: 'transition',
    category: 'Motion',
    description: 'Water-ripple distortion between items.',
    packages: ['@remotion/transitions'],
    prompt: 'Ripple transition.',
    snippet: "import { ripple } from '@remotion/transitions/ripple';",
  },
  {
    id: 'transition-crosswarp',
    name: 'Crosswarp',
    kind: 'transition',
    category: 'Motion',
    description: 'Both items warp through each other.',
    packages: ['@remotion/transitions'],
    prompt: 'Crosswarp transition.',
    snippet: "import { crosswarp } from '@remotion/transitions/crosswarp';",
  },
  {
    id: 'transition-cross-zoom',
    name: 'Cross zoom',
    kind: 'transition',
    category: 'Motion',
    description: 'Zooms out of one item into the next.',
    packages: ['@remotion/transitions'],
    prompt: 'Cross zoom transition.',
    snippet: "import { crossZoom } from '@remotion/transitions/cross-zoom';",
  },
  {
    id: 'transition-zoom-blur',
    name: 'Zoom blur',
    kind: 'transition',
    category: 'Motion',
    description: 'Zoom with a directional blur hand-off.',
    packages: ['@remotion/transitions'],
    prompt: 'Zoom blur transition.',
    snippet: "import { zoomBlur } from '@remotion/transitions/zoom-blur';",
  },
  {
    id: 'transition-zoom-in-out',
    name: 'Zoom in-out',
    kind: 'transition',
    category: 'Motion',
    description: 'Zooms in, then out into the next item.',
    packages: ['@remotion/transitions'],
    prompt: 'Zoom in-out transition.',
    snippet: "import { zoomInOut } from '@remotion/transitions/zoom-in-out';",
  },
  {
    id: 'transition-dreamy-zoom',
    name: 'Dreamy zoom',
    kind: 'transition',
    category: 'Motion',
    description: 'Soft glowing zoom blend.',
    packages: ['@remotion/transitions'],
    prompt: 'Dreamy zoom transition.',
    snippet: "import { dreamyZoom } from '@remotion/transitions/dreamy-zoom';",
  },
  {
    id: 'transition-film-burn',
    name: 'Film burn',
    kind: 'transition',
    category: 'Motion',
    description: 'Analogue film burn flash between items.',
    packages: ['@remotion/transitions'],
    prompt: 'Film burn transition.',
    snippet: "import { filmBurn } from '@remotion/transitions/film-burn';",
  },
  {
    id: 'transition-linear-blur',
    name: 'Linear blur',
    kind: 'transition',
    category: 'Motion',
    description: 'Linear blur hand-off between items.',
    packages: ['@remotion/transitions'],
    prompt: 'Linear blur transition.',
    snippet: "import { linearBlur } from '@remotion/transitions/linear-blur';",
  },
  {
    id: 'transition-blur-slide',
    name: 'Blur slide',
    kind: 'transition',
    category: 'Motion',
    description: 'Slide with a motion-blur streak.',
    packages: ['@remotion/transitions'],
    prompt: 'Blur slide transition.',
    snippet: "import { blurSlide } from '@remotion/transitions/blur-slide';",
  },
  {
    id: 'transition-push-cut',
    name: 'Push cut',
    kind: 'transition',
    category: 'Motion',
    description: 'Pushes the old item out with the new one.',
    packages: ['@remotion/transitions'],
    prompt: 'Push cut transition.',
    snippet: "import { pushCut } from '@remotion/transitions/push-cut';",
  },
  {
    id: 'transition-swap',
    name: 'Swap',
    kind: 'transition',
    category: 'Motion',
    description: 'Items swap places with a spin.',
    packages: ['@remotion/transitions'],
    prompt: 'Swap transition.',
    snippet: "import { swap } from '@remotion/transitions/swap';",
  },
];

export const ITEM_EFFECTS: readonly EffectSpec[] = EFFECT_CATALOG.filter(
  (effect) => effect.kind === 'item',
);

export const TRANSITION_EFFECTS: readonly EffectSpec[] = EFFECT_CATALOG.filter(
  (effect) => effect.kind === 'transition',
);

const byId = new Map(EFFECT_CATALOG.map((effect) => [effect.id, effect]));

export const findEffect = (id: string): EffectSpec | undefined => byId.get(id);

export const isItemEffectId = (id: string): boolean => {
  const effect = byId.get(id);
  return effect !== undefined && effect.kind === 'item';
};

export const isTransitionEffectId = (id: string | null | undefined): boolean => {
  if (id == null) return false;
  const effect = byId.get(id);
  return effect !== undefined && effect.kind === 'transition';
};

/** Sorted, deduplicated, catalog-validated list of item effect ids. */
export const validateItemEffectIds = (ids: string[]): string[] => {
  const valid = new Set(ITEM_EFFECTS.map((effect) => effect.id));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (valid.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

export const validateTransitionId = (id: string | null | undefined): string | null => {
  if (id == null || id === '') return null;
  return isTransitionEffectId(id) ? id : null;
};

/** The import specifier + call for a transition id, used by the compiler. */
export const TRANSITION_IMPORTS: Record<string, { module: string; name: string }> = {
  'transition-fade': { module: '@remotion/transitions/fade', name: 'fade' },
  'transition-slide': { module: '@remotion/transitions/slide', name: 'slide' },
  'transition-wipe': { module: '@remotion/transitions/wipe', name: 'wipe' },
  'transition-cube': { module: '@remotion/transitions/cube', name: 'cube' },
  'transition-flip': { module: '@remotion/transitions/flip', name: 'flip' },
  'transition-clock-wipe': { module: '@remotion/transitions/clock-wipe', name: 'clockWipe' },
  'transition-book-flip': { module: '@remotion/transitions/book-flip', name: 'bookFlip' },
  'transition-iris': { module: '@remotion/transitions/iris', name: 'iris' },
  'transition-dissolve': { module: '@remotion/transitions/dissolve', name: 'dissolve' },
  'transition-ripple': { module: '@remotion/transitions/ripple', name: 'ripple' },
  'transition-crosswarp': { module: '@remotion/transitions/crosswarp', name: 'crosswarp' },
  'transition-cross-zoom': { module: '@remotion/transitions/cross-zoom', name: 'crossZoom' },
  'transition-zoom-blur': { module: '@remotion/transitions/zoom-blur', name: 'zoomBlur' },
  'transition-zoom-in-out': { module: '@remotion/transitions/zoom-in-out', name: 'zoomInOut' },
  'transition-dreamy-zoom': { module: '@remotion/transitions/dreamy-zoom', name: 'dreamyZoom' },
  'transition-film-burn': { module: '@remotion/transitions/film-burn', name: 'filmBurn' },
  'transition-linear-blur': { module: '@remotion/transitions/linear-blur', name: 'linearBlur' },
  'transition-blur-slide': { module: '@remotion/transitions/blur-slide', name: 'blurSlide' },
  'transition-push-cut': { module: '@remotion/transitions/push-cut', name: 'pushCut' },
  'transition-swap': { module: '@remotion/transitions/swap', name: 'swap' },
};

/** Agent-facing instructions for the selected effects of an item. */
export const describeEffectsForPrompt = (ids: string[]): string => {
  const effects = ids
    .map((id) => byId.get(id))
    .filter((effect): effect is EffectSpec => effect !== undefined && effect.kind === 'item');
  if (effects.length === 0) return '';
  const parts = effects.map(
    (effect) =>
      `### ${effect.name} (${[...new Set(effect.packages)].join(', ')})\n${effect.prompt}\nUsage:\n${
        effect.snippet
      }`,
  );
  return [
    'The user selected these effects — implement each one, importing the listed packages (they are installed):',
    ...parts,
  ].join('\n\n');
};
