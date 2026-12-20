import type { ComponentType } from 'react';

/* Stand-in for app/cloud/signup-ui.tsx in the Community tree: there is no signup, so no "confirm your email" banner. */
export const VerifyEmailBanner: ComponentType<{ email: string }> | null = null;
