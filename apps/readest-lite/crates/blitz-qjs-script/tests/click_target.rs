//! A click goes to the nearest element that holds both where the press began and where it ended (UI
//! Events; Chromium does so for the mouse and for touch). Blitz clicked what lay under the pointer
//! as it lifted. daisyUI's open dropdown makes its button `pointer-events: none`, so a press on it
//! takes the focus and closes the list: the button then took the click, and the font lists in
//! Readest's settings opened again.

use std::sync::Arc;

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::shell::{ColorScheme, Viewport};

fn pointer(id: BlitzPointerId, x: f32, y: f32, down: bool) -> BlitzPointerEvent {
    BlitzPointerEvent {
        id,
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
        buttons: if down { MouseEventButtons::Primary } else { MouseEventButtons::None },
        mods: Default::default(),
        details: PointerDetails::default(),
        element: Default::default(),
        active_pointers: Arc::default(),
    }
}

fn page(body: &str) -> QjsDocument {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 400, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let html = format!("<!DOCTYPE html><html><body style='margin: 0'>{body}</body></html>");
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc
}

/// Presses at `from` and lets go at `to`.
fn press(doc: &mut QjsDocument, id: BlitzPointerId, from: (f32, f32), to: (f32, f32)) {
    doc.handle_ui_event(UiEvent::PointerDown(pointer(id, from.0, from.1, true)));
    doc.inner_mut().resolve(0.0);
    if from != to {
        doc.handle_ui_event(UiEvent::PointerMove(pointer(id, to.0, to.1, true)));
    }
    doc.handle_ui_event(UiEvent::PointerUp(pointer(id, to.0, to.1, false)));
    doc.inner_mut().resolve(0.0);
}

fn log(doc: &mut QjsDocument, script: &str) -> String {
    doc.take_messages();
    doc.eval(&format!("console.log({script})"), "test");
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let messages = doc.take_messages();
    messages.iter().find_map(|m| m.strip_prefix("log: ")).expect("a log").to_owned()
}

#[test]
fn a_second_press_on_an_open_dropdowns_button_closes_it() {
    for id in [BlitzPointerId::Mouse, BlitzPointerId::Finger(1)] {
        let mut doc = page(
            "<style>#list { display: none } #d:focus-within #list { display: block }\
             #d:focus-within > button { pointer-events: none }</style>\
             <div id='d'><button id='b' tabindex='0' style='width: 100px; height: 40px'>\
             Bitter</button><ul id='list' tabindex='0'><li>Bitter</li></ul></div>",
        );
        doc.eval("const b = document.getElementById('b'); b.onclick = () => b.focus()", "test");
        let open = "getComputedStyle(document.getElementById('list')).display";
        for shown in ["block", "none", "block"] {
            press(&mut doc, id, (50.0, 20.0), (50.0, 20.0));
            assert_eq!(log(&mut doc, open), shown, "{id:?}");
        }
    }
}

#[test]
fn a_press_that_ends_on_another_element_clicks_what_holds_both() {
    let mut doc = page(
        "<div id='row' style='display: flex'><p id='a' style='width: 50px; height: 50px; margin: 0'></p>\
         <p id='b' style='width: 50px; height: 50px; margin: 0'></p></div>",
    );
    doc.eval("window.hits = []; document.addEventListener('click', (e) => hits.push(e.target.id))", "test");
    let finger = BlitzPointerId::Finger(1);
    press(&mut doc, finger, (47.0, 25.0), (53.0, 25.0));
    press(&mut doc, finger, (47.0, 25.0), (47.0, 25.0));
    assert_eq!(log(&mut doc, "hits.join()"), "row,a");
}
