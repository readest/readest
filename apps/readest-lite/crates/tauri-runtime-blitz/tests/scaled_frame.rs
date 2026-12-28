//! An iframe scaled with `transform: scale()` draws its document at that scale. foliate-js sizes
//! a fixed-layout page (a comic's, a pre-paginated EPUB's) by scaling its iframe to the window:
//! Blitz kept only the transform's translation and drew every such page at its natural size, in
//! the top-left corner of the space it was given.

use anyrender::PaintScene as _;
use blitz_dom::{Document as _, DocumentConfig};
use blitz_paint::paint_scene;
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use peniko::{Color, Fill, kurbo::Rect};

const W: u32 = 200;
const H: u32 = 100;

/// The green channel of `html`'s pixels, `W` a row.
fn draw(html: &str) -> Vec<u8> {
    let config = DocumentConfig {
        viewport: Some(Viewport::new(W, H, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(html, config);
    doc.inner_mut().resolve(0.0);
    let mut surface =
        cairo::ImageSurface::create(cairo::Format::Rgb24, W as i32, H as i32).unwrap();
    let mut caches = anyrender_cairo::Caches::new();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = anyrender_cairo::CairoScene::new(cr, &mut caches);
        let all = Rect::new(0.0, 0.0, f64::from(W), f64::from(H));
        scene.fill(Fill::NonZero, Default::default(), Color::WHITE, None, &all);
        paint_scene(&mut scene, &mut doc.inner_mut(), 1.0, W, H, 0, 0);
    }
    surface.flush();
    let stride = surface.stride() as usize;
    let data = surface.data().unwrap();
    data.chunks(stride)
        .flat_map(|row| row[..W as usize * 4].chunks(4).map(|px| px[1]))
        .collect()
}

#[test]
fn a_scaled_iframe_draws_its_document_scaled() {
    // A 50x40 frame at x 10, scaled 2x from its top left: its document's black left half
    // (25x40) covers 10-60 x 0-80 of the page.
    let luma = draw(
        "<!DOCTYPE html><html><body style='margin: 0; padding-left: 10px'>\
        <iframe style='display: block; border: 0; width: 50px; height: 40px; \
          transform: scale(2); transform-origin: top left' \
          srcdoc=\"<body style='margin: 0'><div style='width: 25px; height: 40px; background: black'></div></body>\">\
        </iframe></body></html>",
    );
    assert_eq!(
        [(5, 10), (12, 2), (55, 40), (58, 75), (65, 40), (30, 85)]
            .map(|(x, y)| luma[y * W as usize + x]),
        [255, 0, 0, 0, 255, 255]
    );
}

// The boxes of such a page shrank and its text did not: in a fixed-layout EPUB with real text the
// letters were as large as on an unscaled page, and ran out of their lines.
#[test]
fn a_scaled_iframe_draws_its_text_scaled() {
    for content in [
        "<p>Text</p>",
        "<ol style='padding-left: 60px'><li>&nbsp;</li></ol>",
        "<input value='Text'>",
        "<input placeholder='Text'>",
    ] {
        // The box around what is drawn: left, top, right, bottom.
        let ink = |scale: f64| {
            let luma = draw(&format!(
                "<!DOCTYPE html><html><body style='margin: 0'>\
                <iframe style='display: block; border: 0; width: 200px; height: 100px; \
                  transform: scale({scale}); transform-origin: top left' \
                  srcdoc=\"<style>* {{ margin: 0; border: 0; padding: 0; font: 40px serif }}</style>\
                  <body>{content}</body>\"></iframe></body></html>"
            ));
            let (xs, ys): (Vec<_>, Vec<_>) = (0..luma.len())
                .filter(|i| luma[*i] < 200)
                .map(|i| ((i % W as usize) as f64, (i / W as usize) as f64))
                .unzip();
            let ends = |v: &[f64]| {
                let ends = v
                    .iter()
                    .fold((f64::MAX, f64::MIN), |(a, b), x| (a.min(*x), b.max(*x)));
                assert!(ends.0 <= ends.1, "{content} drew nothing");
                ends
            };
            let ((l, r), (t, b)) = (ends(&xs), ends(&ys));
            [l, t, r, b]
        };
        let (full, half) = (ink(1.0), ink(0.5));
        assert!(
            full.iter()
                .zip(half)
                .all(|(f, h)| (f / 2.0 - h).abs() <= 1.5),
            "{content}: {full:?} at full size, {half:?} at half"
        );
    }
}
