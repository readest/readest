//! Touches and keys as the kernel hands them out in `/dev/input` (evdev), for a screen whose input no
//! window system reads. The page follows one finger: whatever else touches the screen while it is down
//! (a palm, a second finger) is left out until it lands anew.
use super::Input;

/// A `struct input_event` without its time.
#[derive(Clone, Copy)]
pub(super) struct Event {
    pub kind: u16,
    pub code: u16,
    pub value: i32,
}

const EV_SYN: u16 = 0;
const EV_KEY: u16 = 1;
const EV_ABS: u16 = 3;

const SYN_REPORT: u16 = 0;
const SYN_DROPPED: u16 = 3;

const ABS_MT_SLOT: u16 = 47;
const ABS_MT_WIDTH_MAJOR: u16 = 50;
const ABS_MT_POSITION_X: u16 = 53;
const ABS_MT_POSITION_Y: u16 = 54;
const ABS_MT_TRACKING_ID: u16 = 57;

const BTN_TOUCH: u16 = 330;
const KEY_H: u16 = 35;
const KEY_F1: u16 = 59;
const KEY_POWER: u16 = 116;
/// The page buttons of a Kobo.
const KEY_F23: u16 = 193;
const KEY_F24: u16 = 194;

impl Event {
    /// Its time is two longs, whatever this libc's `time_t` is (musl's is 64 bits on ARMv7).
    pub const SIZE: usize = 2 * size_of::<usize>() + 8;

    pub fn read(bytes: &[u8; Self::SIZE]) -> Self {
        let [.., a, b, c, d, e, f, g, h] = *bytes;
        Self {
            kind: u16::from_ne_bytes([a, b]),
            code: u16::from_ne_bytes([c, d]),
            value: i32::from_ne_bytes([e, f, g, h]),
        }
    }

    /// A page button pressed, by its key's name in the DOM.
    pub fn page_key(self) -> Option<&'static str> {
        match (self.kind, self.code, self.value) {
            (EV_KEY, KEY_F23, 1) => Some("PageUp"),
            (EV_KEY, KEY_F24, 1) => Some("PageDown"),
            _ => None,
        }
    }
}

/// How a touch panel lies under the screen.
pub(super) struct Panel {
    pub swap: bool,
    /// After the swap.
    pub mirror: (bool, bool),
    /// The screen in pixels, and where on it the page starts.
    pub size: (i32, i32),
    pub origin: (i32, i32),
}

impl Panel {
    /// Where on the page a touch at `x`, `y` of the panel is.
    fn place(&self, (x, y): (i32, i32)) -> (f32, f32) {
        let (x, y) = if self.swap { (y, x) } else { (x, y) };
        let flip = |v, on, size| if on { size - 1 - v } else { v };
        let x = flip(x, self.mirror.0, self.size.0) - self.origin.0;
        let y = flip(y, self.mirror.1, self.size.1) - self.origin.1;
        (x.max(0) as f32, y.max(0) as f32)
    }
}

/// Panels tell of their contacts in three ways. The kernel's: a contact has a slot, only what changed
/// is sent, and a lift is the tracking id -1. Two older ones send every contact in every frame, with
/// its number as the tracking id: in one a lifted contact has no width, in the other nothing tells of a
/// lift but BTN_TOUCH, once the last one is up. (What each Kobo does is KOReader's knowledge.) The size,
/// ABS_MT_TOUCH_MAJOR, tells nothing: in the last one a light finger has none while it is down.
#[derive(Default)]
pub(super) struct Touch {
    slots: bool,
    /// The contact that the values to come are about.
    current: i32,
    /// What is on the glass, and what was: a panel with slots leaves out what the next finger there has
    /// in common with the last one.
    contacts: Vec<Contact>,
    /// The kernel dropped events: the rest of the frame they were in tells nothing.
    lost: bool,
}

struct Contact {
    id: i32,
    at: (i32, i32),
    lifted: bool,
    stage: Stage,
}

#[derive(PartialEq)]
enum Stage {
    Gone,
    Landed,
    /// The page follows it, and has it here.
    Followed((f32, f32)),
    LeftOut,
}

