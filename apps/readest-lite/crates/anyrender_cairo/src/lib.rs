//! An `anyrender::PaintScene` on cairo (pixman underneath, which has armv7 NEON paths that
//! vello_cpu's fearless_simd lacks). Glyphs go through cairo's FreeType font face, so cairo's
//! glyph cache and pixman's glyph compositing do the text. Font faces and image surfaces are
//! cached across pages by blob id, as a reader app would keep them.
//!
//! Left out (prototype): filters and backdrop filters, box-shadow blur (drawn unblurred), sweep
//! gradients (first stop), non-sRGB gradient interpolation.

use std::{collections::HashMap, ffi::c_void, sync::Arc};

use anyrender::{Filter, Glyph, NormalizedCoord, Paint, PaintRef, PaintScene, RenderContext};
use cairo::{
    Context, Extend as CExtend, FillRule, Format, ImageSurface, LineCap, LineJoin, Matrix, Operator,
};
use peniko::{
    BlendMode, Color, Compose, Extend, Fill, FontData, GradientKind, ImageAlphaType, ImageFormat,
    ImageQuality, Mix, StyleRef, WeakBlob,
    kurbo::{Affine, Cap, Join, PathEl, Rect, Shape, Stroke},
};

const TOLERANCE: f64 = 0.1;

#[link(name = "freetype")]
unsafe extern "C" {
    fn FT_Init_FreeType(lib: *mut *mut c_void) -> i32;
    fn FT_New_Memory_Face(
        lib: *mut c_void,
        data: *const u8,
        len: std::ffi::c_long,
        index: std::ffi::c_long,
        face: *mut *mut c_void,
    ) -> i32;
    fn FT_Set_Var_Blend_Coordinates(face: *mut c_void, num_coords: u32, coords: *const std::ffi::c_long) -> i32;
    fn cairo_ft_font_face_create_for_ft_face(
        face: *mut c_void,
        load_flags: i32,
    ) -> *mut cairo::ffi::cairo_font_face_t;
    fn cairo_ft_font_face_set_synthesize(face: *mut cairo::ffi::cairo_font_face_t, flags: u32);
}

/// A second owner of `face`. Not `FontFace::clone`: without cairo-rs's `use_glib` feature (0.22.9)
/// that clone skips `cairo_font_face_reference`, so dropping a clone frees the cached face.
fn share(face: &cairo::FontFace) -> cairo::FontFace {
    // SAFETY: takes the reference that `from_raw_full` then owns.
    unsafe {
        cairo::ffi::cairo_font_face_reference(face.to_raw_none());
        cairo::FontFace::from_raw_full(face.to_raw_none())
    }
}

/// What outlives a page: font faces (with the blob their FT_Face reads) and image surfaces.
pub struct Caches {
    ft: *mut c_void,
    /// By font, index, synthetic bold and variation coordinates (trailing defaults dropped).
    fonts: HashMap<(u64, u32, bool, Vec<NormalizedCoord>), (cairo::FontFace, peniko::Blob<u8>)>,
    /// By the id of the image's pixels.
    images: HashMap<u64, Image>,
}

/// An image drawn before: its pixels (held by its document), as a cairo surface and as its last
/// shrunk copy (see [`Caches::shrunk`]), with the matrix that copy was made for.
struct Image {
    pixels: WeakBlob<u8>,
    full: Option<ImageSurface>,
    shrunk: Option<([f64; 4], cairo::Filter, CExtend, ImageSurface)>,
}

fn surface_kb(s: &ImageSurface) -> usize {
    s.stride() as usize * s.height() as usize / 1024
}

impl Default for Caches {
    fn default() -> Self {
        Self::new()
    }
}

impl Caches {
    pub fn new() -> Caches {
        let mut ft = std::ptr::null_mut();
        // SAFETY: one FreeType library for the process.
        assert_eq!(unsafe { FT_Init_FreeType(&mut ft) }, 0, "FreeType");
        Caches {
            ft,
            fonts: HashMap::new(),
            images: HashMap::new(),
        }
    }

