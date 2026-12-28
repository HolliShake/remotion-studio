'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BrainCircuit,
  Check,
  CircleDot,
  Copy,
  KeyRound,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Unplug,
} from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { Dialog } from '@/shared/ui/dialog';
import { Input, Label } from '@/shared/ui/input';
import type {
  AiProvider,
  AiSettingsDTO,
  ProviderModelDTO,
} from '@/modules/ai-settings/domain/ai-settings';
import { AUTO_CHEAPEST_MODEL, isAutoCheapestModel } from '@/modules/ai-settings/domain/model-cost';
import type { CopilotModelDTO } from '@/modules/copilot/domain/copilot';

const PROVIDER_LABELS: Record<AiProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
};

const buttonLabel = (settings: AiSettingsDTO | undefined): string => {
  if (!settings) return 'AI settings';
  if (settings.mode === 'github' && settings.github.connected) {
    if (isAutoCheapestModel(settings.github.modelId)) return 'Copilot · auto (cheapest)';
    return settings.github.modelId ? `Copilot · ${settings.github.modelId}` : 'Copilot · default';
  }
  if (settings.custom.provider) {
    const model = isAutoCheapestModel(settings.custom.model)
      ? 'auto (cheapest)'
      : (settings.custom.model ?? 'model');
    return `${PROVIDER_LABELS[settings.custom.provider]} · ${model}`;
  }
  return 'AI settings';
};

/**
 * One dialog for the login-method policy:
 * - GitHub sign-in: every Copilot model of the subscription, connected
 *   automatically — there is no manual "connect" step.
 * - Credential sign-in: bring your own key (anthropic, openai, deepseek,
 *   gemini); models are listed live with that key.
 * Plus the built-in MCP server token for external agents.
 */
export function AiSettings() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['ai-settings'] });

  const { data: settings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: () => api.get<AiSettingsDTO>('/api/ai/settings'),
    enabled: open,
  });

  const label = buttonLabel(settings);

  return (
    <>
      <Button variant='outline' size='sm' onClick={() => setOpen(true)} title='AI settings'>
        <BrainCircuit className='h-4 w-4' />
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title='AI settings'
        description='Which model writes your items, and how external agents reach this studio.'
        className='max-w-xl'
      >
        {!settings ? (
          <div className='flex items-center justify-center p-6'>
            <Loader2 className='animate-spin text-muted-foreground' />
          </div>
        ) : settings.mode === 'github' ? (
          <GitHubSection settings={settings} />
        ) : (
          <CustomProviderSection settings={settings} onChanged={invalidate} />
        )}
        <McpSection />
      </Dialog>
    </>
  );
}

