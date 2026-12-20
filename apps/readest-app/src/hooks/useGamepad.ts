import { useEffect, useRef, useCallback } from 'react';
import { eventDispatcher } from '@/utils/event';

interface KeyMapping {
  key: string;
  code: string;
  altKey?: boolean;
  shiftKey?: boolean;
}

interface GamepadConfig {
  axisThreshold?: number;
  enabled?: boolean;
}

/**
 * Every press is first offered on this sync event as `{ id, standard }`: `id`
 * is `Button<index>` or a stick direction `Axis<index><+|->`, and `standard`
 * says the controller uses the standard layout. A listener that returns true
 * (Custom Page Turner's recorder or one of its bindings) claims the press, and
 * no key is sent for it.
 */
export const GAMEPAD_INPUT_EVENT = 'gamepad-input';

const arrow = (key: string): KeyMapping => ({ key, code: key });

const DEFAULT_KEYS: Record<string, KeyMapping> = {
  Button0: { key: 'Enter', code: 'Enter' }, // A
  Button1: { key: 'Escape', code: 'Escape' }, // B
  Button2: { key: 's', code: 'KeyS' }, // X: Toggle Sidebar
  Button3: { key: 'n', code: 'KeyN' }, // Y: Toggle Notebook
  Button4: arrow('ArrowLeft'), // LB
  Button5: arrow('ArrowRight'), // RB
  Button6: { ...arrow('ArrowLeft'), altKey: true }, // LT: chapter left
  Button7: { ...arrow('ArrowRight'), altKey: true }, // RT: chapter right
  // Button8, Select, toggles the toolbar through its own event.
  Button9: { key: 'F', code: 'KeyF', shiftKey: true }, // Start: Open Settings
  Button12: arrow('ArrowUp'), // D-pad Up
  Button13: arrow('ArrowDown'), // D-pad Down
  Button14: arrow('ArrowLeft'), // D-pad Left
  Button15: arrow('ArrowRight'), // D-pad Right
  // Both sticks act as arrow keys.
  'Axis0-': arrow('ArrowLeft'),
  'Axis0+': arrow('ArrowRight'),
  'Axis1-': arrow('ArrowUp'),
  'Axis1+': arrow('ArrowDown'),
  'Axis2-': arrow('ArrowLeft'),
  'Axis2+': arrow('ArrowRight'),
  'Axis3-': arrow('ArrowUp'),
  'Axis3+': arrow('ArrowDown'),
};

// The keys these buttons sent before they could be bound by name, which "Set
// key" recorded. Bindings saved then still belong to the button.
export const RECORDED_KEYS: Record<string, string> = {
  Button1: 'Escape',
  Button2: 'KeyX',
  Button3: 'KeyY',
  Button6: 'ArrowLeft',
  Button7: 'ArrowRight',
  Button8: 'Tab',
  Button9: 'Escape',
};

// The key an unclaimed press sends.
export const gamepadDefaultKey = (id: string) => DEFAULT_KEYS[id]?.key;

// What a real Enter activates natively; ARIA buttons run their own Enter handlers.
const ENTER_ACTIVATES =
  'button, a[href], summary, input[type="button"], input[type="submit"], input[type="reset"]';

const firstGamepad = (gamepads: (Gamepad | null)[]) =>
  gamepads[0] || gamepads[1] || gamepads[2] || gamepads[3];

// The inputs held down: pressed buttons, and stick directions past the threshold.
const heldInputs = (gamepad: Gamepad, axisThreshold: number) => {
  const pressed = new Set<string>();
  for (let index = 0; index < gamepad.buttons.length; index++) {
    if (gamepad.buttons[index]?.pressed) pressed.add(`Button${index}`);
  }
  for (let index = 0; index < Math.min(gamepad.axes.length, 4); index++) {
    const value = gamepad.axes[index]!;
    if (value < -axisThreshold) pressed.add(`Axis${index}-`);
    else if (value > axisThreshold) pressed.add(`Axis${index}+`);
  }
  return pressed;
};

// Without the standard layout, an analog trigger can be an axis that rests at
// -1, which is no stick direction (#9013). Chromium reports 0 for it until it
// first moves, so an axis is told apart by how it moves: it may be a trigger
// once it is pushed to +, is at - on the first read, or first moves to just
// above -1 (a D-pad goes to -1 at once). Resting at its centre shows a stick,
// unless it then goes from + to rest at -: a trigger that had paused halfway.
const CENTRE = 0.3;
const REST_MS = 300;

interface AxisState {
  kind?: 'trigger' | 'stick';
  /** 1 at +, -1 at -, 0 at the centre, undefined in between. */
  zone?: number;
  since: number;
  /** Was at + since it last rested at the centre. */
  pushed?: boolean;
}