    /// Kilobytes of image surfaces held, of those the ones whose image is gone, and the decoded
    /// pixels of the images still alive (their documents' own copies).
    pub fn image_kb(&self) -> (usize, usize, usize) {
        let (mut held, mut gone, mut pixels) = (0, 0, 0);
        for i in self.images.values() {
            let kb = i.full.as_ref().map_or(0, surface_kb)
                + i.shrunk.as_ref().map_or(0, |(.., s)| surface_kb(s));
            held += kb;
            match i.pixels.upgrade() {
                Some(p) => pixels += p.len() / 1024,
                None => gone += kb,
            }
        }
        (held, gone, pixels)
    }

    /// A face of `font` at variation coordinates `coords` (normalized, after `avar`: as shaping
    /// used them), each set of coordinates its own FT_Face.
    fn font(&mut self, font: &FontData, bold: bool, coords: &[NormalizedCoord]) -> Option<cairo::FontFace> {
        let coords = &coords[..coords.iter().rposition(|&c| c != 0).map_or(0, |i| i + 1)];
        // By content: each chapter document hands over the same font files as new blobs.
        let bytes = font.data.data();
        let key = {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            bytes[..bytes.len().min(4096)].hash(&mut h);
            bytes[bytes.len().saturating_sub(4096)..].hash(&mut h);
            (h.finish() ^ bytes.len() as u64, font.index, bold, coords.to_vec())
        };
        if let Some((face, _)) = self.fonts.get(&key) {
            return Some(share(face));
        }
        let mut ft_face = std::ptr::null_mut();
        // SAFETY: the blob is kept alive in the cache entry next to the face reading it.
        let face = unsafe {
            if FT_New_Memory_Face(
                self.ft,
                bytes.as_ptr(),
                bytes.len() as _,
                font.index as _,
                &mut ft_face,
            ) != 0
            {
                return None;
            }
            if !coords.is_empty() {
                // F2Dot14 to FreeType's 16.16
                let fixed: Vec<std::ffi::c_long> = coords.iter().map(|&c| std::ffi::c_long::from(c) << 2).collect();
                FT_Set_Var_Blend_Coordinates(ft_face, fixed.len() as u32, fixed.as_ptr());
            }
            let raw = cairo_ft_font_face_create_for_ft_face(ft_face, 0);
            if bold {
                cairo_ft_font_face_set_synthesize(raw, 1); // CAIRO_FT_SYNTHESIZE_BOLD
            }
            cairo::FontFace::from_raw_full(raw)
        };
        self.fonts.insert(key, (share(&face), font.data.clone()));
        Some(face)
    }

    fn image(&mut self, img: &peniko::ImageData) -> Option<ImageSurface> {
        if let Some(s) = in_place(img) {
            return Some(s);
        }
        if let Some(s) = self
            .images
            .get(&img.data.id())
            .and_then(|i| i.full.as_ref())
        {
            return Some(s.clone());
        }
        let (w, h) = (img.width as i32, img.height as i32);
        let mut s = ImageSurface::create(Format::ARgb32, w, h).ok()?;
        let stride = s.stride() as usize;
        {
            let mut out = s.data().ok()?;
            let src = img.data.data();
            for y in 0..h as usize {
                for x in 0..w as usize {
                    let i = (y * w as usize + x) * 4;
                    let (r, g, b, a) = match img.format {
                        ImageFormat::Rgba8 => (src[i], src[i + 1], src[i + 2], src[i + 3]),
                        _ => (src[i + 2], src[i + 1], src[i], src[i + 3]),
                    };
                    let pm = |c: u8| match img.alpha_type {
                        ImageAlphaType::Alpha => ((u16::from(c) * u16::from(a) + 127) / 255) as u8,
                        _ => c,
                    };
                    // cairo ARGB32: native-endian u32, premultiplied.
                    let v = u32::from(a) << 24
                        | u32::from(pm(r)) << 16
                        | u32::from(pm(g)) << 8
                        | u32::from(pm(b));
                    out[y * stride + x * 4..y * stride + x * 4 + 4]
                        .copy_from_slice(&v.to_ne_bytes());
                }
            }
        }
        s.mark_dirty();
        self.images
            .entry(img.data.id())
            .or_insert_with(|| Image {
                pixels: img.data.downgrade(),
                full: None,
                shrunk: None,
            })
            .full = Some(s.clone());
        Some(s)
    }

