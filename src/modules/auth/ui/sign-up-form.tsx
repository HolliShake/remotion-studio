'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { GitHubButton } from '@/modules/auth/ui/github-button';
import { authClient } from '@/modules/auth/ui/auth-client';
import { Button } from '@/shared/ui/button';
import { Input, Label } from '@/shared/ui/input';

const schema = z
  .object({
    name: z.string().min(1, 'Enter your name.'),
    email: z.string().email('Enter a valid email address.'),
    password: z.string().min(10, 'Use at least 10 characters.'),
    confirmPassword: z.string(),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'The passwords do not match.',
  });
type Values = z.infer<typeof schema>;

export function SignUpForm({
  signupClosed,
  githubEnabled,
}: {
  signupClosed: boolean;
  githubEnabled: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    const result = await authClient.signUp.email({
      name: values.name,
      email: values.email,
      password: values.password,
    });
    if (result.error) {
      setError(
        (result.error.message?.includes('already') ?? false)
          ? 'An account with this email already exists.'
          : 'Could not create the account. Check the details and try again.',
      );
      return;
    }
    toast.success('Account created. Welcome!');
    router.push('/projects');
    router.refresh();
  });

  if (signupClosed) {
    return (
      <div className='space-y-4'>
        <p className='text-sm text-muted-foreground'>
          Registration is closed on this server. Ask the operator for an account.
        </p>
        <Link href='/sign-in'>
          <Button variant='outline' className='w-full'>
            Back to sign in
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className='space-y-4' noValidate>
      <div className='space-y-1.5'>
        <Label htmlFor='name'>Name</Label>
        <Input id='name' autoComplete='name' {...register('name')} />
        {errors.name ? <p className='text-xs text-destructive'>{errors.name.message}</p> : null}
      </div>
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
          autoComplete='new-password'
          {...register('password')}
        />
        {errors.password ? (
          <p className='text-xs text-destructive'>{errors.password.message}</p>
        ) : null}
      </div>
      <div className='space-y-1.5'>
        <Label htmlFor='confirmPassword'>Confirm password</Label>
        <Input
          id='confirmPassword'
          type='password'
          autoComplete='new-password'
          {...register('confirmPassword')}
        />
        {errors.confirmPassword ? (
          <p className='text-xs text-destructive'>{errors.confirmPassword.message}</p>
        ) : null}
      </div>
      {error ? <p className='text-sm text-destructive'>{error}</p> : null}
      <Button type='submit' className='w-full' disabled={isSubmitting}>
        {isSubmitting ? <Loader2 className='animate-spin' /> : null}
        Create account
      </Button>
      <div className='flex items-center gap-3'>
        <span className='h-px flex-1 bg-border' />
        <span className='text-[11px] uppercase tracking-wide text-muted-foreground'>or</span>
        <span className='h-px flex-1 bg-border' />
      </div>
      <GitHubButton enabled={githubEnabled} />
      <p className='text-center text-sm text-muted-foreground'>
        Already have an account?{' '}
        <Link href='/sign-in' className='text-foreground underline underline-offset-4'>
          Sign in
        </Link>
      </p>
    </form>
  );
}
