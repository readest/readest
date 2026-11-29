//! A table's `<caption>`, as in Chromium: it spans the table's border box, above the grid (below
//! it with `caption-side: bottom`), its margins inside the table's box. The table's rect takes
//! the captions in, a caption wider than the grid widens the table (its columns take the extra
//! width), and the table's background and border go around the grid only. Blitz skipped captions:
//! no box, nothing drawn, so a caption's text was missing from books. Expected values are
//! Chromium's for the same page (fixed-size boxes, no text but the Bullet caption's).

use anyrender::PaintScene as _;
use blitz_dom::{Document as _, DocumentConfig};
use blitz_paint::paint_scene;
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use peniko::{Color, Fill, kurbo::Rect};

fn page() -> String {
    let b = |w: u32, h: u32| format!("<div style=\"width:{w}px;height:{h}px\"></div>");
    format!(
        "<!DOCTYPE html><html><style>body{{margin:0}} table{{border:3px solid #000;padding:2px;margin:5px;border-spacing:2px;background:#0f0}} td{{padding:1px;background:#00f}} caption{{background:#f00}}</style><body>
<table id=t1><caption id=c1>{}</caption><tr><td id=d1>{}</td></tr></table>
<table id=t2 style=\"caption-side:bottom\"><caption id=c2>{}</caption><tr><td id=d2>{}</td></tr></table>
<table id=t3><caption id=c3 style=\"margin:4px 1px\">{}</caption><tr><td id=d3>{}</td></tr></table>
<table id=t4 style=\"border-collapse:collapse;border-width:1px;padding:0\"><caption id=c4>{}</caption><tr><td id=d4 style=\"border:1px solid\">{}</td></tr></table>
<table id=t4b style=\"border-collapse:collapse;border-width:1px;padding:0\"><tr><td id=d4b style=\"border:1px solid\">{}</td></tr></table>
<table id=t5><caption id=c5 style=\"font:16px/19px Bullet;background:#fff\">•••</caption><tr><td>{}</td></tr></table>
</body></html>",
        b(10, 7),
        b(20, 10),
        b(10, 7),
        b(20, 10),
        b(60, 5),
        b(20, 10),
        b(10, 7),
        b(20, 10),
        b(20, 10),
        b(20, 10)
    )
}

fn doc() -> QjsDocument {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 400, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&page(), config);
    doc.inner_mut().resolve(0.0);
    doc
}

#[test]
fn a_caption_has_its_box_in_the_table_s() {
    let mut doc = doc();
    doc.eval(
        "const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return `${id}=${b.x},${b.y},${b.width},${b.height}`; };
        console.log(['t1', 'c1', 'd1', 't2', 'c2', 'd2', 't3', 'c3', 'd3'].map(r).join(' '));
        const b = (id) => document.getElementById(id).getBoundingClientRect();
        const [t4, c4, d4, t4b, d4b] = ['t4', 'c4', 'd4', 't4b', 'd4b'].map(b);
        console.log(`t4: caption at top ${c4.x === t4.x && c4.y === t4.y && c4.width === t4.width} ${c4.height} taller ${t4.height - t4b.height} grid ${d4.y - t4.y - (d4b.y - t4b.y)} same width ${t4.width === t4b.width}`);",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    assert_eq!(
        doc.take_messages(),
        [
            "log: t1=5,5,36,33 c1=5,5,36,7 d1=12,19,22,12 t2=5,43,36,33 c2=5,69,36,7 d2=12,50,22,12 t3=5,81,62,39 c3=6,85,60,5 d3=12,101,48,12",
            // A collapsed-borders table, by how its caption places it (Lite sizes the collapsed
            // borders themselves differently: QA.md section 6).
            "log: t4: caption at top true 7 taller 7 grid 7 same width true",
        ]
    );
}

