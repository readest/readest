import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ErrorPage from '@/app/error';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/utils/error', () => ({ handleGlobalError: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { captureException: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Try Again on the error page', () => {
  // Drawing the page again from the state that broke it brought the same error back.
  it('loads the page again', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    render(<ErrorPage error={new Error('failed')} />);
    fireEvent.click(screen.getByText('Try Again'));
    expect(reload).toHaveBeenCalledOnce();
  });
});
