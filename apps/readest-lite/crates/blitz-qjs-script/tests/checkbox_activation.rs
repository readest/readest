//! A tap on a checkbox, or on the label around it, toggles it as a browser does: the box is
//! checked when its `click` listeners run (React's onChange reads `checked` there), `input` and
//! `change` follow, and a label passes its click on to the box as a `click` event of its own.
//! A listener that cancels the click leaves the box as it was. The box flips past React's value
//! tracker, which records what script sets `checked` to: its onChange fires only for a change it
//! didn't record. readest-app's settings toggles are such labels (SettingsSwitchRow): a tap on
//! Full Justification flipped the switch in Lite, but React never heard of it and the setting
//! stayed on. Expected values are Chromium's.

use std::sync::Arc;

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::shell::{ColorScheme, Viewport};

const PAGE: &str = "<!DOCTYPE html><html><body style='margin:0'>
<input type='checkbox' id='box' style='display:block; margin:0; width:20px; height:20px'>
<label id='lab' style='display:flex; height:40px'><span id='text' style='width:100px'>Label</span><input type='checkbox' id='inner' style='margin:0; width:20px; height:20px'></label>
<input type='checkbox' id='held' style='display:block; margin:0; width:20px; height:20px'>
</body></html>";

const SCRIPT: &str = "
const box = document.getElementById('box'), inner = document.getElementById('inner'), held = document.getElementById('held');
// React's value tracker (inputValueTracking.js): it wraps `checked` on each box and records what
// script sets, so onChange fires only when a click changed the box past it.
const trackers = new Map();
for (const el of [box, inner, held]) {
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'checked');
  let current = String(d.get.call(el));
  Object.defineProperty(el, 'checked', { configurable: true, get() { return d.get.call(this); }, set(v) { current = String(v); d.set.call(this, v); } });
  trackers.set(el, () => { const next = String(el.checked); const changed = next !== current; current = next; return changed; });
}
for (const type of ['click', 'input', 'change'])
  document.addEventListener(type, (e) => console.log(`${type} ${e.target.id} ${'checked' in e.target ? e.target.checked : '-'}${type === 'click' && trackers.has(e.target) ? (trackers.get(e.target)() ? ' onChange' : '') : ''}`));
held.addEventListener('click', (e) => e.preventDefault());
globalThis.state = () => console.log(`state ${box.checked} ${inner.checked} ${held.checked}`);";

fn tap(doc: &mut QjsDocument, x: f32, y: f32) {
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
}

#[test]
fn a_tap_on_a_checkbox_or_its_label_toggles_it_before_click_listeners_run() {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(200, 200, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(PAGE, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(SCRIPT, "test");
    // The box, the label's text, the label itself, a box whose click is cancelled.
    for (x, y) in [(10.0, 10.0), (30.0, 40.0), (150.0, 50.0), (10.0, 70.0)] {
        tap(&mut doc, x, y);
        doc.inner_mut().resolve(0.0);
        doc.eval("state()", "state");
    }
    let log: Vec<String> = doc
        .take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect();
    assert_eq!(
        log,
        [
            "click box true onChange",
            "input box true",
            "change box true",
            "state true false false",
            "click text -",
            "click inner true onChange",
            "input inner true",
            "change inner true",
            "state true true false",
            "click lab -",
            "click inner false onChange",
            "input inner false",
            "change inner false",
            "state true false false",
            "click held true onChange",
            "state true false false",
        ]
    );
}