/// A caption wider than the grid wraps at the table's width, and still does after the table is
/// laid out again (here for a narrower body). Measuring the caption's min-content width used to
/// wrap its text at that width, and the caption's own layout then came from the cache: its box
/// kept two lines' height while its text ran over five, into the rows below.
#[test]
fn a_caption_s_text_wraps_at_the_table_s_width_after_a_relayout() {
    let html = "<!DOCTYPE html><html><body style=\"margin:0\"><table style=\"border-spacing:0\"><caption id=c style=\"font:16px/19px Bullet\">•• •• •• •• •• ••</caption><tr><td style=\"padding:0\"><div style=\"width:100px;height:10px\"></div></td></tr></table></body></html>";
    let config = DocumentConfig {
        viewport: Some(Viewport::new(400, 400, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    let lines = "{ const c = document.getElementById('c'); const r = document.createRange(); r.selectNodeContents(c);
        console.log(`${c.getBoundingClientRect().height} ${[...r.getClientRects()].map((l) => Math.round(l.width)).join(' ')}`); }";
    doc.inner_mut().resolve(0.0);
    doc.eval(lines, "test");
    doc.eval("document.body.style.width = '350px'", "test");
    doc.inner_mut().resolve(0.0);
    doc.eval(lines, "test");
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    assert_eq!(doc.take_messages(), ["log: 38 91 42", "log: 38 91 42"]);
}

#[test]
fn a_caption_is_drawn_and_the_table_s_box_goes_around_the_grid() {
    let mut doc = doc();
    doc.eval(
        "const b = document.getElementById('c5').getBoundingClientRect(); console.log([b.x, b.y, b.right, b.bottom].join(' '));",
        "test",
    );
    let caption: Vec<usize> = doc.take_messages()[0]
        .strip_prefix("log: ")
        .unwrap()
        .split(' ')
        .map(|v| v.parse::<f64>().unwrap() as usize)
        .collect();
    let (w, h) = (400, 400);
    let mut surface = cairo::ImageSurface::create(cairo::Format::Rgb24, w, h).unwrap();
    let mut caches = anyrender_cairo::Caches::new();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = anyrender_cairo::CairoScene::new(cr, &mut caches);
        let page = Rect::new(0.0, 0.0, w as f64, h as f64);
        scene.fill(Fill::NonZero, Default::default(), Color::WHITE, None, &page);
        paint_scene(
            &mut scene,
            &mut doc.inner_mut(),
            1.0,
            w as u32,
            h as u32,
            0,
            0,
        );
    }
    surface.flush();
    let stride = surface.stride() as usize;
    let data = surface.data().unwrap();
    let px = |x: usize, y: usize| {
        let p = &data[y * stride + x * 4..];
        (p[2], p[1], p[0])
    };
    let name = |x: usize, y: usize| match px(x, y) {
        (255, 255, 255) => 'w',
        (255, 0, 0) => 'r',
        (0, 0, 0) => 'k',
        (0, 255, 0) => 'g',
        (0, 0, 255) => 'b',
        _ => '?',
    };
    // Columns down tables 1 to 3: the caption (r), the table's border (k) and background (g)
    // around the grid only, a cell (b).
    let columns: Vec<String> = [6, 8, 20]
        .iter()
        .map(|&x| format!("{x}: {}", (0..122).map(|y| name(x, y)).collect::<String>()))
        .collect();
    assert_eq!(
        columns,
        [
            "6: wwwwwrrrrrrrkkkkkkkkkkkkkkkkkkkkkkkkkkwwwwwkkkkkkkkkkkkkkkkkkkkkkkkkkrrrrrrrwwwwwwwwwrrrrrwwwwkkkkkkkkkkkkkkkkkkkkkkkkkkww",
            "8: wwwwwrrrrrrrkkkggggggggggggggggggggkkkwwwwwkkkggggggggggggggggggggkkkrrrrrrrwwwwwwwwwrrrrrwwwwkkkggggggggggggggggggggkkkww",
            "20: wwwwwrrrrrrrkkkggggbbbbbbbbbbbbggggkkkwwwwwkkkggggbbbbbbbbbbbbggggkkkrrrrrrrwwwwwwwwwrrrrrwwwwkkkggggbbbbbbbbbbbbggggkkkww",
        ]
    );
    // The caption's text: ink in its box.
    let (x0, y0, x1, y1) = (caption[0], caption[1], caption[2], caption[3]);
    let ink = (y0..y1)
        .flat_map(|y| (x0..x1).map(move |x| (x, y)))
        .filter(|&(x, y)| px(x, y).0 < 128)
        .count();
    assert!(
        y1 > y0 && ink > 0,
        "no ink in the caption's box {caption:?}"
    );
}
