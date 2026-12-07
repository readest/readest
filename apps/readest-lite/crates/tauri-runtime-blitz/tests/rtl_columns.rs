//! A right-to-left document laid out in columns, as foliate-js pages a section: the root sits at
//! the inline start (the right) of a wider viewport, its first column at its own place and the
//! next ones on to the left. foliate-js counts a section's pages from a range over its body
//! (`contentRange.getBoundingClientRect()`, paginator.js); a Hebrew book's chapter of three pages
//! counted as one in Lite, so a page turn went on to the next chapter. Expected values are
//! Chromium's: the range's left and width, the root's scrollWidth and left, and where the
//! columns' lines are.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

const HTML: &str = r#"<!DOCTYPE html><html dir="rtl" style="column-width: 200px; column-gap: 0; column-fill: auto; height: 100px; width: 200px; margin: 0"><body style="margin: 0"></body></html>"#;

fn measure(viewport_width: u32) -> String {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(viewport_width, 100, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(HTML, config);
    doc.inner_mut().resolve(0.0);
    // Twelve lines of 20px: five to a column.
    doc.eval(
        "document.body.innerHTML = '<div style=\"font: 16px/20px serif\">x</div>'.repeat(12);",
        "lines",
    );
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const range = document.createRange();
         range.selectNodeContents(document.body);
         const r = range.getBoundingClientRect();
         const root = document.documentElement;
         const lefts = [...new Set([...document.querySelectorAll('div')].map((d) => d.getBoundingClientRect().left))].sort((a, b) => a - b);
         console.log([r.left, r.width, root.scrollWidth, root.getBoundingClientRect().left, lefts.join(' ')].join(','));",
        "measure",
    );
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect::<Vec<_>>()
        .join("|")
}

#[test]
fn right_to_left_columns_go_on_to_the_left() {
    assert_eq!(
        [measure(200), measure(600)],
        ["-400,600,600,0,-400 -200 0", "0,600,600,400,0 200 400"]
    );
}
