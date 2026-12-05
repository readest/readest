//! A password field shows a bullet (U+2022) for each character, as Chromium draws it
//! (`-webkit-text-security: disc`), while its value is the text typed or set. Lite drew the text
//! itself: a password typed into Readest's sign-in form could be read off the screen.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{BlitzKeyEvent, KeyState, UiEvent};
use blitz_traits::shell::{ColorScheme, Viewport};

fn press(doc: &mut QjsDocument, key: &str) {
    for state in [KeyState::Pressed, KeyState::Released] {
        let k = BlitzKeyEvent {
            key: key.parse().unwrap(),
            code: "Unidentified".parse().unwrap(),
            modifiers: Default::default(),
            location: Default::default(),
            is_auto_repeating: false,
            is_composing: false,
            state,
            text: None,
        };
        doc.handle_ui_event(match state {
            KeyState::Pressed => UiEvent::KeyDown(k),
            KeyState::Released => UiEvent::KeyUp(k),
        });
    }
}

/// The text the field lays out and paints.
fn shown(doc: &QjsDocument) -> String {
    let d = doc.inner();
    let node = d.get_node(d.get_element_by_id("p").unwrap()).unwrap();
    let input = node.element_data().unwrap().text_input_data().unwrap();
    input.editor.raw_text().to_owned()
}

fn field() -> QjsDocument {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(300, 200, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(
        // a font (Blitz's built-in one) to lay the text out in: the caret moves and deletes by
        // its clusters
        "<!DOCTYPE html><html><body><input id='p' type='password' style='font:16px Bullet'></body></html>",
        config,
    );
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const p = document.getElementById('p');
        p.addEventListener('input', () => console.log(p.value));
        p.focus();",
        "test",
    );
    doc
}

fn logs(doc: &mut QjsDocument) -> Vec<String> {
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

#[test]
fn a_password_field_shows_bullets_for_the_text_typed() {
    let mut doc = field();
    for key in ["a", "b", "c", "ArrowLeft", "ArrowLeft", "Backspace", "d", "Delete"] {
        press(&mut doc, key);
    }
    // the edits land where the caret is: "abc", "bc" after deleting "a", "dbc", "dc"
    assert_eq!(logs(&mut doc), ["a", "ab", "abc", "bc", "dbc", "dc"]);
    assert_eq!(shown(&doc), "••");
}

#[test]
fn a_value_set_by_script_is_shown_as_bullets_too() {
    let mut doc = field();
    doc.eval("p.value = 'secret'; console.log(p.value);", "test");
    doc.inner_mut().resolve(0.0);
    assert_eq!(shown(&doc), "••••••");
    doc.eval("p.setSelectionRange(6, 6);", "test");
    press(&mut doc, "!");
    assert_eq!(logs(&mut doc), ["secret", "secret!"]);
    // a "show password" switch: the text field shows it, a password field hides it again
    doc.eval("p.type = 'text';", "test");
    doc.inner_mut().resolve(0.0);
    assert_eq!(shown(&doc), "secret!");
    doc.eval("p.type = 'password';", "test");
    doc.inner_mut().resolve(0.0);
    assert_eq!(shown(&doc), "•••••••");
}
