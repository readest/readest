//! An image's cairo surfaces live only as long as the image: a page's images go with their
//! document, and a large image drawn smaller keeps only its shrunk copy. On a Kindle a 1413x2475
//! title page is 14 MB as a surface, next to its document's 14 MB of decoded pixels.

use anyrender::PaintScene as _;
use anyrender_cairo::{Caches, CairoScene};
use peniko::{
    Blob, Extend, ImageAlphaType, ImageBrush, ImageData, ImageFormat,
    kurbo::{Affine, Rect},
};

/// The cover of the test EPUB on a Kindle Voyage page: 1227 px wide drawn 712 px wide.
const SCALE: f64 = 712.0 / 1227.0;
const N: u32 = 2400;

/// An NxN opaque RGBA image with detail at every pixel.
fn image() -> ImageData {
    let mut px = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            px.extend_from_slice(&[
                (x * 7 % 256) as u8,
                (y * 13 % 256) as u8,
                ((x ^ y) % 256) as u8,
                255,
            ]);
        }
    }
    ImageData {
        data: Blob::new(std::sync::Arc::new(px)),
        format: ImageFormat::Rgba8,
        alpha_type: ImageAlphaType::Alpha,
        width: N,
        height: N,
    }
}

/// `img` as Blitz decodes images: BGRA, each colour premultiplied by its alpha as cairo's
/// conversion does it, (c * a + 127) / 255.
fn as_blitz_decodes(img: &ImageData) -> ImageData {
    let mut px = img.data.data().to_vec();
    for p in px.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
        let a = u16::from(p[3]);
        for c in &mut p[..3] {
            *c = ((u16::from(*c) * a + 127) / 255) as u8;
        }
    }
    ImageData {
        data: Blob::new(std::sync::Arc::new(px)),
        format: ImageFormat::Bgra8,
        alpha_type: ImageAlphaType::AlphaPremultiplied,
        width: img.width,
        height: img.height,
    }
}

/// A 1220x1220 frame with `img` (if any) drawn at SCALE at `at`, as Blitz draws an <img>.
fn frame(caches: &mut Caches, img: Option<&ImageData>, at: (f64, f64)) -> Vec<u8> {
    draw(caches, img, at, SCALE)
}

fn draw(caches: &mut Caches, img: Option<&ImageData>, at: (f64, f64), scale: f64) -> Vec<u8> {
    let mut surface = cairo::ImageSurface::create(cairo::Format::Rgb24, 1220, 1220).unwrap();
    {
        let cr = cairo::Context::new(&surface).unwrap();
        let mut scene = CairoScene::new(cr, caches);
        scene.fill(
            peniko::Fill::NonZero,
            Affine::IDENTITY,
            peniko::Color::WHITE,
            None,
            &Rect::new(0.0, 0.0, 1220.0, 1220.0),
        );
        if let Some(img) = img {
            scene.draw_image(
                ImageBrush::new(img.clone())
                    .with_extend(Extend::Repeat)
                    .as_ref(),
                Affine::translate(at) * Affine::scale(scale),
            );
        }
    }
    surface.flush();
    surface.data().unwrap().to_vec()
}

#[test]
fn an_images_surfaces_go_with_the_image() {
    let mut caches = Caches::new();
    let img = image();
    frame(&mut caches, Some(&img), (10.0, 20.0));
    assert!(caches.image_kb().0 > 0);
    // Its document went: the next frame holds nothing for it.
    drop(img);
    frame(&mut caches, None, (0.0, 0.0));
    assert_eq!(
        caches.image_kb().0,
        0,
        "KB of surfaces still held for an image that is gone"
    );
}

#[test]
fn a_shrunk_image_keeps_only_its_shrunk_copy() {
    let mut caches = Caches::new();
    let img = image();
    frame(&mut caches, Some(&img), (10.0, 20.0));
    let shrunk_kb = (N as f64 * SCALE).ceil().powi(2) as usize * 4 / 1024;
    let held = caches.image_kb().0;
    assert!(
        held <= shrunk_kb + 64,
        "{held} KB held for a {shrunk_kb} KB shrunk copy of a {} KB image",
        N * N * 4 / 1024
    );
}

#[test]
fn a_shrunk_image_moved_draws_as_a_fresh_one() {
    // The first copy was made at (10, 20); a fraction of a pixel away it is made again, from
    // the image's pixels.
    let mut caches = Caches::new();
    let img = image();
    frame(&mut caches, Some(&img), (10.0, 20.0));
    let moved = frame(&mut caches, Some(&img), (10.5, 20.25));
    assert!(moved == frame(&mut Caches::new(), Some(&img), (10.5, 20.25)));
}

#[test]
fn an_image_as_blitz_decodes_it_is_drawn_from_its_own_pixels() {
    // Its pixels are cairo's ARGB32 already: drawn at its size it holds nothing more, and shrunk
    // (twice: moved by a fraction of a pixel) it holds only its shrunk copy. Converted, it held a
    // full-size surface as large as its pixels, for good once shrunk a second time (zooming a
    // cover in the image viewer).
    let mut caches = Caches::new();
    let img = as_blitz_decodes(&image());
    draw(&mut caches, Some(&img), (10.0, 20.0), 1.0);
    assert_eq!(
        caches.image_kb().0,
        0,
        "KB held for an image drawn at its own size"
    );
    frame(&mut caches, Some(&img), (10.0, 20.0));
    frame(&mut caches, Some(&img), (10.5, 20.25));
    let shrunk_kb = (N as f64 * SCALE).ceil().powi(2) as usize * 4 / 1024;
    let held = caches.image_kb().0;
    assert!(
        held <= shrunk_kb + 64,
        "{held} KB held for a {shrunk_kb} KB shrunk copy of a {} KB image",
        N * N * 4 / 1024
    );
}

#[test]
fn an_image_as_blitz_decodes_it_draws_as_its_rgba() {
    // Every alpha, so the premultiplied colours are checked too.
    let mut rgba = image();
    let mut px = rgba.data.data().to_vec();
    for (i, p) in px.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        p[3] = (i % 251) as u8;
    }
    rgba.data = Blob::new(std::sync::Arc::new(px));
    let blitz = as_blitz_decodes(&rgba);
    for scale in [1.0, SCALE] {
        let ours = draw(&mut Caches::new(), Some(&blitz), (10.0, 20.0), scale);
        let converted = draw(&mut Caches::new(), Some(&rgba), (10.0, 20.0), scale);
        assert!(ours == converted, "drawn at {scale} unlike the RGBA image");
    }
}

#[test]
fn an_images_pixels_go_with_its_document() {
    // A surface that reads the pixels keeps them while cairo may read them, not after.
    let mut caches = Caches::new();
    let img = as_blitz_decodes(&image());
    let pixels = img.data.downgrade();
    draw(&mut caches, Some(&img), (10.0, 20.0), 1.0);
    frame(&mut caches, Some(&img), (10.0, 20.0));
    drop(img);
    frame(&mut caches, None, (0.0, 0.0));
    assert!(pixels.upgrade().is_none(), "the image's pixels outlived it");
}
