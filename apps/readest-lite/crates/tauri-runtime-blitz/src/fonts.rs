//! Bundled fonts instead of fontconfig: `bundled(DIR)` registers every .ttf/.otf/.ttc in DIR.
//! Files are memory-mapped (registering only parses each face's name table, so a 20 MB CJK
//! collection costs a few pages); `BLITZ_FONTS_READ=1` reads them whole instead, for comparison.
//!
//! Generic families by file name: `*Mono*` monospace, `*Serif*` serif, the rest sans-serif. Files
//! with `CJK` in the name are not primary: their families come second in sans-serif/serif and are
//! the script fallback for Han, kana, Hangul and Bopomofo, ordered JP, SC, TC, HK, KR (KR first
//! for Hangul). Every other script falls back to every face, sans first. No per-locale fallbacks.

use std::sync::Arc;

use fontique::{
    Blob, Collection, CollectionOptions, FamilyId, GenericFamily as G, Script, ScriptExt,
    SourceCache,
};

fn push(to: &mut Vec<FamilyId>, ids: &[FamilyId]) {
    for id in ids {
        if !to.contains(id) {
            to.push(*id);
        }
    }
}

pub fn bundled(dir: &str) -> blitz_dom::FontContext {
    let read = std::env::var("BLITZ_FONTS_READ").is_ok_and(|v| v == "1");
    let mut collection = Collection::new(CollectionOptions {
        shared: false,
        system_fonts: false,
    });
    collection.register_fonts(Blob::new(Arc::new(blitz_dom::BULLET_FONT) as _), None);
    let (mut sans, mut serif, mut mono) = (Vec::new(), Vec::new(), Vec::new());
    let (mut cjk_sans, mut cjk_serif) = (Vec::new(), Vec::new());
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| Some(e.ok()?.path()))
        .collect();
    files.sort();
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        if !(name.ends_with(".ttf") || name.ends_with(".otf") || name.ends_with(".ttc")) {
            continue;
        }
        let blob: Blob<u8> = if read {
            Blob::from(std::fs::read(&f).unwrap())
        } else {
            let file = std::fs::File::open(&f).unwrap();
            // SAFETY: the font files are not modified while the app runs.
            Blob::new(Arc::new(unsafe { memmap2::Mmap::map(&file).unwrap() }))
        };
        let ids: Vec<FamilyId> = collection
            .register_fonts(blob, None)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        // A CJK collection holds Mono families too ("Noto Sans Mono CJK JP"); keep those out of
        // the fallbacks.
        let (plain, monos): (Vec<_>, Vec<_>) = ids.iter().partition(|&&id| {
            !collection
                .family_name(id)
                .is_some_and(|n| n.contains("Mono"))
        });
        if name.contains("CJK") {
            push(
                if name.contains("Serif") {
                    &mut cjk_serif
                } else {
                    &mut cjk_sans
                },
                &plain,
            );
            push(&mut mono, &monos);
        } else if name.contains("Mono") {
            push(&mut mono, &ids);
        } else if name.contains("Serif") {
            push(&mut serif, &ids);
        } else {
            push(&mut sans, &ids);
        }
    }
    let rank = |c: &mut Collection, ids: &mut Vec<FamilyId>, order: &[&str]| {
        let key = |c: &mut Collection, id: FamilyId| {
            let n = c.family_name(id).unwrap_or_default().to_owned();
            order
                .iter()
                .position(|o| n.ends_with(o))
                .unwrap_or(order.len())
        };
        let mut keyed: Vec<_> = ids.iter().map(|&id| (key(c, id), id)).collect();
        keyed.sort_by_key(|k| k.0);
        *ids = keyed.into_iter().map(|k| k.1).collect();
    };
    let ja = ["JP", "SC", "TC", "HK", "KR"];
    let ko = ["KR", "JP", "SC", "TC", "HK"];
    rank(&mut collection, &mut cjk_sans, &ja);
    rank(&mut collection, &mut cjk_serif, &ja);
    // The first CJK family of each kind joins the generic lists, so serif text keeps a serif face
    // for its CJK characters.
    if let Some(&id) = cjk_sans.first() {
        push(&mut sans, &[id]);
    }
    if let Some(&id) = cjk_serif.first() {
        push(&mut serif, &[id]);
    }
    for g in [G::Serif, G::UiSerif] {
        collection.set_generic_families(g, serif.iter().copied());
    }
    for g in [G::Monospace, G::UiMonospace] {
        collection.set_generic_families(g, mono.iter().copied());
    }
    for g in [
        G::SansSerif,
        G::SystemUi,
        G::UiSansSerif,
        G::UiRounded,
        G::Cursive,
        G::Fantasy,
        G::Emoji,
        G::Math,
        G::FangSong,
    ] {
        collection.set_generic_families(g, sans.iter().copied());
    }
    let mut fallback = cjk_sans.clone();
    push(&mut fallback, &cjk_serif);
    // Any other script falls back to every face, sans first, as fontconfig finds one with the
    // character: Hebrew in a serif book whose serif face has none takes DejaVu Sans.
    let mut any = sans.clone();
    push(&mut any, &serif);
    push(&mut any, &fallback);
    for &(script, _) in Script::all_samples() {
        collection.set_fallbacks(script, any.iter().copied());
    }
    for s in [b"Hani", b"Hira", b"Kana", b"Bopo"] {
        collection.set_fallbacks(Script::from_bytes(*s), fallback.iter().copied());
    }
    let mut korean = fallback.clone();
    rank(&mut collection, &mut korean, &ko);
    collection.set_fallbacks(Script::from_bytes(*b"Hang"), korean.iter().copied());
    blitz_dom::FontContext {
        collection,
        source_cache: SourceCache::new_shared(),
    }
}