    /// `img` as `m` (image to device) draws it with `filter` and `extend`, rendered into device
    /// pixels from the whole pixel `(x, y)` returned with it: the same pixels, made once. Only for
    /// a shrink along the axes, which cairo's Good and Best filters do by convolution on every
    /// frame (~600 ms for a book cover on a Kindle); the copy is then composited 1:1.
    fn shrunk(
        &mut self,
        img: &peniko::ImageData,
        m: Matrix,
        filter: cairo::Filter,
        extend: CExtend,
    ) -> Option<(ImageSurface, f64, f64)> {
        let (sx, sy) = (m.xx(), m.yy());
        if filter == cairo::Filter::Fast
            || m.yx() != 0.0
            || m.xy() != 0.0
            || !(sx > 0.0 && sy > 0.0)
            || (sx >= 1.0 && sy >= 1.0)
        {
            return None;
        }
        let (x, y) = (m.x0().floor(), m.y0().floor());
        let key = [sx, sy, m.x0() - x, m.y0() - y];
        let id = img.data.id();
        if let Some((k, f, e, s)) = self.images.get(&id).and_then(|i| i.shrunk.as_ref())
            && (*k, *f, *e) == (key, filter, extend)
        {
            return Some((s.clone(), x, y));
        }
        let src = self.image(img)?;
        let w = (key[2] + f64::from(src.width()) * sx).ceil().max(1.0) as i32;
        let h = (key[3] + f64::from(src.height()) * sy).ceil().max(1.0) as i32;
        let out = ImageSurface::create(Format::ARgb32, w, h).ok()?;
        {
            let cr = Context::new(&out).ok()?;
            cr.translate(key[2], key[3]);
            cr.scale(sx, sy);
            let p = cairo::SurfacePattern::create(&src);
            p.set_filter(filter);
            p.set_extend(extend);
            cr.set_source(&p).ok()?;
            cr.set_operator(Operator::Source);
            cr.paint().ok()?;
        }
        out.flush();
        let i = self.images.entry(id).or_insert_with(|| Image {
            pixels: img.data.downgrade(),
            full: None,
            shrunk: None,
        });
        // The copy stands in for the image's surface, as large as its pixels (14 MB for a
        // 1413x2475 title page). An image shrunk again (moved by a fraction of a pixel, resized)
        // keeps it, so as not to convert it each time.
        if i.shrunk.is_none() {
            i.full = None;
        }
        i.shrunk = Some((key, filter, extend, out.clone()));
        Some((out, x, y))
    }
}

/// The pixels a surface made by [`in_place`] reads, kept alive with it.
static PIXELS: cairo::UserDataKey<peniko::Blob<u8>> = cairo::UserDataKey::new();

/// `img` as a surface that reads its pixels where they are, if they are cairo's ARGB32 already:
/// premultiplied BGRA (as Blitz decodes images) on a little-endian CPU. Nothing is converted, and
/// nothing is kept: the surface holds the pixels only while cairo may read them.
fn in_place(img: &peniko::ImageData) -> Option<ImageSurface> {
    if cfg!(target_endian = "big")
        || img.format != ImageFormat::Bgra8
        || img.alpha_type != ImageAlphaType::AlphaPremultiplied
    {
        return None;
    }
    let stride = Format::ARgb32.stride_for_width(img.width).ok()?;
    let pixels = img.data.data();
    if pixels.len() < stride as usize * img.height as usize {
        return None;
    }
    // SAFETY: the blob is the surface's user data, so the pixels live as long as it does; and
    // cairo only reads a surface it paints from (no context draws into this one).
    let s = unsafe {
        ImageSurface::create_for_data_unsafe(
            pixels.as_ptr().cast_mut(),
            Format::ARgb32,
            img.width as i32,
            img.height as i32,
            stride,
        )
    }
    .ok()?;
    s.set_user_data(&PIXELS, std::rc::Rc::new(img.data.clone()))
        .ok()?;
    Some(s)
}

