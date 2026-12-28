//! A hinted glyph can be a row taller than its outline. When a part of the page is drawn again, as
//! where a selection closed, the glyphs that reach out of that part keep their top row.

use anyrender::{Glyph, PaintScene as _};
use anyrender_cairo::{Caches, CairoScene};
use peniko::{Blob, Color, Fill, FontData, kurbo::{Affine, Rect}};

const W: usize = 200;
const H: usize = 60;
const CLIP: usize = 60;

/// The columns of a hinted "abab" left of `CLIP`, drawn whole or in a clip that ends there.
fn drawn(size: f32, clip: bool) -> Vec<u8> {
    let font = include_bytes!("../../tauri-runtime-blitz/tests/fixtures/fallback/DejaVuSerif-ab.ttf");
    let font = FontData::new(Blob::new(std::sync::Arc::new(font.to_vec())), 0);
    let mut surface = cairo::ImageSurface::create(cairo::Format::Rgb24, W as i32, H as i32).unwrap();
    let mut caches = Caches::new();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = CairoScene::new(cr, &mut caches);
        let page = Rect::new(0.0, 0.0, W as f64, H as f64);
        scene.fill(Fill::NonZero, Affine::IDENTITY, Color::WHITE, None, &page);
        if clip {
            let part = Rect::new(0.0, 0.0, CLIP as f64, H as f64);
            scene.push_clip_layer(Fill::NonZero, Affine::IDENTITY, &part);
        }
        let glyphs = [(1, 5.0), (2, 27.3), (1, 49.6), (2, 71.0)].map(|(id, x)| Glyph { id, x, y: 45.0 });
        scene.draw_glyphs(
            &font,
            size,
            true,
            &[],
            Default::default(),
            Fill::NonZero,
            Color::BLACK,
            1.0,
            Affine::IDENTITY,
            None,
            glyphs.into_iter(),
        );
        if clip {
            scene.pop_layer();
        }
    }
    surface.flush();
    surface.data().unwrap().chunks(W * 4).flat_map(|row| row[..CLIP * 4].to_vec()).collect()
}

#[test]
fn a_clip_through_the_text_takes_no_row_off_a_hinted_glyph() {
    let sizes = (24..100).map(|n| n as f32 / 2.0);
    let cut: Vec<_> = sizes.filter(|&s| drawn(s, true) != drawn(s, false)).collect();
    assert!(cut.is_empty(), "cut at these font sizes: {cut:?}");
}
