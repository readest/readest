// Issue #9945: the segmented switches are radio groups, so the arrow keys work in them.
// In a real browser and Dialog, which stops every keydown at its own box.
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null, envConfig: {} }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));

import {
  _resetLastKeyboardTime,
  useSpatialNavigation,
} from '@/app/reader/hooks/useSpatialNavigation';
import Dialog from '@/components/Dialog';
import SegmentedControl from '@/components/SegmentedControl';
import { ScopeSwitch } from '@/components/settings/primitives';
import DialogueHighlightSettings from '@/components/settings/theme/DialogueHighlightSettings';
import ThemeModeSelector from '@/components/settings/theme/ThemeModeSelector';
import VoiceList from '@/components/tts/VoiceList';
import { useAtmosphereStore } from '@/store/atmosphereStore';
import type { ThemeMode, ThemeScope } from '@/styles/themes';

const Segmented = () => {
  const [value, setValue] = useState('one');
  return (
    <SegmentedControl
      value={value}
      onChange={setValue}
      options={[
        { value: 'one', label: 'One' },
        { value: 'off', label: 'Off', disabled: true },
        { value: 'two', label: 'Two' },
        { value: 'three', label: 'Three' },
      ]}
    />
  );
};
const Scope = () => {
  const [scope, setScope] = useState<ThemeScope>('library');
  return <ScopeSwitch label='Theme' scope={scope} onScopeChange={setScope} />;
};
const Mode = ({ initial = 'auto' }: { initial?: ThemeMode }) => {
  const [mode, setMode] = useState<ThemeMode>(initial);
  return <ThemeModeSelector themeMode={mode} onThemeModeChange={setMode} />;
};
const Dialogue = () => {
  const [custom, setCustom] = useState(false);
  const settings = { dialogueHighlight: true, customBackground: custom } as React.ComponentProps<
    typeof DialogueHighlightSettings
  >;
  return <DialogueHighlightSettings {...settings} onCustomBackgroundToggle={setCustom} />;
};
const Voices = () => (
  <VoiceList
    groups={[
      {
        id: 'edge-tts',
        name: 'Edge TTS',
        voices: [
          { id: 'aria', name: 'Aria', lang: 'en-US', gender: 'female' },
          { id: 'oliver', name: 'Oliver', lang: 'en-GB', gender: 'male' },
        ],
      },
    ]}
    selected={null}
    onSelect={vi.fn()}
    onUpgrade={vi.fn()}
    preview={{ toggle: vi.fn(), statusOf: () => null }}
  />
);

/** The reader's footer on a phone: the arrow keys go through all its buttons. */
const Footer = () => {
  const ref = useRef<HTMLDivElement>(null);
  useSpatialNavigation(ref, true);
  return (
    <div ref={ref} className='footer-bar'>
      <Mode />
      <button type='button'>After</button>
    </div>
  );
};

const show = (Switch: React.FC, dir = 'ltr') =>
  render(
    <div dir={dir}>
      <Dialog isOpen onClose={vi.fn()}>
        <Switch />
      </Dialog>
    </div>,
  );
const radios = () => screen.getAllByRole('radio').map((radio) => radio as HTMLButtonElement);
const checked = () => radios().find((radio) => radio.getAttribute('aria-checked') === 'true')!;
/** Presses the key and gives the option that is selected then, which has the focus too. */
const press = async (key: string) => {
  await userEvent.keyboard(`{${key}}`);
  expect(document.activeElement).toBe(checked());
  return checked().textContent || checked().title;
};

// The reader turns the page on an arrow key that reaches the window.
const onWindowKey = vi.fn();
beforeEach(() => window.addEventListener('keydown', onWindowKey));
afterEach(() => {
  window.removeEventListener('keydown', onWindowKey);
  onWindowKey.mockClear();
  vi.restoreAllMocks();
  cleanup();
});

describe('arrow keys in the segmented switches', () => {
  it.each([
    ['SegmentedControl', Segmented, ['One', 'Two', 'Three']],
    ['ScopeSwitch', Scope, ['Library', 'Reader']],
    ['ThemeModeSelector', Mode, ['Auto Mode', 'Light Mode', 'Dark Mode']],
    ['DialogueHighlightSettings', Dialogue, ['Auto', 'Custom']],
    ['VoiceList', Voices, ['All', 'Female', 'Male']],
  ] as const)('%s selects the next or previous option and wraps around', async (_, Switch, all) => {
    show(Switch);
    // One Tab stop, on the selected option.
    expect(radios().filter((radio) => radio.tabIndex === 0)).toEqual([checked()]);
    checked().focus();

    const [first, second, last] = [all[0], all[1], all.at(-1)];
    expect(await press('ArrowRight')).toBe(second);
    expect(radios().filter((radio) => radio.tabIndex === 0)).toEqual([checked()]);
    expect(await press('ArrowLeft')).toBe(first);
    expect(await press('ArrowUp')).toBe(last);
    expect(await press('ArrowDown')).toBe(first);
    expect(onWindowKey).not.toHaveBeenCalled();
  });

  it('follows the direction of a right-to-left interface', async () => {
    show(Segmented, 'rtl');
    checked().focus();
    expect(await press('ArrowLeft')).toBe('Two');
    expect(await press('ArrowRight')).toBe('One');
  });

  it('keeps the arrow keys from the reader outside a dialog too', async () => {
    render(<Mode />);
    checked().focus();
    expect(await press('ArrowRight')).toBe('Light Mode');
    expect(onWindowKey).not.toHaveBeenCalled();
  });

  // The reader's header moves the focus to any option. A click on the selected Light or Dark Mode
  // starts its video and sound.
  it('moves to the selected option without a click', async () => {
    render(<Mode initial='light' />);
    radios()[0]!.focus();
    expect(await press('ArrowRight')).toBe('Light Mode');
    expect(useAtmosphereStore.getState().active).toBe(false);
  });

  // Alt+Left and Alt+Right are Back and Forward, or the chapter before and after.
  it('leaves an arrow key with Alt alone', async () => {
    render(<Mode />);
    checked().focus();
    expect(await press('Alt>}{ArrowRight}{/Alt')).toBe('Auto Mode');
    expect(onWindowKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'ArrowRight' }));
  });

  // A controller has no other keys to leave the switch with.
  it("leaves the arrow keys to the reader's footer", async () => {
    // Shown right after a key, it moves the focus to its first button.
    _resetLastKeyboardTime();
    render(<Footer />);
    checked().focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(document.activeElement?.textContent).toBe('After');
    expect(checked().title).toBe('Auto Mode');
  });

  // Without a touchscreen, Android moves the focus with the arrow keys itself, to Tab stops only.
  it('changes nothing on a TV', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; TV)');
    vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(0);
    render(<Mode />);
    expect(radios().map((radio) => radio.tabIndex)).toEqual([0, 0, 0]);
    checked().focus();
    expect(await press('ArrowRight')).toBe('Auto Mode');
    expect(onWindowKey.mock.calls[0]![0].defaultPrevented).toBe(false);
  });

  it('keeps a Tab stop when the mode has no option here', () => {
    render(<Mode initial='ambient' />);
    expect(radios().map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
  });
});
