import { useStore } from '@nanostores/react';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTeamDefaults } from './useTeamDefaults';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { teamDefaultsStore } from '~/lib/stores/integrations/providers';

/*
 * Regression for React error #418 on the home page: the team defaults request
 * finished while the page hydrated, so the chat box rendered a different
 * placeholder than the server HTML and React rendered the whole document
 * again (dropping the in-browser runtime's frame).
 */

function Placeholder({ read }: { read: () => unknown }) {
  return <p>{read() ? 'Describe it. Type @ to use a skill.' : 'Describe it.'}</p>;
}

async function hydrate(element: React.ReactElement, beforeHydrate: () => void) {
  const container = document.createElement('div');
  container.innerHTML = renderToString(element);
  document.body.appendChild(container);
  beforeHydrate();

  const errors: unknown[] = [];

  await act(async () => {
    hydrateRoot(container, element, { onRecoverableError: (error) => errors.push(error) });
  });

  return { container, errors };
}

const defaults = { providers: ['Anthropic'], defaultProvider: 'Anthropic' };

afterEach(() => {
  teamDefaultsStore.set(null);
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('useTeamDefaults', () => {
  it('matches the server HTML when the defaults arrive before hydration, then shows them', async () => {
    const Component = () => <Placeholder read={useTeamDefaults} />;
    const { container, errors } = await hydrate(<Component />, () => teamDefaultsStore.set(defaults));

    expect(errors).toEqual([]);
    expect(container.textContent).toContain('Type @');
  });

  it('is needed: a plain useStore makes React throw away the server HTML', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const Component = () => <Placeholder read={() => useStore(teamDefaultsStore)} />;
    const { errors } = await hydrate(<Component />, () => teamDefaultsStore.set(defaults));

    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('TimeAgo', () => {
  it('hydrates without a mismatch when the clock ticks over between server and browser', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T10:00:30Z'));

    const element = <TimeAgo value="2026-12-15T09:59:59Z" />;
    const { container, errors } = await hydrate(element, () => vi.setSystemTime(new Date('2026-12-15T10:02:30Z')));

    expect(errors).toEqual([]);
    expect(container.textContent).toBe('3 min ago');
  });
});