const trackAxis = (
  axis: AxisState | undefined,
  value: number,
  axisThreshold: number,
  firstRead: boolean,
): AxisState | undefined => {
  if (!axis && value === 0) return undefined;
  const now = performance.now();
  const size = Math.abs(value);
  const zone = size <= CENTRE ? 0 : size > axisThreshold ? Math.sign(value) : undefined;
  const since = axis?.zone === zone ? (axis?.since ?? now) : now;
  const rested = now - since >= REST_MS;
  if (zone === 0 && rested) return { kind: 'stick', zone, since };

  const pushed = axis?.pushed || zone === 1;
  const isTrigger =
    axis?.kind === 'stick'
      ? zone === -1 && rested && pushed
      : zone === 1 || (!axis && zone === -1 && (firstRead || value > -1));
  return { kind: isTrigger ? 'trigger' : axis?.kind, zone, since, pushed };
};

export function useGamepad(config: GamepadConfig = {}) {
  const { axisThreshold = 0.5, enabled = true } = config;

  // Inputs held down, each with whether a listener claimed its press.
  const heldRef = useRef<Map<string, boolean>>(new Map());
  // The axes of the controller being read, when it has no standard layout.
  const axesRef = useRef<{ index: number; axes: (AxisState | undefined)[] } | null>(null);
  const animationRef = useRef<number | null>(null);
  const connectedRef = useRef(false);

  // Keys go where focus is, as a keyboard's do: the library's book items and
  // the toolbars handle them there (#7201).
  const dispatchKey = useCallback((mapping: KeyMapping, type: 'keydown' | 'keyup') => {
    const event = new KeyboardEvent(type, {
      ...mapping,
      bubbles: true,
      cancelable: true,
    });
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (target ?? document).dispatchEvent(event);
    // A synthetic Enter activates nothing: click what a real Enter would.
    if (type === 'keydown' && mapping.key === 'Enter' && !event.defaultPrevented) {
      if (target?.matches(ENTER_ACTIVATES)) target.click();
    }
  }, []);

  const pollGamepad = useCallback(() => {
    const gamepad = firstGamepad(navigator.getGamepads());
    if (!gamepad) return;

    const pressed = heldInputs(gamepad, axisThreshold);
    if (gamepad.mapping !== 'standard') {
      const known = axesRef.current?.index === gamepad.index ? axesRef.current.axes : null;
      const axes = gamepad.axes.map((value, index) =>
        trackAxis(known?.[index], value, axisThreshold, !known),
      );
      axesRef.current = { index: gamepad.index, axes };
      axes.forEach((axis, index) => {
        if (axis?.kind === 'trigger') pressed.delete(`Axis${index}-`);
      });
    }
    const held = heldRef.current;
    for (const [id, claimed] of held) {
      if (pressed.has(id)) continue;
      held.delete(id);
      const mapping = DEFAULT_KEYS[id];
      if (!claimed && mapping) dispatchKey(mapping, 'keyup');
    }
    for (const id of pressed) {
      if (held.has(id)) continue;
      // B is Back, as on Android (#7201): it closes the top dialog, then the
      // reader's toolbar and panels, then the book. Escape only when nothing takes it.
      const claimed =
        eventDispatcher.dispatchSync(GAMEPAD_INPUT_EVENT, {
          id,
          standard: gamepad.mapping === 'standard',
        }) ||
        (id === 'Button1' &&
          eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' })) ||
        (id === 'Button8' && eventDispatcher.dispatchSync('toggle-toolbar'));
      held.set(id, claimed);
      const mapping = DEFAULT_KEYS[id];
      if (!claimed && mapping) dispatchKey(mapping, 'keydown');
    }
  }, [axisThreshold, dispatchKey]);

  useEffect(() => {
    if (!enabled) return;

    const startPolling = () => {
      if (connectedRef.current) return;
      connectedRef.current = true;

      const poll = () => {
        pollGamepad();
        animationRef.current = requestAnimationFrame(poll);
      };
      poll();
    };

    const stopPolling = () => {
      connectedRef.current = false;
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
      heldRef.current.clear();
      axesRef.current = null;
    };

    const onConnect = (e: GamepadEvent) => {
      console.log('Gamepad connected:', e.gamepad.id);
      // The button that showed the controller is a press, but a stick direction
      // is an axis at rest: some non-standard layouts rest a trigger at -1.
      if (!connectedRef.current) {
        for (const id of heldInputs(e.gamepad, axisThreshold)) {
          if (id.startsWith('Axis')) heldRef.current.set(id, true);
        }
      }
      startPolling();
    };

    const onDisconnect = (e: GamepadEvent) => {
      console.log('Gamepad disconnected:', e.gamepad.id);
      const gamepads = Array.from(navigator.getGamepads?.() || []);
      if (!gamepads.some((g) => g?.connected)) {
        stopPolling();
      }
    };

    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('gamepaddisconnected', onDisconnect);

    const gamepads = Array.from(navigator.getGamepads?.() || []);
    if (gamepads.some((g) => g?.connected)) {
      // What the first read shows held is not a new press: a button held as the
      // hook turns on, or one Chromium still reports from when it last ran (the
      // press that ended the previous "Set key"). No key for them, on press or release.
      const gamepad = firstGamepad(gamepads);
      if (gamepad) {
        for (const id of heldInputs(gamepad, axisThreshold)) heldRef.current.set(id, true);
      }
      startPolling();
    }

    return () => {
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('gamepaddisconnected', onDisconnect);
      stopPolling();
    };
  }, [enabled, axisThreshold, pollGamepad]);
}
