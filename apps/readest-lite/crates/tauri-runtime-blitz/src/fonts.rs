//! Bundled fonts instead of fontconfig: `bundled(PATHS)` registers every .ttf/.otf/.ttc in PATHS,
//! folders and files separated by colons.
//! Files are memory-mapped (registering only parses each face's name table, so a 20 MB CJK
//! collection costs a few pages); `BLITZ_FONTS_READ=1` reads them whole instead, for comparison.
//!
//! Generic families by file name: `*Mono*` monospace, `*Serif*` serif, the rest sans-serif. Files
//! with `CJK` in the name are not primary: their families are the script fallback for Han, kana,
//! Hangul and Bopomofo, sans first, those drawn for the text's language before the others. Blitz
//! asks for the serif one after `serif` (stylo_to_parley.rs). The Kindle's own CJK faces are
//! registered as Noto's (`KINDLE_CJK`). Every other script falls back to every face, sans first.

use std::sync::Arc;

use fontique::{
    Blob, Collection, CollectionOptions, FamilyId, FontInfoOverride, FontWeight,
    GenericFamily as G, Script, ScriptExt, SourceCache,
};

/// The Kindle's Chinese, Japanese and Korean faces by the start of their file names, and the Noto
/// family each stands in for. Their own names don't do: the two weights of STSong call themselves
/// two families, both of regular weight.
const KINDLE_CJK: [(&str, &str); 8] = [
    ("STHeitiTC", "Noto Sans CJK TC"),
    ("STHeiti", "Noto Sans CJK SC"),
    ("STSongTC", "Noto Serif CJK TC"),
    ("STSong", "Noto Serif CJK SC"),
    ("TBGothic", "Noto Sans CJK JP"),
    ("TBMincho", "Noto Serif CJK JP"),
    ("NotoSansKR", "Noto Sans CJK KR"),
    ("NotoSerifKR", "Noto Serif CJK KR"),
];

fn push(to: &mut Vec<FamilyId>, ids: &[FamilyId]) {
    for id in ids {
        if !to.contains(id) {
            to.push(*id);
        }
    }
}

