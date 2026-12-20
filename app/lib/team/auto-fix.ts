import type { ActionAlert } from '~/types/actions';

/*
 * Auto-fix: in Auto-accept mode, when a build leaves an error in the preview or
 * a failed command, Devr sends the fix request itself, up to
 * MAX_AUTO_FIXES rounds per user request, without asking. When the same error
 * comes back, the next request says so, so the AI tries another approach.
 * After the last round the alert waits for the user.
 */

export const MAX_AUTO_FIXES = 3;
export const SETTLE_MS = 2500;

export interface AutoFixState {
  attempts: number;
  signatures: string[];
}

export const EMPTY_AUTO_FIX: AutoFixState = { attempts: 0, signatures: [] };

export function alertSignature(alert: Pick<ActionAlert, 'description' | 'content'>) {
  return `${alert.description}\n${alert.content}`.replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 240);
}

export function shouldAutoFix(input: {
  alert: ActionAlert | undefined;
  chatMode: 'build' | 'discuss';
  busy: boolean;
  state: AutoFixState;
}): boolean {
  const { alert, chatMode, busy, state } = input;

  if (!alert || chatMode !== 'build' || busy || state.attempts >= MAX_AUTO_FIXES) {
    return false;
  }

  return true;
}

export function recordAutoFix(state: AutoFixState, alert: ActionAlert): AutoFixState {
  return { attempts: state.attempts + 1, signatures: [...state.signatures, alertSignature(alert)] };
}

export function autoFixMessage(alert: ActionAlert, attempt: number, state: AutoFixState = EMPTY_AUTO_FIX) {
  const preview = alert.source === 'preview';
  const repeated = state.signatures.slice(0, -1).includes(alertSignature(alert));

  return `*Auto-fix ${attempt}/${MAX_AUTO_FIXES}: Devr checked the build and found a ${preview ? 'preview' : 'terminal'} error.*
${repeated ? 'The previous fix did not work: this same error came back. Look for a different cause: the process output, the entry files, the imports and the config.\n' : ''}Find the root cause and fix it, then confirm the app starts and the page loads without errors. This request came from Devr, not the person, so fix it without asking them anything and keep your reply to a sentence or two in plain words. If your latest changes already fixed it, say so in one line and change nothing.
\`\`\`${preview ? 'js' : 'sh'}
${alert.description ? `${alert.description}\n` : ''}${alert.content.slice(0, 6000)}
\`\`\`
`;
}
