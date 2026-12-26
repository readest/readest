//! A `<progress>` shows its value, as in browsers: daisyUI's `.progress` colours the track itself and
//! leaves the filled part to `::-webkit-progress-value`, in the bar's text colour. Blitz has no such
//! pseudo-element and drew the bare track, so an update's download looked stuck from start to end.

use anyrender::PaintScene as _;
use blitz_dom::{Document as _, DocumentConfig};
use blitz_paint::paint_scene;
use blitz_qjs_script::QjsDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use peniko::{Color, Fill, kurbo::Rect};

const TRACK: (u8, u8, u8) = (0, 255, 0);
const VALUE: (u8, u8, u8) = (255, 0, 0);

/// The colours at 10, 30, 50, 70 and 90 of a 100px bar with these attributes, halfway down.
fn bar(attrs: &str) -> [(u8, u8, u8); 5] {
    let html = format!(
        "<!DOCTYPE html><html><head><style>
         progress {{ appearance: none; display: block; width: 100px; height: 20px; overflow: hidden;
                    border-radius: 8px; background: lime; color: red }}
         </style></head><body style='margin: 0'><progress {attrs}></progress></body></html>"
    );
    let config = DocumentConfig {
        viewport: Some(Viewport::new(200, 100, 1.0, ColorScheme::Light)),
        ..DocumentConfig::default()
    };
    let mut doc = QjsDocument::from_html(&html, config);
    doc.inner_mut().resolve(0.0);
    let mut surface = cairo::ImageSurface::create(cairo::Format::Rgb24, 200, 100).unwrap();
    let mut caches = anyrender_cairo::Caches::new();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = anyrender_cairo::CairoScene::new(cr, &mut caches);
        let all = Rect::new(0.0, 0.0, 200.0, 100.0);
        scene.fill(Fill::NonZero, Default::default(), Color::WHITE, None, &all);
        paint_scene(&mut scene, &mut doc.inner_mut(), 1.0, 200, 100, 0, 0);
    }
    surface.flush();
    let stride = surface.stride() as usize;
    let data = surface.data().unwrap();
    [10, 30, 50, 70, 90].map(|x| {
        let p = &data[10 * stride + x * 4..];
        (p[2], p[1], p[0])
    })
}

#[test]
fn a_progress_bar_is_filled_up_to_its_value() {
    assert_eq!(bar("value=0 max=100"), [TRACK; 5]);
    assert_eq!(bar("value=40 max=100"), [VALUE, VALUE, TRACK, TRACK, TRACK]);
    assert_eq!(bar("value=100 max=100"), [VALUE; 5]);
    assert_eq!(
        bar("value=0.4"),
        [VALUE, VALUE, TRACK, TRACK, TRACK],
        "max is 1 unless given"
    );
}

#[test]
fn a_progress_bar_fills_from_the_right_in_right_to_left_text() {
    assert_eq!(
        bar("value=40 max=100 dir=rtl"),
        [TRACK, TRACK, TRACK, VALUE, VALUE]
    );
}

#[test]
fn a_progress_bar_without_a_value_is_a_bare_track() {
    assert_eq!(bar("max=100"), [TRACK; 5]);
}
