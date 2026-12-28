import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import { FixedSizeList as List } from 'react-window';
import { FiChevronUp, FiChevronLeft } from 'react-icons/fi';
import { MdCheck } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';

interface DropdownProps {
  family?: string;
  selected: string;
  options: { option: string; label?: string }[];
  moreOptions?: { option: string; label?: string }[];
  onSelect: (option: string) => void;
  onGetFontFamily: (option: string, family: string) => string;
  override?: { checked: boolean; disabled: boolean; onToggle: () => void };
  /** The button's text while no option is selected, for a menu that adds to a list. */
  placeholder?: string;
}

interface FontItemProps {
  index: number;
  style: React.CSSProperties;
  data: {
    options: { option: string; label?: string }[];
    selected: string;
    onSelect: (option: string) => void;
    onGetFontFamily: (option: string, family: string) => string;
    family: string;
    iconSize: number;
  };
}

const FontItem: React.FC<FontItemProps> = ({ index, style, data }) => {
  const { options, selected, onSelect, onGetFontFamily, family, iconSize: iconSize16 } = data;
  const option = options[index]!;

  return (
    <li
      role='option'
      aria-selected={selected === option.option}
      className='px-2'
      key={option.option}
      style={style}
    >
      <div
        role='button'
        tabIndex={0}
        onClick={() => onSelect(option.option)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            onSelect(option.option);
          }
        }}
        aria-label={option.label || option.option}
        className='flex w-full items-center overflow-hidden px-0! text-sm'
      >
        <span style={{ minWidth: `${iconSize16}px` }}>
          {selected === option.option && (
            <MdCheck className='text-base-content' size={iconSize16} />
          )}
        </span>
        <span
          className='line-clamp-1 overflow-visible break-all leading-loose'
          style={{ fontFamily: onGetFontFamily(option.option, family) }}
          title={option.label || option.option}
        >
          {option.label || option.option}
        </span>
      </div>
    </li>
  );
};

