import { stubTranslation as _ } from '@/utils/misc';

export const MOBILE_FOOTER_LABELS = {
  toc: _('Table of Contents'),
  color: _('Color'),
  progress: _('Reading Progress'),
  font: _('Font & Layout'),
  tts: _('Speak'),
  search: _('Search'),
  bookmark: _('Toggle Bookmark'),
  note: _('Annotations'),
  settings: _('Settings'),
};
export type MobileFooterAction = keyof typeof MOBILE_FOOTER_LABELS;
export const MOBILE_FOOTER_ACTIONS = Object.keys(MOBILE_FOOTER_LABELS) as MobileFooterAction[];
export const DEFAULT_MOBILE_FOOTER: MobileFooterAction[] = [
  'toc',
  'color',
  'progress',
  'font',
  'tts',
];

export const resolveMobileFooter = (saved: unknown): MobileFooterAction[] => {
  if (!Array.isArray(saved)) return [...DEFAULT_MOBILE_FOOTER];
  return [
    ...new Set(
      saved.filter(
        (action): action is MobileFooterAction =>
          typeof action === 'string' && Object.hasOwn(MOBILE_FOOTER_LABELS, action),
      ),
    ),
  ];
};
