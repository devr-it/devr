/*
 * Highlights code blocks off the main thread so long answers keep streaming
 * smoothly. The page talks to it through utils/syntax-highlighter-client.ts:
 * each message is a HighlightRequest and gets exactly one HighlightResponse.
 */
import { createHighlighter } from 'shiki';
import {
  createHighlightService,
  PRELOADED_LANGUAGES,
  PRELOADED_THEMES,
  type HighlightRequest,
  type HighlightResponse,
} from './highlight-core';

const service = createHighlightService(() =>
  createHighlighter({ themes: PRELOADED_THEMES, langs: PRELOADED_LANGUAGES }),
);

self.addEventListener('message', (event: MessageEvent<HighlightRequest>) => {
  void service.answer(event.data).then((response) => self.postMessage(response));
});

// Start loading straight away so the first code block does not wait.
service.warmUp().catch((error: unknown) => console.error('Highlighter failed to start', error));

export type { HighlightRequest, HighlightResponse };
