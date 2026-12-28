// Custom `fontpreview` URI scheme: a font with only the characters of a text,
// made from a font file on the device.
//
// The font menus show each font's name in the font itself. A browser reads a
// whole font file for that and keeps it, which is over 1 GB in a menu of large
// CJK fonts and got the app killed on Android. The few characters of a name fit
// in some KB.
//
// `convertFileSrc(path, 'fontpreview') + '?text=..'` is such a font's URL.

use crate::transfer_file::ensure_path_allowed;
use allsorts::binary::read::ReadScope;
use allsorts::binary::write::{WriteBinary, WriteBuffer};
use allsorts::cff::outline::CFF2Outlines;
use allsorts::cff::{cff2::CFF2, Operator};
use allsorts::error::ParseError;
use allsorts::font::read_cmap_subtable;
use allsorts::font_data::FontData;
use allsorts::outline::{OutlineBuilder, OutlineSink};
use allsorts::pathfinder_geometry::{line_segment::LineSegment2F, vector::Vector2F};
use allsorts::subset::{subset, CmapTarget, SubsetProfile};
use allsorts::tables::glyf::{
    BoundingBox, Glyph, Point, SimpleGlyph, SimpleGlyphFlag, SimpleGlyphFlags,
};
use allsorts::tables::variable_fonts::fvar::FvarTable;
use allsorts::tables::{cmap::Cmap, Fixed, FontTableProvider, SfntVersion};
use allsorts::{tag, variations};
use anyhow::{ensure, Context, Result};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Runtime, UriSchemeContext, UriSchemeResponder};

pub const SCHEME: &str = "fontpreview";

/// The tables a preview is made from, next to the outlines in `glyf` and `gvar`.
const TABLES: [u32; 20] = [
    tag::AVAR,
    tag::CFF,
    tag::CFF2,
    tag::CMAP,
    tag::CVAR,
    tag::CVT,
    tag::FPGM,
    tag::FVAR,
    tag::HEAD,
    tag::HHEA,
    tag::HMTX,
    tag::HVAR,
    tag::LOCA,
    tag::MAXP,
    tag::MVAR,
    tag::NAME,
    tag::OS_2,
    tag::POST,
    tag::PREP,
    tag::STAT,
];

/// A page asks for many previews at once, and one can take as much memory as its
/// font file: `CFF` outlines and packed fonts are read whole.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        // A broken font that makes the parser panic fails only this task.
        let preview =
            tauri::async_runtime::spawn_blocking(move || read_preview(&app, &request)).await;
        let (status, body) = match preview {
            Ok(Ok(font)) => (StatusCode::OK, font),
            Ok(Err(error)) => {
                log::warn!("fontpreview: {error:#}");
                (StatusCode::NOT_FOUND, Vec::new())
            }
            Err(error) => {
                log::warn!("fontpreview: {error}");
                (StatusCode::NOT_FOUND, Vec::new())
            }
        };
        responder.respond(
            Response::builder()
                .status(status)
                .header("Access-Control-Allow-Origin", "*")
                .header("Cache-Control", "no-store")
                .header("Content-Type", "font/sfnt")
                .body(body)
                .unwrap(),
        );
    });
}

fn read_preview<R: Runtime>(app: &AppHandle<R>, request: &Request<Vec<u8>>) -> Result<Vec<u8>> {
    let decode = |text| percent_encoding::percent_decode_str(text).decode_utf8_lossy();
    let uri = request.uri();
    let path = decode(uri.path().trim_start_matches('/'));
    let text = decode(uri.query().unwrap_or("").trim_start_matches("text="));
    let path = ensure_path_allowed(app, &path)?;
    create_preview(&path, &text).with_context(|| format!("no preview of {path:?}"))
}

/// Where the tables of a font are in its file.
type Directory = HashMap<u32, (u64, usize)>;

