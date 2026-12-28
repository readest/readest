//! A tap on a select opens a list of its options, and a tap on one chooses it with `input` and
//! `change`, as in a browser. Blitz draws a select but no list, so no drop-down in Readest's settings
//! answered a tap. A tap beside the list closes it and reaches nothing under it.

use std::sync::Arc;

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::shell::{ColorScheme, Viewport};

const W: f32 = 400.0;
const H: f32 = 500.0;

fn tap(doc: &mut QjsDocument, (x, y): (f32, f32)) {
    doc.inner_mut().resolve(0.0);
    for down in [true, false] {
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
            buttons: if down {
                MouseEventButtons::Primary
            } else {
                MouseEventButtons::None
            },
            mods: Default::default(),
            details: PointerDetails::default(),
            element: Default::default(),
            active_pointers: Arc::default(),
        };
        doc.handle_ui_event(if down {
            UiEvent::PointerDown(p)
        } else {
            UiEvent::PointerUp(p)
        });
    }
    doc.inner_mut().resolve(0.0);
}

/// `body` in a page that logs each `input` and `change` of a select and each click on a button.
fn page(body: &str) -> QjsDocument {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(W as u32, H as u32, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let html = format!("<!DOCTYPE html><html><body style='margin:0'>{body}</body></html>");
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const heard = (e) => console.log(`${e.type} ${e.target.id}=${e.target.value}`);
        document.addEventListener('input', heard);
        document.addEventListener('change', heard);
        document.addEventListener('click', (e) => e.target.localName === 'button' && console.log('clicked'));
        const rows = () => [...document.querySelectorAll('[role=option]')];
        const rect = (i) => rows()[i].getBoundingClientRect();
        globalThis.count = () => rows().length;
        globalThis.rowX = (i) => rect(i).x + rect(i).width / 2;
        globalThis.rowY = (i) => rect(i).y + rect(i).height / 2;
        const box = () => document.querySelector('[role=listbox]').getBoundingClientRect();
        globalThis.box = (side) => box()[['left', 'top', 'right', 'bottom'][side]];",
        "page",
    );
    doc
}

fn rows(doc: &mut QjsDocument) -> f64 {
    doc.call_global("count", ()).unwrap()
}

fn row(doc: &mut QjsDocument, i: i32) -> (f32, f32) {
    let x = doc.call_global("rowX", (i,)).unwrap();
    let y = doc.call_global("rowY", (i,)).unwrap();
    (x as f32, y as f32)
}

/// The list's left, top, right and bottom.
fn list(doc: &mut QjsDocument) -> [f64; 4] {
    [0, 1, 2, 3].map(|side| doc.call_global("box", (side,)).unwrap())
}

const SELECT: &str = "<select id='s' style='position:absolute; left:200px; top:20px; width:150px; height:40px'>\
    <option value='a'>One</option><option value='b' selected>Two</option>\
    <option value='c' disabled>Three</option><option value='d'>Four</option></select>\
    <button id='under' style='position:absolute; left:0; top:400px; width:80px; height:40px'></button>";
const ON_SELECT: (f32, f32) = (250.0, 40.0);

#[test]
fn a_tap_on_an_option_chooses_it() {
    let mut doc = page(SELECT);
    tap(&mut doc, ON_SELECT);
    assert_eq!(rows(&mut doc), 4.0);
    let [_, top, right, _] = list(&mut doc);
    assert_eq!((top, right), (60.0, 350.0), "under the select, at its end");

    // One that is off answers nothing, and the list stays.
    let three = row(&mut doc, 2);
    tap(&mut doc, three);
    assert_eq!(rows(&mut doc), 4.0);

    let four = row(&mut doc, 3);
    tap(&mut doc, four);
    assert_eq!(rows(&mut doc), 0.0);
    assert_eq!(doc.take_messages(), ["log: input s=d", "log: change s=d"]);

    // The one that is chosen already only closes the list.
    tap(&mut doc, ON_SELECT);
    let four = row(&mut doc, 3);
    tap(&mut doc, four);
    assert_eq!(rows(&mut doc), 0.0);
    assert_eq!(doc.take_messages(), Vec::<String>::new());
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
}