/** GitHub-login users: Copilot is connected automatically with the account token. */
function GitHubSection({ settings }: { settings: AiSettingsDTO }) {
  const { github } = settings;
  const queryClient = useQueryClient();

  const {
    data: modelList,
    isFetching: modelsLoading,
    refetch: refreshModels,
  } = useQuery({
    queryKey: ['copilot', 'models'],
    queryFn: () => api.get<{ login: string; models: CopilotModelDTO[] }>('/api/copilot/models'),
    enabled: github.connected,
  });

  const selectModel = useMutation({
    mutationFn: (modelId: string | null) =>
      api.patch<{ ok: boolean }>('/api/copilot/connection', { modelId }),
    onSuccess: () => {
      toast.success('Model selected.');
      void queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['copilot'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!github.connected) {
    return (
      <div className='space-y-3'>
        <div className='rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed'>
          <p className='mb-1 font-medium text-foreground'>
            Signed in with GitHub, but Copilot is unavailable
          </p>
          <p className='text-muted-foreground'>
            {github.error ?? 'The GitHub token could not be verified against Copilot.'} Your account
            needs an active Copilot subscription (Individual, Business or Enterprise). Sign out and
            in again after enabling it, or use a credential account with your own provider key.
          </p>
        </div>
        {settings.custom.provider ? (
          <p className='text-[11px] text-muted-foreground'>
            Falling back to your saved {PROVIDER_LABELS[settings.custom.provider]} configuration for
            generation jobs.
          </p>
        ) : null}
      </div>
    );
  }

  const models = modelList?.models ?? [];
  return (
    <div className='space-y-4'>
      <div className='flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs'>
        <Check className='mt-0.5 h-4 w-4 shrink-0 text-emerald-400' />
        <span className='leading-relaxed'>
          <span className='font-medium text-foreground'>
            GitHub Copilot · connected automatically as {github.login}
          </span>
          <br />
          Your GitHub sign-in unlocks every model of your subscription — no tokens to paste.
          Generation jobs run with your account.
        </span>
      </div>
      <div>
        <div className='mb-1.5 flex items-center justify-between'>
          <span className='text-xs font-medium text-muted-foreground'>
            Models in your subscription ({models.length})
          </span>
          <Button
            variant='ghost'
            size='sm'
            onClick={() => void refreshModels()}
            disabled={modelsLoading}
          >
            {modelsLoading ? (
              <Loader2 className='h-4 w-4 animate-spin' />
            ) : (
              <RefreshCw className='h-4 w-4' />
            )}
          </Button>
        </div>
        <div className='max-h-52 overflow-y-auto rounded-md border border-border'>
          <ModelRow
            title='Auto — cheapest model'
            subtitle='Resolves to the model with the lowest credit multiplier / token cost in your subscription'
            selected={isAutoCheapestModel(github.modelId)}
            onSelect={() => selectModel.mutate(AUTO_CHEAPEST_MODEL)}
          />
          <ModelRow
            title='Copilot default'
            subtitle='Let GitHub pick the best model for the request'
            selected={github.modelId == null}
            onSelect={() => selectModel.mutate(null)}
          />
          {models.map((model) => (
            <ModelRow
              key={model.id}
              title={model.name}
              subtitle={`${model.id}${model.provider ? ` · ${model.provider}` : ''}${model.vision ? ' · vision' : ''}${model.multiplier != null ? ` · ${model.multiplier}× requests` : ''}`}
              selected={github.modelId === model.id}
              onSelect={() => selectModel.mutate(model.id)}
            />
          ))}
        </div>
        <p className='mt-1 text-[11px] text-muted-foreground'>
          The selected model runs the studio&apos;s writing agent with the file and render tools.
        </p>
      </div>
    </div>
  );
}

/** Credential-login users: one of four providers with their own key. */
function CustomProviderSection({
  settings,
  onChanged,
}: {
  settings: AiSettingsDTO;
  onChanged: () => void;
}) {
  const { custom } = settings;
  const [provider, setProvider] = useState<AiProvider>(custom.provider ?? 'anthropic');

  return (
    <div className='space-y-4'>
      <p className='text-xs leading-relaxed text-muted-foreground'>
        This account signs in with email and password, so generation runs on your own provider key:
        Anthropic, OpenAI, DeepSeek or Gemini. Models are listed live with the key you enter.
      </p>
      <div className='grid grid-cols-4 gap-1.5'>
        {(Object.keys(PROVIDER_LABELS) as AiProvider[]).map((id) => (
          <button
            key={id}
            type='button'
            onClick={() => setProvider(id)}
            className={
              'rounded-md border px-2 py-1.5 text-xs transition-colors ' +
              (provider === id
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-border text-muted-foreground hover:bg-accent')
            }
          >
            {PROVIDER_LABELS[id]}
          </button>
        ))}
      </div>
      {/* The key remounts the form on provider switch, resetting key and models. */}
      <ProviderForm key={provider} provider={provider} settings={settings} onChanged={onChanged} />
    </div>
  );
}

function ProviderForm({
  provider,
  settings,
  onChanged,
}: {
  provider: AiProvider;
  settings: AiSettingsDTO;
  onChanged: () => void;
}) {
  const { custom } = settings;
  const [apiKey, setApiKey] = useState('');
  const [verifyNonce, setVerifyNonce] = useState(0);

  const { data: modelList, isFetching: listing } = useQuery({
    queryKey: ['ai-provider-models', provider, apiKey.trim() ? 'entered' : 'stored', verifyNonce],
    queryFn: () =>
      api.post<{ models: ProviderModelDTO[] }>('/api/ai/provider/models', {
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    enabled: verifyNonce > 0,
    retry: false,
  });
  const models = modelList?.models ?? null;

  const save = useMutation({
    mutationFn: (model: string) =>
      api.put('/api/ai/provider', {
        provider,
        model,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: () => {
      toast.success('AI provider saved.');
      setApiKey('');
      onChanged();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: () => api.delete('/api/ai/provider'),
    onSuccess: () => {
      toast.success('Custom provider removed. Generation falls back to the server runtime.');
      onChanged();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className='space-y-4'>
      {custom.provider === provider ? (
        <div className='rounded-md border border-border p-3 text-[11px] text-muted-foreground'>
          <span className='font-medium text-foreground'>Saved:</span>{' '}
          {PROVIDER_LABELS[custom.provider]} ·{' '}
          {isAutoCheapestModel(custom.model) ? 'auto (cheapest model)' : custom.model} — leave the
          key empty to keep it.
        </div>
      ) : null}
      <div className='space-y-1.5'>
        <Label className='text-xs'>
          API key {custom.provider === provider ? '(leave empty to keep the saved one)' : ''}
        </Label>
        <Input
          type='password'
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={`${PROVIDER_LABELS[provider]} key…`}
          autoComplete='off'
        />
      </div>
      <Button
        variant='outline'
        size='sm'
        className='w-full'
        disabled={listing || (!apiKey.trim() && custom.provider !== provider)}
        onClick={() => setVerifyNonce((n) => n + 1)}
      >
        {listing ? <Loader2 className='animate-spin' /> : <KeyRound className='h-4 w-4' />}
        {listing ? 'Verifying key & listing models…' : 'Verify key & list models'}
      </Button>
      {models ? (
        <div className='space-y-2'>
          <span className='text-xs font-medium text-muted-foreground'>
            Models ({models.length}) — pick one to save
          </span>
          <div className='max-h-48 overflow-y-auto rounded-md border border-border'>
            <button
              type='button'
              className='flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-sm first:border-t-0 hover:bg-accent'
              onClick={() => save.mutate(AUTO_CHEAPEST_MODEL)}
              disabled={save.isPending}
              title='Always use the cheapest available model'
            >
              <CircleDot className='h-3.5 w-3.5 shrink-0 text-muted-foreground' />
              <span className='min-w-0 flex-1'>
                <span className='block truncate'>Auto — cheapest model</span>
                <span className='block truncate text-[11px] text-muted-foreground'>
                  Resolves to the model with the lowest token cost at generation time
                </span>
              </span>
              {isAutoCheapestModel(custom.model) ? (
                <Check className='h-4 w-4 text-emerald-400' />
              ) : null}
            </button>
            {models.map((model) => (
              <button
                key={model.id}
                type='button'
                className='flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-sm first:border-t-0 hover:bg-accent'
                onClick={() => save.mutate(model.id)}
                disabled={save.isPending}
                title={`Use ${model.id}`}
              >
                <CircleDot className='h-3.5 w-3.5 shrink-0 text-muted-foreground' />
                <span className='min-w-0 flex-1'>
                  <span className='block truncate'>{model.name}</span>
                  <span className='block truncate text-[11px] text-muted-foreground'>
                    {model.id}
                  </span>
                </span>
                {save.isPending && custom.model === model.id ? (
                  <Loader2 className='h-4 w-4 animate-spin' />
                ) : null}
              </button>
            ))}
            {models.length === 0 ? (
              <p className='px-3 py-2 text-sm text-muted-foreground'>
                No models returned for this key.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {custom.provider ? (
        <div className='flex items-center justify-between gap-2'>
          <p className='text-[11px] text-muted-foreground'>
            Removing it falls back to the server&apos;s configured runtime.
          </p>
          <Button
            variant='outline'
            size='sm'
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? (
              <Loader2 className='animate-spin' />
            ) : (
              <Trash2 className='h-4 w-4' />
            )}
            Remove
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ModelRow({
  title,
  subtitle,
  selected,
  onSelect,
}: {
  title: string;
  subtitle: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type='button'
      className='flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-sm first:border-t-0 hover:bg-accent'
      onClick={onSelect}
    >
      <CircleDot className='h-3.5 w-3.5 shrink-0 text-muted-foreground' />
      <span className='min-w-0 flex-1'>
        <span className='block truncate'>{title}</span>
        <span className='block truncate text-[11px] text-muted-foreground'>{subtitle}</span>
      </span>
      {selected ? <Check className='h-4 w-4 text-emerald-400' /> : null}
    </button>
  );
}

/** The built-in MCP server: endpoint + token for external agents. */
function McpSection() {
  const { data } = useQuery({
    queryKey: ['ai-mcp-token'],
    queryFn: () => api.get<{ token: string }>('/api/ai/mcp-token'),
  });

  const regenerate = useMutation({
    mutationFn: () => api.post<{ token: string }>('/api/ai/mcp-token'),
    onSuccess: () => toast.success('MCP token rotated. Update your MCP client config.'),
    onError: (error: Error) => toast.error(error.message),
  });

  const copy = (value: string) => {
    void navigator.clipboard.writeText(value);
    toast.success('Copied.');
  };

  const endpoint = typeof window === 'undefined' ? '/api/mcp' : `${window.location.origin}/api/mcp`;

  return (
    <div className='mt-4 rounded-md border border-border p-3 text-xs leading-relaxed text-muted-foreground'>
      <span className='mb-2 flex items-center gap-1.5 font-medium text-foreground'>
        <Sparkles className='h-3.5 w-3.5' /> Built-in MCP server
      </span>
      <p>
        Every studio feature is exposed as MCP tools — external agents (Claude Desktop, Cursor,
        anything speaking MCP) can drive this app.
      </p>
      <div className='mt-2 space-y-1.5'>
        <div className='flex items-center gap-1.5'>
          <code className='flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-[11px]'>
            {endpoint}
          </code>
          <Button variant='ghost' size='icon' title='Copy endpoint' onClick={() => copy(endpoint)}>
            <Copy className='h-3.5 w-3.5' />
          </Button>
        </div>
        <div className='flex items-center gap-1.5'>
          <code className='flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-[11px]'>
            {data?.token ?? '…'}
          </code>
          <Button
            variant='ghost'
            size='icon'
            title='Copy token'
            disabled={!data}
            onClick={() => data && copy(data.token)}
          >
            <Copy className='h-3.5 w-3.5' />
          </Button>
          <Button
            variant='ghost'
            size='icon'
            title='Rotate token'
            disabled={regenerate.isPending}
            onClick={() => regenerate.mutate()}
          >
            {regenerate.isPending ? (
              <Loader2 className='h-3.5 w-3.5 animate-spin' />
            ) : (
              <Unplug className='h-3.5 w-3.5' />
            )}
          </Button>
        </div>
      </div>
      <p className='mt-2'>
        Use it as an HTTP MCP server with the header{' '}
        <code className='rounded bg-muted px-1 font-mono text-[11px]'>
          Authorization: Bearer &lt;token&gt;
        </code>
        .
      </p>
    </div>
  );
}