fn create_preview(path: &Path, text: &str) -> Result<Vec<u8>> {
    let mut file = File::open(path)?;
    // The tables are listed at the start, in 16 bytes each.
    let mut start = Vec::new();
    (&mut file).take(4096).read_to_end(&mut start)?;
    let one_at_a_time = || ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    if start.starts_with(b"wOF") {
        let _guard = one_at_a_time();
        let data = std::fs::read(path)?;
        let mut directory = Directory::new();
        let packed = ReadScope::new(&data)
            .read::<FontData>()?
            .table_provider(0)?;
        let mut unpacked = Vec::new();
        for tag in packed.table_tags().unwrap_or_default() {
            let table = packed.read_table_data(tag)?;
            directory.insert(tag, (unpacked.len() as u64, table.len()));
            unpacked.extend_from_slice(&table);
        }
        return Source(Cursor::new(unpacked), directory).preview(packed.sfnt_version(), text);
    }
    let directory = read_directory(&start)?;
    let is_read_whole = [tag::CFF, tag::CFF2]
        .iter()
        .any(|tag| directory.contains_key(tag));
    let _guard = is_read_whole.then(one_at_a_time);
    Source(file, directory).preview(u32_at(&start, 0)?, text)
}

fn read_directory(start: &[u8]) -> Result<Directory> {
    let count = read_offset(start.get(4..6).context("not a font")?);
    let records = start.get(12..12 + 16 * count).context("not a font")?;
    let (records, _) = records.as_chunks::<16>();
    records
        .iter()
        .map(|record| {
            let (offset, length) = (u32_at(record, 8)?, u32_at(record, 12)?);
            Ok((u32_at(record, 0)?, (offset.into(), length as usize)))
        })
        .collect()
}

/// A font file. It is not mapped into memory: a drive that goes away while a
/// mapped file is read takes the app down.
struct Source<S>(S, Directory);

impl<S: Read + Seek> Source<S> {
    fn read(&mut self, tag: u32, range: Range<usize>) -> Result<Vec<u8>> {
        let (offset, length) = *self.1.get(&tag).context("missing table")?;
        ensure!(range.start <= range.end && range.end <= length, "bad range");
        self.0.seek(SeekFrom::Start(offset + range.start as u64))?;
        let mut data = Vec::new();
        let read = (&mut self.0)
            .take(range.len() as u64)
            .read_to_end(&mut data)?;
        ensure!(read == range.len(), "the file is cut off");
        Ok(data)
    }

    fn preview(mut self, version: u32, text: &str) -> Result<Vec<u8>> {
        let mut tables = HashMap::new();
        for tag in TABLES {
            if let Some(&(_, length)) = self.1.get(&tag) {
                tables.insert(tag, self.read(tag, 0..length)?);
            }
        }
        let mut font = Tables { version, tables };
        let glyphs = font.find_glyphs(text)?;
        if self.1.contains_key(&tag::GLYF) {
            self.read_outlines(&mut font.tables, &glyphs)?;
        }
        if !font.has_table(tag::FVAR) {
            return create_subset(&font, &glyphs);
        }
        if let Some(cff2) = font.tables.get_mut(&tag::CFF2) {
            keep_char_strings(cff2, &glyphs)?;
        }
        // The default of a variable font can be Thin.
        let fvar = font.read_table_data(tag::FVAR)?;
        let regular: Vec<Fixed> = ReadScope::new(&fvar)
            .read::<FvarTable>()?
            .axes()
            .map(|axis| match axis.axis_tag {
                tag::WGHT => Fixed::from(400).clamp(axis.min_value, axis.max_value),
                _ => axis.default_value,
            })
            .collect();
        let (font, _) = variations::instance(&font, &regular)?;
        let font = ReadScope::new(&font)
            .read::<FontData>()?
            .table_provider(0)?;
        if font.has_table(tag::CFF2) {
            return create_subset(&to_true_type(&font, &glyphs)?, &glyphs);
        }
        create_subset(&font, &glyphs)
    }

