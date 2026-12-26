//! A submit button submits its form as in Chromium: a click on it (or in it) that no listener
//! cancels fires a trusted, bubbling, cancelable `SubmitEvent` at its form owner, with the button
//! as `submitter`, and the form is sent (navigated to) only when no listener cancels that. So a
//! `<button type=button>`, a cancelled click or a plain `Event('click')` submits nothing, and
//! `click()` submits. Blitz sent the form natively and fired no `submit` event, so React's
//! `onSubmit` never ran: no form in readest-app submitted (OPDS catalogs, sign-in, KOSync...).

use std::sync::{Arc, Mutex};

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::events::{
    BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
    PointerDetails, UiEvent,
};
use blitz_traits::navigation::{NavigationOptions, NavigationProvider};
use blitz_traits::shell::{ColorScheme, Viewport};

const PAGE: &str = "<!DOCTYPE html><html><body style=\"margin:0\">
<form id=f1><input id=t1 value=a><button id=b1>b1</button><button id=b2 type=button>b2</button><input id=i1 type=submit value=i1><button id=b3><span id=s1>s1</span></button><button id=b4>b4</button></form>
<button id=b5 form=f1>b5</button>
<form id=f2><button id=b6>b6</button></form>
</body></html>";

/// The URLs Blitz navigated to: a form sent.
struct Navigations(Mutex<Vec<String>>);

impl NavigationProvider for Navigations {
    fn navigate_to(&self, options: NavigationOptions) {
        self.0.lock().unwrap().push(options.url.to_string());
    }
}

fn tap(doc: &mut QjsDocument, x: f32, y: f32) {
    for down in [true, false] {
        let p = BlitzPointerEvent {
            id: BlitzPointerId::Mouse,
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
fn a_submit_button_fires_its_form_s_submit_event() {
    let navigations = Arc::new(Navigations(Mutex::default()));
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 400, 1.0, ColorScheme::Light)),
        navigation_provider: Some(navigations.clone()),
        // Blitz sends a form to http(s) URLs
        base_url: Some("http://localhost/".into()),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(PAGE, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "document.addEventListener('submit', (e) => console.log('submit ' + e.target.id + ' ' + (e.submitter && e.submitter.id) + ' ' + e.isTrusted + ' ' + e.constructor.name + ' ' + e.bubbles + ' ' + e.cancelable));
        document.getElementById('f1').addEventListener('submit', (e) => e.preventDefault());
        document.getElementById('b4').addEventListener('click', (e) => e.preventDefault());",
        "test",
    );
    let mut logs = Vec::new();
    let mut sent = Vec::new();
    for id in ["b1", "b2", "i1", "s1", "b4", "b5", "click()", "Event", "b6"] {
        logs.push(format!("log: tap {id}"));
        match id {
            "click()" => doc.eval("document.getElementById('b1').click()", "test"),
            "Event" => doc.eval(
                "document.getElementById('b1').dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))",
                "test",
            ),
            _ => {
                doc.eval(
                    &format!("{{ const r = document.getElementById('{id}').getBoundingClientRect(); console.log(r.x + r.width / 2, r.y + r.height / 2); }}"),
                    "test",
                );
                let at = doc.take_messages().pop().unwrap();
                let xy: Vec<f32> = at
                    .strip_prefix("log: ")
                    .unwrap()
                    .split(' ')
                    .map(|v| v.parse().unwrap())
                    .collect();
                tap(&mut doc, xy[0], xy[1]);
            }
        }
        logs.extend(doc.take_messages());
        sent.push(format!("{id}: {}", navigations.0.lock().unwrap().len()));
    }
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    // Chromium's
    assert_eq!(
        logs,
        [
            "log: tap b1",
            "log: submit f1 b1 true SubmitEvent true true",
            "log: tap b2",
            "log: tap i1",
            "log: submit f1 i1 true SubmitEvent true true",
            "log: tap s1",
            "log: submit f1 b3 true SubmitEvent true true",
            "log: tap b4",
            "log: tap b5",
            "log: submit f1 b5 true SubmitEvent true true",
            "log: tap click()",
            "log: submit f1 b1 true SubmitEvent true true",
            "log: tap Event",
            "log: tap b6",
            "log: submit f2 b6 true SubmitEvent true true",
        ]
    );
    // Only the submission no listener cancelled (f2's) is sent.
    assert_eq!(
        sent,
        ["b1: 0", "b2: 0", "i1: 0", "s1: 0", "b4: 0", "b5: 0", "click(): 0", "Event: 0", "b6: 1"]
    );
}
