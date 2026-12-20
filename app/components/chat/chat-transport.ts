import { DefaultChatTransport, type UIMessage } from 'ai';
import { earlierConversation } from './earlier-conversation';

interface TransportSources {
  /** The rest of the request body, computed per request so it carries the project as it is at send time. */
  requestBody(): object;

  /** Messages shown as archived history, which the live conversation does not hold. */
  archived(): readonly UIMessage[];
}

/** The chat endpoint. A reopened project's earlier conversation goes in front of the live messages. */
export const openChatTransport = ({ requestBody, archived }: TransportSources) =>
  new DefaultChatTransport<UIMessage>({
    api: '/api/chat',
    body: requestBody,
    prepareSendMessagesRequest: ({ body, id, messages, trigger, messageId }) => ({
      body: { ...body, id, messages: [...earlierConversation(archived()), ...messages], trigger, messageId },
    }),
  });
