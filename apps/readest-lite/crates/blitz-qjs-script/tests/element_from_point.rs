//! `document.elementFromPoint`: the topmost element at a point of the viewport, the element of
//! the text there, the iframe itself over a frame, the root over no box, and null outside the
//! viewport. Readest's dialogs ask it on Tab whether a layer covers them; Lite had none, so Tab in
//! a dialog threw.

use blitz_dom::{Document as _, DocumentConfig};
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};

#[test]
fn element_from_point_is_the_topmost_element_there() {
    let html = "<!DOCTYPE html><html style='margin:0'><body style='margin:0; font: 16px/20px Bullet'>\
        <div id='a' style='width: 100px; height: 40px'><span id='s'>••</span></div>\
        <div id='b' style='position: absolute; left: 50px; top: 20px; width: 100px; height: 40px'></div>\
        <iframe id='f' style='position: absolute; left: 200px; top: 0; width: 100px; height: 50px; border: 0' \
          srcdoc=\"<p id='in'>x</p>\"></iframe></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 100, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "console.log([[5, 5], [80, 10], [60, 30], [250, 10], [350, 90], [500, 10], [-1, 5]].map(([x, y]) => {
          const e = document.elementFromPoint(x, y);
          return e ? e.id || e.localName : 'null';
        }).join(' '));",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    // Chromium's
    assert_eq!(doc.take_messages(), ["log: s a b f html null null"]);
}

// Readest's note list hides each note's Edit and Delete buttons (`opacity-0`, so each is a
// stacking context) in a `max-h-0 overflow-hidden` bar. Paint lifts such a box, and a relative
// one, past its static parents and still clips it by them; the hit test didn't, so a tap below a
// note pressed its invisible Edit button. Expected ids are Chromium's.
#[test]
fn a_box_lifted_out_of_a_clipping_parent_is_not_hit_outside_it() {
    let kids = "<div id='%o' style='opacity: 0.5; height: 20px'></div>\
        <div id='%t' style='transform: translateX(0); height: 20px'></div>\
        <div id='%r' style='position: relative; height: 20px'></div>\
        <div id='%p' style='height: 20px'></div>";
    let html = format!(
        "<!DOCTYPE html><html><body style='margin:0'>\
        <div id='under' style='height: 100px'><div style='height: 0; overflow: hidden'>{}</div></div>\
        <div id='under2' style='height: 100px'><div style='height: 80px; overflow: hidden'>{}</div></div>\
        </body></html>",
        kids.replace('%', "a"),
        kids.replace('%', "b"),
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc.eval(
        "console.log([10, 30, 50, 70, 110, 130, 150, 170].map((y) => document.elementFromPoint(10, y)?.id).join(' '))",
        "test",
    );
    assert_eq!(
        doc.take_messages(),
        ["log: under under under under bo bt br bp"]
    );
}