    /// Adds `glyf`, and the `gvar` of a variable font, with only what `glyphs` need.
    fn read_outlines(
        &mut self,
        tables: &mut HashMap<u32, Vec<u8>>,
        glyphs: &BTreeSet<u16>,
    ) -> Result<()> {
        let head = tables.get(&tag::HEAD).context("missing head")?;
        let (width, unit) = offset_format(head.get(51) == Some(&1));
        let loca = tables.get(&tag::LOCA).context("missing loca")?;
        let offsets = read_offsets(loca, width, unit);

        // An accented letter is made of other glyphs.
        let mut wanted = glyphs.clone();
        let mut unread: Vec<u16> = glyphs.iter().copied().collect();
        while let Some(glyph) = unread.pop() {
            let glyph = usize::from(glyph);
            let range = offsets.get(glyph..glyph + 2).context("bad glyph")?;
            let data = self.read(tag::GLYF, range[0]..range[1])?;
            if data.is_empty() {
                continue;
            }
            if let Glyph::Composite(composite) = ReadScope::new(&data).read::<Glyph>()? {
                let parts = composite.glyphs.iter().map(|part| part.glyph_index);
                unread.extend(parts.filter(|&part| wanted.insert(part)));
            }
        }

        let (kept, glyf) = keep_wanted(&offsets, &wanted, |range| self.read(tag::GLYF, range))?;
        tables.insert(tag::LOCA, write_offsets(&kept, width, unit));
        tables.insert(tag::GLYF, glyf);

        if self.1.contains_key(&tag::GVAR) {
            let header = self.read(tag::GVAR, 0..20)?;
            let (width, unit) = offset_format(header[15] & 1 == 1);
            let start = u32_at(&header, 16)? as usize;
            ensure!(u32_at(&header, 8)? as usize <= start, "unusual gvar");
            let mut gvar = self.read(tag::GVAR, 0..start)?;
            let end = 20 + (read_offset(&header[12..14]) + 1) * width;
            let offsets = gvar.get_mut(20..end).context("bad gvar")?;
            let (kept, data) = keep_wanted(&read_offsets(offsets, width, unit), &wanted, |r| {
                self.read(tag::GVAR, start + r.start..start + r.end)
            })?;
            offsets.copy_from_slice(&write_offsets(&kept, width, unit));
            gvar.extend(data);
            tables.insert(tag::GVAR, gvar);
        }
        Ok(())
    }
}

struct Tables {
    version: u32,
    tables: HashMap<u32, Vec<u8>>,
}

impl Tables {
    /// The glyphs for `text`, after the one that every font starts with.
    fn find_glyphs(&self, text: &str) -> Result<BTreeSet<u16>> {
        let cmap = self.read_table_data(tag::CMAP)?;
        let cmap = ReadScope::new(&cmap).read::<Cmap>()?;
        let (_, cmap) = read_cmap_subtable(&cmap)?.context("no characters")?;
        let mut glyphs = BTreeSet::from([0]);
        for character in text.chars() {
            glyphs.extend(cmap.map_glyph(character.into())?);
        }
        ensure!(glyphs.len() > 1, "it has none of the characters");
        Ok(glyphs)
    }
}

impl FontTableProvider for Tables {
    fn table_data(&self, tag: u32) -> Result<Option<Cow<'_, [u8]>>, ParseError> {
        Ok(self.tables.get(&tag).map(Cow::from))
    }

    fn has_table(&self, tag: u32) -> bool {
        self.tables.contains_key(&tag)
    }

    fn table_tags(&self) -> Option<Vec<u32>> {
        Some(self.tables.keys().copied().collect())
    }
}

impl SfntVersion for Tables {
    fn sfnt_version(&self) -> u32 {
        self.version
    }
}

fn create_subset(font: &impl FontTableProvider, glyphs: &BTreeSet<u16>) -> Result<Vec<u8>> {
    let glyphs: Vec<u16> = glyphs.iter().copied().collect();
    let profile = SubsetProfile::Minimal;
    Ok(subset(font, &glyphs, &profile, CmapTarget::Unicode)?)
}

