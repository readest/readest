//! A finger held still on text selects the word under it, as Chromium's touch long press does:
//! Readest starts a selection on a touch screen from that (it opens its popup when the finger
//! lifts) and has no other way to on an e-ink screen, where double taps are off. The press then
//! gets a `contextmenu`, and its release no click. A finger that lifts sooner taps; one that moves
//! past the touch slop pans; neither selects. The words are the page's `Intl.Segmenter`'s (here a
//! stand-in that splits at spaces: the text is bullets, Blitz's one built-in font).

use std::sync::Arc;
use std::time::Duration;

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::shell::{ColorScheme, Viewport};

fn finger(x: f32, y: f32, down: Option<bool>) -> UiEvent {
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
        buttons: if down == Some(false) {
            MouseEventButtons::None
        } else {
            MouseEventButtons::Primary
        },
        mods: Default::default(),
        details: PointerDetails::default(),
        element: Default::default(),
        active_pointers: Arc::default(),
    };
    match down {
        Some(true) => UiEvent::PointerDown(p),
        None => UiEvent::PointerMove(p),
        Some(false) => UiEvent::PointerUp(p),
    }
}

/// Puts a finger on the second word, moves it `moved` px right, holds it `hold_ms` and lifts it:
/// the selection changes, context menus and clicks the page saw.
fn press(hold_ms: u64, moved: f32) -> Vec<String> {
    press_then_drag(hold_ms, moved, None)
}

/// `press`, with the finger then moved onto word `drag_to` (0, 1, 2) before it lifts.
fn press_then_drag(hold_ms: u64, moved: f32, drag_to: Option<usize>) -> Vec<String> {
    press_at(hold_ms, moved, drag_to, 0.0)
}

/// `press_then_drag`, the finger put down `below` px under the second word.
fn press_at(hold_ms: u64, moved: f32, drag_to: Option<usize>, below: f32) -> Vec<String> {
    let html = "<!DOCTYPE html><html><body style='margin: 0; font: 16px/20px Bullet'>\
        <p id='p' style='margin: 0'>•• ◦◦◦ ▪▪</p></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 100, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "globalThis.Intl = { Segmenter: class {
          segment(t) { return [...t.matchAll(/\\S+|\\s+/g)].map((m) => ({ segment: m[0], index: m.index, isWordLike: /\\S/.test(m[0]) })); }
        } };
        document.addEventListener('selectionchange', () => console.log('selectionchange ' + document.getSelection()));
        document.addEventListener('contextmenu', (e) => console.log('contextmenu ' + e.pointerType));
        document.addEventListener('click', () => console.log('click'));
        const t = document.getElementById('p').firstChild;
        for (const at of [0, 4, 8]) {
          const r = document.createRange();
          r.setStart(t, at);
          r.setEnd(t, at + 1);
          const b = r.getBoundingClientRect();
          console.log('at ' + (b.x + b.width / 2) + ' ' + (b.y + b.height / 2));
        }",
        "test",
    );
    let logs = doc.take_messages();
    let words: Vec<(f32, f32)> = logs
        .iter()
        .filter_map(|m| m.strip_prefix("log: at "))
        .map(|at| {
            let (x, y) = at.split_once(' ').unwrap();
            (x.parse().unwrap(), y.parse().unwrap())
        })
        .collect();
    assert_eq!(words.len(), 3, "no points among {logs:?}");
    let (x, y) = words[1];
    let y = y + below;
    doc.handle_ui_event(finger(x, y, Some(true)));
    if moved > 0.0 {
        doc.handle_ui_event(finger(x + moved, y, None));
    }
    std::thread::sleep(Duration::from_millis(hold_ms));
    doc.run_due_timers();
    let (x, y) = match drag_to {
        // over the way there, as a finger moves
        Some(w) => {
            let (tx, ty) = words[w];
            for i in 1..=4 {
                let f = i as f32 / 4.0;
                doc.handle_ui_event(finger(x + (tx - x) * f, y + (ty - y) * f, None));
            }
            (tx, ty)
        }
        None => (x + moved, y),
    };
    doc.handle_ui_event(finger(x, y, Some(false)));
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let seen: Vec<_> = doc
        .take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect();
    // the text the page has selected is highlighted
    let selected = seen.iter().any(|m| m.starts_with("selectionchange"));
    assert_eq!(doc.inner().has_text_selection(), selected);
    seen
}

