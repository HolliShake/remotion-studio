'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { authClient } from '@/modules/auth/ui/auth-client';
import { GitHubButton } from '@/modules/auth/ui/github-button';
import { Button } from '@/shared/ui/button';
import { Input, Label } from '@/shared/ui/input';

const schema = z.object({
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
});
type Values = z.infer<typeof schema>;

export function SignInForm({ githubEnabled }: { githubEnabled: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    // One generic error for a wrong email or password.
    const result = await authClient.signIn.email({
      email: values.email,
      password: values.password,
    });
    if (result.error) {
      setError('Wrong email or password.');
      return;
    }
    toast.success('Signed in.');
    router.push('/projects');
    router.refresh();
  });

  return (
    <form onSubmit={onSubmit} className='space-y-4' noValidate>
      <div className='space-y-1.5'>
        <Label htmlFor='email'>Email</Label>
        <Input id='email' type='email' autoComplete='email' {...register('email')} />
        {errors.email ? <p className='text-xs text-destructive'>{errors.email.message}</p> : null}
      </div>
      <div className='space-y-1.5'>
        <Label htmlFor='password'>Password</Label>
        <Input
          id='password'
          type='password'
          autoComplete='current-password'
          {...register('password')}
        />
        {errors.password ? (
          <p className='text-xs text-destructive'>{errors.password.message}</p>
        ) : null}
      </div>
      {error ? <p className='text-sm text-destructive'>{error}</p> : null}
      <Button type='submit' className='w-full' disabled={isSubmitting}>
        {isSubmitting ? <Loader2 className='animate-spin' /> : null}
        Sign in
      </Button>
      <div className='flex items-center gap-3'>
        <span className='h-px flex-1 bg-border' />
        <span className='text-[11px] uppercase tracking-wide text-muted-foreground'>or</span>
        <span className='h-px flex-1 bg-border' />
      </div>
      <GitHubButton enabled={githubEnabled} />
      <p className='text-center text-sm text-muted-foreground'>
        No account?{' '}
        <Link href='/sign-up' className='text-foreground underline underline-offset-4'>
          Sign up
        </Link>
      </p>
    </form>
  );
}
