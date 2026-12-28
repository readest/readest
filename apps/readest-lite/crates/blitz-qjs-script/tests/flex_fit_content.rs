//! A flex row that isn't stretched takes no more than the width there is, and no less than its
//! narrowest content (CSS's fit-content). Taffy gave it the width of its text on one line: Readest's
//! error page, a flex row centered in a grid, ran off a small screen at both sides. Expected values
//! are Chromium's for the same page.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

/// The left edge and width of the flex row `items` in `outer`, which is 320 px wide.
fn row(outer: &str, items: &str) -> String {
    let html = format!(
        "<!DOCTYPE html><html><head><style>
         body {{ margin: 0; width: 320px; font-size: 0 }} p {{ margin: 0 }}
         i {{ display: inline-block; width: 90px; height: 10px }}
         </style></head><body><div style='{outer}'>
         <div id=row style='display:flex;padding:0 16px;gap:10px'>{items}</div>
         </div></body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(800, 900, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const r = document.getElementById('row').getBoundingClientRect(); console.log(`${r.x} ${r.width}`);",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages().pop().unwrap()
}

const GRID: &str = "display:grid;place-items:center";
const COLUMN: &str = "display:flex;flex-direction:column;align-items:center";

fn words(n: usize) -> String {
    vec!["<i></i>"; n].join(" ")
}

#[test]
fn a_centered_flex_row_wraps_its_text_at_the_width_there_is() {
    let text = format!("<p>{}</p>", words(8));
    assert_eq!(row(GRID, &text), "log: 0 320");
    assert_eq!(row(COLUMN, &text), "log: 0 320");
    // As the error page has it.
    let block = format!("<div style='width:100%;max-width:672px'>{}</div>", words(8));
    assert_eq!(row(GRID, &block), "log: 0 320");
}

#[test]
fn it_is_no_wider_than_its_text_and_no_narrower_than_a_word() {
    assert_eq!(
        row(GRID, "<p><i></i></p><p><i style='width:50px'></i></p>"),
        "log: 69 182"
    );
    let wide = "<p><i style='width:400px'></i> <i style='width:400px'></i></p>";
    assert_eq!(row(GRID, wide), "log: 0 432");
    let fixed = format!("<b style='flex:none;width:250px'></b><p>{}</p>", words(8));
    assert_eq!(row(GRID, &fixed), "log: 0 382");
}
