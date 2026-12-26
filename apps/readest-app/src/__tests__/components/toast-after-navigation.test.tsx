// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Toast, showToastAfterNavigation } from '@/components/Toast';

afterEach(cleanup);

// Each page has its own Toast, so one shown right before leaving goes with it.
describe('showToastAfterNavigation', () => {
  it('shows the message on the next page, once', () => {
    const player = render(<Toast />);
    showToastAfterNavigation({ type: 'error', message: 'Failed to open the book file' });
    expect(screen.queryByText('Failed to open the book file')).toBeNull();
    player.unmount();

    const library = render(<Toast />);
    expect(screen.getByText('Failed to open the book file')).toBeTruthy();
    library.unmount();

    render(<Toast />);
    expect(screen.queryByText('Failed to open the book file')).toBeNull();
  });
});
