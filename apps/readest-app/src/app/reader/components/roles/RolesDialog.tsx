import React, { useEffect, useMemo, useState } from 'react';
import { PiPlus, PiTrash } from 'react-icons/pi';

import Dialog from '@/components/Dialog';
import { BoxedList, SettingsSwitchRow } from '@/components/settings/primitives';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookData } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { useSidebarStore } from '@/store/sidebarStore';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { isCustomTTSAllowed } from '@/utils/access';
import { loadVoiceLibrary, type VoiceLibrary } from '@/services/tts/voiceLibrary';
import { activeRoleTables, voiceGenderOf } from '@/services/tts/roleStore';
import { paragraphsOfContents } from '@/services/tts/chapterText';
import {
  chunkParagraphs,
  mergeSpeakerBlocks,
  quoteBlocksOf,
  reviewSpeakerOptions,
} from '@/services/tts/roleScan';
import { isBookRoleEnabled, useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRolePoolCategory, TTSRoleVoice } from '@/types/book';

const DIALOG_ID = 'roles_dialog_window';
export const ROLES_DIALOG_RESTORE_EVENT = 'roles-dialog-closed-for-player';

/** Show or hide the multi-role character editor. */
export const setRolesDialogVisible = (visible: boolean, fromPlayer = false) => {
  const dialog = document.getElementById(DIALOG_ID);
  if (dialog) {
    dialog.dispatchEvent(
      new CustomEvent('setDialogVisibility', { detail: { visible, fromPlayer } }),
    );
  }
};

const voiceKey = (voice: TTSRoleVoice) => `${voice.engineId}\u0000${voice.voiceUri}`;
const parseVoiceKey = (key: string): TTSRoleVoice | null => {
  const [engineId, voiceUri] = key.split('\u0000');
  return engineId && voiceUri ? { engineId, voiceUri } : null;
};