const FontDropdown: React.FC<DropdownProps> = ({
  family,
  selected,
  options,
  moreOptions,
  onSelect,
  onGetFontFamily,
  override,
  placeholder,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const iconSize = useResponsiveSize(16);
  const allOptions = [...options, ...(moreOptions ?? [])];
  const selectedOption =
    allOptions.find((option) => option.option === selected) ??
    (placeholder ? { option: '', label: placeholder } : allOptions[0]!);
  const [query, setQuery] = useState('');

  const ITEM_HEIGHT = 40;
  const SEPARATOR_HEIGHT = 9;
  // Override Book Font takes the place of one font: the menu opens upward, and a
  // taller one would push the search field out of the panel.
  const MAX_HEIGHT = override ? 280 : 320;
  const listHeight = Math.min(options.length * ITEM_HEIGHT, MAX_HEIGHT);
  // Search only when the fonts don't fit in one list without scrolling.
  const searchable = allOptions.length * ITEM_HEIGHT > MAX_HEIGHT;
  const term = query.trim().toLowerCase();
  const matches = term
    ? allOptions.filter(
        (option, i) =>
          (option.label || option.option).toLowerCase().includes(term) &&
          allOptions.findIndex((o) => o.option === option.option) === i,
      )
    : options;
  // While searching, results fill the space the lists had, so the menu keeps
  // its size and the search field stays where it is.
  const belowList =
    (moreOptions?.length ? ITEM_HEIGHT : 0) + (override ? SEPARATOR_HEIGHT + ITEM_HEIGHT : 0);
  const resultsHeight = term ? listHeight + belowList : listHeight;

  const mainListData = useMemo(
    () => ({
      options: matches,
      selected,
      onSelect,
      onGetFontFamily,
      family: family ?? '',
      iconSize,
      appService,
    }),
    [matches, selected, onSelect, onGetFontFamily, family, iconSize, appService],
  );

  const moreListData = useMemo(
    () => ({
      options: moreOptions ?? [],
      selected,
      onSelect,
      onGetFontFamily,
      family: family ?? '',
      iconSize,
    }),
    [moreOptions, selected, onSelect, onGetFontFamily, family, iconSize],
  );

  return (
    <div
      className='dropdown dropdown-top'
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setQuery('');
      }}
    >
      <button
        tabIndex={0}
        className='btn btn-sm eink-bordered flex items-center px-[10px] font-normal normal-case sm:px-[20px]'
        onClick={(e) => e.currentTarget.focus()}
      >
        <div className='flex items-center gap-x-1'>
          <span
            className='line-clamp-1 break-all leading-loose'
            style={{
              fontFamily: onGetFontFamily(selectedOption.option, family ?? ''),
            }}
          >
            {selectedOption.label}
          </span>
          <FiChevronUp size={iconSize} />
        </div>
      </button>
      <ul
        role='listbox'
        tabIndex={0}
        className={clsx(
          'dropdown-content bgcolor-base-200 eink-bordered no-triangle menu rounded-box absolute z-[1] mt-4 shadow-sm',
          'end-[-32px] w-[46vw] px-0! sm:end-0 sm:w-44',
          moreOptions?.length ? '' : 'inline overflow-hidden',
        )}
      >
        {searchable && (
          <div className='px-2 pb-2'>
            <input
              type='search'
              placeholder={_('Search...')}
              aria-label={_('Search...')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className='input input-sm eink-bordered w-full'
            />
          </div>
        )}

        {/* Virtualized main options, or the search results */}
        <div style={{ height: resultsHeight }}>
          {term && matches.length === 0 ? (
            <div className='px-4 py-2 text-sm opacity-60'>{_('No search results found')}</div>
          ) : (
            <List
              width='100%'
              height={resultsHeight}
              itemCount={matches.length}
              itemSize={ITEM_HEIGHT}
              itemData={mainListData}
            >
              {FontItem}
            </List>
          )}
        </div>

        {/* More options with nested dropdown */}
        {!term && moreOptions && moreOptions.length > 0 && (
          <li className='dropdown dropdown-left dropdown-top px-2'>
            {/* Focusing the row makes the nested dropdown :focus-within, which
                is what reveals the sub-list; nothing else opens it. */}
            <div
              role='button'
              tabIndex={0}
              aria-haspopup='listbox'
              onClick={(e) => e.currentTarget.focus()}
              className='flex items-center px-0 text-sm'
            >
              <span style={{ minWidth: `${iconSize}px` }}>
                <FiChevronLeft size={iconSize} />
              </span>
              <span>{_('System Fonts')}</span>
            </div>
            <ul
              role='listbox'
              tabIndex={0}
              className={clsx(
                'dropdown-content bgcolor-base-200 eink-bordered menu rounded-box z-[1] shadow-sm',
                'me-4! -bottom-2.5 inline w-[46vw] overflow-hidden px-0! sm:w-[200px]',
              )}
            >
              {/* Virtualized more options */}
              <div style={{ height: Math.min(moreOptions.length * ITEM_HEIGHT, MAX_HEIGHT) }}>
                <List
                  width='100%'
                  height={Math.min(moreOptions.length * ITEM_HEIGHT, MAX_HEIGHT)}
                  itemCount={moreOptions.length}
                  itemSize={ITEM_HEIGHT}
                  itemData={moreListData}
                >
                  {FontItem}
                </List>
              </div>
            </ul>
          </li>
        )}

        {!term && override && (
          <>
            <hr aria-hidden='true' className='border-base-300 mx-2 my-1' />
            <li className='px-2'>
              <div
                role='checkbox'
                tabIndex={0}
                aria-checked={override.checked}
                aria-disabled={override.disabled}
                onClick={() => !override.disabled && override.onToggle()}
                onKeyDown={(e) => {
                  if (!override.disabled && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    override.onToggle();
                  }
                }}
                className={clsx(
                  'flex min-h-10 items-center px-0 text-sm',
                  override.disabled && 'text-base-content/60 pointer-events-none',
                )}
              >
                <span style={{ minWidth: `${iconSize}px` }}>
                  {override.checked && <MdCheck size={iconSize} />}
                </span>
                <span>{_('Override Book Font')}</span>
              </div>
            </li>
          </>
        )}
      </ul>
    </div>
  );
};

export default FontDropdown;