/// Leaves the outlines of only `glyphs` in a `CFF2` table: every one that is in
/// it gets written out in Regular.
fn keep_char_strings(cff2: &mut [u8], glyphs: &BTreeSet<u16>) -> Result<()> {
    let top = ReadScope::new(cff2).read::<CFF2>()?.top_dict;
    let index = top
        .get_i32(Operator::CharStrings)
        .context("no outlines")?? as usize;
    let count = u32_at(cff2, index)? as usize;
    let width = usize::from(cff2[index + 4]);
    let start = index + 5;
    // The offsets in an INDEX count from the byte before its data.
    let data = start + (count + 1) * width - 1;
    let offsets = read_offsets(&cff2[start..=data], width, 1);
    let (mut kept, outlines) = keep_wanted(&offsets, glyphs, |range| {
        Ok(cff2[data + range.start..data + range.end].to_vec())
    })?;
    kept.iter_mut().for_each(|offset| *offset += 1);
    cff2[start..=data].copy_from_slice(&write_offsets(&kept, width, 1));
    cff2[data + 1..][..outlines.len()].copy_from_slice(&outlines);
    Ok(())
}

/// A `CFF2` font with TrueType outlines of `glyphs`. `subset` would write a
/// `CFF`, in which macOS leaves holes where strokes cross, and those of a
/// variable font do.
fn to_true_type(font: &impl FontTableProvider, glyphs: &BTreeSet<u16>) -> Result<Tables> {
    let mut tables = HashMap::new();
    for tag in TABLES {
        if let Some(data) = font.table_data(tag)? {
            tables.insert(tag, data.into_owned());
        }
    }
    let cff2 = tables.remove(&tag::CFF2).context("no outlines")?;
    let cff2 = ReadScope::new(&cff2).read::<CFF2>()?;
    let mut hmtx = tables.remove(&tag::HMTX).context("missing hmtx")?;
    let maxp = tables.get_mut(&tag::MAXP).context("missing maxp")?;
    let mut offsets = vec![0];
    let mut glyf = WriteBuffer::new();
    let (mut most_points, mut most_contours) = (0, 0);
    for glyph in 0..u16::try_from(read_offset(maxp.get(4..6).context("bad maxp")?))? {
        if glyphs.contains(&glyph) {
            let mut outline = Outline::default();
            CFF2Outlines { table: &cff2 }.visit(glyph, None, &mut outline)?;
            let Outline(points, ends) = outline;
            most_points = most_points.max(u16::try_from(points.len())?);
            most_contours = most_contours.max(ends.len() as u16);
            if !points.is_empty() {
                let bounding_box = BoundingBox::from_points(points.iter().map(|&(_, point)| point));
                // An outline is drawn from its left edge in `hmtx`.
                let edge = usize::from(glyph) * 4 + 2;
                hmtx.get_mut(edge..edge + 2)
                    .context("bad hmtx")?
                    .copy_from_slice(&bounding_box.x_min.to_be_bytes());
                let outline = SimpleGlyph {
                    bounding_box,
                    end_pts_of_contours: ends,
                    instructions: Box::default(),
                    coordinates: points,
                    phantom_points: None,
                };
                SimpleGlyph::write(&mut glyf, outline)?;
            }
        }
        offsets.push(glyf.bytes().len());
    }
    // Version 1, of which only these and the number of zones matter here.
    maxp[..4].copy_from_slice(&[0, 1, 0, 0]);
    maxp.truncate(6);
    for value in [most_points, most_contours, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0] {
        maxp.extend(value.to_be_bytes());
    }
    let head = tables.get_mut(&tag::HEAD).context("missing head")?;
    *head.get_mut(51).context("bad head")? = 1;
    let (width, unit) = offset_format(true);
    tables.insert(tag::LOCA, write_offsets(&offsets, width, unit));
    tables.insert(tag::GLYF, glyf.into_inner());
    tables.insert(tag::HMTX, hmtx);
    Ok(Tables {
        version: 0x10000,
        tables,
    })
}

