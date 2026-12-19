// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

import PlansFaq from '@/app/user/components/PlansFaq';
import { WEEKLY_AI_CREDITS } from '@/services/constants';

afterEach(cleanup);

const QUESTIONS = [
  'Is Readest free?',
  'What do Plus and Pro add?',
  'What are AI credits, and how many do X-Ray and lookups use?',
  'What is the Lifetime plan?',
  'What does Full Customization unlock?',
  'Does my plan work on every platform?',
  'What happens if I cancel?',
  'I subscribed in the App Store or on Google Play. Can I manage it here?',
];

const itemOf = (question: string) =>
  screen.getByText(question).closest('details') as HTMLDetailsElement;

describe('PlansFaq', () => {
  it('asks each question in order, closed, with its answer in the markup', () => {
    const { container } = render(<PlansFaq />);
    const summaries = [...container.querySelectorAll('details > summary')];
    expect(summaries.map((s) => s.textContent)).toEqual(QUESTIONS);
    expect(container.querySelector('details[open]')).toBeNull();
    expect(itemOf('What happens if I cancel?').textContent).toContain(
      'then the account goes back to Free',
    );
  });

  it("states each plan's weekly AI credits as the server grants them", () => {
    render(<PlansFaq />);
    expect(itemOf('Is Readest free?').textContent).toContain(
      `${WEEKLY_AI_CREDITS.free} AI credits a week`,
    );
    const tiers = itemOf('What do Plus and Pro add?').textContent;
    expect(tiers).toContain(`AI credits to ${WEEKLY_AI_CREDITS.plus} a week`);
    expect(tiers).toContain(`${WEEKLY_AI_CREDITS.pro} AI credits`);
  });

  // X-Ray and the Context Dictionary ask an AI model (getLLMTranslators); a
  // DeepL key only translates, and with it they ask Readest Cloud AI.
  it('says that a DeepL key does not run X-Ray or the Context Dictionary', () => {
    render(<PlansFaq />);
    const answer = itemOf('What does Full Customization unlock?').textContent!;
    const sentences = answer.split(/(?<=\.) /).filter((s) => s.includes('X-Ray'));
    expect(sentences).toEqual([
      'An AI model of your own also runs the Context Dictionary and X-Ray; a DeepL key only translates.',
    ]);
  });

  it('opens the question clicked and leaves the others closed', () => {
    render(<PlansFaq />);
    fireEvent.click(screen.getByText('What happens if I cancel?'));
    expect(itemOf('What happens if I cancel?').open).toBe(true);
    expect(itemOf('Is Readest free?').open).toBe(false);
  });

  it('sends a question it leaves open to support', () => {
    render(<PlansFaq />);
    expect(screen.getByRole('link', { name: 'Get in touch' }).getAttribute('href')).toBe(
      'https://readest.com/support',
    );
  });
});
