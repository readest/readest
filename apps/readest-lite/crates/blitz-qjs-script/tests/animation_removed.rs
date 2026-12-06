//! An element whose new style drops its animation is styled without it, as in a browser. Readest's
//! cover shows a spinner while a book downloads, then the percentage in the same <span> (React
//! keeps the element and changes its class): on a Kindle the percentage stayed turned at the
//! angle the spinner had reached, upside down at 9% and 100%.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use std::time::Duration;

fn logs(doc: &mut QjsDocument) -> Vec<String> {
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

fn frame_after(doc: &mut QjsDocument, wait: Duration) {
    std::thread::sleep(wait);
    blitz_qjs_script::advance_animation_time();
    doc.inner_mut().resolve(blitz_qjs_script::animation_time());
}

#[test]
fn a_dropped_animation_leaves_no_value_behind() {
    // The e-ink spinner's animation: a quarter turn every 0.5 s.
    let html = "<!DOCTYPE html><html><body>
        <style>@keyframes turn { to { transform: rotate(360deg) } }
        .spinner { display: inline-block; width: 20px; height: 20px;
          animation: turn 2s steps(4) infinite }</style>
        <div style='display: flex'><span id='s' class='spinner'></span></div></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    frame_after(&mut doc, Duration::ZERO);
    frame_after(&mut doc, Duration::from_millis(700));
    doc.eval(
        "const s = document.getElementById('s');
        console.log(getComputedStyle(s).transform);
        s.className = '';
        s.textContent = '9%';",
        "turned",
    );
    frame_after(&mut doc, Duration::from_millis(100));
    doc.eval(
        "console.log(getComputedStyle(s).animationName, getComputedStyle(s).transform);",
        "dropped",
    );
    assert_eq!(logs(&mut doc), ["rotate(90deg)", "none none"]);
}
