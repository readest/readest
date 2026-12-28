//! A line that `text-overflow: ellipsis` (Tailwind's `truncate`) or `line-clamp` cuts ends in an
//! ellipsis. Lite clipped it with nothing to show for it, so on a small screen a description in
//! Settings looked like it ended there (#9814).

use anyrender::PaintScene as _;
use blitz_dom::{Document as _, DocumentConfig};
use blitz_paint::paint_scene;
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use peniko::{Color, Fill, kurbo::Rect};

const W: u32 = 400;
const H: u32 = 80;
const HINT: &str = "Show a short native-language hint above difficult words.";
const TRUNCATE: &str = "width:150px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap";
/// An ellipsis shaped on its own (at a size of its own), not kerned with the text before it.
const DOTS: &str = "<span style='font-size:15.001px'>…</span>";
const CLAMP: &str = "width:150px; overflow:hidden; display:-webkit-box; \
    -webkit-box-orient:vertical; -webkit-line-clamp:";

fn document(body: &str) -> QjsDocument {
    let html = format!(
        "<!DOCTYPE html><html><body style='margin:0; font:15px/20px sans-serif'>{body}</body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(W, H, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    doc
}

/// The pixels painted for `body`, on white.
fn painted(body: &str) -> Vec<u8> {
    let mut doc = document(body);
    let mut surface =
        cairo::ImageSurface::create(cairo::Format::Rgb24, W as i32, H as i32).unwrap();
    let mut caches = anyrender_cairo::Caches::new();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = anyrender_cairo::CairoScene::new(cr, &mut caches);
        let all = Rect::new(0.0, 0.0, W as f64, H as f64);
        scene.fill(Fill::NonZero, Default::default(), Color::WHITE, None, &all);
        paint_scene(&mut scene, &mut doc.inner_mut(), 1.0, W, H, 0, 0);
    }
    surface.flush();
    surface.data().unwrap().to_vec()
}

fn width(text: &str) -> f64 {
    let doc = document(&format!(
        "<span id='s' style='white-space:pre'>{text}</span>"
    ));
    let d = doc.inner();
    let span = d.query_selector("#s").unwrap().unwrap();
    d.get_client_bounding_rect(span).unwrap().width
}

/// How much of `text` a 150 px wide line shows before its ellipsis: all that fits beside it.
fn fitting(text: &str) -> &str {
    let ends = text.char_indices().map(|(i, _)| i);
    let room = 150.0 - width("…");
    ends.map(|i| &text[..i])
        .take_while(|t| width(t) <= room)
        .last()
        .unwrap()
}

#[test]
fn truncated_text_ends_in_an_ellipsis() {
    let shown = fitting(HINT);
    assert!(shown.len() > 5 && shown.len() < 25, "{shown:?}");
    let expected = painted(&format!("<div style='white-space:pre'>{shown}{DOTS}</div>"));
    assert!(
        painted(&format!("<div style='{TRUNCATE}'>{HINT}</div>")) == expected,
        "{shown}…"
    );
    // the same text in an inline element of its own
    let nested = painted(&format!(
        "<div style='{TRUNCATE}'>Show <b style='font:inherit'>{}</b></div>",
        &HINT[5..]
    ));
    assert!(nested == expected, "{shown}… in two elements");
}

#[test]
fn a_clamped_line_ends_in_an_ellipsis() {
    for lines in [1, 2] {
        let plain = painted(&format!(
            "<div style='width:150px; height:{}px; overflow:hidden'>{HINT}</div>",
            lines * 20
        ));
        let clamped = painted(&format!("<div style='{CLAMP}{lines}'>{HINT}</div>"));
        let stride = clamped.len() / H as usize;
        let last = (lines - 1) * 20 * stride;
        assert!(
            clamped[..last] == plain[..last],
            "{lines}: the lines before the last are whole"
        );
        assert!(
            clamped[last..] != plain[last..],
            "{lines}: the last line ends in an ellipsis"
        );
    }
    let forced = painted(&format!("<div style='{CLAMP}1'>Word<br>Lens</div>"));
    assert!(
        forced == painted(&format!("<div>Word{DOTS}</div>")),
        "after a forced break"
    );
}

#[test]
fn text_that_fits_has_no_ellipsis() {
    let plain = painted("<div>Word Lens</div>");
    assert!(painted(&format!("<div style='{TRUNCATE}'>Word Lens</div>")) == plain);
    assert!(painted(&format!("<div style='{CLAMP}1'>Word Lens</div>")) == plain);
    // a box as wide as its text
    let fit = TRUNCATE.replace("width:150px", "display:inline-block");
    assert!(painted(&format!("<div style='{fit}'>Word Lens</div>")) == plain);
    // the overflow shows
    let visible = TRUNCATE.replace("overflow:hidden", "");
    let whole = painted(&format!("<div style='white-space:nowrap'>{HINT}</div>"));
    assert!(painted(&format!("<div style='{visible}'>{HINT}</div>")) == whole);
}

#[test]
fn right_to_left_text_is_cut_at_its_left() {
    let text = "إظهار تلميح قصير باللغة الأم فوق الكلمات الصعبة";
    let px = painted(&format!(
        "<div dir='rtl' style='{TRUNCATE}; margin:0'>{text}</div>"
    ));
    let clipped = TRUNCATE.replace("ellipsis", "clip");
    let plain = painted(&format!(
        "<div dir='rtl' style='{clipped}; margin:0'>{text}</div>"
    ));
    let differs: Vec<_> = (0..px.len() / 4)
        .filter(|&i| px[i * 4..i * 4 + 3] != plain[i * 4..i * 4 + 3])
        .map(|i| i % W as usize)
        .collect();
    let (first, last) = (differs.iter().min().unwrap(), differs.iter().max().unwrap());
    assert!(
        *first < 15 && *last < 45,
        "changed between {first} and {last} px"
    );
}

#[test]
fn a_box_past_the_cut_is_hidden() {
    let icon =
        "<span style='display:inline-block; width:12px; height:12px; background:red'></span>";
    let red = |px: &[u8]| px.chunks(4).filter(|p| p[..3] == [0, 0, 255]).count();
    let fits = painted(&format!("<div style='{TRUNCATE}'>{icon} {HINT}</div>"));
    assert_eq!(red(&fits), 144, "before the cut");
    let text = fitting(HINT);
    let past = painted(&format!("<div style='{TRUNCATE}'>{text}{icon}{HINT}</div>"));
    assert_eq!(red(&past), 0, "the ellipsis takes its place");
    let expected = painted(&format!("<div style='white-space:pre'>{text}{DOTS}</div>"));
    assert!(past == expected);
}

#[test]
fn an_underline_stops_at_the_cut() {
    let shown = fitting(HINT);
    let style = "text-decoration:underline";
    let cut = painted(&format!(
        "<div style='{TRUNCATE}'><span style='{style}'>{HINT}</span></div>"
    ));
    let expected = painted(&format!(
        "<div style='white-space:pre'><span style='{style}'>{shown}</span>{DOTS}</div>"
    ));
    // Kerning against the hidden letter moves the line's end by a fraction of a pixel.
    let off = cut
        .iter()
        .zip(&expected)
        .map(|(a, b)| a.abs_diff(*b))
        .max()
        .unwrap();
    assert!(off < 32, "{off}");
}