#[test]
fn a_tap_beside_the_list_only_closes_it() {
    let mut doc = page(SELECT);
    tap(&mut doc, ON_SELECT);
    tap(&mut doc, (40.0, 420.0));
    assert_eq!(rows(&mut doc), 0.0);
    assert_eq!(doc.take_messages(), Vec::<String>::new());
    tap(&mut doc, (40.0, 420.0));
    assert_eq!(doc.take_messages(), ["log: clicked"]);
}

#[test]
fn a_disabled_select_stays_closed() {
    let mut doc = page(&SELECT.replace("<select", "<select disabled"));
    tap(&mut doc, ON_SELECT);
    assert_eq!(rows(&mut doc), 0.0);
}

/// Readest fills some lists from a server, which can answer while the list is open.
#[test]
fn an_option_is_itself_after_the_options_have_changed() {
    let mut doc = page(SELECT);
    tap(&mut doc, ON_SELECT);
    doc.eval("document.querySelector('option').remove();", "changed");
    let four = row(&mut doc, 3);
    tap(&mut doc, four);
    assert_eq!(doc.take_messages(), ["log: input s=d", "log: change s=d"]);
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
}

/// In a right-to-left select the list starts at its left side, and the tick is on the right.
#[test]
fn a_list_reads_as_its_select_does() {
    let mut doc = page(&SELECT.replace("style='position", "dir='rtl' style='position"));
    tap(&mut doc, ON_SELECT);
    assert_eq!(list(&mut doc)[0], 200.0);
    let two = row(&mut doc, 1);
    doc.eval(
        "globalThis.tick = () => { const r = rows()[1].firstElementChild.getBoundingClientRect(); return r.x + r.width / 2; };",
        "tick",
    );
    let tick = doc.call_global("tick", ()).unwrap() as f32;
    assert!(tick > two.0 + 40.0, "{tick} in a row around {}", two.0);
}

/// Thirty languages at the bottom of a small screen: the list stays on it and shows the choice.
#[test]
fn a_long_list_fits_the_screen_and_shows_the_choice() {
    let options: String = (0..30)
        .map(|i| {
            let on = if i == 20 { " selected" } else { "" };
            format!("<option{on}>{i}</option>")
        })
        .collect();
    let mut doc = page(&format!(
        "<select id='s' style='position:absolute; left:0; top:450px; width:150px; height:40px'>{options}</select>"
    ));
    tap(&mut doc, (50.0, 470.0));
    let [left, top, right, bottom] = list(&mut doc);
    assert_eq!((left, top, bottom), (8.0, 8.0, 492.0));
    assert!(right <= 392.0, "{right}");
    let (_, y) = row(&mut doc, 20);
    assert!((8.0..492.0).contains(&y), "{y}");
}

#[test]
fn a_select_as_wide_as_the_screen_has_a_list_that_fits_it() {
    let mut doc = page(&SELECT.replace(
        "left:200px; top:20px; width:150px",
        "left:0; top:20px; width:400px",
    ));
    tap(&mut doc, ON_SELECT);
    let [left, _, right, _] = list(&mut doc);
    assert_eq!((left, right), (8.0, 392.0));
}

/// A form in a book: the list opens over the app's page, at the select's place on the screen.
#[test]
fn a_select_in_a_frame_opens_over_the_page() {
    let mut doc = page(&format!(
        "<iframe style='display:block; margin:50px 0 0 30px; width:300px; height:300px; border:0' \
         srcdoc=\"<body style='margin:0'>{}</body>\"></iframe>",
        "<select id='s' style='position:absolute; left:20px; top:10px; width:200px; height:40px'>\
         <option>x</option><option>y</option></select>"
    ));
    doc.eval(
        "document.querySelector('iframe').contentDocument.addEventListener('change', heard);",
        "frame",
    );
    tap(&mut doc, (100.0, 80.0));
    let [left, top, ..] = list(&mut doc);
    assert_eq!((left, top), (50.0, 100.0));
    let y = row(&mut doc, 1);
    tap(&mut doc, y);
    assert_eq!(doc.take_messages(), ["log: change s=y"]);
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
}
