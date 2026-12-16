/*
 * App connectors: outside services a built app can call without ever holding
 * the key. The key lives in the project's secrets (Dev and Prod); the app calls
 * connect('<service>', path) and the app host adds the key and forwards only
 * the calls listed here. Mirrored by apphost/connectors.mjs (which enforces it).
 */

export interface Connector {
  id: string;
  name: string;

  /** The project secret the key is read from. */
  secret: string;
  what: string;
  calls: string;

  /** Only signed-in app users may use it (calls that cost money or send messages). */
  signedIn: boolean;
  keyHint: string;
}

export const CONNECTORS: Connector[] = [
  {
    id: 'stripe',
    name: 'Stripe',
    secret: 'STRIPE_SECRET_KEY',
    what: 'Take payments with Stripe Checkout',
    calls:
      'POST v1/checkout/sessions (form body: mode, line_items[0][price], line_items[0][quantity], success_url, cancel_url); GET v1/checkout/sessions/<id>; GET v1/products; GET v1/prices',
    signedIn: false,
    keyHint: 'sk_test_… or a restricted key (rk_…) from the Stripe dashboard',
  },
  {
    id: 'resend',
    name: 'Resend',
    secret: 'RESEND_API_KEY',
    what: 'Send email',
    calls: 'POST emails (JSON: from, to, subject, html)',
    signedIn: true,
    keyHint: 're_… from resend.com/api-keys',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    secret: 'OPENAI_API_KEY',
    what: 'Text, embeddings and images from OpenAI models',
    calls: 'POST v1/responses, v1/chat/completions, v1/embeddings, v1/images/generations',
    signedIn: true,
    keyHint: 'sk-… from platform.openai.com',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    secret: 'ANTHROPIC_API_KEY',
    what: 'Claude models inside the app (this is the app’s own key, separate from Devr’s)',
    calls: 'POST v1/messages (JSON: model "claude-opus-5-5", max_tokens, messages)',
    signedIn: true,
    keyHint: 'sk-ant-… from console.anthropic.com',
  },
  {
    id: 'slack',
    name: 'Slack',
    secret: 'SLACK_WEBHOOK_URL',
    what: 'Post messages to a Slack channel',
    calls: 'POST (empty path; JSON: text)',
    signedIn: true,
    keyHint: 'https://hooks.slack.com/services/… (an incoming webhook URL)',
  },
];

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
export const MAX_SECRET_LENGTH = 8192;

export type SecretEnv = 'dev' | 'prod';

export interface ProjectSecret {
  name: string;
  env: SecretEnv;
  hint: string;
  updatedAt: string;
  updatedBy: string | null;
}

/** Bound into the ciphertext so a value copied to another project, env or name fails to decrypt. */
export function secretContext(projectId: string, env: SecretEnv, name: string) {
  return `project-secret:${projectId}:${env}:${name}`;
}
