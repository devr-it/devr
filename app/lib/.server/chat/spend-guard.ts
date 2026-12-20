import { createUIMessageStreamResponse, type UIMessage } from 'ai';
import { createChatUIMessageStream } from '~/lib/.server/api/chat-stream';
import { ApiError } from '~/lib/.server/api/errors';
import {
  checkBudgets,
  type AiBudgets,
  type BudgetBlock,
  type BudgetPauseData,
  type SpendSoFar,
} from '~/lib/team/ai-usage';
import type { AiKeysPolicy } from '~/lib/team/member-keys';

/*
 * Whose AI keys a request may use and whether its spending limits allow it,
 * decided before any model call. A refusal is a 402 the chat shows as is;
 * a build past its per-build limit is paused with a question instead.
 */

const paymentRequired = (message: string, code: 'own_key_required' | 'budget_reached') =>
  new ApiError(message, { status: 402, code, isRetryable: false });

/** The 402 for a request the key policy does not allow, or null. */
export function keyPolicyError(blocked: string | null): ApiError | null {
  return blocked ? paymentRequired(blocked, 'own_key_required') : null;
}

/** The 402 for a daily or monthly cap. */
export function budgetReachedError(block: BudgetBlock): ApiError {
  return paymentRequired(block.message, 'budget_reached');
}

/** A request to build in a project the person may only view (see isViewOnly). */
export const viewOnlyError = () =>
  new ApiError('You can view this project but not change it. Ask the owner for edit access.', {
    status: 403,
    code: 'view_only',
    isRetryable: false,
  });

/**
 * The limit this request runs into, if any. Calls billed to the person's own
 * keys do not count against the team's daily and monthly caps.
 */
export function spendingBlock(
  budgets: AiBudgets,
  spent: SpendSoFar,
  ownKeysOnly: boolean,
  amount?: (usd: number) => string,
): BudgetBlock | null {
  return checkBudgets(
    budgets,
    ownKeysOnly ? { buildUsd: spent.buildUsd, personTodayUsd: 0, personMonthUsd: 0, workspaceMonthUsd: 0 } : spent,
    amount,
  );
}

export interface PickedModelCheck {
  /** Every call of this request runs on the person's own keys. */
  ownKeysOnly: boolean;

  /** The service of the model the person picked by hand. */
  provider: string;
  ownKeys: Record<string, string>;
  policy: AiKeysPolicy;
  budgets: AiBudgets;
  spent: SpendSoFar;
}

/**
 * A model picked by hand from a service the person has no key for runs on the
 * team's key: refused when the team requires own keys, otherwise held to the
 * team's daily and monthly caps (the per-build limit is checked separately).
 */
export function pickedModelError(check: PickedModelCheck): ApiError | null {
  if (!check.ownKeysOnly || !check.provider || check.ownKeys[check.provider]) {
    return null;
  }

  if (check.policy === 'byok') {
    return paymentRequired(
      `You don’t have a ${check.provider} key saved. Pick Auto or a model from a service you added in Settings → Models.`,
      'own_key_required',
    );
  }

  const block = checkBudgets({ ...check.budgets, perBuildUsd: null }, { ...check.spent, buildUsd: 0 });

  return block ? budgetReachedError(block) : null;
}

/*
 * The build passed its per-build limit: instead of calling the model, end the
 * reply with a pause that asks the person whether to keep going. The step has
 * no tool calls, so the browser does not send the next request by itself.
 */
export function budgetPauseResponse(messages: UIMessage[], block: BudgetBlock): Response {
  const pause: BudgetPauseData = {
    type: 'budget',
    spentUsd: block.spentUsd,
    limitUsd: block.limitUsd,
    amounts: block.amounts,
  };

  const stream = createChatUIMessageStream(messages, {
    execute({ writer }) {
      writer.write({ type: 'start-step' });
      writer.write({ type: 'data-budget', data: pause });
      writer.write({ type: 'finish-step' });
      writer.write({ type: 'finish', finishReason: 'stop' });
    },
  });

  return createUIMessageStreamResponse({ stream });
}