/// A glyph run's font size and glyph transform as cairo's font matrix.
fn font_matrix(size: f32, glyph_transform: Option<Affine>) -> Matrix {
    let s = f64::from(size);
    let size = Matrix::new(s, 0.0, 0.0, s, 0.0, 0.0);
    match glyph_transform {
        Some(g) => Matrix::multiply(&size, &CairoScene::matrix(g)),
        None => size,
    }
}

fn font_options(hint: bool) -> cairo::FontOptions {
    let mut opts = cairo::FontOptions::new().unwrap();
    opts.set_antialias(cairo::Antialias::Gray);
    opts.set_hint_style(if hint {
        cairo::HintStyle::Slight
    } else {
        cairo::HintStyle::None
    });
    // Without them cairo takes the box of a hinted glyph from its outline, which can be a row lower:
    // drawn in a clip, the glyph lost its top row.
    opts.set_hint_metrics(if hint {
        cairo::HintMetrics::On
    } else {
        cairo::HintMetrics::Off
    });
    opts
}

fn cairo_glyphs(glyphs: impl Iterator<Item = Glyph>) -> Vec<cairo::Glyph> {
    glyphs
        .map(|g| cairo::Glyph::new(u64::from(g.id) as _, f64::from(g.x), f64::from(g.y)))
        .collect()
}

impl Caches {
    /// The box of device pixels a glyph run inks, from cairo's own glyph extents: `None` when it
    /// inks none (or its font doesn't load, when it draws nothing).
    pub fn glyph_box(&mut self, run: &anyrender::recording::GlyphRunCommand) -> Option<Rect> {
        let bold = run.embolden.x > 0.0 || run.embolden.y > 0.0;
        let face = self.font(&run.font_data, bold, &run.normalized_coords)?;
        let font = cairo::ScaledFont::new(
            &face,
            &font_matrix(run.font_size, run.glyph_transform),
            &CairoScene::matrix(run.transform),
            &font_options(run.hint),
        )
        .ok()?;
        let glyphs = cairo_glyphs(run.glyphs.iter().copied());
        let e = font.glyph_extents(&glyphs);
        if e.width() <= 0.0 || e.height() <= 0.0 {
            return None;
        }
        // stroked, it takes the line join and miter limit the last stroke left: anywhere
        if let peniko::Style::Stroke(_) = &run.style {
            let inf = f64::INFINITY;
            return Some(Rect::new(-inf, -inf, inf, inf));
        }
        // the bearings are from the first glyph's origin
        let (x, y) = (glyphs[0].x() + e.x_bearing(), glyphs[0].y() + e.y_bearing());
        let ink = Rect::new(x, y, x + e.width(), y + e.height());
        Some(run.transform.transform_rect_bbox(ink))
    }
}

pub struct CairoScene<'a> {
    pub cr: Context,
    pub caches: &'a mut Caches,
    /// Per pushed layer: whether it opened a group (alpha/blend), and its blend operator.
    layers: Vec<Option<(f32, Operator)>>,
}

impl<'a> CairoScene<'a> {
    pub fn new(cr: Context, caches: &'a mut Caches) -> Self {
        // An image's pixels go with its document, and its surfaces with them.
        caches.images.retain(|_, i| i.pixels.upgrade().is_some());
        CairoScene {
            cr,
            caches,
            layers: Vec::new(),
        }
    }

    fn matrix(a: Affine) -> Matrix {
        let [xx, yx, xy, yy, x0, y0] = a.as_coeffs();
        Matrix::new(xx, yx, xy, yy, x0, y0)
    }

