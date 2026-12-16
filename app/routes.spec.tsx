import * as rtl from '@testing-library/react';
import { useState as useDraft } from 'react';
import * as rr from 'react-router';
import { it, expect } from 'vitest';
import routeConfig from './routes';

/** Stands in for the chat layout: a draft box that must survive the chat getting its id. */
function DraftHost() {
  const params = rr.useParams();
  const [draft, setDraft] = useDraft('');

  return (
    <div>
      <textarea aria-label="Composer" value={draft} onChange={(e) => setDraft(e.currentTarget.value)} />
      <output>{params.id ?? 'unsaved'}</output>
    </div>
  );
}

function layoutChildren() {
  const layout = routeConfig.find((entry) => entry.file === 'routes/_index.tsx');
  return (layout?.children ?? []).map((child) => (child.index ? { index: true } : { path: child.path }));
}

it('keeps the mounted chat (and its draft) when a fresh chat is replaced by its saved id route', async () => {
  const memory = rr.createMemoryRouter([{ element: <DraftHost />, children: layoutChildren() }]);

  rtl.render(<rr.RouterProvider router={memory} />);
  expect(rtl.screen.getByText('unsaved')).toBeTruthy();

  rtl.fireEvent.change(rtl.screen.getByLabelText('Composer'), { target: { value: 'Make a todo list' } });

  await rtl.act(() => memory.navigate('/chat/42', { replace: true }));

  expect((rtl.screen.getByLabelText('Composer') as HTMLTextAreaElement).value).toBe('Make a todo list');
  expect(rtl.screen.getByText('42')).toBeTruthy();
});