#[test]
fn a_finger_held_still_selects_the_word_under_it() {
    assert_eq!(press(600, 0.0), ["selectionchange ◦◦◦", "contextmenu touch"]);
}

// Off text, where `caretPositionFromPoint` gives the nearest caret as in Chromium (a blank page
// under the text gives the text's end), a long press selects nothing, as before that.
#[test]
fn a_finger_held_on_blank_page_selects_nothing() {
    assert_eq!(press_at(600, 0.0, None, 50.0), ["contextmenu touch"]);
}

#[test]
fn a_finger_lifted_sooner_taps() {
    assert_eq!(press(100, 0.0), ["click"]);
}

#[test]
fn a_finger_moved_past_the_touch_slop_selects_nothing() {
    assert_eq!(press(600, 20.0), Vec::<String>::new());
}

// Chromium's touch selection: a finger moved after a long press drags the selection's end from
// word to word, the word held kept selected. On the Kindle that is the only way to select more
// than a word.
#[test]
fn a_finger_moved_after_a_long_press_selects_up_to_the_word_under_it() {
    assert_eq!(
        press_then_drag(600, 0.0, Some(2)),
        ["selectionchange ◦◦◦", "contextmenu touch", "selectionchange ◦◦◦ ▪▪"]
    );
    assert_eq!(
        press_then_drag(600, 0.0, Some(0)),
        ["selectionchange ◦◦◦", "contextmenu touch", "selectionchange •• ◦◦◦"]
    );
}

// A page that cancels a touch as it starts takes it whole: no long press, as in Chromium. A key held
// on Readest's on-screen keyboard selected its own letter.
#[test]
fn a_finger_the_page_took_as_it_landed_selects_nothing() {
    for event in ["pointerdown", "touchstart"] {
        let config = DocumentConfig {
            viewport: Some(Viewport::new(400, 100, 1.0, ColorScheme::Light)),
            ..DocumentConfig::default()
        };
        let mut doc = QjsDocument::from_html(
            "<!DOCTYPE html><html><body style='margin: 0; font: 16px/20px Bullet'>◦◦◦</body></html>",
            config,
        );
        doc.inner_mut().resolve(0.0);
        doc.eval(
            &format!(
                "globalThis.Intl = {{ Segmenter: class {{
                   segment(t) {{ return [{{ segment: t, index: 0, isWordLike: true }}]; }}
                 }} }};
                 for (const t of ['selectionchange', 'contextmenu'])
                   document.addEventListener(t, () => console.log(t));
                 window.addEventListener('{event}', (e) => e.preventDefault(), true);"
            ),
            "test",
        );
        doc.handle_ui_event(finger(8.0, 10.0, Some(true)));
        std::thread::sleep(Duration::from_millis(600));
        doc.run_due_timers();
        doc.handle_ui_event(finger(8.0, 10.0, Some(false)));
        assert_eq!(doc.take_js_errors(), Vec::<String>::new());
        assert_eq!(
            doc.take_messages(),
            Vec::<String>::new(),
            "{event} canceled"
        );
    }
}

