//! A scroll container in a flex row contributes its size to the row's max-content width clamped
//! by its `min-width` and `max-width`, as any item does. readest-app's toast is a `width:
//! max-content` column holding such a row, its message `flex: 1; overflow-y: auto; min-width:
//! 60vw`: Taffy counted the message's flex basis unclamped, so the toast was 271 px wide where
//! Readest's is 432, and its close button lay outside it. Expected values are Chromium's for the
//! same page.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

fn row(id: u32, text: &str, extra: &str) -> String {
    format!(
        "<div style=\"position:absolute;top:{top}px;width:max-content;display:flex;flex-direction:column\" id=t{id}>
         <div style=\"display:flex;gap:12px;padding:0 20px\">
           <div style=\"width:24px;height:24px;flex-shrink:0\"></div>
           <span id=m{id} style=\"flex:1;overflow-y:auto;min-width:300px;max-width:400px;{extra}\">{text}</span>
           <div style=\"width:24px;height:24px;flex-shrink:0\"></div>
         </div></div>",
        top = id * 50
    )
}

#[test]
fn a_scroll_container_s_contribution_is_clamped_by_its_min_and_max_width() {
    let html = format!(
        "<!DOCTYPE html><html><body style=\"margin:0\">{}{}{}</body></html>",
        row(0, "Short text", ""),
        row(1, &"x ".repeat(150), ""),
        row(2, "Short text", "overflow:visible")
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(800, 400, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "console.log([0, 1, 2].map((i) => { const t = document.getElementById('t' + i).getBoundingClientRect(); const m = document.getElementById('m' + i).getBoundingClientRect(); return `t${i}=${t.width} m${i}=${m.width}`; }).join(' '));",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    // The text clamped up to 300 and down to 400; the last is the first without `overflow`.
    assert_eq!(
        doc.take_messages(),
        ["log: t0=412 m0=300 t1=512 m1=400 t2=412 m2=300"]
    );
}
