//! An element whose text is set to nothing is laid out and painted again, as one whose text is set
//! to something else. React clears a line that way, and Lite kept the old text on screen: the letters
//! typed on the on-screen Chinese keyboard stayed above it once their word was chosen.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

/// The height of a line of text once `script` has run on it, and whether that asked for a paint.
fn height_after(script: &str) -> (String, bool) {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(300, 200, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(
        "<!DOCTYPE html><html><body style='margin: 0; font: 16px/20px Bullet'><p id='p' style='margin: 0'>••••</p></body></html>",
        config,
    );
    // the first paint
    doc.inner_mut().resolve(0.0);
    doc.inner_mut().take_damage();
    doc.eval(
        &format!("const p = document.getElementById('p'); {script}"),
        "test",
    );
    doc.inner_mut().resolve(0.0);
    let is_painted = doc.inner_mut().take_damage();
    doc.eval("console.log(p.getBoundingClientRect().height)", "test");
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let logs = doc.take_messages();
    (
        logs[0].strip_prefix("log: ").unwrap().to_owned(),
        is_painted,
    )
}

#[test]
fn an_element_set_to_no_text_loses_its_line() {
    assert_eq!(height_after("p.textContent = '';"), ("0".to_owned(), true));
    assert_eq!(height_after("p.innerHTML = '';"), ("0".to_owned(), true));
    assert_eq!(
        height_after("p.firstChild.remove();"),
        ("0".to_owned(), true)
    );
    assert_eq!(
        height_after("p.textContent = '••';"),
        ("20".to_owned(), true)
    );
}
