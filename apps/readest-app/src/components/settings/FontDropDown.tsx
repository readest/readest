import clsx from 'clsx';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FixedSizeList as List } from 'react-window';
import { FiChevronUp, FiChevronLeft } from 'react-icons/fi';
import { IoMdCloseCircle } from 'react-icons/io';
import { MdCheck, MdSearch } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useCloseOnEscape } from '@/hooks/useCloseOnEscape';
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

// The list sets left to right itself, whatever the direction of the page.
const LIST_STYLE: React.CSSProperties = { direction: 'inherit' };

const SEPARATOR = <hr aria-hidden='true' className='border-base-300 mx-2 my-1' />;

const PANEL_MARGIN = 8;
const MIN_LIST_HEIGHT = 80;

/** The part of the screen where `el` can be seen: inside every panel that clips it. */
const getVisibleRange = (el: HTMLElement) => {
  let top = 0;
  let bottom = window.innerHeight;
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === 'visible') continue;
    const rect = parent.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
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
  // The focus opens the menu, in CSS. Escape closes it with the focus still on its button.
  const [menu, setMenu] = useState<'closed' | 'open' | 'dismissed'>('closed');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [placement, setPlacement] = useState({
    opensBelow: false,
    overlap: 0,
    listRoom: Infinity,
  });

  const ITEM_HEIGHT = 40;
  const SEPARATOR_HEIGHT = 9;
  // Override Book Font takes the place of one font, so the menu is no taller.
  const MAX_HEIGHT = override ? 280 : 320;
  const fullListHeight = Math.min(options.length * ITEM_HEIGHT, MAX_HEIGHT);
  const listHeight = Math.min(fullListHeight, placement.listRoom);
  const moreListHeight = Math.min(
    (moreOptions?.length ?? 0) * ITEM_HEIGHT,
    MAX_HEIGHT,
    placement.listRoom,
  );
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

  // The menu opens upward, or downward when there is more room below. With too
  // little on both sides it covers the button, and in a low panel its list shrinks.
  const placeMenu = () => {
    const dropdown = dropdownRef.current;
    if (!dropdown || !menuRef.current || !listRef.current) return;
    const button = dropdown.getBoundingClientRect();
    const visible = getVisibleRange(dropdown);
    const above = button.top - visible.top - PANEL_MARGIN;
    const below = visible.bottom - button.bottom - PANEL_MARGIN;
    const aroundList = menuRef.current.offsetHeight - listRef.current.offsetHeight;
    const listRoom = Math.max(
      visible.bottom - visible.top - 2 * PANEL_MARGIN - aroundList,
      MIN_LIST_HEIGHT,
    );
    const menuHeight = aroundList + Math.min(fullListHeight, listRoom);
    const opensBelow = above < menuHeight && below > above;
    const overlap = Math.max(0, menuHeight - (opensBelow ? below : above));
    setPlacement({ opensBelow, overlap, listRoom });
  };

  useLayoutEffect(() => {
    if (menu === 'open') placeMenu();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);

  useCloseOnEscape(menu === 'open', () => {
    buttonRef.current?.focus();
    setQuery('');
    setMenu('dismissed');
  });

  return (
    <div
      ref={dropdownRef}
      className={clsx(
        'dropdown',
        menu === 'dismissed' && 'dropdown-close',
        placement.opensBelow ? 'dropdown-bottom' : 'dropdown-top',
      )}
      onFocus={() => {
        if (menu === 'closed') setMenu('open');
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setQuery('');
        // The focus stays here while the window is in the background.
        if (document.activeElement !== e.target) setMenu('closed');
      }}
    >
      <button
        ref={buttonRef}
        tabIndex={0}
        className='btn btn-sm eink-bordered flex items-center px-[10px] font-normal normal-case sm:px-[20px]'
        onClick={(e) => {
          e.currentTarget.focus();
          setMenu('open');
        }}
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
        ref={menuRef}
        role='listbox'
        tabIndex={0}
        className={clsx(
          'dropdown-content bgcolor-base-200 eink-bordered no-triangle menu rounded-box absolute z-[1] shadow-sm',
          'end-[-32px] w-[46vw] px-0! sm:end-0 sm:w-44',
          moreOptions?.length ? '' : 'inline overflow-hidden',
        )}
        style={{
          [placement.opensBelow ? 'top' : 'bottom']: `calc(100% - ${placement.overlap}px)`,
        }}
      >
        {searchable && (
          <>
            {/* Laid out like a font, so the icon is above the check mark. */}
            <label className='group/search flex h-8 w-full items-center gap-2 px-2'>
              <MdSearch
                aria-hidden='true'
                className='text-base-content/60 group-focus-within/search:text-base-content group-focus-within/search:[&>path:last-child]:stroke-1 shrink-0'
                size={iconSize}
              />
              <input
                ref={searchRef}
                type='search'
                placeholder={_('Search...')}
                aria-label={_('Search...')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className='placeholder:text-base-content/60 h-full min-w-0 flex-1 bg-transparent text-sm focus:outline-hidden [&::-webkit-search-cancel-button]:hidden'
              />
              {query && (
                <button
                  type='button'
                  aria-label={_('Clear search')}
                  onClick={() => {
                    // Before the button is gone, or the menu loses the focus and closes.
                    searchRef.current?.focus();
                    setQuery('');
                  }}
                  className='-me-2 flex w-8 shrink-0 items-center justify-center self-stretch'
                >
                  <IoMdCloseCircle className='text-base-content/60' size={iconSize} />
                </button>
              )}
            </label>
            {SEPARATOR}
          </>
        )}

        {/* Virtualized main options, or the search results */}
        <div ref={listRef} style={{ height: resultsHeight }}>
          {term && matches.length === 0 ? (
            <div className='px-4 py-2 text-sm opacity-60'>{_('No search results found')}</div>
          ) : (
            <List
              width='100%'
              height={resultsHeight}
              itemCount={matches.length}
              itemSize={ITEM_HEIGHT}
              itemData={mainListData}
              style={LIST_STYLE}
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
              className='flex min-h-10 items-center px-0 text-sm'
            >
              <span style={{ minWidth: `${iconSize}px` }}>
                <FiChevronLeft className='rtl:-scale-x-100' size={iconSize} />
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
              <div style={{ height: moreListHeight }}>
                <List
                  width='100%'
                  height={moreListHeight}
                  itemCount={moreOptions.length}
                  itemSize={ITEM_HEIGHT}
                  itemData={moreListData}
                  style={LIST_STYLE}
                >
                  {FontItem}
                </List>
              </div>
            </ul>
          </li>
        )}

        {!term && override && (
          <>
            {SEPARATOR}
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
