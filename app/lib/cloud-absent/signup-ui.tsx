import type { ComponentType } from 'react';
import type { OAuthProvider } from '~/lib/team/oauth';

/* Stand-ins for app/cloud/signup-ui.tsx in the Community tree: no signup, no verification screens. */

export interface SignupPageProps {
  providers: readonly OAuthProvider[];
  next: string;
  result?: {
    error?: string;
    errors?: Partial<Record<'name' | 'email' | 'password', string>>;
    exists?: boolean;
    name?: string;
    email?: string;
  } | null;
}

export type VerifyOutcome = 'verified' | 'already' | 'expired' | 'invalid';

export const SignupPage: ComponentType<SignupPageProps> | null = null;
export const VerifyEmailResult: ComponentType<{ outcome: VerifyOutcome; signedIn: boolean }> | null = null;
export const VerifyEmailBanner: ComponentType<{ email: string }> | null = null;