const RolesDialogContent: React.FC<{ library: VoiceLibrary | null; lang: string }> = ({
  library,
  lang,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const bookKey = useSidebarStore((s) => s.sideBarBookKey);
  const globalConfig = useTTSRoleStore((s) => s.globalConfig);
  const store = useTTSRoleStore();
  const aiSettings = useSettingsStore((s) => s.settings?.aiSettings ?? DEFAULT_AI_SETTINGS);
  const [voiceOptions, setVoiceOptions] = useState<
    { key: string; label: string; voice: TTSRoleVoice }[]
  >([]);
  const [poolKey, setPoolKey] = useState('');
  const [poolCategory, setPoolCategory] = useState<TTSRolePoolCategory>('dialogue');
  const [aiStatus, setAiStatus] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [view, setView] = useState<'main' | 'review'>('main');
  const [scanStatus, setScanStatus] = useState('');

  const enabled = useTTSRoleStore((s) => isBookRoleEnabled(s, bookKey));
  const tables = useMemo(
    () => activeRoleTables(globalConfig.tables, bookKey),
    [globalConfig.tables, bookKey],
  );

  const currentParagraphs = () => {
    const contents = useReaderStore.getState().getView(bookKey)?.renderer?.getContents();
    return paragraphsOfContents(contents);
  };

  const runAi = async (kind: 'cast' | 'speakers') => {
    if (!aiSettings.enabled || aiBusy) {
      setAiStatus(_('Enable AI Assistant in Settings first'));
      return;
    }
    const paragraphs = currentParagraphs();
    if (!paragraphs.length) {
      setAiStatus(_('No readable text in this section'));
      return;
    }
    setAiBusy(true);
    setAiStatus(kind === 'cast' ? _('Extracting characters...') : _('Identifying speakers...'));
    try {
      // Loaded on demand: the AI provider pulls in @ai-sdk/gateway, which
      // cannot be imported at module load in browser-only test runtimes.
      const { aiCreateCast, aiDetectSpeakers } = await import('@/services/tts/roleAiCore');
      if (kind === 'cast') {
        const suggestions = await aiCreateCast(aiSettings, paragraphs);
        if (!suggestions.length) {
          setAiStatus(_('Added {{count}} characters', { count: 0 }));
          return;
        }
        const table = tables[0] ?? store.addTable(envConfig, bookKey, _('Character Table'));
        const added = store.addCharacters(envConfig, table.id, suggestions);
        setAiStatus(_('Added {{count}} characters', { count: added }));
      } else {
        const table = tables[0];
        if (!table) {
          setAiStatus(_('Add a character table first'));
          return;
        }
        const castNames = table.characters.flatMap((c) => [c.name, ...c.aliases]);
        const answers = await aiDetectSpeakers(aiSettings, paragraphs, castNames);
        store.setSpeakerMap(
          envConfig,
          table.id,
          mergeSpeakerBlocks(table.speakerMap?.blocks ?? [], answers),
        );
        setAiStatus(_('Attributed {{count}} quoted blocks', { count: answers.length }));
      }
    } catch (err) {
      setAiStatus(err instanceof Error ? err.message : _('AI request failed'));
    } finally {
      setAiBusy(false);
    }
  };

  useEffect(() => {
    if (!library) return;
    let cancelled = false;
    void library.getVoices(lang).then((groups) => {
      if (cancelled) return;
      setVoiceOptions(
        groups.flatMap((group) =>
          group.voices.map((voice) => ({
            key: voiceKey({ engineId: group.engine || group.id, voiceUri: voice.id }),
            label: `${voice.name} · ${group.name}`,
            voice: { engineId: group.engine || group.id, voiceUri: voice.id },
          })),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [library, lang]);

  const reviewParagraphs = () =>
    paragraphsOfContents(useReaderStore.getState().getView(bookKey)?.renderer?.getContents());

  const runBookScan = async () => {
    if (!aiSettings.enabled || aiBusy) {
      setScanStatus(_('Enable AI Assistant in Settings first'));
      return;
    }
    const paragraphs = reviewParagraphs();
    if (!paragraphs.length) {
      setScanStatus(_('No readable text in this section'));
      return;
    }
    const table = tables[0];
    if (!table) {
      setScanStatus(_('Add a character table first'));
      return;
    }
    setAiBusy(true);
    setScanStatus(_('Scanning book...'));
    try {
      // Loaded on demand so @ai-sdk/gateway stays out of the initial bundle.
      const { aiDetectSpeakers } = await import('@/services/tts/roleAiCore');
      const castNames = reviewSpeakerOptions(tables);
      let merged = table.speakerMap?.blocks ?? [];
      for (const batch of chunkParagraphs(paragraphs)) {
        const answers = await aiDetectSpeakers(aiSettings, batch, castNames);
        merged = mergeSpeakerBlocks(
          merged,
          answers.map((answer) => ({ core: answer.core, speaker: answer.speaker })),
        );
      }
      store.setSpeakerMap(envConfig, table.id, merged);
      setScanStatus(_('Attributed {{count}} quoted blocks', { count: merged.length }));
    } catch (err) {
      setScanStatus(err instanceof Error ? err.message : _('AI request failed'));
    } finally {
      setAiBusy(false);
    }
  };

  if (view === 'review') {
    const table = tables[0];
    const speakerOptions = reviewSpeakerOptions(tables);
    const cores = Array.from(new Set(quoteBlocksOf(reviewParagraphs()).map((block) => block.core)));
    return (
      <div className='my-4 w-full space-y-4'>
        <div className='flex items-center justify-between px-4'>
          <button type='button' className='btn btn-ghost btn-sm' onClick={() => setView('main')}>
            {_('Back')}
          </button>
          <button
            type='button'
            className='btn btn-outline btn-sm'
            disabled={aiBusy || !table}
            onClick={() => void runBookScan()}
          >
            {_('Scan Book')}
          </button>
        </div>
        {scanStatus && <div className='px-4 text-base-content/60 text-xs'>{scanStatus}</div>}
        {cores.map((core) => {
          const manual = table?.speakerMap?.manual?.[core];
          const value =
            manual !== undefined
              ? (manual ?? '')
              : (table?.speakerMap?.blocks.find((block) => block.core === core)?.speaker ?? '');
          return (
            <div key={core} className='space-y-1 border-t border-base-300 px-4 py-2'>
              <div className='text-xs'>{core}</div>
              <select
                className='select select-sm w-full'
                aria-label={_('Speaker')}
                disabled={!table}
                value={value}
                onChange={(e) => {
                  if (!table) return;
                  store.setManualSpeaker(envConfig, table.id, core, e.target.value || null);
                }}
              >
                <option value=''>{_('Narrator')}</option>
                {speakerOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className='my-4 w-full space-y-4'>
      <BoxedList title={_('Multi-role Narration')}>
        <SettingsSwitchRow
          label={_('Enable Multi-role Narration')}
          checked={enabled}
          onChange={() => store.setBookEnabled(envConfig, bookKey, !enabled)}
        />
      </BoxedList>

      <BoxedList title={_('AI Recognition')}>
        <div className='flex flex-wrap items-center gap-2 px-4 py-3'>
          <button
            type='button'
            className='btn btn-outline btn-sm'
            disabled={aiBusy}
            onClick={() => void runAi('cast')}
          >
            {_('Extract Characters')}
          </button>
          <button
            type='button'
            className='btn btn-outline btn-sm'
            disabled={aiBusy}
            onClick={() => void runAi('speakers')}
          >
            {_('Identify Speakers')}
          </button>
          <button
            type='button'
            className='btn btn-outline btn-sm'
            onClick={() => setView('review')}
          >
            {_('Review Dialogue')}
          </button>
          {aiStatus && <span className='text-base-content/60 text-xs'>{aiStatus}</span>}
        </div>
      </BoxedList>

      <BoxedList
        title={_('Voice Pool')}
        description={_('Fallback voices for narration and characters.')}
      >
        <div className='flex flex-wrap items-center gap-2 px-4 py-3'>
          <select
            className='select select-sm min-w-0 flex-1'
            aria-label={_('Voice')}
            value={poolKey}
            onChange={(e) => setPoolKey(e.target.value)}
          >
            <option value=''>{_('Select a voice')}</option>
            {voiceOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            className='select select-sm'
            aria-label={_('Category')}
            value={poolCategory}
            onChange={(e) => setPoolCategory(e.target.value as TTSRolePoolCategory)}
          >
            <option value='narrator'>{_('Narrator')}</option>
            <option value='dialogue'>{_('Generic Dialogue')}</option>
            <option value='female'>{_('Female')}</option>
            <option value='male'>{_('Male')}</option>
          </select>
          <button
            type='button'
            className='btn btn-outline btn-sm'
            disabled={!poolKey}
            onClick={() => {
              const option = voiceOptions.find((item) => item.key === poolKey);
              if (!option) return;
              store.addPoolItems(envConfig, [
                {
                  ...option.voice,
                  name: option.label.split(' · ')[0] || option.voice.voiceUri,
                  gender:
                    poolCategory === 'female'
                      ? 'female'
                      : poolCategory === 'male'
                        ? 'male'
                        : voiceGenderOf(option.label, option.voice.voiceUri),
                  lang,
                  category: poolCategory,
                },
              ]);
              setPoolKey('');
            }}
          >
            <PiPlus /> {_('Add')}
          </button>
        </div>
        {(globalConfig.pool ?? []).map((item) => (
          <div
            key={`${item.engineId}\u0000${item.voiceUri}\u0000${item.category}`}
            className='flex items-center justify-between gap-2 border-t border-base-300 px-4 py-2 text-xs'
          >
            <span className='min-w-0 truncate'>
              {item.name} <span className='text-base-content/60'>({item.category})</span>
            </span>
            <button
              type='button'
              className='btn btn-ghost btn-sm text-error'
              aria-label={_('Remove')}
              onClick={() =>
                store.removePoolItem(envConfig, item.engineId, item.voiceUri, item.category)
              }
            >
              <PiTrash />
            </button>
          </div>
        ))}
      </BoxedList>

      {tables.map((table) => (
        <BoxedList
          key={table.id}
          title={table.title || _('Character Table')}
          description={_('Bind a voice to each character for this book.')}
        >
          <div className='flex items-center justify-between px-4 py-2'>
            <div className='flex items-center gap-1'>
              <button
                type='button'
                className='btn btn-ghost btn-sm gap-1'
                onClick={() => store.addCharacter(envConfig, table.id, _('New Character'))}
              >
                <PiPlus /> {_('Add Character')}
              </button>
              <button
                type='button'
                className='btn btn-outline btn-sm'
                disabled={!(globalConfig.pool ?? []).length || !lang}
                onClick={() =>
                  setAiStatus(
                    _('Assigned {{count}} voices', {
                      count: store.assignVoices(envConfig, table.id, lang),
                    }),
                  )
                }
              >
                {_('Assign Voices')}
              </button>
            </div>
            <button
              type='button'
              className='btn btn-ghost btn-sm gap-1 text-error'
              onClick={() => store.deleteTable(envConfig, table.id)}
            >
              <PiTrash /> {_('Delete Table')}
            </button>
          </div>
          {table.characters.map((character) => (
            <div key={character.id} className='space-y-2 border-t border-base-300 px-4 py-3'>
              <div className='flex items-center gap-2'>
                <input
                  type='text'
                  className='input input-sm flex-1'
                  aria-label={_('Character Name')}
                  value={character.name}
                  onChange={(e) =>
                    store.updateCharacter(envConfig, table.id, character.id, {
                      name: e.target.value,
                    })
                  }
                />
                <select
                  className='select select-sm'
                  aria-label={_('Gender')}
                  value={character.gender}
                  onChange={(e) =>
                    store.updateCharacter(envConfig, table.id, character.id, {
                      gender: e.target.value as typeof character.gender,
                    })
                  }
                >
                  <option value=''>—</option>
                  <option value='female'>♀</option>
                  <option value='male'>♂</option>
                </select>
                <button
                  type='button'
                  className='btn btn-ghost btn-sm text-error'
                  aria-label={_('Delete Character')}
                  onClick={() => store.deleteCharacter(envConfig, table.id, character.id)}
                >
                  <PiTrash />
                </button>
              </div>
              <div className='flex items-center gap-2'>
                <span className='text-base-content/60 text-xs'>{_('Aliases')}</span>
                <input
                  type='text'
                  className='input input-sm flex-1'
                  aria-label={_('Aliases')}
                  value={character.aliases.join(', ')}
                  onChange={(e) =>
                    store.updateCharacter(envConfig, table.id, character.id, {
                      aliases: e.target.value
                        .split(/[,，]/)
                        .map((alias) => alias.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </div>
              <select
                className='select select-sm w-full'
                aria-label={_('Voice')}
                value={voiceKey(
                  character.voiceByLang[lang.split('-')[0]!.toLowerCase()] ?? {
                    engineId: '',
                    voiceUri: '',
                  },
                )}
                onChange={(e) =>
                  store.setCharacterVoice(
                    envConfig,
                    table.id,
                    character.id,
                    lang,
                    parseVoiceKey(e.target.value),
                  )
                }
              >
                <option value={'\u0000'}>{_('Default Voice')}</option>
                {voiceOptions.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </BoxedList>
      ))}

      <div className='px-4'>
        <button
          type='button'
          className='btn btn-outline btn-sm gap-1'
          onClick={() => store.addTable(envConfig, bookKey, _('Character Table'))}
        >
          <PiPlus /> {_('Add Character Table')}
        </button>
      </div>
    </div>
  );
};

const RolesDialog: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { token } = useAuth();
  const bookKey = useSidebarStore((s) => s.sideBarBookKey);
  const bookData = useBookData(bookKey);
  const bookLang = String(bookData?.book?.primaryLanguage || '')
    .split('-')[0]!
    .toLowerCase();
  const [isOpen, setIsOpen] = useState(false);
  const [fromPlayer, setFromPlayer] = useState(false);
  const [library, setLibrary] = useState<VoiceLibrary | null>(null);

  useEffect(() => {
    const handleCustomEvent = (event: CustomEvent) => {
      setIsOpen(event.detail.visible);
      setFromPlayer(!!event.detail.fromPlayer);
    };
    const el = document.getElementById(DIALOG_ID);
    el?.addEventListener('setDialogVisibility', handleCustomEvent as EventListener);
    return () => el?.removeEventListener('setDialogVisibility', handleCustomEvent as EventListener);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void loadVoiceLibrary({
      appService,
      customServices: getEnabledCustomTTSServices,
      customAllowed: isCustomTTSAllowed(token),
    }).then((loaded) => {
      if (!cancelled) setLibrary(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, appService, token]);

  const handleClose = () => {
    setIsOpen(false);
    if (fromPlayer) document.dispatchEvent(new CustomEvent(ROLES_DIALOG_RESTORE_EVENT));
    setFromPlayer(false);
  };

  return (
    <Dialog
      id={DIALOG_ID}
      isOpen={isOpen}
      title={_('Multi-role Narration')}
      onClose={handleClose}
      boxClassName='sm:h-[80%]! sm:w-[520px]! sm:max-w-(--breakpoint-sm)!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <RolesDialogContent library={library} lang={bookLang} />}
    </Dialog>
  );
};

export default RolesDialog;
