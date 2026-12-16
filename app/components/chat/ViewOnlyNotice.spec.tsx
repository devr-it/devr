import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ViewOnlyNotice } from './ViewOnlyNotice';

describe('ViewOnlyNotice', () => {
  it('says who to ask', () => {
    const { container } = render(<ViewOnlyNotice ownerName="Mona" />);

    expect(container.textContent).toContain('View only');
    expect(container.textContent).toContain('ask Mona for edit access');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
