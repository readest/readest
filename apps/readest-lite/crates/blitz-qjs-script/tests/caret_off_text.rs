//! `document.caretPositionFromPoint` off text, as Chromium on Linux answers it: a point beside a
//! line is a caret at that line's start or end; a point between blocks goes to the block below
//! it, and a point above a block's first line (or all text) is a caret at its start; a point below
//! the last line is a caret at the text's end, whatever its x. Readest's ink anchoring binds a
//! stroke drawn on blank page (a title page's empty half, a margin) to the text this finds.
//! Expected values are Chromium's for the same pages and points (Playwright, with a monospace font
//! for Blitz's bullet font: the points come from Range boxes, the lines from `<br>`).

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

const T: &str = "••••";

fn run(size: (u32, u32), html_style: &str, body: &str, script: &str) -> Vec<String> {
    let html = format!(
        "<!DOCTYPE html><html style='{html_style}'><body style='{body}</html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(size.0, size.1, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        &format!(
            "const $ = (id) => document.getElementById(id);
            const name = (n) => n.nodeType === 3 ? n.parentNode.id + '.t' + [...n.parentNode.childNodes].indexOf(n) : n.localName;
            const lines = (id) => {{ const r = document.createRange(); r.selectNodeContents($(id)); return [...r.getClientRects()]; }};
            const mid = (r) => (r.top + r.bottom) / 2;
            const at = (x, y) => {{ const p = document.caretPositionFromPoint(x, y); return p ? name(p.offsetNode) + ' ' + p.offset : 'null'; }};
            const W = document.documentElement.clientWidth;
            {script}"
        ),
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

fn blocks(script: &str) -> Vec<String> {
    run(
        (400, 400),
        "margin:0",
        &format!(
            "margin:40px 60px; font:16px/20px Bullet'><p id='a' style='margin:0 0 30px'>{T} {T}</p><p id='b' style='margin:0 0 30px'>{T} {T}<br>{T} {T}</p><p id='c' style='margin:0; text-align:right'>{T} <i id='i'>{T}</i></p></body>"
        ),
        &format!("const [a, b, c] = [lines('a'), lines('b'), lines('c')]; {script}"),
    )
}

#[test]
fn a_point_beside_a_line_is_a_caret_at_its_start_or_end() {
    let logs = blocks(
        "console.log(at(5, mid(a[0])), at(W - 5, mid(a[0])), at(5, mid(b.at(-1))), at(W - 5, mid(b[0])));",
    );
    assert_eq!(logs, ["a.t0 0 a.t0 9 b.t2 0 b.t0 9"]);
}

#[test]
fn a_point_between_blocks_or_above_the_text_is_a_caret_at_the_start_of_the_next() {
    let logs = blocks(
        "const gap = (a[0].bottom + b[0].top) / 2;
        console.log(at(W / 2, gap), at(5, gap), at(W / 2, 5), at(5, 5));",
    );
    assert_eq!(logs, ["b.t0 0 b.t0 0 a.t0 0 a.t0 0"]);
}

#[test]
fn a_point_below_the_text_is_a_caret_at_its_end() {
    // below the last line, wherever x is, and below the root element's box
    let logs = blocks(
        "const below = c[0].bottom + 30;
        console.log(at(W / 2, below), at(c[0].left - 30, below), at(W - 5, below), at(5, below),
          at(W / 2, document.documentElement.getBoundingClientRect().bottom + 20));",
    );
    assert_eq!(logs, ["i.t0 4 i.t0 4 i.t0 4 i.t0 4 i.t0 4"]);
}

#[test]
fn a_box_out_of_flow_at_the_end_of_the_text_is_passed_over() {
    // Readest's skip link: an absolutely positioned 1x1 span in the section's last inline
    let logs = run(
        (400, 400),
        "margin:0",
        &format!(
            "margin:40px 60px; font:16px/20px Bullet'><p id='a' style='margin:0 0 30px'>{T} {T}</p><p id='e' style='margin:0'>{T} <i id='i'>{T}<span style='position:absolute; left:auto; top:auto; width:1px; height:1px; overflow:hidden'></span></i></p></body>"
        ),
        "const e = $('e').getBoundingClientRect();
        console.log(at(W / 2, e.bottom + 30), at(5, e.bottom + 30), at(W - 5, (e.top + e.bottom) / 2));",
    );
    assert_eq!(logs, ["i.t0 4 i.t0 4 i.t0 4"]);
}

#[test]
fn a_point_in_a_paragraph_above_or_below_its_lines_is_a_caret_at_its_start_or_end() {
    let logs = run(
        (400, 200),
        "margin:0",
        &format!(
            "margin:40px 60px; font:16px/20px Bullet'><p id='d' style='margin:0; padding:20px 0'>{T} {T}<br>{T} {T}</p></body>"
        ),
        "const box = $('d').getBoundingClientRect(); const d = lines('d');
        console.log(at(box.left + 100, box.top + 5), at(box.left + 2, box.top + 5),
          at(box.left + 2, box.bottom - 5), at(d.at(-1).right + 20, box.bottom - 5));",
    );
    assert_eq!(logs, ["d.t0 0 d.t0 0 d.t2 9 d.t2 9"]);
}

#[test]
fn a_point_below_the_text_in_the_last_column_is_a_caret_at_its_end() {
    // foliate-js's paginator: the root one page wide, its columns overflowing to the right
    let para = |id: &str, n: usize| {
        format!("<p id='{id}' style='margin:0 0 20px'>{}</p>", vec![T; n].join(" "))
    };
    let logs = run(
        (500, 300),
        "margin:0; width:140px; height:300px; column-width:140px; column-gap:40px; column-fill:auto; overflow:hidden",
        &format!(
            "margin:0; font:16px/20px Bullet'>{}{}{}</body>",
            para("p1", 30),
            para("p2", 30),
            para("p3", 12)
        ),
        "const l = lines('p3').at(-1);
        console.log(l.left > 140, at(l.left + 20, l.bottom + 40), at(l.left + 130, l.bottom + 40), $('p3').firstChild.length);",
    );
    assert_eq!(logs, ["true p3.t0 59 p3.t0 59 59"]);
}