#[cfg(test)]
mod tests {
    use blitz_dom::{Document as _, DocumentConfig};
    use blitz_qjs_script::QjsDocument;
    use blitz_traits::shell::{ColorScheme, Viewport};

    // Hebrew in a serif book whose serif face has none (DejaVu Serif): Readest (fontconfig) draws
    // it in the face that has it, DejaVu Sans; Lite drew the serif face's empty boxes. The
    // fixtures are DejaVu Serif cut down to "ab" and DejaVu Sans cut down to "אב".
    #[test]
    fn a_script_the_requested_face_lacks_takes_a_face_that_has_it() {
        let config = DocumentConfig {
            viewport: Some(Viewport::new(400, 300, 1.0, ColorScheme::Light)),
            font_ctx: Some(super::bundled(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/fallback"
            ))),
            ..DocumentConfig::default()
        };
        let span = |family: &str, text: &str| {
            format!(
                "<div><span style=\"display:inline-block; font-family:{family}\">{text}</span></div>"
            )
        };
        let html = format!(
            "<!DOCTYPE html><html><body style='margin:0; font-size:40px'>{}{}{}{}</body></html>",
            span("serif", "אב"),
            span("'DejaVu Sans'", "אב"),
            span("serif", "ab"),
            span("'DejaVu Serif'", "ab"),
        );
        let mut doc = QjsDocument::from_html(&html, config);
        doc.inner_mut().resolve(0.0);
        doc.eval(
            "console.log([...document.querySelectorAll('span')].map((s) => s.getBoundingClientRect().width).join(' '))",
            "measure",
        );
        let widths: Vec<f64> = doc.take_messages()[0]
            .strip_prefix("log: ")
            .unwrap()
            .split(' ')
            .map(|w| w.parse().unwrap())
            .collect();
        assert_eq!(
            [widths[0] == widths[1], widths[2] == widths[3]],
            [true, true],
            "{widths:?}: Hebrew in serif as in DejaVu Sans, Latin in serif as in DejaVu Serif"
        );
    }

    // At a device scale of 2, Chromium sizes text in device pixels, so the size it gives FreeType
    // is quantized there: the book's 0.792em quotes (12.672px) under Use Book Layout had lines
    // 15px tall in Readest and 14.5px in Lite. Expected heights are Chromium's at a real scale.
    #[test]
    fn normal_line_heights_follow_the_size_at_the_device_scale() {
        let config = DocumentConfig {
            viewport: Some(Viewport::new(400, 400, 2.0, ColorScheme::Light)),
            font_ctx: Some(super::bundled(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/fallback"
            ))),
            ..DocumentConfig::default()
        };
        let sizes = [12.0, 12.5, 12.672, 12.8, 13.0, 13.5, 14.0, 14.4, 15.0, 16.0];
        let body: String = sizes
            .iter()
            .map(|s| format!("<p style=\"margin:0; font: {s}px 'DejaVu Serif'\">ab</p>"))
            .collect();
        let html = format!("<!DOCTYPE html><html><body style='margin:0'>{body}</body></html>");
        let mut doc = QjsDocument::from_html(&html, config);
        doc.inner_mut().resolve(0.0);
        doc.eval(
            "console.log([...document.querySelectorAll('p')].map((p) => p.getBoundingClientRect().height).join(' '))",
            "measure",
        );
        assert_eq!(
            doc.take_messages(),
            ["log: 14 14.5 15 15 15 15.5 16.5 17 17.5 19"]
        );
    }
}
