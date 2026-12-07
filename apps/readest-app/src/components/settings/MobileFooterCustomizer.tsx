import { MdArrowDownward, MdArrowUpward, MdAdd, MdRemove } from 'react-icons/md';
import { arrayMove } from '@dnd-kit/sortable';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { saveSysSettings } from '@/helpers/settings';
import { useSettingsStore } from '@/store/settingsStore';
import {
  MOBILE_FOOTER_ACTIONS,
  MOBILE_FOOTER_LABELS,
  resolveMobileFooter,
  type MobileFooterAction,
} from '@/utils/mobileFooter';
import { BoxedList, SettingsRow } from './primitives';
import SubPageHeader from './SubPageHeader';

export default function MobileFooterCustomizer({ onBack }: { onBack: () => void }) {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const saved = useSettingsStore((state) => state.settings.mobileFooterActions);
  const enabled = resolveMobileFooter(saved);
  const save = (items?: MobileFooterAction[]) =>
    void saveSysSettings(envConfig, 'mobileFooterActions', items);

  return (
    <div className='space-y-4'>
      <SubPageHeader
        parentLabel={_('Control')}
        currentLabel={_('Reader Bottom Bar')}
        onBack={onBack}
      />
      <BoxedList title={_('On the Bottom Bar')}>
        {enabled.map((action, index) => {
          const label = _(MOBILE_FOOTER_LABELS[action]);
          return (
            <SettingsRow key={action} label={label}>
              <button
                type='button'
                className='btn btn-sm btn-ghost btn-square'
                aria-label={_('Move {{action}} up', { action: label })}
                disabled={index === 0}
                onClick={() => save(arrayMove(enabled, index, index - 1))}
              >
                <MdArrowUpward />
              </button>
              <button
                type='button'
                className='btn btn-sm btn-ghost btn-square'
                aria-label={_('Move {{action}} down', { action: label })}
                disabled={index === enabled.length - 1}
                onClick={() => save(arrayMove(enabled, index, index + 1))}
              >
                <MdArrowDownward />
              </button>
              <button
                type='button'
                className='btn btn-sm btn-ghost btn-square'
                aria-label={_('Remove {{action}}', { action: label })}
                onClick={() => save(enabled.filter((item) => item !== action))}
              >
                <MdRemove />
              </button>
            </SettingsRow>
          );
        })}
        <SettingsRow label={_('Restore Default Buttons')}>
          <button
            type='button'
            className='btn btn-sm btn-ghost'
            onClick={() => save()}
            disabled={!saved}
          >
            {_('Reset')}
          </button>
        </SettingsRow>
      </BoxedList>
      <BoxedList title={_('Available Buttons')}>
        {MOBILE_FOOTER_ACTIONS.filter((action) => !enabled.includes(action)).map((action) => {
          const label = _(MOBILE_FOOTER_LABELS[action]);
          return (
            <SettingsRow key={action} label={label}>
              <button
                type='button'
                className='btn btn-sm btn-ghost btn-square'
                aria-label={_('Add {{action}}', { action: label })}
                onClick={() => save([...enabled, action])}
              >
                <MdAdd />
              </button>
            </SettingsRow>
          );
        })}
      </BoxedList>
    </div>
  );
}