impl Touch {
    pub fn event(&mut self, e: Event, panel: &Panel, on_input: &impl Fn(Input)) {
        if self.lost {
            self.lost = (e.kind, e.code) != (EV_SYN, SYN_REPORT);
            return;
        }
        match (e.kind, e.code) {
            (EV_ABS, ABS_MT_SLOT) => {
                self.has_slots();
                self.current = e.value;
            }
            (EV_ABS, ABS_MT_TRACKING_ID) if e.value >= 0 => {
                if !self.slots {
                    self.current = e.value;
                }
                match self.contact() {
                    Some(c) if c.stage == Stage::Gone => c.stage = Stage::Landed,
                    Some(_) => {}
                    None => self.contacts.push(Contact {
                        id: self.current,
                        at: (0, 0),
                        lifted: false,
                        stage: Stage::Landed,
                    }),
                }
            }
            (EV_ABS, _) => {
                if e.code == ABS_MT_TRACKING_ID {
                    self.has_slots();
                }
                let slots = self.slots;
                let Some(c) = self.contact() else { return };
                match e.code {
                    ABS_MT_POSITION_X => c.at.0 = e.value,
                    ABS_MT_POSITION_Y => c.at.1 = e.value,
                    ABS_MT_TRACKING_ID => c.lifted = true,
                    ABS_MT_WIDTH_MAJOR => c.lifted |= !slots && e.value == 0,
                    _ => {}
                }
            }
            (EV_KEY, BTN_TOUCH) if e.value == 0 => self.lift(),
            (EV_SYN, SYN_DROPPED) => {
                self.cancel(panel, on_input);
                self.lost = true;
            }
            (EV_SYN, SYN_REPORT) => self.frame(panel, on_input),
            _ => {}
        }
    }

    /// Forgets what is on the glass: its lift won't be heard.
    pub fn cancel(&mut self, panel: &Panel, on_input: &impl Fn(Input)) {
        self.lift();
        self.frame(panel, on_input);
    }

    /// The page never hears of what is on the glass now, nor of its lift.
    pub fn leave_out(&mut self) {
        for c in &mut self.contacts {
            if c.stage != Stage::Gone {
                c.stage = Stage::LeftOut;
            }
        }
    }

    /// Whatever landed before the panel showed that it has slots is in the first one.
    fn has_slots(&mut self) {
        if !std::mem::replace(&mut self.slots, true) {
            let id = std::mem::take(&mut self.current);
            self.contacts.retain(|c| c.id == id);
            for c in &mut self.contacts {
                c.id = 0;
            }
        }
    }

    fn contact(&mut self) -> Option<&mut Contact> {
        self.contacts.iter_mut().find(|c| c.id == self.current)
    }

    fn lift(&mut self) {
        for c in &mut self.contacts {
            c.lifted = true;
        }
    }

    /// The values of a frame are all in: tells the page of the finger it follows.
    fn frame(&mut self, panel: &Panel, on_input: &impl Fn(Input)) {
        let mut free = true;
        for c in &mut self.contacts {
            if let Stage::Followed(was) = &mut c.stage {
                let (x, y) = panel.place(c.at);
                if c.lifted {
                    on_input(Input::Pointer { x, y, down: false });
                } else {
                    free = false;
                    if *was != (x, y) {
                        *was = (x, y);
                        on_input(Input::Move { x, y });
                    }
                }
            }
            if std::mem::take(&mut c.lifted) {
                c.stage = Stage::Gone;
            }
        }
        for c in &mut self.contacts {
            if c.stage == Stage::Landed {
                c.stage = Stage::LeftOut;
                if free {
                    free = false;
                    let (x, y) = panel.place(c.at);
                    c.stage = Stage::Followed((x, y));
                    on_input(Input::Pointer { x, y, down: true });
                }
            }
        }
    }
}

/// Follows the power button and the sleep cover.
#[derive(Default)]
pub(super) struct Power {
    asleep: bool,
    /// The press that woke the device has its release to come.
    pressed: bool,
    covered: bool,
}

#[derive(Debug, PartialEq)]
pub(super) enum Turn {
    Sleep,
    Wake,
}

impl Power {
    pub fn event(&mut self, e: Event) -> Option<Turn> {
        if e.kind != EV_KEY {
            return None;
        }
        let was = self.asleep;
        match (e.code, e.value) {
            (KEY_POWER, 0 | 1) if was => {
                self.asleep = self.covered;
                self.pressed = !self.asleep && e.value == 1;
            }
            (KEY_POWER, 0) => self.asleep = !std::mem::take(&mut self.pressed),
            (KEY_F1 | KEY_H, 1) => (self.covered, self.asleep) = (true, true),
            (KEY_F1 | KEY_H, 0) => (self.covered, self.asleep) = (false, false),
            _ => {}
        }
        match (was, self.asleep) {
            (false, true) => Some(Turn::Sleep),
            (true, false) => Some(Turn::Wake),
            _ => None,
        }
    }