/// A long press on the character `at` of a paragraph in a scroller (`in_frame`: in a frame sized to
/// its content there, as foliate-js shows a section), then the finger moved 40px up: how far the
/// scroller scrolled, and what is selected.
fn long_press_in_scroller(in_frame: bool, at: usize) -> (String, String) {
    // 80px down, so that the finger stays over the paragraph's box (and frame) as it moves.
    let p = "<p id='p' style='margin: 80px 0 0; font: 16px/20px Bullet'>•• ◦◦◦ ▪▪</p>";
    let first = if in_frame {
        format!(
            "<iframe style='display: block; border: 0; width: 180px; height: 100px' srcdoc=\"<body style='margin: 0'>{p}</body>\"></iframe>"
        )
    } else {
        p.to_string()
    };
    let html = format!(
        "<!DOCTYPE html><html><body style='margin: 0'>\
        <div id='s' style='position: absolute; left: 10px; top: 10px; width: 200px; height: 100px; overflow: auto'>\
        {first}<div style='height: 1000px'></div></div></body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(&format!("globalThis.at = {at};"), "test");
    doc.eval(
        "globalThis.Intl = { Segmenter: class {
          segment(t) { return [...t.matchAll(/\\S+|\\s+/g)].map((m) => ({ segment: m[0], index: m.index, isWordLike: /\\S/.test(m[0]) })); }
        } };
        const f = document.querySelector('iframe');
        globalThis.d = f ? f.contentDocument : document;
        const r = d.createRange();
        r.setStart(d.getElementById('p').firstChild, at);
        r.setEnd(d.getElementById('p').firstChild, at + 1);
        const b = r.getBoundingClientRect(), o = f ? f.getBoundingClientRect() : { x: 0, y: 0 };
        console.log((o.x + b.x + b.width / 2) + ' ' + (o.y + b.y + b.height / 2));",
        "test",
    );
    let logs = doc.take_messages();
    let at = logs[0].strip_prefix("log: ").unwrap();
    let (x, y) = at.split_once(' ').unwrap();
    let (x, y): (f32, f32) = (x.parse().unwrap(), y.parse().unwrap());
    doc.handle_ui_event(finger(x, y, Some(true)));
    std::thread::sleep(Duration::from_millis(600));
    doc.run_due_timers();
    for i in 1..=5 {
        doc.handle_ui_event(finger(x, y - 8.0 * i as f32, None));
    }
    doc.handle_ui_event(finger(x, y - 40.0, Some(false)));
    doc.take_messages();
    doc.eval(
        "console.log(document.getElementById('s').scrollTop + '|' + d.getSelection())",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let log = doc.take_messages()[0].strip_prefix("log: ").unwrap().to_owned();
    let (top, selected) = log.split_once('|').unwrap();
    (top.to_owned(), selected.to_owned())
}

// The drag after a long press that selected a word extends the selection, as a touch selection
// takes the drag on Android and iOS, and pans nothing. Lite panned the scroller under the finger
// as well; once a frame passed a pan it can't take on to the scrollers around it, a drag that
// selected in a book turned its page.
#[test]
fn a_drag_after_a_long_press_that_selected_pans_nothing() {
    for in_frame in [false, true] {
        assert_eq!(
            long_press_in_scroller(in_frame, 4),
            // above the text: up to its start
            ("0".to_owned(), "•• ◦◦◦".to_owned()),
            "in a frame: {in_frame}"
        );
    }
}

// Off the text the caret nearest the finger can be in the word held, or at its start: that left the
// word out.
#[test]
fn a_drag_off_the_text_keeps_the_word_held() {
    assert_eq!(long_press_in_scroller(false, 0).1, "••");
}