    fn path(&self, shape: &impl Shape) {
        let cr = &self.cr;
        cr.new_path();
        if let Some(r) = shape.as_rect() {
            cr.rectangle(r.x0, r.y0, r.width(), r.height());
            return;
        }
        let mut last = (0.0, 0.0);
        for el in shape.path_elements(TOLERANCE) {
            match el {
                PathEl::MoveTo(p) => {
                    cr.move_to(p.x, p.y);
                    last = (p.x, p.y);
                }
                PathEl::LineTo(p) => {
                    cr.line_to(p.x, p.y);
                    last = (p.x, p.y);
                }
                PathEl::QuadTo(c, p) => {
                    let (x0, y0) = last;
                    cr.curve_to(
                        x0 + 2.0 / 3.0 * (c.x - x0),
                        y0 + 2.0 / 3.0 * (c.y - y0),
                        p.x + 2.0 / 3.0 * (c.x - p.x),
                        p.y + 2.0 / 3.0 * (c.y - p.y),
                        p.x,
                        p.y,
                    );
                    last = (p.x, p.y);
                }
                PathEl::CurveTo(c1, c2, p) => {
                    cr.curve_to(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
                    last = (p.x, p.y);
                }
                PathEl::ClosePath => cr.close_path(),
            }
        }
    }

    fn fill_rule(fill: Fill) -> FillRule {
        match fill {
            Fill::NonZero => FillRule::Winding,
            Fill::EvenOdd => FillRule::EvenOdd,
        }
    }

    fn rgba(c: Color) -> (f64, f64, f64, f64) {
        let [r, g, b, a] = c.components;
        (f64::from(r), f64::from(g), f64::from(b), f64::from(a))
    }

    fn extend(e: Extend) -> CExtend {
        match e {
            Extend::Pad => CExtend::Pad,
            Extend::Repeat => CExtend::Repeat,
            Extend::Reflect => CExtend::Reflect,
        }
    }

    /// Sets the source; returns false when there is nothing to draw. `own_rect`: an image is
    /// drawn in exactly its own rect (an `<img>`), not tiled, so a shrunk copy can stand in.
    fn source(
        &mut self,
        paint: PaintRef<'_>,
        brush_transform: Option<Affine>,
        own_rect: bool,
    ) -> bool {
        let bt = brush_transform.map(|t| Self::matrix(t.inverse()));
        match paint {
            Paint::Solid(c) => {
                let (r, g, b, a) = Self::rgba(c);
                self.cr.set_source_rgba(r, g, b, a);
                a > 0.0
            }
            Paint::Gradient(gr) => {
                let stops = |p: &cairo::Gradient| {
                    for s in gr.stops.iter() {
                        let (r, g, b, a) = Self::rgba(s.color.to_alpha_color());
                        p.add_color_stop_rgba(f64::from(s.offset), r, g, b, a);
                    }
                    p.set_extend(Self::extend(gr.extend));
                    if let Some(m) = bt {
                        p.set_matrix(m);
                    }
                };
                match &gr.kind {
                    GradientKind::Linear(l) => {
                        let p = cairo::LinearGradient::new(l.start.x, l.start.y, l.end.x, l.end.y);
                        stops(&p);
                        let _ = self.cr.set_source(&p);
                    }
                    GradientKind::Radial(r) => {
                        let p = cairo::RadialGradient::new(
                            r.start_center.x,
                            r.start_center.y,
                            f64::from(r.start_radius),
                            r.end_center.x,
                            r.end_center.y,
                            f64::from(r.end_radius),
                        );
                        stops(&p);
                        let _ = self.cr.set_source(&p);
                    }
                    GradientKind::Sweep(_) => {
                        let Some(s) = gr.stops.first() else {
                            return false;
                        };
                        let (r, g, b, a) = Self::rgba(s.color.to_alpha_color());
                        self.cr.set_source_rgba(r, g, b, a);
                    }
                }
                true
            }
            Paint::Image(img) => {
                let filter = match img.sampler.quality {
                    ImageQuality::Low => cairo::Filter::Fast,
                    ImageQuality::Medium => cairo::Filter::Good,
                    ImageQuality::High => cairo::Filter::Best,
                };
                let ctm = self.cr.matrix();
                let to_device =
                    brush_transform.map_or(ctm, |t| Matrix::multiply(&Self::matrix(t), &ctm));
                let extend = Self::extend(img.sampler.x_extend);
                let shrunk = own_rect
                    .then(|| self.caches.shrunk(img.image, to_device, filter, extend))
                    .flatten();
                let p = if let Some((copy, x, y)) = shrunk {
                    // User space to device pixels, then to the copy's.
                    let p = cairo::SurfacePattern::create(&copy);
                    p.set_extend(CExtend::Pad);
                    p.set_filter(cairo::Filter::Fast);
                    p.set_matrix(Matrix::multiply(
                        &ctm,
                        &Matrix::new(1.0, 0.0, 0.0, 1.0, -x, -y),
                    ));
                    p
                } else {
                    let Some(surface) = self.caches.image(img.image) else {
                        return false;
                    };
                    let p = cairo::SurfacePattern::create(&surface);
                    p.set_extend(extend);
                    p.set_filter(filter);
                    if let Some(m) = bt {
                        p.set_matrix(m);
                    }
                    p
                };
                let _ = self.cr.set_source(&p);
                img.sampler.alpha > 0.0
            }
            Paint::Resource(_) | Paint::Custom(_) => false,
        }
    }

    fn operator(blend: BlendMode) -> Operator {
        match blend.mix {
            Mix::Multiply => Operator::Multiply,
            Mix::Screen => Operator::Screen,
            Mix::Overlay => Operator::Overlay,
            Mix::Darken => Operator::Darken,
            Mix::Lighten => Operator::Lighten,
            Mix::Difference => Operator::Difference,
            Mix::Exclusion => Operator::Exclusion,
            _ => match blend.compose {
                Compose::Clear => Operator::Clear,
                Compose::Copy => Operator::Source,
                Compose::SrcIn => Operator::In,
                Compose::DestIn => Operator::DestIn,
                Compose::SrcOut => Operator::Out,
                Compose::DestOut => Operator::DestOut,
                _ => Operator::Over,
            },
        }
    }
}

impl RenderContext for CairoScene<'_> {}

impl PaintScene for CairoScene<'_> {
    fn reset(&mut self) {
        while !self.layers.is_empty() {
            self.pop_layer();
        }
    }

