// @vitest-environment node
import { describe, expect, it } from 'vitest';

// The email Worker (workers/send-email) is a self-contained Cloudflare
// project; only its runtime-agnostic body handling is exercised here.
import { captureFromBody } from '../../../workers/send-email/src/body';

const REDIRECT =
  'https://substack.com/redirect/2/eyJlIjoiaHR0cHM6Ly93ZWVrbHkuc3Vic3RhY2suY29tL3AvaXNzdWUtMSJ9';
const PARAGRAPHS = Array.from(
  { length: 8 },
  (_, i) =>
    `Paragraph ${i + 1}: this week we read three new novels, visited a bakery that has ` +
    'been open since 1952, and argued about whether a documentary can ever show everything.',
);

// Shaped like postal-mime's parse of a Substack newsletter forwarded from
// Gmail: the forward header, then the newsletter's "View in browser" tracking
// redirect ahead of its text.
const forwardedNewsletter = {
  subject: 'Fwd: Weekly Notes',
  text: [
    '---------- Forwarded message ---------',
    'From: Weekly Notes <weeklynotes@substack.com>',
    'Date: Thu, 26 Nov 2026 at 06:45',
    'Subject: Weekly Notes',
    'To: <reader@example.com>',
    `View in browser <${REDIRECT}>`,
    'Weekly Notes',
    ...PARAGRAPHS,
    `Unsubscribe <${REDIRECT}>`,
  ].join('\n\n'),
  html:
    '<div dir="ltr">---------- Forwarded message ---------<br>From: Weekly Notes<br>' +
    `<a href="${REDIRECT}">View in browser</a><h1>Weekly Notes</h1>` +
    PARAGRAPHS.map((p) => `<p>${p}</p>`).join('') +
    `<a href="${REDIRECT}">Unsubscribe</a></div>`,
};

describe('captureFromBody', () => {
  it('queues a forwarded newsletter as its own HTML, not its first link', () => {
    expect(captureFromBody(forwardedNewsletter)).toEqual({
      kind: 'html',
      filename: 'Weekly Notes.html',
      html: forwardedNewsletter.html,
    });
  });

  it('queues an HTML-only newsletter as its own HTML', () => {
    const { html } = forwardedNewsletter;
    expect(captureFromBody({ subject: 'Weekly Notes', html })).toMatchObject({ kind: 'html' });
  });

  it('captures the link of an email that only shares a link', () => {
    expect(
      captureFromBody({
        subject: 'Worth reading',
        text: 'https://example.com/article\n\nSent from my phone',
        html: '<div><a href="https://example.com/article">https://example.com/article</a><br>Sent from my phone</div>',
      }),
    ).toEqual({ kind: 'url', url: 'https://example.com/article' });
  });

  it('captures the link of a forwarded link-sharing email', () => {
    const text = [
      'Thought you would like this one.',
      '---------- Forwarded message ---------',
      'From: A Friend <friend@example.com>',
      'Date: Thu, 26 Nov 2026 at 06:45',
      'Subject: Worth reading',
      'To: <reader@example.com>',
      'Worth reading <https://example.com/article>',
      '--',
      'Kind regards,',
      'A Reader',
    ].join('\n');
    expect(
      captureFromBody({ subject: 'Fwd: Worth reading', text, html: `<div>${text}</div>` }),
    ).toEqual({ kind: 'url', url: 'https://example.com/article' });
  });

  it('names the document after the subject without forward prefixes or the #tag', () => {
    const name = (subject?: string) =>
      (captureFromBody({ ...forwardedNewsletter, subject }) as { filename: string }).filename;
    expect(name('FW: Fwd: Weekly Notes #newsletters')).toBe('Weekly Notes.html');
    expect(name('Issue 3/52: Weekly Notes')).toBe('Issue 3-52: Weekly Notes.html');
    expect(name(undefined)).toBe('Email.html');
  });

  it('keeps a long plain-text email with a link as a link capture', () => {
    const { text } = forwardedNewsletter;
    expect(captureFromBody({ subject: 'Weekly Notes', text })).toEqual({
      kind: 'url',
      url: REDIRECT,
    });
  });

  it('finds nothing in a short plain-text email without a link', () => {
    expect(captureFromBody({ subject: 'Hello', text: 'Hello there' })).toBeNull();
  });
});
