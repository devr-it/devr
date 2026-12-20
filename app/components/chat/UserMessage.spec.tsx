import { cleanup, render } from '@testing-library/react';
import * as fc from 'fast-check';
import { it, expect, vi } from 'vitest';
import * as bubble from './UserMessage';
import * as live from '~/lib/common/messages/conversation';
import * as migration from '~/lib/persistence/messages/messageMigration';

vi.mock('~/components/chat/Markdown', () => ({
  Markdown: (props: { children: string }) => <p data-testid="typed-body">{props.children}</p>,
}));

const PNG = 'image/png';
const header = '[Model: probe-model]\n\n[Provider: ProbeCo]\n\n';
const toB64 = (raw: Uint8Array) => Buffer.from(raw).toString('base64');

function buildMessage(typed: string, pictures: Uint8Array[], asLegacy: boolean) {
  const lead = { type: 'text', text: `${header}${typed}` };

  if (asLegacy) {
    const legacyFiles = pictures.map((raw) => ({ type: 'file', mimeType: PNG, data: toB64(raw) }));
    return migration.migrateLegacyMessage({
      id: 'u-1',
      role: 'user',
      content: header + typed,
      parts: [lead, ...legacyFiles],
    });
  }

  const modern = pictures.map((raw) => ({
    type: 'file',
    mediaType: PNG,
    url: `data:image/png;base64,${toB64(raw)}`,
  }));

  return { role: 'user', parts: [lead, ...modern] };
}

it('renders typed text without the model header and every picture in order, for legacy and current messages', () => {
  const typedArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,.?]{0,39}$/);
  const picsArb = fc.array(fc.uint8Array({ minLength: 1, maxLength: 16 }), { maxLength: 5 });

  fc.assert(
    fc.property(typedArb, picsArb, fc.boolean(), (typed, pictures, asLegacy) => {
      const msg = buildMessage(typed, pictures, asLegacy);

      const view = render(<bubble.UserMessage content={live.getMessageText(msg)} parts={live.getMessageParts(msg)} />);

      try {
        expect(view.getByTestId('typed-body').textContent).toBe(typed);

        const shown = [...view.container.querySelectorAll('img')].map((node) => node.getAttribute('src'));
        expect(shown).toEqual(pictures.map((raw) => `data:image/png;base64,${toB64(raw)}`));
        expect([...view.container.querySelectorAll('img')].map((node) => node.alt)).toEqual(
          pictures.map((_, n) => `Image ${n + 1}`),
        );
      } finally {
        cleanup();
      }
    }),
    { numRuns: 30 },
  );
});
