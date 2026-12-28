//! A finger that moves more than Chromium's touch slop (15 CSS px) pans the scroller under it and
//! clicks nothing; one that moves less is a tap and clicks. Blitz panned after 2 px, so on a touch
//! screen a tap whose finger shifted a few pixels lost its click. Chromium (CDP touch events,
//! scale 2) clicks after a move of 0 to 15 px and scrolls after 16 px or more. The pan starts
//! where the finger crosses the slop, so the scroller follows only the movement after that
//! (Chromium also counts about 6 px of the slop).

use std::sync::Arc;

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::shell::{ColorScheme, Viewport};

#[derive(Clone, Copy)]
enum Phase {
    Down,
    Move,
    Up,
}

fn finger(x: f32, y: f32, phase: Phase) -> UiEvent {
    let p = BlitzPointerEvent {
        id: BlitzPointerId::Finger(1),
        is_primary: true,
        coords: PointerCoords {
            page_x: x,
            page_y: y,
            screen_x: x,
            screen_y: y,
            client_x: x,
            client_y: y,
        },
        button: MouseEventButton::Main,
        buttons: match phase {
            Phase::Up => MouseEventButtons::None,
            _ => MouseEventButtons::Primary,
        },
        mods: Default::default(),
        details: PointerDetails::default(),
        element: Default::default(),
        active_pointers: Arc::default(),
    };
    match phase {
        Phase::Down => UiEvent::PointerDown(p),
        Phase::Move => UiEvent::PointerMove(p),
        Phase::Up => UiEvent::PointerUp(p),
    }
}

const BUTTON: &str = "<button id='b' style='display: block; width: 180px; height: 100px'>b</button>";

/// Puts a finger on the button in a scroller, moves it `d` px up in 5 steps and lifts it: whether
/// the button was clicked, and how far the scroller scrolled.
fn swipe(d: f32) -> (bool, f64) {
    swipe_on(BUTTON, d)
}

/// [`swipe`] with `first` (100px tall, with `b`'s click handler on `#b`) in place of the button.
fn swipe_on(first: &str, d: f32) -> (bool, f64) {
    let html = format!(
        "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='position: absolute; left: 10px; top: 10px; width: 200px; height: 300px; overflow: auto'>\
        {first}<div style='height: 1000px'></div></div>\
        </body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.eval(
        "window.clicked = false; document.getElementById('b').onclick = () => { clicked = true };",
        "test",
    );
    doc.inner_mut().resolve(0.0);
    let (x, y) = (100.0, 60.0);
    doc.handle_ui_event(finger(x, y, Phase::Down));
    for i in 1..=5 {
        doc.handle_ui_event(finger(x, y - d * i as f32 / 5.0, Phase::Move));
    }
    doc.handle_ui_event(finger(x, y - d, Phase::Up));
    doc.take_messages();
    doc.eval(
        "console.log(clicked + ' ' + document.getElementById('s').scrollTop)",
        "test",
    );
    let messages = doc.take_messages();
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let log = messages
        .iter()
        .find_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .unwrap_or_else(|| panic!("no log among {messages:?}"));
    let (clicked, top) = log.split_once(' ').unwrap();
    (clicked == "true", top.parse().unwrap())
}

#[test]
fn a_finger_that_moves_within_the_touch_slop_taps() {
    for d in [0.0, 3.0, 8.0, 15.0] {
        assert_eq!(swipe(d), (true, 0.0), "moved {d} px");
    }
}

#[test]
fn a_finger_that_moves_past_the_touch_slop_scrolls() {
    assert!(!swipe(16.0).0, "moved 16 px: clicked");
    for d in [20.0, 40.0] {
        let (clicked, top) = swipe(d);
        assert!(
            !clicked && top > 0.0,
            "moved {d} px: clicked {clicked}, scrolled {top}"
        );
    }
}

// A frame that can't scroll passes the pan on to the scroller around it, as Chromium chains it:
// foliate-js sizes each section's frame to its content in Scrolled Mode, and Lite dropped every
// finger drag on the book there (and the wheel over it). The frame's `#b` is a plain box.
#[test]
fn a_pan_on_a_frame_that_cannot_scroll_scrolls_the_scroller_around_it() {
    let frame = "<iframe id='b' style='display: block; border: 0; width: 180px; height: 100px' \
        srcdoc=\"<body style='margin: 0'><p style='margin: 0; height: 100px'>x</p></body>\"></iframe>";
    let on_button = swipe(40.0);
    assert!(on_button.1 > 0.0, "{on_button:?}");
    assert_eq!(swipe_on(frame, 40.0), (false, on_button.1));
}

