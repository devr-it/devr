import { convertToModelMessages, pruneMessages, type UIMessage } from 'ai';
import { upgradeToolHistory } from '~/lib/common/messages/tool-history';

/** Project legacy tool identities onto a copy before SDK validation. */
export async function prepareModelMessages(source: readonly UIMessage[]) {
  const complete = await convertToModelMessages(Array.from(source, upgradeToolHistory<UIMessage>), {
    ignoreIncompleteToolCalls: true,
  });
  return pruneMessages({ messages: complete });
}
