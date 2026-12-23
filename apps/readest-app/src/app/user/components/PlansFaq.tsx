import { LuChevronDown } from 'react-icons/lu';
import Link from '@/components/Link';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * The plan questions the cards can't answer, from the pricing page on
 * readest.com. Native <details>: closed until a reader opens one, and several
 * can be open at once. `.faq-item` in globals.css slides an answer open where
 * the browser can.
 */
const PlansFaq = () => {
  const _ = useTranslation();

  const items = [
    {
      q: _('Is Readest free?'),
      a: _(
        'Yes. Readest is open source and free software under AGPL-3.0. The Free Plan gives you sync across your devices, 500 MB of cloud storage, 10,000 characters of AI translation a day, 5 AI credits a week for X-Ray and the Context Dictionary, AI read aloud, and control over fonts, layout and theme.',
      ),
    },
    {
      q: _('What do Plus and Pro add?'),
      a: _(
        'Plus takes cloud storage to 5 GB, translation to 100,000 characters a day through DeepL Pro, and AI credits to 50 a week. It also lifts the cap on AI read aloud hours and unlocks Readest Voice, a set of premium read-aloud voices. Plus includes every Full Customization feature, and your support requests jump the queue. Pro raises the same three limits to 20 GB, 500,000 characters and 200 AI credits, unlocks the Pro-only Readest Voice voices, and adds early access to new features and advanced AI tools.',
      ),
    },
    {
      q: _('What are AI credits, and how many do X-Ray and lookups use?'),
      a: _(
        'AI credits pay for X-Ray and the Context Dictionary when they run on Readest Cloud AI. With an AI model of your own, you can choose that instead, which uses no credits. A credit is 10,000 tokens of text, and each token of the AI’s answer counts as 5. A Context Dictionary lookup uses about 0.1 to 0.3 credits. X-Ray reads the book in parts of about 2,000 words, each using about 0.5 to 1 credit, so a 100,000-word novel takes about 25 to 50 credits. A request that gets no answer costs nothing, and your credits renew 7 days after the week’s first request.',
      ),
    },
    {
      q: _('What is the Lifetime plan?'),
      a: _(
        'One-time purchases instead of a subscription, kept on your account for good. Lifetime comes as two separate packs, so you buy only the one you need. Storage packs add cloud storage and stack, so each one adds more space. The Full Customization pack unlocks a set of premium features, listed in the next answer. Each pack covers only its own part: storage packs add space, and the premium features come with Full Customization.',
      ),
    },
    {
      q: _('What does Full Customization unlock?'),
      a: _(
        'Full Customization is a one-time purchase that permanently unlocks Readest’s premium features. Sync your library, reading progress and highlights through your own cloud storage (WebDAV, Google Drive, OneDrive, iCloud Drive or an S3-compatible bucket). Bring your own AI model or DeepL key as a custom translator, and your own OpenAI-compatible speech service for Read Aloud. An AI model of your own also runs the Context Dictionary and X-Ray; a DeepL key only translates. Download Read Aloud audio chapter by chapter, and books from your Audiobookshelf server, to use offline. Get a personal Send to Readest email address that adds the books you email to it to your library, sync your vocabulary with Anki on Android or export it to Anki, and pair trusted devices so Nearby BookDrop transfers between them arrive without a prompt. Like any one-time purchase, it also lifts the Free Plan’s limit of three synced devices. Themes, fonts, layout and the other reading settings are free for everyone and don’t need it. Plus and Pro include all of these features.',
      ),
    },
    {
      q: _('Does my plan work on every platform?'),
      a: _(
        'Yes. Your benefits are tied to your Readest account rather than to the device you bought them on. Sign in on Windows, macOS, Linux, iOS, Android or the web reader and everything you paid for is there.',
      ),
    },
    {
      q: _('What happens if I cancel?'),
      a: _(
        'Your plan runs to the end of the period you already paid for, then the account goes back to Free. What pauses is uploading new books above the free 500 MB storage limit, and syncing through a third-party cloud, which needs Plus, Pro or Full Customization.',
      ),
    },
    {
      q: _('I subscribed in the App Store or on Google Play. Can I manage it here?'),
      a: _(
        'No. Apple and Google bill those subscriptions themselves, so change or cancel them in your App Store or Google Play subscription settings.',
      ),
    },
  ];

  return (
    <section aria-labelledby='plans-faq' className='flex flex-col gap-4'>
      <h3
        id='plans-faq'
        className='text-base-content text-center text-lg font-semibold tracking-tight'
      >
        {_('Frequently asked questions')}
      </h3>
      <div className='bg-base-100 border-base-300 divide-base-200 eink-bordered divide-y rounded-lg border'>
        {items.map(({ q, a }) => (
          <details key={q} className='faq-item group'>
            <summary className='text-base-content flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden'>
              <span>{q}</span>
              <LuChevronDown
                aria-hidden='true'
                className='text-base-content/60 size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform'
              />
            </summary>
            <p className='text-base-content/70 px-4 pb-4 text-sm leading-relaxed'>{a}</p>
          </details>
        ))}
      </div>
      <p className='text-base-content/70 text-center text-sm'>
        {_('Still have a question?')}{' '}
        <Link
          href='https://readest.com/support'
          className='text-base-content font-medium underline underline-offset-2'
        >
          {_('Get in touch')}
        </Link>
      </p>
    </section>
  );
};

export default PlansFaq;