// A finger can't scroll `overflow: hidden`, which a script can. The pages of a book are such a box in
// foliate-js: a pan that got to it went back to its start, a chapter or more.
#[test]
fn a_pan_leaves_a_box_only_scripts_scroll_where_it_is() {
    let html = "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='width: 200px; height: 300px; overflow: auto'>\
        <div id='h' style='width: 180px; height: 100px; overflow: hidden'>\
        <div style='width: 5000px; height: 3000px'></div></div>\
        <div style='height: 1000px'></div></div></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval("document.getElementById('h').scrollTo(1200, 700)", "test");
    doc.handle_ui_event(finger(150.0, 80.0, Phase::Down));
    for i in 1..=5 {
        doc.handle_ui_event(finger(150.0 - 10.0 * i as f32, 80.0 - 10.0 * i as f32, Phase::Move));
    }
    doc.handle_ui_event(finger(100.0, 30.0, Phase::Up));
    let d = doc.inner();
    let at = |id| d.get_node(d.get_element_by_id(id).unwrap()).unwrap().scroll_offset();
    assert_eq!((at("h").x, at("h").y), (1200.0, 700.0));
    assert!(at("s").y > 0.0, "the scroller around it did not scroll");
}

/// Flicks a finger 40px up over `first` in a scroller (as [`swipe_on`], 8 ms a step): how far the
/// scroller had scrolled when the finger lifted, and 5 frames later.
fn flick_on(first: &str) -> (f64, f64) {
    let html = format!(
        "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='position: absolute; left: 10px; top: 10px; width: 200px; height: 300px; overflow: auto'>\
        {first}<div style='height: 5000px'></div></div></body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    let top = |doc: &mut QjsDocument| {
        let d = doc.inner_mut();
        let s = d.get_element_by_id("s").unwrap();
        d.get_node(s).unwrap().scroll_offset().y
    };
    let (x, y) = (100.0, 60.0);
    doc.handle_ui_event(finger(x, y, Phase::Down));
    for i in 1..=5 {
        std::thread::sleep(std::time::Duration::from_millis(8));
        doc.handle_ui_event(finger(x, y - 8.0 * i as f32, Phase::Move));
    }
    doc.handle_ui_event(finger(x, y - 40.0, Phase::Up));
    let lifted = top(&mut doc);
    for _ in 0..5 {
        std::thread::sleep(std::time::Duration::from_millis(16));
        doc.inner_mut().resolve(0.0);
    }
    (lifted, top(&mut doc))
}

// The fling after the finger lifts goes on past the frame too.
#[test]
fn a_fling_on_a_frame_that_cannot_scroll_carries_the_scroller_around_it_on() {
    let frame = "<iframe style='display: block; border: 0; width: 180px; height: 100px' \
        srcdoc=\"<body style='margin: 0'><p style='margin: 0; height: 100px'>x</p></body>\"></iframe>";
    for first in [BUTTON, frame] {
        let (lifted, later) = flick_on(first);
        assert!(lifted > 0.0 && later > lifted, "{first}: {lifted} then {later}");
    }
}

// The glide goes on after the last event of the finger. A list that draws the rows its scroller last
// reported (react-virtuoso, Readest's library) stayed blank where it ended, until the next touch.
#[test]
fn a_glide_tells_the_page_where_it_takes_the_scroller() {
    let html = "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='width: 200px; height: 300px; overflow: auto'>\
        <div style='height: 50000px'></div></div></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const s = document.getElementById('s'); let [told, events] = [0, 0];
        s.addEventListener('scroll', () => { told = s.scrollTop; events++; });
        globalThis.told = () => told; globalThis.at = () => s.scrollTop; globalThis.events = () => events;",
        "test",
    );
    let get = |doc: &mut QjsDocument, name| doc.call_global(name, ()).unwrap();
    // A turn of the app's loop.
    let frame = |doc: &mut QjsDocument| {
        std::thread::sleep(std::time::Duration::from_millis(16));
        doc.run_due_timers();
        doc.inner_mut().resolve(0.0);
        doc.call_global("__blitzAfterLayout", ());
        doc.run_jobs();
    };
    doc.handle_ui_event(finger(100.0, 250.0, Phase::Down));
    for i in 1..=5 {
        std::thread::sleep(std::time::Duration::from_millis(8));
        doc.handle_ui_event(finger(100.0, 250.0 - 30.0 * i as f32, Phase::Move));
    }
    doc.handle_ui_event(finger(100.0, 100.0, Phase::Up));
    let lifted = get(&mut doc, "at");
    while doc.inner().is_animating() {
        frame(&mut doc);
    }
    frame(&mut doc);
    let end = get(&mut doc, "at");
    assert!(end > lifted + 100.0, "{lifted} then {end}");
    assert_eq!(get(&mut doc, "told"), end);
    // At rest, there is nothing to tell.
    let events = get(&mut doc, "events");
    frame(&mut doc);
    frame(&mut doc);
    assert_eq!(get(&mut doc, "events"), events);
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
}