/// The points of a TrueType outline, and the last one of each contour.
#[derive(Default)]
struct Outline(Vec<(SimpleGlyphFlags, Point)>, Vec<u16>);

impl Outline {
    fn add(&mut self, flags: SimpleGlyphFlags, point: Vector2F) {
        let point = Point(point.x().round() as i16, point.y().round() as i16);
        self.0.push((flags, point));
    }
}

impl OutlineSink for Outline {
    fn move_to(&mut self, to: Vector2F) {
        self.line_to(to);
    }

    fn line_to(&mut self, to: Vector2F) {
        self.add(SimpleGlyphFlag::ON_CURVE_POINT.into(), to);
    }

    fn quadratic_curve_to(&mut self, control: Vector2F, to: Vector2F) {
        self.add(SimpleGlyphFlags::empty(), control);
        self.line_to(to);
    }

    /// Four quadratic curves are as good as the same here.
    fn cubic_curve_to(&mut self, control: LineSegment2F, to: Vector2F) {
        let Some(&(_, Point(x, y))) = self.0.last() else {
            return;
        };
        let from = Vector2F::new(x.into(), y.into());
        let at = |t: f32| {
            let u = 1.0 - t;
            (from * u + control.from() * (3.0 * t)) * (u * u)
                + (control.to() * (3.0 * u) + to * t) * (t * t)
        };
        for start in [0.0, 0.25, 0.5, 0.75] {
            let end = at(start + 0.25);
            let control = at(start + 0.125) * 2.0 - (at(start) + end) * 0.5;
            self.quadratic_curve_to(control, end);
        }
    }

    fn close(&mut self) {
        // A space has no points.
        if let Some(last) = self.0.len().checked_sub(1) {
            self.1.push(last as u16);
        }
    }
}

/// The data of the `wanted` glyphs, and the offsets that make all others empty.
fn keep_wanted(
    offsets: &[usize],
    wanted: &BTreeSet<u16>,
    mut read: impl FnMut(Range<usize>) -> Result<Vec<u8>>,
) -> Result<(Vec<usize>, Vec<u8>)> {
    let mut kept = vec![0];
    let mut data = Vec::new();
    for (glyph, range) in offsets.windows(2).enumerate() {
        if u16::try_from(glyph).is_ok_and(|glyph| wanted.contains(&glyph)) {
            data.extend(read(range[0]..range[1])?);
        }
        kept.push(data.len());
    }
    Ok((kept, data))
}

/// The bytes of an offset in `loca` and `gvar`, and what one counts.
fn offset_format(is_long: bool) -> (usize, usize) {
    if is_long {
        (4, 1)
    } else {
        (2, 2)
    }
}

fn read_offset(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .fold(0, |offset, &byte| offset << 8 | usize::from(byte))
}

fn read_offsets(data: &[u8], width: usize, unit: usize) -> Vec<usize> {
    data.chunks_exact(width)
        .map(|bytes| read_offset(bytes) * unit)
        .collect()
}

fn write_offsets(offsets: &[usize], width: usize, unit: usize) -> Vec<u8> {
    offsets
        .iter()
        .flat_map(|offset| ((offset / unit) as u32).to_be_bytes()[4 - width..].to_vec())
        .collect()
}

