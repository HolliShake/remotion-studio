import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card';
import { SignUpForm } from '@/modules/auth/ui/sign-up-form';
import { env } from '@/env';

export const metadata = { title: 'Sign up · AI Remotion Studio' };

export default function SignUpPage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className='text-xl'>Create your account</CardTitle>
        <CardDescription>Projects live on this server, one folder per user.</CardDescription>
      </CardHeader>
      <CardContent>
        <SignUpForm
          signupClosed={!env.ALLOW_SIGNUP}
          githubEnabled={Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)}
        />
      </CardContent>
    </Card>
  );
}
