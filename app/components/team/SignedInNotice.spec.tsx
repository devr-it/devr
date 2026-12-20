import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { toast } from 'react-toastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignedInNotice } from './SignedInNotice';

vi.mock('react-toastify', () => ({ toast: { info: vi.fn() } }));

const show = () =>
  render(
    <MemoryRouter>
      <SignedInNotice email="sara@example.com" teamName="Sara’s team" />
    </MemoryRouter>,
  );

afterEach(() => vi.clearAllMocks());

describe('SignedInNotice', () => {
  it('says once which account and team is active', () => {
    document.cookie = 'devr_signed_in=in; Path=/';
    show();

    expect(toast.info).toHaveBeenCalledOnce();
    expect(vi.mocked(toast.info).mock.calls[0][0]).toBe('Signed in as sara@example.com (Sara’s team).');
    expect(document.cookie).not.toContain('devr_signed_in');

    show();
    expect(toast.info).toHaveBeenCalledOnce();
  });

  it('says nothing on an ordinary page load', () => {
    show();
    expect(toast.info).not.toHaveBeenCalled();
  });
});