    fn push_layer(
        &mut self,
        fill: Fill,
        blend: impl Into<BlendMode>,
        alpha: f32,
        transform: Affine,
        clip: &impl Shape,
        _filter: Option<Arc<Filter>>,
        _backdrop_filter: Option<Arc<Filter>>,
    ) {
        let op = Self::operator(blend.into());
        let _ = self.cr.save();
        self.cr.set_matrix(Self::matrix(transform));
        self.path(clip);
        self.cr.set_fill_rule(Self::fill_rule(fill));
        self.cr.clip();
        // Always an isolated group, as anyrender layers are: an inner layer with another blend
        // (an inset box-shadow's `DestOut` hole) must composite onto this layer, not onto what is
        // under it. Clip-only layers (`push_clip_layer`) stay plain clips.
        self.cr.push_group();
        self.layers.push(Some((alpha, op)));
    }

    fn push_clip_layer(&mut self, fill: Fill, transform: Affine, clip: &impl Shape) {
        let _ = self.cr.save();
        self.cr.set_matrix(Self::matrix(transform));
        self.path(clip);
        self.cr.set_fill_rule(Self::fill_rule(fill));
        self.cr.clip();
        self.layers.push(None);
    }

    fn pop_layer(&mut self) {
        let Some(group) = self.layers.pop() else {
            return;
        };
        if let Some((alpha, op)) = group {
            let _ = self.cr.pop_group_to_source();
            self.cr.set_operator(op);
            let _ = self.cr.paint_with_alpha(f64::from(alpha));
        }
        let _ = self.cr.restore();
    }