    /// Nobody touched the device for long: it sleeps.
    pub fn idle(&mut self) {
        self.asleep = true;
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    const X: u16 = ABS_MT_POSITION_X;
    const Y: u16 = ABS_MT_POSITION_Y;
    const ID: u16 = ABS_MT_TRACKING_ID;
    const WIDTH: u16 = ABS_MT_WIDTH_MAJOR;
    /// ABS_MT_TOUCH_MAJOR
    const MAJOR: u16 = 48;
    const SLOT: u16 = ABS_MT_SLOT;

    const UPRIGHT: Panel = Panel {
        swap: false,
        mirror: (false, false),
        size: (1264, 1680),
        origin: (0, 0),
    };

    /// What the page gets of `frames`, each a run of events that ends with SYN_REPORT.
    fn inputs(panel: &Panel, frames: &[&[(u16, i32)]]) -> Vec<Input> {
        let (seen, mut touch) = (RefCell::new(Vec::new()), Touch::default());
        for frame in frames {
            for &(code, value) in *frame {
                let kind = if code == BTN_TOUCH { EV_KEY } else { EV_ABS };
                touch.event(Event { kind, code, value }, panel, &|i| {
                    seen.borrow_mut().push(i)
                });
            }
            touch.event(event(EV_SYN, SYN_REPORT, 0), panel, &|i| {
                seen.borrow_mut().push(i)
            });
        }
        seen.into_inner()
    }

    fn event(kind: u16, code: u16, value: i32) -> Event {
        Event { kind, code, value }
    }

    fn at(x: f32, y: f32, down: bool) -> Input {
        Input::Pointer { x, y, down }
    }

    // struct input_event on a 32-bit kernel: two 4-byte longs, then type, code and value.
    #[test]
    fn an_event_is_read_from_after_its_time() {
        let mut bytes = vec![9; Event::SIZE - 8];
        bytes.extend(3u16.to_ne_bytes());
        bytes.extend(57u16.to_ne_bytes());
        bytes.extend((-1i32).to_ne_bytes());
        let e = Event::read(&bytes.try_into().unwrap());
        assert_eq!((e.kind, e.code, e.value), (3, 57, -1));
    }

    // The kernel sends what changed in a slot, also from one finger there to the next. A single finger
    // never names its slot.
    #[test]
    fn a_tap_beside_the_last_one_keeps_what_it_shares_with_it() {
        let frames: &[&[_]] = &[
            &[(ID, 57), (X, 100), (Y, 200)],
            &[(ID, -1)],
            &[(ID, 58), (Y, 300)],
            &[(ID, -1)],
            &[(ID, 59)],
        ];
        let want = [
            at(100., 200., true),
            at(100., 200., false),
            at(100., 300., true),
            at(100., 300., false),
            at(100., 300., true),
        ];
        assert_eq!(inputs(&UPRIGHT, frames), want);
    }

    // Clara HD, Libra H2O, Forma, Clara B&W: the tracking id is the finger's number, sent in every frame,
    // and only BTN_TOUCH says that it lifted.
    #[test]
    fn a_drag_whose_lift_is_only_a_button() {
        let frames: &[&[_]] = &[
            &[(BTN_TOUCH, 1), (ID, 0), (X, 1120), (Y, 389), (MAJOR, 11)],
            &[(ID, 0), (X, 1120), (Y, 389), (MAJOR, 11)],
            &[(ID, 0), (X, 1119), (Y, 393), (MAJOR, 12)],
            &[(BTN_TOUCH, 0)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [
                at(1120.0, 389.0, true),
                Input::Move {
                    x: 1119.0,
                    y: 393.0
                },
                at(1119.0, 393.0, false)
            ]
        );
    }

    // The same panels: a light finger has size 0 all the time it is down.
    #[test]
    fn a_light_finger_without_size_is_down_until_the_button() {
        let frames: &[&[_]] = &[
            &[(BTN_TOUCH, 1), (ID, 0), (X, 892), (Y, 364), (MAJOR, 0)],
            &[(ID, 0), (X, 734), (Y, 1240), (MAJOR, 0)],
            &[(BTN_TOUCH, 0)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [
                at(892.0, 364.0, true),
                Input::Move {
                    x: 734.0,
                    y: 1240.0
                },
                at(734.0, 1240.0, false)
            ]
        );
    }

    // Glo HD, Aura One, Aura H2O: a finger lifts with a contact of no size and no width. Some of them
    // never send BTN_TOUCH.
    #[test]
    fn a_tap_whose_lift_has_no_width() {
        let frames: &[&[_]] = &[
            &[(ID, 0), (MAJOR, 1), (WIDTH, 1), (X, 10), (Y, 20)],
            &[(ID, 0), (MAJOR, 0), (WIDTH, 0), (X, 10), (Y, 20)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [at(10.0, 20.0, true), at(10.0, 20.0, false)]
        );
    }

    // Clara Colour, Libra Colour: the kernel's slots. A value that didn't change isn't sent, the first
    // slot isn't named, and a lift is the tracking id -1.
    #[test]
    fn a_drag_and_a_tap_in_slots() {
        let frames: &[&[_]] = &[
            &[(ID, 57), (X, 100), (Y, 200), (BTN_TOUCH, 1)],
            &[(Y, 300)],
            &[(ID, -1), (BTN_TOUCH, 0)],
            &[(ID, 58), (X, 7), (BTN_TOUCH, 1), (Y, 8)],
            &[(ID, -1), (BTN_TOUCH, 0)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [
                at(100.0, 200.0, true),
                Input::Move { x: 100.0, y: 300.0 },
                at(100.0, 300.0, false),
                at(7.0, 8.0, true),
                at(7.0, 8.0, false)
            ]
        );
    }

    // The first finger is in slot 0, which is only named once a second one has landed.
    #[test]
    fn a_second_finger_in_a_slot_is_left_out() {
        let frames: &[&[_]] = &[
            &[(ID, 57), (X, 100), (Y, 200)],
            &[(SLOT, 1), (ID, 58), (X, 900), (Y, 900)],
            &[(SLOT, 0), (X, 110), (SLOT, 1), (X, 910)],
            &[(SLOT, 0), (ID, -1)],
            &[(SLOT, 1), (X, 920)],
            &[(ID, -1), (BTN_TOUCH, 0)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [
                at(100.0, 200.0, true),
                Input::Move { x: 110.0, y: 200.0 },
                at(110.0, 200.0, false)
            ]
        );
    }

    // A finger still down when the first one lifts would be a press, and its lift a tap.
    #[test]
    fn a_second_finger_without_slots_is_left_out() {
        let frames: &[&[_]] = &[
            &[(ID, 0), (WIDTH, 9), (X, 1), (Y, 2)],
            &[
                (ID, 0),
                (WIDTH, 9),
                (X, 1),
                (Y, 2),
                (ID, 1),
                (WIDTH, 9),
                (X, 50),
                (Y, 60),
            ],
            &[(ID, 0), (WIDTH, 0), (ID, 1), (WIDTH, 9), (X, 51), (Y, 60)],
            &[(ID, 1), (WIDTH, 9), (X, 52), (Y, 60)],
            &[(ID, 1), (WIDTH, 0)],
            &[(ID, 0), (WIDTH, 9), (X, 5), (Y, 6)],
        ];
        assert_eq!(
            inputs(&UPRIGHT, frames),
            [at(1.0, 2.0, true), at(1.0, 2.0, false), at(5.0, 6.0, true)]
        );
    }

    // The kernel dropped events the app was slow to read: the lift may be among them, and the frame that
    // was cut off has lost its start.
    #[test]
    fn a_finger_lifts_when_events_were_lost() {
        let (seen, mut touch) = (RefCell::new(Vec::new()), Touch::default());
        for e in [
            event(EV_ABS, ID, 5),
            event(EV_ABS, X, 1),
            event(EV_ABS, Y, 2),
            event(EV_SYN, SYN_REPORT, 0),
            event(EV_SYN, SYN_DROPPED, 0),
            event(EV_ABS, ID, 6),
            event(EV_ABS, X, 9),
            event(EV_SYN, SYN_REPORT, 0),
        ] {
            touch.event(e, &UPRIGHT, &|i| seen.borrow_mut().push(i));
        }
        assert_eq!(seen.into_inner(), [at(1.0, 2.0, true), at(1.0, 2.0, false)]);
    }

    // The lost finger was the first since the device started, number 0, which is also the first slot's.
    #[test]
    fn a_finger_after_a_lost_one_lifts() {
        let finger = |id, x, y| [(ID, id), (X, x), (Y, y)].map(|(c, v)| event(EV_ABS, c, v));
        let slot = |n| [event(EV_ABS, SLOT, n)];
        let (report, lost) = (
            [event(EV_SYN, SYN_REPORT, 0)],
            [event(EV_SYN, SYN_DROPPED, 0)],
        );
        let (first, next, other) = (finger(0, 1, 2), finger(1, 9, 8), finger(2, 90, 90));
        let lift = [event(EV_ABS, ID, -1)];
        let start = [&first[..], &report, &lost, &report, &next, &report].concat();
        let alone = [&start[..], &lift, &report].concat();
        let beside = [
            &start[..],
            &slot(1),
            &other,
            &report,
            &slot(0),
            &lift,
            &report,
        ]
        .concat();
        for events in [alone, beside] {
            let (seen, mut touch) = (RefCell::new(Vec::new()), Touch::default());
            for e in events {
                touch.event(e, &UPRIGHT, &|i| seen.borrow_mut().push(i));
            }
            let want = [(1., 2.), (9., 8.)].map(|(x, y)| [at(x, y, true), at(x, y, false)]);
            assert_eq!(
                seen.into_inner(),
                want.into_iter().flatten().collect::<Vec<_>>()
            );
        }
    }

    // A thumb on the glass while the button wakes the device. Without slots each frame names it anew.
    #[test]
    fn a_finger_held_from_before_waking_is_no_tap() {
        let (seen, mut touch) = (RefCell::new(Vec::new()), Touch::default());
        let frame = |width, x, y| {
            [(ID, 0), (WIDTH, width), (X, x), (Y, y)]
                .map(|(c, v)| event(EV_ABS, c, v))
                .into_iter()
                .chain([event(EV_SYN, SYN_REPORT, 0)])
        };
        for e in frame(9, 5, 6) {
            touch.event(e, &UPRIGHT, &|_| {});
        }
        touch.leave_out();
        let held = frame(9, 5, 7).chain(frame(0, 5, 7));
        for e in held.chain(frame(9, 1, 2)).chain(frame(0, 1, 2)) {
            touch.event(e, &UPRIGHT, &|i| seen.borrow_mut().push(i));
        }
        assert_eq!(seen.into_inner(), [at(1., 2., true), at(1., 2., false)]);
    }

    // Most panels lie on their side, and a bezel hides the first rows of some screens.
    #[test]
    fn a_touch_lands_where_the_page_shows_it() {
        let panel = Panel {
            swap: true,
            mirror: (true, false),
            size: (1072, 1448),
            origin: (0, 11),
        };
        let frames: &[&[_]] = &[&[(ID, 0), (X, 211), (Y, 71)]];
        assert_eq!(inputs(&panel, frames), [at(1000.0, 200.0, true)]);
    }

    #[test]
    fn page_buttons_turn_once_a_press() {
        let key = |code, value| event(EV_KEY, code, value).page_key();
        assert_eq!(key(KEY_F23, 1), Some("PageUp"));
        assert_eq!(key(KEY_F24, 1), Some("PageDown"));
        assert_eq!((key(KEY_F24, 2), key(KEY_F24, 0)), (None, None));
        assert_eq!(event(EV_ABS, KEY_F24, 1).page_key(), None);
    }

    fn turns(power: &mut Power, keys: &[(u16, i32)]) -> Vec<Option<Turn>> {
        let turn = |&(code, value): &_| power.event(event(EV_KEY, code, value));
        keys.iter().map(turn).collect()
    }

    // The press that wakes the device is followed by its release, which must not send it back.
    #[test]
    fn the_power_button_sleeps_when_let_go_and_wakes_when_pressed() {
        let mut power = Power::default();
        assert_eq!(
            turns(&mut power, &[(KEY_POWER, 1), (KEY_POWER, 0)]),
            [None, Some(Turn::Sleep)]
        );
        assert_eq!(
            turns(&mut power, &[(KEY_POWER, 1), (KEY_POWER, 0)]),
            [Some(Turn::Wake), None]
        );
        assert_eq!(
            turns(&mut power, &[(KEY_POWER, 1), (KEY_POWER, 0)]),
            [None, Some(Turn::Sleep)]
        );
    }

    // The press is lost on some models: it happened before the kernel was awake.
    #[test]
    fn a_release_alone_wakes() {
        let mut power = Power::default();
        power.idle();
        assert_eq!(
            turns(
                &mut power,
                &[(KEY_POWER, 0), (KEY_POWER, 1), (KEY_POWER, 0)]
            ),
            [Some(Turn::Wake), None, Some(Turn::Sleep)]
        );
    }

    // In a bag, the button is pressed through the cover.
    #[test]
    fn a_closed_cover_sleeps_and_keeps_the_button_from_waking() {
        for cover in [KEY_F1, KEY_H] {
            let mut power = Power::default();
            assert_eq!(
                turns(
                    &mut power,
                    &[
                        (cover, 1),
                        (cover, 2),
                        (KEY_POWER, 1),
                        (KEY_POWER, 0),
                        (cover, 0)
                    ]
                ),
                [Some(Turn::Sleep), None, None, None, Some(Turn::Wake)]
            );
        }
    }
}
