'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { signInWithGitHub } from '@/modules/auth/ui/auth-client';
import { Button } from '@/shared/ui/button';

/** The GitHub octocat mark (lucide-react has no GitHub icon). */
function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox='0 0 24 24' fill='currentColor' className={className} aria-hidden='true'>
      <path d='M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55v-2.17c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.75 2.69 1.25 3.34.95.1-.74.4-1.25.72-1.53-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.25 5.67.41.36.77 1.05.77 2.13v3.16c0 .3.21.66.8.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z' />
    </svg>
  );
}

/**
 * "Continue with GitHub" for the sign-in and sign-up forms. Whether the
 * server's GitHub OAuth app is configured is decided server-side
 * (env.GITHUB_CLIENT_ID) and passed down; an unconfigured server still
 * shows the button, disabled, so the feature stays discoverable.
 */
export function GitHubButton({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  if (!enabled) {
    return (
      <div className='space-y-1.5'>
        <Button type='button' variant='outline' className='w-full' disabled>
          <GithubMark className='h-4 w-4' />
          Continue with GitHub
        </Button>
        <p className='text-center text-[11px] text-muted-foreground'>
          GitHub sign-in is not configured on this server — set GITHUB_CLIENT_ID and
          GITHUB_CLIENT_SECRET in the server&apos;s .env or .env.production to unlock it (all
          Copilot models included).
        </p>
      </div>
    );
  }

  return (
    <Button
      type='button'
      variant='outline'
      className='w-full'
      disabled={pending}
      title='Sign in with GitHub — unlocks every model of your Copilot subscription'
      onClick={async () => {
        setPending(true);
        const result = await signInWithGitHub();
        if (result.error) {
          setPending(false);
          toast.error('GitHub sign-in failed. Try again.');
          return;
        }
        toast.success('Signed in with GitHub.');
        router.push('/projects');
        router.refresh();
      }}
    >
      {pending ? <Loader2 className='animate-spin' /> : <GithubMark className='h-4 w-4' />}
      Continue with GitHub
    </Button>
  );
}
