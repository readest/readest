//! A flex container with `aspect-ratio` and an auto height takes its height from the width its
//! block parent stretches it to, as a block does (css-sizing-4), and its items' percentage heights
//! resolve against it. Taffy's flexbox applied the ratio to the container's own `width` and
//! `height` styles only, so the container took its content's height: Readest's library groups
//! (GroupItem: an `aspect-[28/41]` flex card holding a 2x2 grid of covers) were 220px tall where
//! Readest's are 230px, their covers squashed. Expected values are Chromium's.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

const HTML: &str = r#"<!DOCTYPE html><html><head><style>
body { margin: 0; } .col { width: 140px; margin-bottom: 10px; }
.card { display: flex; aspect-ratio: 28/41; overflow: hidden; align-items: center; justify-content: center; }
.pad { display: flex; height: 100%; width: 100%; padding: 8px; box-sizing: border-box; }
.grid { display: grid; width: 100%; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); gap: 4px; overflow: hidden; }
.cell { aspect-ratio: 28/41; height: 100%; width: 100%; }
</style></head><body>
<div class="col"><div class="card" id="group"><div class="pad"><div class="grid"><div class="cell"></div><div class="cell"></div><div class="cell"></div><div class="cell"></div></div></div></div></div>
<div class="col"><div style="display: flex; aspect-ratio: 2/1" id="empty"></div></div>
<div class="col"><div style="display: flex; flex-direction: column; aspect-ratio: 1/2; overflow: hidden" id="column"><div style="height: 10px"></div></div></div>
</body></html>"#;

#[test]
fn a_stretched_flex_container_takes_its_height_from_its_aspect_ratio() {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 800, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(HTML, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "for (const e of document.querySelectorAll('[id], .cell')) {
            const r = e.getBoundingClientRect();
            console.log([e.id || e.className, r.y, r.width, r.height].join(' '));
        }",
        "test",
    );
    let logs: Vec<String> = doc
        .take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect();
    assert_eq!(
        logs,
        [
            "group 0 140 205",
            "cell 8 60 92.5",
            "cell 8 60 92.5",
            "cell 104.5 60 92.5",
            "cell 104.5 60 92.5",
            "empty 215 140 70",
            "column 295 140 280",
        ]
    );
}
