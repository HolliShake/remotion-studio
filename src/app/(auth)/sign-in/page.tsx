import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card';
import { SignInForm } from '@/modules/auth/ui/sign-in-form';
import { env } from '@/env';

export const metadata = { title: 'Sign in · AI Remotion Studio' };

export default function SignInPage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className='text-xl'>Welcome back</CardTitle>
        <CardDescription>Sign in to open your studio.</CardDescription>
      </CardHeader>
      <CardContent>
        <SignInForm githubEnabled={Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)} />
      </CardContent>
    </Card>
  );
}
