//! Measuring a text must leave its lines as they are laid out. A text is measured by breaking its
//! lines at another width, and one that did not change keeps its cached layout after that. In
//! Readest's update window, which is as narrow as its longest word when measured, the texts above
//! the download's progress were drawn in those narrow lines, over each other, as it went on.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

const HTML: &str = r#"<!DOCTYPE html><html><body style="margin: 0; font: 16px/20px Bullet">
<div style="display: flex"><div style="display: flex; flex-direction: column; width: 100%">
<div><p id="text" style="margin: 0">•• ◦◦ ▪▪ •• ◦◦ ▪▪</p><div id="progress" style="height: 10px"></div></div>
</div></div></body></html>"#;

#[test]
fn a_measured_text_keeps_its_lines() {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(HTML, config);
    for width in [90, 70, 50, 30] {
        doc.eval(
            &format!("document.getElementById('progress').style.width = '{width}px'"),
            "test",
        );
        doc.inner_mut().resolve(0.0);
        doc.eval(
            "{
                const r = document.createRange();
                r.selectNodeContents(document.getElementById('text'));
                console.log(r.getClientRects().length, document.getElementById('text').offsetHeight);
            }",
            "test",
        );
    }
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    // one line, in a box one line high
    assert_eq!(doc.take_messages(), ["log: 1 20"; 4]);
}