pub fn bundled(paths: &str) -> blitz_dom::FontContext {
    let read = std::env::var("BLITZ_FONTS_READ").is_ok_and(|v| v == "1");
    let mut collection = Collection::new(CollectionOptions {
        shared: false,
        system_fonts: false,
    });
    collection.register_fonts(Blob::new(Arc::new(blitz_dom::BULLET_FONT) as _), None);
    let (mut sans, mut serif, mut mono) = (Vec::new(), Vec::new(), Vec::new());
    let (mut cjk_sans, mut cjk_serif) = (Vec::new(), Vec::new());
    let mut files = Vec::new();
    for path in std::env::split_paths(paths) {
        if path.is_dir() {
            files.extend(
                std::fs::read_dir(path)
                    .unwrap()
                    .filter_map(|e| Some(e.ok()?.path())),
            );
        } else {
            files.push(path);
        }
    }
    files.sort();
    for f in files {
        let mut name = f.file_name().unwrap().to_string_lossy().to_string();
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
        let kindle = KINDLE_CJK.iter().find(|(start, _)| name.starts_with(start));
        let info = kindle.map(|(_, family)| FontInfoOverride {
            family_name: Some(family),
            weight: Some(if name.contains("Bold") || name.contains("Black") {
                FontWeight::BOLD
            } else {
                FontWeight::NORMAL
            }),
            ..FontInfoOverride::default()
        });
        let ids: Vec<FamilyId> = collection
            .register_fonts(blob, info)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        if let Some((_, family)) = kindle {
            name = family.to_string();
        }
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
    let rank = |c: &mut Collection, ids: &[FamilyId], order: &[&str]| -> Vec<FamilyId> {
        let key = |c: &mut Collection, id: FamilyId| {
            let n = c.family_name(id).unwrap_or_default().to_owned();
            order
                .iter()
                .position(|o| n.ends_with(o))
                .unwrap_or(order.len())
        };
        let mut keyed: Vec<_> = ids.iter().map(|&id| (key(c, id), id)).collect();
        keyed.sort_by_key(|k| k.0);
        keyed.into_iter().map(|k| k.1).collect()
    };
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
    // Han is drawn differently for each language. Chinese comes first for text that names none:
    // the Japanese and Korean faces lack many of its characters.
    let zh = ["SC", "TC", "HK", "JP", "KR"];
    let tw = ["TC", "HK", "SC", "JP", "KR"];
    let hk = ["HK", "TC", "SC", "JP", "KR"];
    let ja = ["JP", "SC", "TC", "HK", "KR"];
    let ko = ["KR", "JP", "SC", "TC", "HK"];
    for (script, lang, order) in [
        (b"Hani", "zh-CN", zh),
        (b"Hani", "zh-SG", zh),
        (b"Hani", "zh-TW", tw),
        (b"Hani", "zh-HK", hk),
        (b"Hani", "zh-MO", hk),
        (b"Hani", "ja", ja),
        (b"Hani", "ko", ko),
        (b"Bopo", "", tw),
        (b"Hira", "", ja),
        (b"Kana", "", ja),
        (b"Hang", "", ko),
    ] {
        let families = rank(&mut collection, &fallback, &order);
        collection.set_fallbacks((Script::from_bytes(*script), lang), families.into_iter());
    }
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

    // The Kindle's own Chinese, Japanese and Korean faces. The fixtures are named as they are, inside
    // and out (the bold STSong calls itself another family, of regular weight). A character is as
    // wide as its face says, a different width in each.
    #[test]
    fn cjk_text_takes_the_kindles_face_for_its_language() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/kindle");
        let own = [
            "STHeitiMedium",
            "STHeitiTC",
            "STSongBold",
            "STSongMedium",
            "STSongTC",
            "TBGothicMed_213",
            "TBMinchoMedium_213",
            "NotoSerifKR-Medium",
        ];
        let fonts = ["DejaVuSans", "DejaVuSerif"].iter().chain(&own);
        let paths = fonts
            .map(|f| format!("{dir}/{f}.ttf"))
            .collect::<Vec<_>>()
            .join(":");
        let config = DocumentConfig {
            viewport: Some(Viewport::new(400, 900, 1.0, ColorScheme::Light)),
            font_ctx: Some(super::bundled(&paths)),
            ..DocumentConfig::default()
        };
        let cases = [
            ("a", "ja", "sans-serif", 400, 30),
            ("a", "ja", "serif", 400, 35),
            ("直", "zh-CN", "sans-serif", 400, 100),
            ("直", "zh", "serif", 400, 120),
            ("直", "zh-CN", "serif", 700, 130),
            ("直", "zh-TW", "sans-serif", 400, 110),
            ("直", "zh-Hant", "serif", 400, 140),
            ("直", "zh-HK", "serif", 400, 140),
            ("直", "ja", "sans-serif", 400, 150),
            ("直", "ja-JP", "serif", 400, 160),
            ("か", "ja", "sans-serif", 400, 150),
            ("か", "ja", "serif", 400, 160),
            ("가", "ko", "serif", 400, 170),
            // tags are the same in any case
            ("直", "zh-tw", "sans-serif", 400, 110),
            ("直", "zh-tw", "serif", 400, 140),
            ("直", "JA", "serif", 400, 160),
            // a book that names no language, or the wrong one
            ("直", "", "serif", 400, 120),
            ("直", "en", "sans-serif", 400, 100),
            ("가", "en", "sans-serif", 400, 170),
        ];
        let spans: String = cases
            .iter()
            .map(|(text, lang, family, weight, _)| {
                format!(
                    "<div><span lang='{lang}' style='display: inline-block; font-family: {family}; font-weight: {weight}'>{text}</span></div>"
                )
            })
            .collect();
        let html = format!(
            "<!DOCTYPE html><html><body style='margin: 0; font-size: 100px'>{spans}</body></html>"
        );
        let mut doc = QjsDocument::from_html(&html, config);
        doc.inner_mut().resolve(0.0);
        doc.eval(
            "console.log([...document.querySelectorAll('span')].map((s) => s.getBoundingClientRect().width).join(' '))",
            "measure",
        );
        let widths = doc.take_messages()[0]
            .strip_prefix("log: ")
            .unwrap()
            .to_owned();
        let drawn: Vec<_> = widths
            .split(' ')
            .map(|w| w.parse::<i32>().unwrap())
            .collect();
        for (case, width) in cases.iter().zip(&drawn) {
            assert_eq!(case.4, *width, "{case:?}; all: {drawn:?}");
        }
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
