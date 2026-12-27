import { createAuthClient } from 'better-auth/react';

export const authClient = createAuthClient();

export const signIn = async (email: string, password: string) =>
  authClient.signIn.email({ email, password });

export const signUp = async (name: string, email: string, password: string) =>
  authClient.signUp.email({ name, email, password });

export const signOut = async () => authClient.signOut();

/** GitHub OAuth sign-in; the server 404s when the app is not configured. */
export const signInWithGitHub = async () =>
  authClient.signIn.social({ provider: 'github', callbackURL: '/projects' });