fn u32_at(data: &[u8], start: usize) -> Result<u32> {
    let bytes = data.get(start..start + 4).context("the data is cut off")?;
    Ok(read_offset(bytes) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use allsorts::cff::outline::CFFOutlines;
    use allsorts::cff::CFF;
    use allsorts::tables::glyf::{GlyfVisitorContext, LocaGlyf};
    use std::path::PathBuf;

    const STATIC_CFF: &str = "src/__tests__/fixtures/data/fonts/static-cff.otf";
    const VARIABLE_CFF2: &str = "src/__tests__/fixtures/data/fonts/variable-cff2.otf";
    const VARIABLE: &str = "src/__tests__/fixtures/data/fonts/variable.ttf";
    const VARIABLE_WOFF2: &str = "public/fonts/InterVariable.woff2";

    fn app_file(path: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(path)
    }

    /// Points along the lines and curves of a glyph: eight on a cubic curve, and
    /// two on each of the four quadratic ones it is made into.
    struct Strokes(Vec<Vector2F>);

    impl OutlineSink for Strokes {
        fn move_to(&mut self, to: Vector2F) {
            self.0.push(to);
        }
        fn line_to(&mut self, to: Vector2F) {
            self.0.push(to);
        }
        fn quadratic_curve_to(&mut self, control: Vector2F, to: Vector2F) {
            let from = *self.0.last().unwrap();
            self.0.push((from + control * 2.0 + to) * 0.25);
            self.0.push(to);
        }
        fn cubic_curve_to(&mut self, control: LineSegment2F, to: Vector2F) {
            let from = *self.0.last().unwrap();
            for t in (1..=8).map(|step| step as f32 / 8.0) {
                let line = |a: Vector2F, b: Vector2F| a + (b - a) * t;
                let middle = line(control.from(), control.to());
                let start = line(line(from, control.from()), middle);
                self.0
                    .push(line(start, line(middle, line(control.to(), to))));
            }
        }
        fn close(&mut self) {}
    }

    /// `None` when the font doesn't have the character.
    fn draw(font: &[u8], character: char) -> Option<Vec<Vector2F>> {
        let font = ReadScope::new(font).read::<FontData>().unwrap();
        let font = font.table_provider(0).unwrap();
        let cmap = font.read_table_data(tag::CMAP).unwrap();
        let cmap = ReadScope::new(&cmap).read::<Cmap>().unwrap();
        let (_, cmap) = read_cmap_subtable(&cmap).unwrap().unwrap();
        let glyph = cmap.map_glyph(character.into()).unwrap()?;
        let mut strokes = Strokes(Vec::new());
        if let Some(cff) = font.table_data(tag::CFF).unwrap() {
            let table = &ReadScope::new(&cff).read::<CFF>().unwrap();
            let mut outlines = CFFOutlines { table };
            outlines.visit(glyph, None, &mut strokes).unwrap();
        } else if let Some(cff2) = font.table_data(tag::CFF2).unwrap() {
            let table = &ReadScope::new(&cff2).read::<CFF2>().unwrap();
            let mut outlines = CFF2Outlines { table };
            outlines.visit(glyph, None, &mut strokes).unwrap();
        } else {
            let mut loca_glyf = LocaGlyf::load(&font).unwrap();
            let mut outlines = GlyfVisitorContext::new(&mut loca_glyf, None);
            outlines.visit(glyph, None, &mut strokes).unwrap();
        }
        Some(strokes.0)
    }

    /// The whole of a variable font with its weight set, and its other axes at
    /// their default.
    fn create_instance(path: &str, weight: i32) -> Vec<u8> {
        let data = std::fs::read(app_file(path)).unwrap();
        let font = ReadScope::new(&data).read::<FontData>().unwrap();
        let font = font.table_provider(0).unwrap();
        let fvar = font.read_table_data(tag::FVAR).unwrap();
        let axes: Vec<Fixed> = ReadScope::new(&fvar)
            .read::<FvarTable>()
            .unwrap()
            .axes()
            .map(|axis| match axis.axis_tag {
                tag::WGHT => Fixed::from(weight),
                _ => axis.default_value,
            })
            .collect();
        variations::instance(&font, &axes).unwrap().0
    }

    #[test]
    fn draws_a_name_like_the_whole_font() {
        let whole = std::fs::read(app_file(STATIC_CFF)).unwrap();
        let preview = create_preview(&app_file(STATIC_CFF), "思源宋体 é").unwrap();
        for character in "思源宋体é".chars() {
            let strokes = draw(&preview, character).unwrap();
            assert!(!strokes.is_empty(), "{character} is blank");
            assert_eq!(Some(strokes), draw(&whole, character), "{character}");
        }
        assert_eq!(draw(&preview, '黑'), None, "it has more than the name");
    }

    #[test]
    fn draws_a_variable_font_in_regular() {
        for (path, text) in [
            (VARIABLE, "思源 黑é"),
            (VARIABLE_CFF2, "思源 黑é"),
            (VARIABLE_WOFF2, "Inter é"),
        ] {
            let preview = create_preview(&app_file(path), text).unwrap();
            let regular = create_instance(path, 400);
            for character in text.chars() {
                let strokes = draw(&preview, character).unwrap();
                let whole = draw(&regular, character).unwrap();
                assert_eq!(strokes.is_empty(), character == ' ', "{character}");
                assert_eq!(strokes.len(), whole.len(), "{character}");
                for (point, expected) in strokes.iter().zip(whole) {
                    let distance = (*point - expected).length();
                    assert!(distance < 1.5, "{character}: {point:?}, not {expected:?}");
                }
            }
            assert_eq!(draw(&preview, 'N'), None, "it has more than the name");
            // macOS leaves holes in a `CFF` where strokes cross, as they do here.
            let preview = ReadScope::new(&preview).read::<FontData>().unwrap();
            let preview = preview.table_provider(0).unwrap();
            assert!(preview.has_table(tag::GLYF), "{path} is not TrueType");
            // The left edge in `hmtx` is where a TrueType outline gets drawn.
            let mut outlines = LocaGlyf::load(&preview).unwrap();
            let hmtx = preview.read_table_data(tag::HMTX).unwrap();
            for glyph in 1..text.chars().count() {
                let edge = &hmtx[glyph * 4 + 2..][..2];
                if let Some(outline) = outlines.glyph(glyph as u16).unwrap().bounding_box() {
                    assert_eq!(edge, outline.x_min.to_be_bytes(), "{path}: {glyph}");
                }
            }
        }
        // The default of this one is not Regular.
        let thin = create_instance(VARIABLE, 100);
        assert_ne!(
            draw(&create_instance(VARIABLE, 400), '思'),
            draw(&thin, '思')
        );
    }

    #[test]
    fn reads_only_the_outlines_it_needs() {
        struct Counted<'a>(File, &'a mut usize);
        impl Read for Counted<'_> {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                let read = self.0.read(buffer)?;
                *self.1 += read;
                Ok(read)
            }
        }
        impl Seek for Counted<'_> {
            fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
                self.0.seek(to)
            }
        }
        let count = |text: &str| {
            let mut read = 0;
            let path = app_file(VARIABLE);
            let data = std::fs::read(&path).unwrap();
            let directory = read_directory(&data).unwrap();
            let file = Counted(File::open(path).unwrap(), &mut read);
            Source(file, directory).preview(0x10000, text).unwrap();
            read
        };
        // Both read the same small tables.
        assert!(count("一") + 1500 < count("一思源黑宋体"));
    }

    #[test]
    fn refuses_what_it_cannot_draw() {
        let error = create_preview(&app_file(STATIC_CFF), "ي").unwrap_err();
        assert_eq!(error.to_string(), "it has none of the characters");
        assert!(create_preview(&app_file("package.json"), "a").is_err());

        let cut_off = std::env::temp_dir().join("readest-font-preview-cut-off.ttf");
        let whole = std::fs::read(app_file(VARIABLE)).unwrap();
        std::fs::write(&cut_off, &whole[..whole.len() / 2]).unwrap();
        let preview = create_preview(&cut_off, "思");
        std::fs::remove_file(&cut_off).unwrap();
        assert!(preview.is_err());
    }
}