/// Puts a finger on a plain box, moves it `d` px right in 5 steps and lifts it: how many
/// `touchmove` events the page saw, and whether it clicked.
fn drag_on_box(d: f32) -> (usize, bool) {
    let html = "<!DOCTYPE html><html><body style='margin: 0'><div id='t' style='width: 300px; height: 300px'></div></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.eval(
        "window.moves = 0; window.clicked = false; const t = document.getElementById('t');
        t.addEventListener('touchmove', () => moves++); t.onclick = () => { clicked = true };",
        "test",
    );
    doc.inner_mut().resolve(0.0);
    let (x, y) = (100.0, 150.0);
    doc.handle_ui_event(finger(x, y, Phase::Down));
    for i in 1..=5 {
        doc.handle_ui_event(finger(x + d * i as f32 / 5.0, y, Phase::Move));
    }
    doc.handle_ui_event(finger(x + d, y, Phase::Up));
    doc.take_messages();
    doc.eval("console.log(moves + ' ' + clicked)", "test");
    let messages = doc.take_messages();
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let log = messages
        .iter()
        .find_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .unwrap_or_else(|| panic!("no log among {messages:?}"));
    let (moves, clicked) = log.split_once(' ').unwrap();
    (moves.parse().unwrap(), clicked == "true")
}

// Chromium sends no `touchmove` until the finger leaves the touch slop (when `touchstart` wasn't
// cancelled), so a page's swipe handling never sees a tap's shift: foliate-js's paginator
// handled a tap that shifted 3px as a swipe and Readest's tap-to-turn never got the click.
#[test]
fn touchmove_waits_for_the_finger_to_leave_the_touch_slop() {
    let got = [3.0, 15.0, 20.0, 40.0].map(drag_on_box);
    assert_eq!(got, [(0, true), (0, true), (2, false), (4, false)]);
}

/// A flick up in a list 50,000 px tall: five moves of 30 px, `gap` ms apart. Returns the list's
/// scroll offset as the finger lifts and at the end of each frame of the glide, whose first takes
/// `slow` ms to come.
fn glide(gap: u64, slow: u64) -> Vec<f64> {
    let html = "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='width: 200px; height: 300px; overflow: auto'>\
        <div style='height: 50000px'></div></div></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    let id = doc.inner().get_element_by_id("s").unwrap();
    let sleep = |ms| std::thread::sleep(std::time::Duration::from_millis(ms));
    doc.handle_ui_event(finger(100.0, 250.0, Phase::Down));
    for i in 1..=5 {
        sleep(gap);
        doc.handle_ui_event(finger(100.0, 250.0 - 30.0 * i as f32, Phase::Move));
    }
    doc.handle_ui_event(finger(100.0, 100.0, Phase::Up));
    let at = |doc: &QjsDocument| doc.inner().get_node(id).unwrap().scroll_offset().y;
    let mut offsets = vec![at(&doc)];
    sleep(slow);
    while doc.inner().is_animating() {
        doc.inner_mut().resolve(0.0);
        offsets.push(at(&doc));
        sleep(16);
    }
    offsets
}

// Readest's library with a few hundred books on a reMarkable: a frame took longer than a third of a
// second, and the glide turned round, faster than it came, up to the top of the list.
#[test]
fn a_glide_goes_on_after_a_slow_frame() {
    for slow in [16, 400, 1000] {
        let offsets = glide(16, slow);
        assert!(offsets.is_sorted(), "{slow} ms: {offsets:?}");
        assert!(offsets.last() > offsets.first(), "{slow} ms: {offsets:?}");
    }
}

// The moves that wait while the page is busy arrive at once, which looks faster than any finger.
#[test]
fn moves_that_arrive_at_once_do_not_fling_the_list_to_its_end() {
    let offsets = glide(1, 16);
    assert!(offsets.last() > offsets.first(), "{offsets:?}");
    assert!(offsets.last().unwrap() < &4000.0, "{offsets:?}");
}