    fn stroke<'b>(
        &mut self,
        style: &Stroke,
        transform: Affine,
        brush: impl Into<PaintRef<'b>>,
        brush_transform: Option<Affine>,
        shape: &impl Shape,
    ) {
        self.cr.set_matrix(Self::matrix(transform));
        if !self.source(brush.into(), brush_transform, false) {
            return;
        }
        let cr = &self.cr;
        cr.set_operator(Operator::Over);
        cr.set_line_width(style.width);
        cr.set_line_join(match style.join {
            Join::Bevel => LineJoin::Bevel,
            Join::Miter => LineJoin::Miter,
            Join::Round => LineJoin::Round,
        });
        cr.set_miter_limit(style.miter_limit);
        cr.set_line_cap(match style.start_cap {
            Cap::Butt => LineCap::Butt,
            Cap::Square => LineCap::Square,
            Cap::Round => LineCap::Round,
        });
        cr.set_dash(&style.dash_pattern, style.dash_offset);
        self.path(shape);
        let _ = self.cr.stroke();
    }

    fn fill<'b>(
        &mut self,
        style: Fill,
        transform: Affine,
        brush: impl Into<PaintRef<'b>>,
        brush_transform: Option<Affine>,
        shape: &impl Shape,
    ) {
        self.cr.set_matrix(Self::matrix(transform));
        let paint = brush.into();
        let image_alpha = match &paint {
            Paint::Image(i) => i.sampler.alpha,
            _ => 1.0,
        };
        let own_rect = match &paint {
            Paint::Image(i) => {
                let (w, h) = (f64::from(i.image.width), f64::from(i.image.height));
                brush_transform.is_none() && shape.as_rect() == Some(Rect::new(0.0, 0.0, w, h))
            }
            _ => false,
        };
        if !self.source(paint, brush_transform, own_rect) {
            return;
        }
        self.cr.set_operator(Operator::Over);
        self.cr.set_fill_rule(Self::fill_rule(style));
        self.path(shape);
        if image_alpha < 1.0 {
            let _ = self.cr.save();
            self.cr.clip();
            let _ = self.cr.paint_with_alpha(f64::from(image_alpha));
            let _ = self.cr.restore();
        } else {
            let _ = self.cr.fill();
        }
    }

    fn draw_glyphs<'b, 's: 'b>(
        &'s mut self,
        font: &'b FontData,
        font_size: f32,
        hint: bool,
        normalized_coords: &'b [NormalizedCoord],
        embolden: peniko::kurbo::Vec2,
        style: impl Into<StyleRef<'b>>,
        brush: impl Into<PaintRef<'b>>,
        brush_alpha: f32,
        transform: Affine,
        glyph_transform: Option<Affine>,
        glyphs: impl Iterator<Item = Glyph> + Clone,
    ) {
        let Some(face) = self.caches.font(font, embolden.x > 0.0 || embolden.y > 0.0, normalized_coords) else {
            return;
        };
        self.cr.set_matrix(Self::matrix(transform));
        if !self.source(brush.into(), None, false) {
            return;
        }
        let cr = &self.cr;
        cr.set_operator(Operator::Over);
        cr.set_font_face(&face);
        cr.set_font_matrix(font_matrix(font_size, glyph_transform));
        cr.set_font_options(&font_options(hint));
        let run = cairo_glyphs(glyphs);
        match style.into() {
            StyleRef::Fill(_) if brush_alpha >= 1.0 => {
                let _ = cr.show_glyphs(&run);
            }
            StyleRef::Fill(_) => {
                cr.push_group();
                let _ = cr.show_glyphs(&run);
                let _ = cr.pop_group_to_source();
                let _ = cr.paint_with_alpha(f64::from(brush_alpha));
            }
            StyleRef::Stroke(s) => {
                cr.new_path();
                cr.glyph_path(&run);
                cr.set_line_width(s.width);
                let _ = cr.stroke();
            }
        }
    }

    fn draw_box_shadow(
        &mut self,
        transform: Affine,
        rect: Rect,
        color: Color,
        radius: f64,
        _std_dev: f64,
    ) {
        self.cr.set_matrix(Self::matrix(transform));
        let (r, g, b, a) = Self::rgba(color);
        if a <= 0.0 {
            return;
        }
        self.cr.set_source_rgba(r, g, b, a);
        self.cr.set_operator(Operator::Over);
        self.path(&rect.to_rounded_rect(radius));
        let _ = self.cr.fill();
    }
}
