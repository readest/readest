import { type KeyboardEvent, useLayoutEffect, useRef } from 'react';
import AddButton from '@/components/settings/AddButton';
import {
  BoxedList,
  NavigationRow,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSCharacter, TTSRoles } from '@/services/tts/types';
import type { SpeakerSearch } from './useSpeakerSearch';

type TTSRolesViewProps = {
  roles: TTSRoles;
  voiceNameOf: (character: TTSCharacter) => string;
  onToggle: () => void;
  onOpen: (id: string) => void;
  onAdd: () => void;
  // Absent when the X-Ray names nobody else.
  onAddFromXRay?: () => void;
  // Absent when everyone has a voice, or none is left.
  onAssign?: () => void;
  // Only while it finds out who is a woman and who a man.
  onSkipGenders?: () => void;
  // Absent without an AI service of the reader's own.
  search?: SpeakerSearch;
};

/** The book's characters, and whether each is read in a voice of their own. */
export const TTSRolesView = ({
  roles,
  voiceNameOf,
  onToggle,
  onOpen,
  onAdd,
  onAddFromXRay,
  onAssign,
  onSkipGenders,
  search,
}: TTSRolesViewProps) => {
  const _ = useTranslation();
  return (
    <div className='settings-content flex w-full flex-col gap-4 pb-4 pt-1'>
      <BoxedList
        description={_(
          'A quote is read in the voice of the character named next to it. Add everyone who speaks.',
        )}
      >
        <SettingsSwitchRow
          label={_('Multi-role Narration')}
          checked={roles.enabled}
          onChange={onToggle}
        />
      </BoxedList>
      {onAssign && (
        <BoxedList
          description={_('One each for characters without a voice, your favorites first.')}
        >
          <SettingsRow
            label={_('Assign Voices')}
            description={<span role='status'>{onSkipGenders && _('Finding genders…')}</span>}
          >
            <button
              type='button'
              onClick={onSkipGenders ?? onAssign}
              className='btn btn-sm btn-ghost eink-bordered shrink-0'
            >
              {onSkipGenders ? _('Skip') : _('Assign')}
            </button>
          </SettingsRow>
        </BoxedList>
      )}
      {roles.characters.length > 0 && (
        <BoxedList title={_('Characters')}>
          {roles.characters.map((character) => (
            <NavigationRow
              key={character.id}
              title={character.name}
              status={voiceNameOf(character)}
              onClick={() => onOpen(character.id)}
            />
          ))}
        </BoxedList>
      )}
      <AddButton label={_('Add Character')} onClick={onAdd} />
      {onAddFromXRay && (
        <AddButton label={_('Add Characters from X-Ray')} onClick={onAddFromXRay} />
      )}
      {search && (roles.characters.length > 0 || search.chapter.running || search.book.running) && (
        <BoxedList
          description={_(
            'For quotes with no name next to them. Sends the text around them to {{service}}.',
            { service: search.service.name },
          )}
        >
          {search.services.length > 1 && (
            <SettingsRow label={_('AI Service')}>
              <SettingsSelect
                value={search.service.id}
                onChange={(event) => search.onChooseService(event.target.value)}
                options={search.services.map(({ id, name }) => ({ value: id, label: name }))}
                disabled={search.chapter.running || search.book.running}
                ariaLabel={_('AI Service')}
              />
            </SettingsRow>
          )}
          {(
            [
              [_('Find Speakers in This Chapter'), search.chapter, search.chapter.status],
              [
                _('Find Speakers in the Book'),
                search.book,
                search.book.status ?? _('Skips chapters already searched'),
              ],
            ] as const
          ).map(([label, { running, onToggle }, status]) => (
            <SettingsRow key={label} label={label} description={status}>
              <button
                type='button'
                onClick={onToggle}
                disabled={!onToggle}
                aria-label={`${running ? _('Cancel') : _('Find')}: ${label}`}
                className='btn btn-sm btn-ghost eink-bordered shrink-0'
              >
                {running ? _('Cancel') : _('Find')}
              </button>
            </SettingsRow>
          ))}
        </BoxedList>
      )}
    </div>
  );
};

type TTSRoleViewProps = {
  character: TTSCharacter;
  voiceName: string;
  onChange: (character: TTSCharacter) => void;
  onPickVoice: () => void;
  // Absent until the character has a name, and so is saved.
  onDelete?: () => void;
};

const oneLine = (name: string) => name.trim().replace(/\s+/g, ' ');

/** One character: the names the book calls them, and their voice. */
export const TTSRoleView = ({
  character,
  voiceName,
  onChange,
  onPickVoice,
  onDelete,
}: TTSRoleViewProps) => {
  const _ = useTranslation();
  const nameRef = useRef<HTMLInputElement>(null);
  const aliasesRef = useRef<HTMLInputElement>(null);

  const save = () => {
    const nameInput = nameRef.current!;
    const aliasesInput = aliasesRef.current!;
    const name = oneLine(nameInput.value) || character.name;
    const names = aliasesInput.value.split(/[,，、،;；]/).map(oneLine);
    const aliases = [...new Set(names)].filter((alias) => alias && alias !== name);
    nameInput.value = name;
    aliasesInput.value = aliases.join(', ');
    if (!name) return;
    if (name !== character.name || aliases.join() !== character.aliases.join()) {
      onChange({ ...character, name, aliases });
    }
  };
  // Going back or closing the player removes a field without a blur.
  const saveOnLeave = useRef(save);
  useLayoutEffect(() => {
    saveOnLeave.current = save;
  });
  useLayoutEffect(() => () => saveOnLeave.current(), []);
  const fieldProps = {
    type: 'text',
    onBlur: save,
    // Capture phase: Dialog stops every keydown from bubbling past its box.
    onKeyDownCapture: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
    },
  };

  return (
    <div className='settings-content flex w-full flex-col gap-4 pb-4 pt-1'>
      <BoxedList description={_('Separate names with commas')}>
        <SettingsRow label={_('Name')}>
          <SettingsInput
            {...fieldProps}
            ref={nameRef}
            aria-label={_('Name')}
            defaultValue={character.name}
            autoFocus={!character.name}
          />
        </SettingsRow>
        <SettingsRow label={_('Also known as')}>
          <SettingsInput
            {...fieldProps}
            ref={aliasesRef}
            aria-label={_('Also known as')}
            defaultValue={character.aliases.join(', ')}
          />
        </SettingsRow>
      </BoxedList>
      <BoxedList>
        <NavigationRow
          title={_('Voice')}
          status={voiceName}
          onClick={() => (nameRef.current?.value.trim() ? onPickVoice() : nameRef.current?.focus())}
        />
      </BoxedList>
      {onDelete && (
        <button
          type='button'
          onClick={() => {
            saveOnLeave.current = () => {};
            onDelete();
          }}
          className='text-error min-h-11 min-w-11 cursor-pointer self-center text-sm focus-visible:outline-2 focus-visible:outline-offset-2'
        >
          {_('Delete')}
        </button>
      )}
    </div>
  );
};
