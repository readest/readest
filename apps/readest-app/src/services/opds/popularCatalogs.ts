import type { OPDSCatalog } from '@/types/opds';
import { stubTranslation as _ } from '@/utils/misc';

export const POPULAR_CATALOGS: OPDSCatalog[] = [
  {
    id: 'gutenberg',
    name: 'Project Gutenberg',
    url: 'https://m.gutenberg.org/ebooks.opds/',
    description: _("World's largest collection of free ebooks"),
    icon: '🏛️',
  },
  {
    id: 'standardebooks',
    name: 'Standard Ebooks',
    url: 'https://standardebooks.org/feeds/opds',
    description: _('Free and liberated ebooks, carefully produced for the true book lover'),
    icon: '📚',
  },
  {
    id: 'manybooks',
    name: 'ManyBooks',
    url: 'https://manybooks.net/opds/index.php',
    description: _('Over 50,000 free ebooks'),
    icon: '📖',
  },
  {
    id: 'unglue.it',
    name: 'Unglue.it',
    url: 'https://unglue.it/api/opds/',
    description: _('Free ebooks from authors who have "unglued" their books'),
    icon: '🔓',
  },
  {
    id: 'firesidefolio',
    name: 'Fireside Folio',
    url: 'https://firesidefolio.com/opds/catalog',
    description: _('Free public-domain books, comics, magazines and puzzles'),
    icon: '🔥',
  },
  {
    id: 'redlectern',
    name: 'RedLectern',
    url: 'https://redlectern.com/opds',
    description: _('Free classic books in 22 languages'),
    icon: '🏮',
  },
];
