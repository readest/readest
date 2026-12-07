//! A transformed box adds its transformed bounds to its scroll container's overflow, as in
//! Chromium (CSS Overflow 3). readest-app's `.touch-target::before` grows a button's hit area to
//! 44px around it (`position: absolute; left: 50%; transform: translate(-50%, -50%)`): Lite
//! counted that box where it would sit untransformed, 30px right of a 28px button, so the Online
//! Library's catalog list got a horizontal scrollbar (15px taller than Readest's) when its first
//! catalog's menu button came near the list's right edge. Expected scroll widths are Chromium's.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

const STYLE: &str = r#"
body { margin: 0; }
.box { position: absolute; left: 0; width: 100px; overflow: auto; padding: 10px 0; }
.t { position: relative; width: 28px; height: 28px; margin-left: 60px; }
.t::before { content: ''; position: absolute; left: 50%; top: 50%; width: max(100%, 44px); height: max(100%, 44px); transform: translate(-50%, -50%); }
.u { position: relative; width: 28px; height: 28px; margin-left: 60px; }
.u::before { content: ''; position: absolute; left: 0; top: 0; width: 44px; height: 20px; transform: translate(30px, 0); }
"#;

const BODY: &str = r#"
<div class="box" id="a" style="top:0"><div class="t"></div></div>
<div class="box" id="b" style="top:100px"><div class="u"></div></div>
<div class="box" id="c" style="top:200px"><div style="width:50px; height:10px; margin-left:40px; transform:translateX(30px)"></div></div>
<div class="box" id="d" style="top:300px; display:flex"><div style="width:50px; height:10px; margin-left:40px; transform:translateX(30px)"></div></div>
"#;

#[test]
fn a_transformed_box_overflows_where_it_is_drawn() {
    let html = format!(
        "<!DOCTYPE html><html><head><style>{STYLE}</style></head><body>{BODY}</body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const a = document.getElementById('a');
        console.log(`a fits: ${a.clientHeight === a.offsetHeight} ` + ['a', 'b', 'c', 'd'].map((id) => `${id} ${document.getElementById(id).scrollWidth}`).join(', '));",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    // a: the touch target's box, moved back over its button, fits (no scrollbar); b: a box moved
    // 30px right overflows by that much more; c, d: an in-flow block and a flex item moved right.
    assert_eq!(
        doc.take_messages(),
        ["log: a fits: true a 100, b 134, c 120, d 120"]
    );
}

/// A box whose transform goes away no longer overflows: Readest's Paragraph Mode shows each
/// paragraph from `translate-y-2` (8px down) to `translate-y-0`, and Lite's frame kept the 8px of
/// overflow and showed a classic scrollbar beside every paragraph. Expected scroll heights are
/// Chromium's.
#[test]
fn a_box_moved_back_no_longer_overflows() {
    let html = "<!DOCTYPE html><html><body style='margin:0'>\
        <div id='a' style='width:100px; height:50px; overflow:auto'><div id='x' style='height:50px; translate: 0 8px'></div></div>\
        <div id='b' style='width:100px; height:50px; overflow:auto'><div id='y' style='height:50px; transform: translateY(8px)'></div></div>\
        </body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 500, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "const a = document.getElementById('a'), b = document.getElementById('b');
        const before = [a.scrollHeight, b.scrollHeight];
        document.getElementById('x').style.translate = '0 0';
        document.getElementById('y').style.transform = 'none';
        console.log(JSON.stringify([before, [a.scrollHeight, b.scrollHeight]]));",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    assert_eq!(doc.take_messages(), ["log: [[58,58],[50,50]]"]);
}