// A book's page is a frame, with the margins of the page around it. A selection dragged into the
// corner of the page, which turns it, was let go of there: the page stayed, and no popup opened as
// the finger lifted. A browser leaves a touch with what it landed on until it lifts, and selects up
// to the caret nearest the finger.
fn dragged_out_of_its_frame(frame_style: &str) -> Vec<String> {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let html = format!(
        "<!DOCTYPE html><html><body style='margin: 0; height: 300px'>\
         <iframe style='position: absolute; left: 10px; top: 20px; border: 0; {frame_style}'\
         srcdoc=\"<body style='margin: 0; font: 16px/20px Bullet'>•• ◦◦◦ ▪▪</body>\"></iframe></body></html>"
    );
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "globalThis.Intl = { Segmenter: class {
           segment(t) { return [...t.matchAll(/\\S+|\\s+/g)].map((m) => ({ segment: m[0], index: m.index, isWordLike: /\\S/.test(m[0]) })); }
         } };
         const frame = document.querySelector('iframe').contentDocument;
         globalThis.selected = () => frame.getSelection().toString();
         for (const [name, d] of [['page', document], ['frame', frame]])
           for (const type of ['pointermove', 'touchmove', 'pointerup', 'touchend'])
             d.addEventListener(type, (e) => {
               const at = e.changedTouches?.[0] ?? e;
               console.log(name + ' ' + type + ' ' + at.clientX + ',' + at.clientY);
             });",
        "test",
    );
    doc.take_messages();
    doc.handle_ui_event(finger(24.0, 36.0, Some(true)));
    std::thread::sleep(Duration::from_millis(600));
    doc.run_due_timers();
    doc.handle_ui_event(finger(210.0, 220.0, None));
    doc.handle_ui_event(finger(210.0, 220.0, Some(false)));
    doc.eval("console.log('selected ' + selected())", "test");
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let logs = doc.take_messages();
    logs.iter().map(|m| m.trim_start_matches("log: ").to_owned()).collect()
}

#[test]
fn a_selection_dragged_out_of_its_frame_goes_on_until_the_finger_lifts() {
    assert_eq!(
        dragged_out_of_its_frame("width: 180px; height: 100px"),
        [
            "frame pointermove 200,200",
            "frame touchmove 200,200",
            "frame pointerup 200,200",
            "frame touchend 200,200",
            "selected •• ◦◦◦ ▪▪",
        ]
    );
}

// foliate-js scales the frame of a fixed-layout page to fit.
#[test]
fn a_selection_dragged_out_of_a_scaled_frame_is_told_the_point_in_its_page() {
    assert_eq!(
        dragged_out_of_its_frame(
            "width: 90px; height: 50px; border: 2px solid; padding: 3px; \
             transform: scale(2); transform-origin: 0 0"
        ),
        [
            "frame pointermove 95,95",
            "frame touchmove 95,95",
            "frame pointerup 95,95",
            "frame touchend 95,95",
            "selected •• ◦◦◦ ▪▪",
        ]
    );
}

// Readest shows the definitions of an MDict dictionary in a shadow root.
#[test]
fn the_finger_that_selected_in_a_shadow_root_lifts_for_the_page_around_it_too() {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 100, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(
        "<!DOCTYPE html><html><body style='margin: 0; font: 16px/20px Bullet'><div id='host'></div></body></html>",
        config,
    );
    doc.eval(
        "globalThis.Intl = { Segmenter: class {
           segment(t) { return [{ segment: t, index: 0, isWordLike: true }]; }
         } };
         const host = document.getElementById('host');
         host.attachShadow({ mode: 'open' }).innerHTML = '<p style=\"margin: 0\">◦◦◦</p>';
         for (const [name, t] of [['host', host], ['document', document], ['window', window]])
           for (const type of ['pointerup', 'touchend'])
             t.addEventListener(type, () => console.log(type + ' ' + name));",
        "test",
    );
    doc.inner_mut().resolve(0.0);
    doc.handle_ui_event(finger(8.0, 10.0, Some(true)));
    std::thread::sleep(Duration::from_millis(600));
    doc.run_due_timers();
    doc.take_messages();
    doc.handle_ui_event(finger(8.0, 10.0, Some(false)));
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    assert_eq!(
        doc.take_messages(),
        ["pointerup", "touchend"]
            .map(|t| ["host", "document", "window"].map(|n| format!("log: {t} {n}")))
            .concat()
    );
}
