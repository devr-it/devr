import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstRunOnboarding } from './FirstRunOnboarding';

/* The first-run dialog (with its AI key step) opens for a new solo browser in Community, never in Devr Cloud. */

vi.mock('./OnboardingDialog', () => ({ default: () => <div role="dialog" aria-label="First-run setup" /> }));
vi.mock('~/lib/persistence/storage/db', () => ({
  getTeamDatabase: vi.fn(async () => null),
  openDatabase: vi.fn(async () => undefined),
  hasChats: vi.fn(async () => false),
}));

function renderFor(edition: 'cloud' | 'community') {
  const router = createMemoryRouter(
    [{ id: 'root', path: '/', loader: () => ({ edition }), Component: FirstRunOnboarding }],
    { initialEntries: ['/'] },
  );

  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  localStorage.clear();
});

describe('FirstRunOnboarding', () => {
  it('Community: opens for a new browser', async () => {
    renderFor('community');
    expect(await screen.findByRole('dialog', { name: 'First-run setup' })).toBeTruthy();
  });

  it('Devr Cloud: never asks for an AI key', async () => {
    renderFor('cloud');

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.queryByRole('dialog', { name: 'First-run setup' })).toBeNull();
  });
});
