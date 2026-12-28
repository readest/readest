//! The webview: a Blitz document scripted by QuickJS (blitz-qjs-script), on the event-loop thread.
//!
//! Tauri reaches a webview through four things, and each maps onto Blitz + QuickJS here:
//! - the page URL (`tauri://localhost`): read through the webview's own custom-scheme handlers
//!   (Tauri's asset protocol), as are `<script src>`, stylesheets and images;
//! - initialization scripts: evaluated after `web.js` and before the page's scripts;
//! - IPC: Tauri's `ipc-protocol.js` calls `fetch("ipc://localhost/<cmd>")`, which `web.js` routes to
//!   the `ipc` scheme handler; `window.ipc.postMessage` goes to the IPC handler;
//! - `eval_script` (events, callbacks): evaluated in the page's context.
//!
//! Output is headless: frames are painted with cairo and, with `BLITZ_TAURI_OUT=DIR`, written as
//! PGM files. `BLITZ_TAURI_TAPS="x,y;#sel"` taps CSS-pixel points or the centre of the first
//! element matching a selector, press `key:Name` (e.g. `key:ArrowRight`) or type `type:TEXT`
//! into the focused field, one per painted frame (`BLITZ_TAURI_TAP_MS` apart, default 800);
//! `wait:MS` holds the next one back MS ms more;
//! `2x:` before a target taps it twice at once (a double tap) and `hold:` holds a finger on it for
//! `HOLD_MS` (a long press, which selects a word in a book); `select:X,Y>X2,Y2` holds a finger at
//! the first point, then drags it to the second (selecting the words between) and lifts it;
//! `drag:X,Y>X2,Y2` drags without the long press (a selection handle).
//! With `BLITZ_TAURI_TAP_IDLE_MS=Q` the next one goes as soon as nothing has painted for Q ms and
//! no JS timer is due within Q; those delays become its latest time.

use anyrender_cairo as cairo_scene;

use crate::fonts;
use blitz_qjs_script::eline;

use std::{
    borrow::Cow,
    collections::{HashMap, VecDeque},
    rc::Rc,
    sync::{Arc, Mutex, mpsc::Sender},
    time::{Duration, Instant},
};

use anyrender::PaintScene as _;
use blitz_dom::{Document as _, DocumentConfig};
use blitz_paint::paint_scene;
use blitz_qjs_script::QjsDocument;
use blitz_traits::{
    events::{
        BlitzPointerEvent, BlitzPointerId, MouseEventButton, MouseEventButtons, PointerCoords,
        PointerDetails, UiEvent,
    },
    net::{Bytes, NetHandler, NetProvider, Request},
    shell::{ColorScheme, Viewport},
};
use peniko::{Color, Fill, kurbo::Rect};
use rquickjs::{ArrayBuffer, Ctx, Function, Object};
use tauri_runtime::webview::{InitializationScript, UriSchemeProtocolHandler};
use url::Url;

use crate::Message;

pub(crate) type Protocols = Arc<HashMap<String, Box<UriSchemeProtocolHandler>>>;
/// Tauri's IPC handler with the `DetachedWebview` (and so the user-event type) already bound.
pub(crate) type IpcHandler = Box<dyn Fn(http::Request<String>)>;
pub(crate) type PageLoadHandler = Box<dyn Fn(Url, tauri_runtime::webview::PageLoadEvent) + Send>;

const WEB_JS: &str = include_str!("web.js");
/// `DOMParser` (XML), where the page has none: foliate-js reads EPUB package files with it.
const DOM_PARSER_JS: &str = include_str!("dom-parser.js");
/// `Intl` (QuickJS has none): plural rules, segmentation, collation and English formats.
const INTL_JS: &str = include_str!("intl.js");
/// ReadableStream/WritableStream/TransformStream (MIT, web-streams-polyfill 3.3.3): Next.js reads its
/// React Server Components payload through streams.
const STREAMS_JS: &str =
    include_str!("../../../vendor/web-streams-polyfill/polyfill.es2018.min.js");

/// Set when the runtime is created; log lines carry `t_ms` since then.
pub(crate) static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn t_ms() -> f64 {
    START
        .get()
        .map_or(0.0, |s| s.elapsed().as_secs_f64() * 1000.0)
}

/// Wall-clock milliseconds, the time a JS profile stamps its samples with.
#[cfg_attr(not(feature = "window"), allow(dead_code))]
fn unix_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis())
}

/// `scheme://host[:port]`, which Tauri's IPC handler wants in the `Origin` header.
fn origin(url: &Url) -> String {
    match (url.host_str(), url.port()) {
        (Some(h), Some(p)) => format!("{}://{h}:{p}", url.scheme()),
        (Some(h), None) => format!("{}://{h}", url.scheme()),
        _ => url.scheme().to_owned(),
    }
}

/// A URL's parts in web.js's `URL_PARTS` order, as the WHATWG getters give them, except `origin`:
/// `scheme://host` for any scheme with a host, as WebKit does for Tauri's `tauri://localhost`.
fn url_parts(u: &Url) -> Vec<String> {
    use url::quirks as q;
    [
        q::href(u),
        q::protocol(u),
        q::username(u),
        q::password(u),
        q::host(u),
        q::hostname(u),
        q::port(u),
        q::pathname(u),
        q::search(u),
        q::hash(u),
    ]
    .into_iter()
    .map(str::to_owned)
    .chain([origin(u)])
    .collect()
}

/// `blob:` URLs (URL.createObjectURL in web.js) and their bytes.
pub(crate) type Blobs = Arc<Mutex<HashMap<String, Vec<u8>>>>;

/// The app's custom scheme for `url`: its own scheme, or `<scheme>` for
/// `http://<scheme>.localhost/`, where Tauri serves custom schemes on Windows, Android and CEF
/// (readest-app reads books on Linux through `http://rangefile.localhost/`).
fn protocol_for<'a>(protocols: &'a Protocols, url: &Url) -> Option<&'a UriSchemeProtocolHandler> {
    let scheme = match url.host_str().and_then(|h| h.strip_suffix(".localhost")) {
        Some(scheme) if url.scheme() == "http" => scheme,
        _ => url.scheme(),
    };
    protocols.get(scheme).map(|h| &**h)
}

/// Reads `file:`, `blob:` and `data:` URLs, or calls a custom-scheme handler and waits for its
/// answer. Tauri's asset handler answers inline; one that answers from the main thread would
/// deadlock here, hence the timeout.
fn get_sync(protocols: &Protocols, blobs: &Blobs, label: &str, url: &Url) -> Option<Vec<u8>> {
    match url.scheme() {
        "file" => return std::fs::read(url.to_file_path().ok()?).ok(),
        "blob" => return blobs.lock().unwrap().get(url.as_str()).cloned(),
        "data" => {
            let data = data_url::DataUrl::process(url.as_str()).ok()?;
            return data.decode_to_vec().ok().map(|(body, _)| body);
        }
        _ => {}
    }
    let handler = protocol_for(protocols, url)?;
    let (tx, rx) = std::sync::mpsc::channel();
    let req = http::Request::builder()
        .uri(url.as_str())
        .method("GET")
        .body(Vec::new())
        .ok()?;
    handler(
        label,
        req,
        Box::new(move |res| {
            let _ = tx.send(res);
        }),
    );
    let res = rx.recv_timeout(Duration::from_secs(10)).ok()?;
    res.status()
        .is_success()
        .then(|| res.into_body().into_owned())
}

/// Blitz's resource requests (stylesheets, images, fonts), answered on the loop thread.
#[derive(Default)]
struct Net(Mutex<Vec<(Request, Box<dyn NetHandler>)>>);

impl NetProvider for Net {
    fn fetch(&self, _doc_id: usize, request: Request, handler: Box<dyn NetHandler>) {
        self.0.lock().unwrap().push((request, handler));
    }
}

/// Set by Blitz when the rendered document changed (a DOM mutation in the document, an image
/// loaded, ...): the only reason to paint. A JS timer that runs without touching the DOM (a
/// polling interval) must not cost a repaint, which on e-ink is a visible refresh.
/// `restyle`: only attributes the cascade reads changed; paint only if resolving the document
/// damages something.
/// The third field is when the page first changed since the loop last took it.
#[derive(Default)]
struct Redraw(
    std::sync::atomic::AtomicBool,
    std::sync::atomic::AtomicBool,
    Mutex<Option<Instant>>,
);

impl Redraw {
    fn changed(&self) {
        self.2
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(Instant::now);
    }

    fn take_changed_at(&self) -> Option<Instant> {
        self.2.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

impl blitz_traits::shell::ShellProvider for Redraw {
    fn request_redraw(&self) {
        if !self.0.swap(true, std::sync::atomic::Ordering::Relaxed) {
            self.changed();
        }
    }
    fn request_restyle(&self) {
        if !self.1.swap(true, std::sync::atomic::Ordering::Relaxed) {
            self.changed();
        }
    }
}

/// What the JS ops need; shared with their closures.
struct OpState {
    id: u32,
    label: String,
    protocols: Protocols,
    blobs: Blobs,
    ipc: Option<IpcHandler>,
    tx: Sender<Message>,
    url: Arc<Mutex<String>>,
    /// Where the page's localStorage is kept (the webview's data directory); none keeps it in
    /// memory.
    data_dir: Option<std::path::PathBuf>,
    /// The page's sessionStorage as it left for the next page.
    session: std::cell::RefCell<Option<String>>,
    /// Until when the screen keeps what it shows, whatever the page draws (web.js `__blitzHoldScreen`).
    hold: std::cell::Cell<Option<Instant>>,
    /// The window's fetches so far: an answer to one of a page that is gone finds no fetch of the
    /// next page's under its number.
    fetches: std::cell::Cell<u32>,
}

/// What the page's `fetch` number `id` gets: a response, or why it failed (a network error).
pub(crate) type FetchResult = Result<http::Response<Cow<'static, [u8]>>, String>;

/// Settles the page's `fetch` number `id` (web.js `__tauriFetchDone`/`__tauriFetchFailed`).
fn answer_fetch(doc: &mut QjsDocument, id: u32, res: FetchResult) {
    let res = match res {
        Ok(res) => res,
        Err(e) => {
            if std::env::var_os("BLITZ_TAURI_TRACE_FETCH").is_some() {
                eline!("fetch #{id} failed @{:.1} {e}", t_ms());
            }
            doc.context().with(|ctx| {
                let Ok(f) = ctx.globals().get::<_, Function>("__tauriFetchFailed") else {
                    return;
                };
                if let Err(e) = f.call::<_, ()>((id, e)) {
                    log::error!("__tauriFetchFailed: {e}");
                }
            });
            doc.run_jobs();
            return;
        }
    };
    let status = res.status().as_u16();
    if std::env::var_os("BLITZ_TAURI_TRACE_FETCH").is_some() {
        let body =
            String::from_utf8_lossy(&res.body()[..res.body().len().min(160)]).replace('\n', " ");
        eline!("fetch #{id} -> {status} @{:.1} {body}", t_ms());
    }
    let headers: Vec<String> = res
        .headers()
        .iter()
        .flat_map(|(k, v)| {
            [
                k.as_str().to_owned(),
                v.to_str().unwrap_or_default().to_owned(),
            ]
        })
        .collect();
    let body = res.into_body().into_owned();
    doc.context().with(|ctx| {
        let Ok(f) = ctx.globals().get::<_, Function>("__tauriFetchDone") else {
            return;
        };
        let Ok(buf) = ArrayBuffer::new(ctx.clone(), body) else {
            return;
        };
        if let Err(e) = f.call::<_, ()>((id, status, headers, buf)) {
            log::error!("__tauriFetchDone: {e}");
        }
    });
    doc.run_jobs();
}

pub(crate) struct BlitzWebview {
    pub id: u32,
    pub label: String,
    pub url: Arc<Mutex<String>>,
    doc: Option<QjsDocument>,
    ops: Rc<OpState>,
    init_scripts: Vec<InitializationScript>,
    page_load: Option<PageLoadHandler>,
    net: Arc<Net>,
    redraw: Arc<Redraw>,
    caches: cairo_scene::Caches,
    w: u32,
    h: u32,
    scale: f32,
    dirty: bool,
    /// Only a restyle was asked for since the last paint: paint if it damages something.
    restyled: bool,
    /// Why the page became dirty since the last paint (BLITZ_TAURI_TRACE_LOOP's frame lines): `l`
    /// page load, `n` a resource arrived, `k` scripted input, `r` Blitz asked for a redraw (a DOM
    /// change, an image, ...), `s` a restyle that changed something, `a` an animation frame.
    causes: String,
    /// When the page last became dirty (unpainted changes since then).
    dirty_since: Option<Instant>,
    /// Input arrived since the last turn: if it changed the page, paint before running timers.
    input: bool,
    frames: u32,
    out: Option<String>,
    taps: VecDeque<String>,
    next_tap: Option<Instant>,
    /// `BLITZ_TAURI_TAP_IDLE_MS`: send a scripted input once the page has been this quiet,
    /// before `next_tap` if it comes first.
    tap_idle: Option<Duration>,
    last_paint: Option<Instant>,
    /// The drawing commands of the last frame painted, and its size.
    last_scene: Option<(u32, u32, anyrender::Scene)>,
    /// The last frame painted: the next draws over it where its commands changed.
    surface: Option<cairo::ImageSurface>,
    /// The box of the screen the last frame drew (device pixels).
    drawn: Rect,
    /// Frames whose drawing commands were recorded: painted, or found the same as the last.
    recorded: u32,
    /// Next frame of a running CSS animation/transition (BLITZ_TAURI_ANIM_MS apart, default 33).
    next_anim: Option<Instant>,
    /// BLITZ_TAURI_EVAL=file.js, evaluated once BLITZ_TAURI_EVAL_MS (default 5000) after navigate.
    probe: Option<(Instant, String)>,
    pointers: Arc<atomic_refcell::AtomicRefCell<Vec<BlitzPointerEvent>>>,
    lifts: Arc<Lifts>,
    /// The screen was held (`OpState::hold`) when last asked.
    held: bool,
    /// The finger landed on a held screen: the page isn't told of it, nor of its lift.
    on_held: bool,
    /// The window's visibility (shared with it): a hidden window runs its page but paints nothing,
    /// so an app with `"visible": false` shows its first frame when it calls `show()`.
    pub visible: Arc<std::sync::atomic::AtomicBool>,
    /// BLITZ_TAURI_WINDOW: frames shown on a screen, its input sent back as `Message::Pointer`.
    #[cfg(feature = "window")]
    display: Option<crate::display::Display>,
}

pub(crate) struct WebviewInit {
    pub id: u32,
    pub label: String,
    pub url: Arc<Mutex<String>>,
    pub protocols: Protocols,
    pub ipc: Option<IpcHandler>,
    pub init_scripts: Vec<InitializationScript>,
    pub page_load: Option<PageLoadHandler>,
    pub tx: Sender<Message>,
    pub data_dir: Option<std::path::PathBuf>,
}

fn env<T: std::str::FromStr>(k: &str, d: T) -> T {
    std::env::var(k)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(d)
}

/// When the finger last landed, as the display saw it, and its lifts that the page hasn't got yet:
/// whether each came before the time of a long press (bootstrap.js's `LONG_PRESS_MS`).
#[derive(Default)]
struct Lifts(Mutex<(Option<Instant>, std::collections::VecDeque<bool>)>);

impl Lifts {
    fn seen(&self, down: bool, at: Instant) {
        let (landed, waiting) = &mut *self.0.lock().unwrap();
        if down {
            *landed = Some(at);
        } else {
            waiting.push_back(landed.is_some_and(|t| at - t < Duration::from_millis(500)));
        }
    }

    fn tap_waits(&self) -> bool {
        self.0.lock().unwrap().1.front() == Some(&true)
    }
}

impl BlitzWebview {
    pub fn new(init: WebviewInit) -> Self {
        // BLITZ_TAURI_SIZE=WxH device pixels (default: a Paperwhite 5 portrait), BLITZ_TAURI_SCALE. A
        // window that is a whole screen has its own.
        let size = std::env::var("BLITZ_TAURI_SIZE").unwrap_or("1236x1648".into());
        let (w, h) = size
            .split_once('x')
            .map(|(a, b)| (a.parse().unwrap(), b.parse().unwrap()))
            .unwrap();
        let taps = std::env::var("BLITZ_TAURI_TAPS")
            .unwrap_or_default()
            .split(';')
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty())
            .collect();
        let lifts = Arc::<Lifts>::default();
        #[cfg(feature = "window")]
        let display = {
            let (tx, webview, lifts) = (init.tx.clone(), init.id, lifts.clone());
            crate::display::Display::from_env(
                w,
                h,
                &format!("Readest Lite ({})", init.label),
                move |input| {
                    // BLITZ_TAURI_TRACE_LOOP=1: when the window's input arrived, to set against
                    // when the event loop got to it (the `pointer` line).
                    if let crate::display::Input::Pointer { x, y, down } = input
                        && std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some()
                    {
                        eline!(
                            "{{\"label\": \"input\", \"t_ms\": {:.1}, \"unix_ms\": {}, \"down\": {down}, \"x\": {x:.0}, \"y\": {y:.0}}}",
                            t_ms(),
                            unix_ms()
                        );
                    }
                    if let crate::display::Input::Pointer { down, .. } = input {
                        lifts.seen(down, Instant::now());
                    }
                    let _ = tx.send(match input {
                        crate::display::Input::Pointer { x, y, down } => Message::Pointer {
                            webview,
                            x,
                            y,
                            down,
                        },
                        crate::display::Input::Move { x, y } => {
                            Message::PointerMove { webview, x, y }
                        }
                        crate::display::Input::Key(name) => Message::Key { webview, name },
                        crate::display::Input::Close => Message::Exit(0),
                    });
                },
            )
        };
        #[cfg(feature = "window")]
        let ((w, h), scale) = display
            .as_ref()
            .map_or(((w, h), None), |d| (d.size(), d.scale));
        #[cfg(not(feature = "window"))]
        let scale = None;
        Self {
            id: init.id,
            label: init.label.clone(),
            url: init.url.clone(),
            doc: None,
            ops: Rc::new(OpState {
                id: init.id,
                label: init.label,
                protocols: init.protocols,
                blobs: Blobs::default(),
                ipc: init.ipc,
                tx: init.tx,
                url: init.url,
                data_dir: init.data_dir,
                session: Default::default(),
                hold: Default::default(),
                fetches: Default::default(),
            }),
            init_scripts: init.init_scripts,
            page_load: init.page_load,
            net: Arc::new(Net::default()),
            redraw: Arc::new(Redraw::default()),
            caches: cairo_scene::Caches::new(),
            w,
            h,
            scale: env("BLITZ_TAURI_SCALE", scale.unwrap_or(2.5)),
            dirty: false,
            restyled: false,
            causes: String::new(),
            dirty_since: None,
            input: false,
            frames: 0,
            out: std::env::var("BLITZ_TAURI_OUT").ok(),
            taps,
            next_tap: None,
            tap_idle: std::env::var("BLITZ_TAURI_TAP_IDLE_MS")
                .ok()
                .and_then(|v| v.parse().ok())
                .map(Duration::from_millis),
            last_paint: None,
            last_scene: None,
            surface: None,
            drawn: Rect::ZERO,
            recorded: 0,
            next_anim: None,
            probe: None,
            pointers: Default::default(),
            lifts,
            held: false,
            on_held: false,
            visible: Arc::new(std::sync::atomic::AtomicBool::new(true)),
            #[cfg(feature = "window")]
            display,
        }
    }

    /// Loads `url`: HTML through the custom-scheme handlers, then `web.js`, the initialization
    /// scripts and the page's scripts.
    pub fn navigate(&mut self, url: &str) {
        let t = Instant::now();
        let Ok(parsed) = Url::parse(url) else {
            log::error!("webview {}: bad url {url}", self.label);
            return;
        };
        *self.url.lock().unwrap() = url.to_owned();
        // The last page first: a Kindle has no memory for two.
        self.doc = None;
        let html = get_sync(&self.ops.protocols, &self.ops.blobs, &self.label, &parsed)
            .unwrap_or_else(|| {
                log::error!("webview {}: cannot load {url}", self.label);
                Vec::new()
            });
        let font_ctx = std::env::var("BLITZ_FONTS")
            .ok()
            .filter(|d| !d.is_empty())
            .map(|d| fonts::bundled(&d));
        let config = DocumentConfig {
            base_url: Some(url.to_owned()),
            viewport: Some(Viewport::new(
                self.w,
                self.h,
                self.scale,
                ColorScheme::Light,
            )),
            net_provider: Some(self.net.clone()),
            shell_provider: Some(self.redraw.clone()),
            font_ctx,
            ..DocumentConfig::default()
        };
        let mut doc = QjsDocument::from_html(&String::from_utf8_lossy(&html), config);
        let html_ms = t.elapsed().as_secs_f64() * 1000.0;
        doc.context()
            .with(|ctx| install_ops(&ctx, self.ops.clone(), &parsed));
        doc.eval(STREAMS_JS, "web-streams-polyfill.js");
        doc.eval(WEB_JS, "web.js");
        doc.eval(DOM_PARSER_JS, "dom-parser.js");
        doc.eval(INTL_JS, "intl.js");
        for (i, s) in self.init_scripts.iter().enumerate() {
            doc.eval(&s.script, &format!("init-{i}"));
        }
        // BLITZ_TAURI_INIT=file.js: one more initialization script (diagnostics, e.g. hooks that
        // must exist before the page's scripts run).
        if let Some(src) =
            std::env::var_os("BLITZ_TAURI_INIT").and_then(|p| std::fs::read_to_string(p).ok())
        {
            doc.eval(&src, "init-env");
        }
        let (protocols, blobs, label) = (
            self.ops.protocols.clone(),
            self.ops.blobs.clone(),
            self.label.clone(),
        );
        doc.set_script_loader(Box::new(move |u| get_sync(&protocols, &blobs, &label, u)));
        // BLITZ_TAURI_QJS_CACHE=DIR|off (default $HOME/.cache/tauri-runtime-blitz/qjs): page scripts
        // run from cached bytecode after the first launch.
        let cache = match std::env::var("BLITZ_TAURI_QJS_CACHE") {
            Ok(v) if v == "off" => None,
            Ok(v) => Some(std::path::PathBuf::from(v)),
            Err(_) => std::env::var_os("HOME")
                .map(|h| std::path::Path::new(&h).join(".cache/tauri-runtime-blitz/qjs")),
        };
        doc.set_bytecode_cache_dir(cache);
        if let Some(h) = &self.page_load {
            h(
                parsed.clone(),
                tauri_runtime::webview::PageLoadEvent::Started,
            );
        }
        let t_scripts = Instant::now();
        doc.execute_scripts();
        let scripts_ms = t_scripts.elapsed().as_secs_f64() * 1000.0;
        if let Some(h) = &self.page_load {
            h(parsed, tauri_runtime::webview::PageLoadEvent::Finished);
        }
        self.doc = Some(doc);
        self.dirty = true;
        cause(&mut self.causes, 'l');
        self.probe = std::env::var("BLITZ_TAURI_EVAL")
            .ok()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .map(|src| {
                (
                    Instant::now() + Duration::from_millis(env("BLITZ_TAURI_EVAL_MS", 5000)),
                    src,
                )
            });
        self.report_js();
        eline!(
            "{{\"label\": \"navigate\", \"t_ms\": {:.1}, \"url\": \"{url}\", \"html_ms\": {html_ms:.1}, \"scripts_ms\": {scripts_ms:.1}, \"total_ms\": {:.1}}}",
            t_ms(),
            t.elapsed().as_secs_f64() * 1000.0
        );
    }

    pub fn eval(&mut self, script: &str) {
        if let Some(doc) = self.doc.as_mut() {
            doc.eval(script, "eval_script");
        }
    }

    pub fn fetch_done(&mut self, id: u32, res: FetchResult) {
        if let Some(doc) = self.doc.as_mut() {
            answer_fetch(doc, id, res);
        }
    }

    /// When the loop should wake for this webview: a due JS timer, a pending paint or tap.
    pub fn deadline(&self) -> Option<Instant> {
        let now = Instant::now();
        let timer = self.doc.as_ref().and_then(QjsDocument::next_wake_deadline);
        let shown = self.visible.load(std::sync::atomic::Ordering::Relaxed);
        let soon = ((self.dirty && shown) || !self.net.0.lock().unwrap().is_empty()).then_some(now);
        [
            timer,
            soon,
            self.next_tap,
            self.tap_idle
                .zip(self.last_paint)
                .filter(|_| self.next_tap.is_some())
                .map(|(q, p)| p + q)
                .filter(|&t| t > now),
            self.next_anim,
            self.ops.hold.get(),
            self.probe.as_ref().map(|p| p.0),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// One loop turn: resources, due timers, a due tap, then a paint if anything changed.
    pub fn tick(&mut self) {
        let Some(doc) = self.doc.as_mut() else { return };
        let t_start = t_ms();
        // One animation time for the turn's tasks, their layout reads and its frame.
        blitz_qjs_script::advance_animation_time();
        let queue = std::mem::take(&mut *self.net.0.lock().unwrap());
        for (req, handler) in queue {
            let url = req.url.to_string();
            match get_sync(&self.ops.protocols, &self.ops.blobs, &self.label, &req.url) {
                Some(b) => handler.bytes(url, Bytes::from(b)),
                None => handler.error(url, "not found".into()),
            }
            self.dirty = true;
            cause(&mut self.causes, 'n');
        }
        let t_net = t_ms();
        if std::mem::take(&mut self.input) {
            if self
                .redraw
                .0
                .swap(false, std::sync::atomic::Ordering::Relaxed)
            {
                self.dirty = true;
                cause(&mut self.causes, 'r');
            }
            self.restyled |= self
                .redraw
                .1
                .swap(false, std::sync::atomic::Ordering::Relaxed);
            if (self.dirty || self.restyled)
                && self.visible.load(std::sync::atomic::Ordering::Relaxed)
            {
                let now = Instant::now();
                let next_timer = doc.next_timer_deadline();
                if should_paint(Some(now), next_timer, true, now) {
                    self.paint();
                }
            }
        }
        // The finger has tapped, while the page was busy: the page gets its lift before its timers
        // run, of which one would take the tap for a long press.
        if self.lifts.tap_waits() {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        doc.poll(None);
        let frame = doc.take_frame();
        let t_poll = t_ms();
        if self
            .probe
            .as_ref()
            .is_some_and(|(at, _)| *at <= Instant::now())
            && let Some((_, src)) = self.probe.take()
        {
            doc.eval(&src, "probe");
            doc.run_jobs();
        }
        let now = Instant::now();
        let tap_due = self.next_tap.is_some_and(|t| {
            t <= now
                || self.tap_idle.is_some_and(|q| {
                    !self.dirty
                        && !self.restyled
                        && page_is_quiet(self.last_paint, doc.next_timer_deadline(), q, now)
                })
        });
        // Input lines carry the time the input was sent (also as the wall-clock time a JS profile
        // stamps its samples with) and how long its handlers ran.
        let t0 = t_ms();
        let unix0 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        // `wait:MS` holds the next input back MS ms more (e.g. while a book opens).
        if tap_due && let Some(ms) = self.taps.front().and_then(|t| t.strip_prefix("wait:")) {
            let ms = ms.parse().unwrap_or(0);
            self.taps.pop_front();
            self.next_tap = Some(Instant::now() + Duration::from_millis(ms));
        } else if tap_due
            && let Some(step) = self.taps.front()
            && let Some((kind, name)) = step.split_once(':')
            && (kind == "key" || kind == "type")
        {
            // `key:NAME` presses one key; `type:TEXT` types TEXT, a key press per character.
            let ok = if kind == "key" {
                [true, false]
                    .into_iter()
                    .all(|down| send_key(doc, name, down))
            } else {
                name.chars().all(|c| {
                    [true, false]
                        .into_iter()
                        .all(|down| send_key(doc, c.encode_utf8(&mut [0; 4]), down))
                })
            };
            eline!(
                "{{\"label\": \"key\", \"t_ms\": {t0:.1}, \"unix_ms\": {}, \"handler_ms\": {:.1}, \"key\": \"{name}\", \"ok\": {ok}}}",
                unix0,
                t_ms() - t0
            );
            self.taps.pop_front();
            self.next_tap = None;
            self.dirty = true;
            cause(&mut self.causes, 'k');
            self.input = true;
        } else if self.next_tap.is_some_and(|t| t <= now)
            && let Some(((ax, ay), (bx, by))) = self
                .taps
                .front()
                .and_then(|t| t.strip_prefix("move:"))
                .and_then(|t| t.split_once('>'))
                .and_then(|(a, b)| point_of(a).zip(point_of(b)))
        {
            // The drag of a `select:`, over the way from A to B as a finger moves.
            for i in 1..=8 {
                let f = i as f32 / 8.0;
                let (x, y) = (ax + (bx - ax) * f, ay + (by - ay) * f);
                send_pointer(doc, &self.pointers, x, y, Touch::Move);
            }
            self.taps.pop_front();
            self.next_tap = Some(Instant::now() + Duration::from_millis(100));
            self.dirty = true;
            cause(&mut self.causes, 'k');
            self.input = true;
        } else if self.next_tap.is_some_and(|t| t <= now)
            && let Some((x, y)) = self
                .taps
                .front()
                .and_then(|t| t.strip_prefix("release:"))
                .and_then(point_of)
        {
            // The end of a `hold:`, not an input of its own.
            send_pointer(doc, &self.pointers, x, y, Touch::Up);
            self.taps.pop_front();
            self.next_tap = None;
            self.dirty = true;
            cause(&mut self.causes, 'k');
            self.input = true;
        } else if tap_due && let Some(step) = self.taps.pop_front() {
            // The finger goes down `n` times; 0: once, lifted HOLD_MS later.
            let (target, n) = if let Some(t) = step.strip_prefix("2x:") {
                (t, 2)
            } else if let Some(t) = step.strip_prefix("hold:") {
                (t, 0)
            } else if let Some(t) = drag_of(&step) {
                (t.split_once('>').map_or(t, |(a, _)| a), 0)
            } else {
                (step.as_str(), 1)
            };
            let point = match point_of(target) {
                Some(p) => Some(p),
                None => {
                    let mut d = doc.inner_mut();
                    d.resolve(blitz_qjs_script::animation_time());
                    let id = d.query_selector(target).ok().flatten();
                    id.and_then(|id| d.get_client_bounding_rect(id))
                        .map(|r| ((r.x + r.width / 2.0) as f32, (r.y + r.height / 2.0) as f32))
                }
            };
            let Some((x, y)) = point else {
                eline!(
                    "{{\"label\": \"tap\", \"target\": \"{target}\", \"error\": \"not found\"}}"
                );
                self.next_tap = None;
                return;
            };
            let t0 = t_ms();
            let unix0 = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_millis());
            for _ in 0..n {
                for touch in [Touch::Down, Touch::Up] {
                    send_pointer(doc, &self.pointers, x, y, touch);
                }
            }
            if n == 0 {
                send_pointer(doc, &self.pointers, x, y, Touch::Down);
                match drag_of(&step).and_then(|t| t.split_once('>')) {
                    Some((_, to)) => {
                        self.taps.push_front(format!("release:{to}"));
                        self.taps.push_front(format!("move:{x},{y}>{to}"));
                    }
                    None => self.taps.push_front(format!("release:{x},{y}")),
                }
            }
            eline!(
                "{{\"label\": \"tap\", \"t_ms\": {t0:.1}, \"unix_ms\": {}, \"handler_ms\": {:.1}, \"target\": \"{step}\", \"x\": {x:.0}, \"y\": {y:.0}}}",
                unix0,
                t_ms() - t0
            );
            // A drag moves 100 ms after the press, before a long press would select a word.
            let held = if step.starts_with("drag:") {
                100
            } else {
                HOLD_MS
            };
            self.next_tap = (n == 0).then(|| Instant::now() + Duration::from_millis(held));
            self.dirty = true;
            cause(&mut self.causes, 'k');
            self.input = true;
        }
        if self
            .redraw
            .0
            .swap(false, std::sync::atomic::Ordering::Relaxed)
        {
            self.dirty = true;
            cause(&mut self.causes, 'r');
        }
        self.restyled |= self
            .redraw
            .1
            .swap(false, std::sync::atomic::Ordering::Relaxed);
        // An animation frame restyles: it paints only if that changed something (a stepped
        // animation, such as the e-ink spinner, holds most of its frames).
        if self.next_anim.is_some_and(|t| t <= Instant::now()) {
            self.restyled = true;
            cause(&mut self.causes, 'a');
        }
        self.report_js();
        self.held();
        let now = Instant::now();
        // Dirty since the page changed, which may be well before the task that changed it ended.
        let changed_at = self.redraw.take_changed_at();
        if self.dirty || self.restyled {
            self.dirty_since
                .get_or_insert(changed_at.map_or(now, |t| t.min(now)));
        }
        let next_timer = self.doc.as_ref().and_then(QjsDocument::next_timer_deadline);
        let t_input = t_ms();
        let paint = (self.dirty || self.restyled)
            && should_paint(self.dirty_since, next_timer, frame, now)
            && self.visible.load(std::sync::atomic::Ordering::Relaxed);
        if paint {
            self.paint();
        }
        // BLITZ_TAURI_TRACE_LOOP=1: turns over 5 ms, split into resources, timers and their jobs
        // (poll), input and a paint (whose own line follows); `forced_ms` is the part of the turn
        // spent on style and layout that JS read, `forced_n` the reads that did work.
        let end = t_ms();
        let (forced_ms, forced_n) = blitz_qjs_script::take_forced_layout();
        if std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some() && end - t_start > 5.0 {
            eline!(
                "{{\"label\": \"tick\", \"t_ms\": {t_start:.1}, \"net_ms\": {:.1}, \"poll_ms\": {:.1}, \"input_ms\": {:.1}, \"paint_ms\": {:.1}, \"forced_ms\": {forced_ms:.1}, \"forced_n\": {forced_n}, \"dirty\": {}}}",
                t_net - t_start,
                t_poll - t_net,
                t_input - t_poll,
                if paint { end - t_input } else { 0.0 },
                self.dirty
            );
        }
    }

    /// Pointer input from the display window at device pixels `x`, `y`. Repaints only if the page
    /// asks for it (a click that changes nothing paints nothing).
    #[cfg_attr(not(feature = "window"), allow(dead_code))]
    pub fn pointer(&mut self, x: f32, y: f32, down: bool) {
        if !down {
            self.lifts.0.lock().unwrap().1.pop_front();
        }
        if down {
            self.on_held = self.held();
        }
        if self.on_held {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        let t0 = t_ms();
        let touch = if down { Touch::Down } else { Touch::Up };
        send_pointer(doc, &self.pointers, x / self.scale, y / self.scale, touch);
        self.input = true;
        if std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some() {
            eline!(
                "{{\"label\": \"pointer\", \"t_ms\": {t0:.1}, \"handler_ms\": {:.1}, \"down\": {down}}}",
                t_ms() - t0
            );
        }
    }

    /// The finger moved while down, at device pixels `x`, `y`: over a scroller, past the touch
    /// slop, it pans.
    pub fn pointer_move(&mut self, x: f32, y: f32) {
        if self.on_held {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        send_pointer(
            doc,
            &self.pointers,
            x / self.scale,
            y / self.scale,
            Touch::Move,
        );
        self.input = true;
    }

    /// A key pressed and released in the display window.
    pub fn key(&mut self, name: &str) {
        if self.held() {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        for down in [true, false] {
            send_key(doc, name, down);
        }
        self.input = true;
    }

    /// Whether the screen is held. When that ends, what the page drew meanwhile is due.
    fn held(&mut self) -> bool {
        let hold = &self.ops.hold;
        hold.set(hold.get().filter(|t| Instant::now() < *t));
        let held = hold.get().is_some();
        self.dirty |= self.held && !held;
        self.held = held;
        held
    }

    fn report_js(&mut self) {
        let Some(doc) = self.doc.as_mut() else { return };
        for e in doc.take_js_errors() {
            eline!("js error [{}]: {e}", self.label);
        }
        for m in doc.take_messages() {
            eline!("console [{}]: {m}", self.label);
        }
    }

    fn paint(&mut self) {
        let Some(doc) = self.doc.as_mut() else { return };
        let t = Instant::now();
        doc.inner_mut().resolve(blitz_qjs_script::animation_time());
        let damaged = doc.inner_mut().take_damage();
        // Only a restyle was asked for, and it changed nothing on the page: nothing to paint.
        if self.restyled && !self.dirty {
            self.restyled = false;
            if !damaged {
                self.dirty_since = None;
                if std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some() {
                    eline!(
                        "{{\"label\": \"skip\", \"t_ms\": {:.1}, \"layout_ms\": {:.1}}}",
                        t_ms(),
                        t.elapsed().as_secs_f64() * 1000.0
                    );
                }
                self.after_frame();
                return;
            }
            cause(&mut self.causes, 's');
        }
        self.restyled = false;
        // ResizeObserver callbacks see the new layout, as in a browser between layout and paint.
        // If they changed the page, it is about to change again: paint once that settles (they
        // only fire on size changes, so this ends). If not, this layout is the frame's.
        let resized = doc.call_global("__blitzAfterLayout", ()).unwrap_or(0.0) > 0.0;
        // A glide's `scroll` event is a new timer, which the loop has to wake for.
        doc.run_jobs();
        if resized {
            self.report_js();
            let changed =
                |f: &std::sync::atomic::AtomicBool| f.load(std::sync::atomic::Ordering::Relaxed);
            if changed(&self.redraw.0) || changed(&self.redraw.1) {
                return;
            }
        }
        if self.held() {
            self.dirty = false;
            self.dirty_since = None;
            self.after_frame();
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        let layout_ms = t.elapsed().as_secs_f64() * 1000.0;
        // The frame's drawing commands. When they draw what the last frame's did, the page looks
        // as it did (a section preloaded out of sight, a style written where it doesn't show, the
        // blank reader of a book still opening): rasterizing and presenting it would change no
        // pixel (~90 ms on a Kindle, where recording takes ~4).
        let mut commands = anyrender::Scene::new();
        paint_scene(
            &mut commands,
            &mut doc.inner_mut(),
            f64::from(self.scale),
            self.w,
            self.h,
            0,
            0,
        );
        let record_ms = t.elapsed().as_secs_f64() * 1000.0 - layout_ms;
        self.recorded += 1;
        if self.last_scene.as_ref().is_some_and(|(w, h, last)| {
            (*w, *h) == (self.w, self.h) && crate::frame::same_pixels(last, &commands)
        }) {
            if std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some() {
                eline!(
                    "{{\"label\": \"skip\", \"t_ms\": {:.1}, \"layout_ms\": {layout_ms:.1}, \"record_ms\": {record_ms:.1}, \"same\": true, \"cause\": \"{}\"}}",
                    t_ms(),
                    std::mem::take(&mut self.causes)
                );
            }
            self.dirty = false;
            self.dirty_since = None;
            self.after_frame();
            return;
        }
        // Over the last frame, only where the commands changed (a spinner's turn: a box ~120 px
        // square of a Kindle's 1072×1448 screen, whose whole raster takes ~85 ms there).
        let all = Rect::new(0.0, 0.0, f64::from(self.w), f64::from(self.h));
        let (mut surface, drawn) = match (self.surface.take(), &self.last_scene) {
            (Some(s), Some((w, h, last))) if (*w, *h) == (self.w, self.h) => {
                let box_ =
                    crate::frame::changed(last, &commands, &mut |g| self.caches.glyph_box(g));
                // and the pixels antialiasing touches around it, if any of them are on the screen
                let r = box_
                    .map(|r| r.inflate(1.0, 1.0).expand())
                    .filter(|r| r.overlaps(all))
                    .map_or(Rect::ZERO, |r| r.intersect(all));
                (s, r)
            }
            _ => (
                cairo::ImageSurface::create(cairo::Format::Rgb24, self.w as i32, self.h as i32)
                    .unwrap(),
                all,
            ),
        };
        self.last_scene = Some((self.w, self.h, commands));
        self.drawn = drawn;
        {
            let cr = cairo::Context::new(&surface).unwrap();
            cr.rectangle(drawn.x0, drawn.y0, drawn.width(), drawn.height());
            cr.clip();
            let mut scene = cairo_scene::CairoScene::new(cr, &mut self.caches);
            scene.fill(
                Fill::NonZero,
                Default::default(),
                Color::WHITE,
                Default::default(),
                &all,
            );
            paint_scene(
                &mut scene,
                &mut doc.inner_mut(),
                f64::from(self.scale),
                self.w,
                self.h,
                0,
                0,
            );
        }
        surface.flush();
        let paint_ms = t.elapsed().as_secs_f64() * 1000.0 - layout_ms - record_ms;
        let t_present = Instant::now();
        // the box sent to the window ("none": nothing changed)
        #[allow(unused_mut)]
        let mut sent = String::from("null");
        #[cfg(feature = "window")]
        if let Some(d) = &self.display {
            let stride = surface.stride() as usize;
            let mut rect = None;
            if surface
                .with_data(|data| {
                    let r = drawn;
                    let within = (r.x0 as usize, r.y0 as usize, r.x1 as usize, r.y1 as usize);
                    rect = d.present(data, stride, within);
                })
                .is_ok()
            {
                sent = rect.map_or("\"none\"".into(), |(x0, y0, x1, y1)| {
                    format!("[{x0}, {y0}, {x1}, {y1}]")
                });
            }
        }
        let present_ms = t_present.elapsed().as_secs_f64() * 1000.0;
        if let Some(out) = &self.out {
            let stride = surface.stride() as usize;
            let data = surface.data().unwrap();
            let (w, h) = (self.w as usize, self.h as usize);
            let mut pgm = format!("P5\n{w} {h}\n255\n").into_bytes();
            for y in 0..h {
                pgm.extend(
                    data[y * stride..y * stride + w * 4]
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .map(|p| {
                            ((u32::from(p[2]) * 77 + u32::from(p[1]) * 150 + u32::from(p[0]) * 29)
                                >> 8) as u8
                        }),
                );
            }
            let _ = std::fs::write(format!("{out}/{}-{:03}.pgm", self.label, self.frames), pgm);
        }
        self.surface = Some(surface);
        // BLITZ_TAURI_DUMP=1: the DOM as HTML next to each frame (diagnostics).
        if let (Some(out), Some(_)) = (&self.out, std::env::var_os("BLITZ_TAURI_DUMP")) {
            let html = doc.inner().root_element().outer_html();
            let _ = std::fs::write(
                format!("{out}/{}-{:03}.html", self.label, self.frames),
                html,
            );
        }
        // BLITZ_TAURI_TRACE_HEAP=1: the JS heap size too. Measuring it walks every JS object
        // (~20 ms on the host, more than a paint on a Kindle), so not on every frame by default.
        // And the images: cairo's surfaces, of those the ones of images gone, decoded pixels.
        let mut heap = std::env::var_os("BLITZ_TAURI_TRACE_HEAP").map_or(String::new(), |_| {
            let (img, gone, px) = self.caches.image_kb();
            format!(
                ", \"js_heap_kb\": {}, \"img_kb\": {img}, \"img_gone_kb\": {gone}, \"img_px_kb\": {px}",
                doc.js_memory().0 / 1024
            )
        });
        if std::env::var_os("BLITZ_TAURI_TRACE_LOOP").is_some() {
            heap += &format!(", \"cause\": \"{}\"", std::mem::take(&mut self.causes));
        }
        eline!(
            "{{\"label\": \"frame\", \"t_ms\": {:.1}, \"n\": {}, \"layout_ms\": {layout_ms:.1}, \"record_ms\": {record_ms:.1}, \"paint_ms\": {paint_ms:.1}, \"present_ms\": {present_ms:.1}, \"drawn\": [{}, {}, {}, {}], \"sent\": {sent}{heap}}}",
            t_ms(),
            self.frames,
            drawn.x0,
            drawn.y0,
            drawn.x1,
            drawn.y1,
        );
        self.frames += 1;
        self.dirty = false;
        self.dirty_since = None;
        self.last_paint = Some(Instant::now());
        self.after_frame();
    }

    /// After a frame, painted or the same as the last: keep painting only while something
    /// animates (an idle page paints nothing), and time the next scripted input from it.
    fn after_frame(&mut self) {
        self.next_anim = self
            .doc
            .as_ref()
            .is_some_and(|d| d.inner().is_animating())
            .then(|| Instant::now() + Duration::from_millis(env("BLITZ_TAURI_ANIM_MS", 33)));
        if !self.taps.is_empty() && self.next_tap.is_none() {
            self.next_tap =
                Some(Instant::now() + Duration::from_millis(env("BLITZ_TAURI_TAP_MS", 800)));
        }
    }
}

/// Adds `c` to the causes of the coming frame (see `BlitzWebview::causes`).
fn cause(causes: &mut String, c: char) {
    if !causes.contains(c) {
        causes.push(c);
    }
}

/// Whether a scripted input waiting for a quiet page (`BLITZ_TAURI_TAP_IDLE_MS`) can go: nothing
/// painted for `quiet` and no JS timer due within it.
fn page_is_quiet(
    last_paint: Option<Instant>,
    next_timer: Option<Instant>,
    quiet: Duration,
    now: Instant,
) -> bool {
    last_paint.is_some_and(|p| now.duration_since(p) >= quiet)
        && next_timer.is_none_or(|d| d > now + quiet)
}

/// Whether a dirty page paints now: right after input changed it or its rAF callbacks ran
/// (`frame`: a page turn shows its page before the work it scheduled runs); once it has settled,
/// with no JS timer due within a frame (each paint is a visible refresh on e-ink); or once it has
/// been changed for 100 ms, in the task that changed it or waiting for timers that keep coming,
/// as a browser paints at its next frame however many timers are queued.
fn should_paint(
    dirty_since: Option<Instant>,
    next_timer: Option<Instant>,
    frame: bool,
    now: Instant,
) -> bool {
    frame
        || next_timer.is_none_or(|d| d > now + Duration::from_millis(16))
        || dirty_since.is_some_and(|t| now.duration_since(t) >= Duration::from_millis(100))
}

/// A page that never says it is ready shows after this long.
const HOLD_FOR: Duration = Duration::from_secs(10);

/// `__tauri.*`, the native side of `web.js`.
/// What a finger did.
#[derive(Clone, Copy, PartialEq)]
enum Touch {
    Down,
    Move,
    Up,
}

/// How long a scripted `hold:` keeps its finger down: past Chromium's long-press time (500 ms).
const HOLD_MS: u64 = 700;

/// The `A>B` of a step that drags a finger: `select:` (after a long press) or `drag:`.
fn drag_of(step: &str) -> Option<&str> {
    step.strip_prefix("select:")
        .or_else(|| step.strip_prefix("drag:"))
}

/// A scripted input's `x,y` point, in CSS px.
fn point_of(s: &str) -> Option<(f32, f32)> {
    let (x, y) = s.split_once(',')?;
    Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
}

/// A primary pointer down, moved or up at CSS pixels `x`, `y` (a finger, as on a touch screen).
fn send_pointer(
    doc: &mut QjsDocument,
    pointers: &Arc<atomic_refcell::AtomicRefCell<Vec<BlitzPointerEvent>>>,
    x: f32,
    y: f32,
    touch: Touch,
) {
    let p = BlitzPointerEvent {
        id: BlitzPointerId::Finger(0),
        is_primary: true,
        coords: PointerCoords {
            page_x: x,
            page_y: y,
            screen_x: x,
            screen_y: y,
            client_x: x,
            client_y: y,
        },
        button: MouseEventButton::Main,
        buttons: if touch == Touch::Up {
            MouseEventButtons::None
        } else {
            MouseEventButtons::Primary
        },
        mods: Default::default(),
        details: PointerDetails::default(),
        element: Default::default(),
        active_pointers: Arc::clone(pointers),
    };
    doc.handle_ui_event(match touch {
        Touch::Down => UiEvent::PointerDown(p),
        Touch::Move => UiEvent::PointerMove(p),
        Touch::Up => UiEvent::PointerUp(p),
    });
}

/// A key press or release: `name` is a key name such as `ArrowRight`, also taken as its code.
/// False when it is not both.
fn send_key(doc: &mut QjsDocument, name: &str, down: bool) -> bool {
    use blitz_traits::events::{BlitzKeyEvent, KeyState};
    let Ok(key) = name.parse() else {
        return false;
    };
    // A typed character (`type:`) has no key code of its own.
    let Ok(code) = name.parse().or_else(|_| "Unidentified".parse()) else {
        return false;
    };
    let k = BlitzKeyEvent {
        key,
        code,
        modifiers: Default::default(),
        location: Default::default(),
        is_auto_repeating: false,
        is_composing: false,
        state: if down {
            KeyState::Pressed
        } else {
            KeyState::Released
        },
        text: None,
    };
    doc.handle_ui_event(if down {
        UiEvent::KeyDown(k)
    } else {
        UiEvent::KeyUp(k)
    });
    true
}

/// `format` as in the Compression Streams spec: "deflate" (zlib), "deflate-raw" or "gzip".
/// `None` for an unknown format or corrupt input.
fn zlib(compress: bool, format: &str, data: &[u8]) -> Option<Vec<u8>> {
    use flate2::{Compression, read};
    use std::io::Read;
    let mut out = Vec::new();
    let level = Compression::default();
    let res = match (compress, format) {
        (true, "deflate") => read::ZlibEncoder::new(data, level).read_to_end(&mut out),
        (true, "deflate-raw") => read::DeflateEncoder::new(data, level).read_to_end(&mut out),
        (true, "gzip") => read::GzEncoder::new(data, level).read_to_end(&mut out),
        (false, "deflate") => read::ZlibDecoder::new(data).read_to_end(&mut out),
        (false, "deflate-raw") => read::DeflateDecoder::new(data).read_to_end(&mut out),
        (false, "gzip") => read::MultiGzDecoder::new(data).read_to_end(&mut out),
        _ => return None,
    };
    res.ok().map(|_| out)
}

fn install_ops<'js>(ctx: &Ctx<'js>, st: Rc<OpState>, page: &Url) {
    // The last page's went with it.
    st.blobs.lock().unwrap().clear();
    st.hold.set(None);
    let t = Object::new(ctx.clone()).unwrap();
    macro_rules! op {
        ($name:literal, $f:expr) => {
            t.set(
                $name,
                Function::new(ctx.clone(), $f)
                    .unwrap()
                    .with_name($name)
                    .unwrap(),
            )
            .unwrap();
        };
    }
    t.set("origin", origin(page)).unwrap();

    // localStorage (web.js): a JSON file per origin in the webview's data directory, written
    // whole (to a temporary file, then renamed) so a crash leaves the old or the new one. A page
    // with an opaque origin, or a webview without a data directory, keeps it in memory.
    let storage = st.data_dir.as_ref().and_then(|dir| {
        let origin = origin(page);
        (origin != "null").then(|| {
            let name: String = origin
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect();
            dir.join("localStorage").join(format!("{name}.json"))
        })
    });
    let file = storage.clone();
    op!("storageLoad", move || file
        .as_ref()
        .and_then(|f| std::fs::read_to_string(f).ok()));
    op!("storageSave", move |json: String| {
        let Some(file) = &storage else { return };
        let tmp = file.with_extension("json.tmp");
        let saved = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&tmp, json))
            .and_then(|()| std::fs::rename(&tmp, file));
        if let Err(e) = saved {
            log::error!("localStorage: {}: {e}", file.display());
        }
    });

    // Loading another page (web.js `__loadPage`).
    let s = st.clone();
    op!("navigate", move |url: String| {
        let _ = s.tx.send(Message::Navigate { webview: s.id, url });
    });
    let s = st.clone();
    op!("sessionSave", move |json: String| *s.session.borrow_mut() =
        Some(json));
    let s = st.clone();
    op!("sessionLoad", move || s.session.borrow_mut().take());

    let s = st.clone();
    op!("holdScreen", move |on: bool| s
        .hold
        .set(on.then(|| Instant::now() + HOLD_FOR)));

    op!("utf8Encode", |ctx: Ctx<'js>, s: String| ArrayBuffer::new(
        ctx,
        s.into_bytes()
    ));
    op!("utf8Decode", |b: ArrayBuffer<'js>| String::from_utf8_lossy(
        b.as_bytes().unwrap_or_default()
    )
    .into_owned());
    // FileReader.readAsDataURL (web.js): standard base64 with padding.
    op!("base64", |b: ArrayBuffer<'js>| {
        const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let bytes = b.as_bytes().unwrap_or_default();
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for c in bytes.chunks(3) {
            let n = c
                .iter()
                .enumerate()
                .fold(0u32, |n, (i, &x)| n | u32::from(x) << (16 - 8 * i));
            for i in 0..4 {
                out.push(if i <= c.len() {
                    A[(n >> (18 - 6 * i) & 63) as usize] as char
                } else {
                    '='
                });
            }
        }
        out
    });
    op!("random", |ctx: Ctx<'js>, n: usize| {
        let mut buf = vec![0u8; n];
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let _ = std::io::Read::read_exact(&mut f, &mut buf);
        }
        ArrayBuffer::new(ctx, buf)
    });
    // CompressionStream/DecompressionStream (web.js): one (de)compression of a whole stream.
    op!("zlib", |ctx: Ctx<'js>,
                 compress: bool,
                 format: String,
                 data: ArrayBuffer<'js>|
     -> rquickjs::Result<Option<ArrayBuffer<'js>>> {
        let out = zlib(compress, &format, data.as_bytes().unwrap_or_default());
        out.map(|v| ArrayBuffer::new(ctx, v)).transpose()
    });
    // URL.createObjectURL/revokeObjectURL and fetch(blob:) (web.js); Blitz's loads read the same
    // store (get_sync).
    let s = st.clone();
    op!("blobPut", move |url: String, data: ArrayBuffer<'js>| {
        let bytes = data.as_bytes().unwrap_or_default().to_vec();
        s.blobs.lock().unwrap().insert(url, bytes);
    });
    let s = st.clone();
    op!("blobDel", move |url: String| {
        s.blobs.lock().unwrap().remove(&url);
    });
    let s = st.clone();
    op!("blobGet", move |ctx: Ctx<'js>,
                         url: String|
          -> rquickjs::Result<
        Option<ArrayBuffer<'js>>,
    > {
        let bytes = s.blobs.lock().unwrap().get(&url).cloned();
        bytes.map(|b| ArrayBuffer::new(ctx, b)).transpose()
    });
    op!("parseUrl", |href: String,
                     base: Option<String>|
     -> Option<Vec<String>> {
        let u = match base {
            Some(b) => Url::parse(&b).ok()?.join(&href).ok()?,
            None => Url::parse(&href).ok()?,
        };
        Some(url_parts(&u))
    });
    // A URL setter (web.js): `href` with `part` set to `value`, or None when `href` is set to
    // something that does not parse (the others ignore invalid values, as browsers do).
    op!("setUrl", |href: String,
                   part: String,
                   value: String|
     -> Option<Vec<String>> {
        use url::quirks as q;
        let mut u = Url::parse(&href).ok()?;
        match part.as_str() {
            "href" => q::set_href(&mut u, &value).ok()?,
            "protocol" => q::set_protocol(&mut u, &value).unwrap_or(()),
            "username" => q::set_username(&mut u, &value).unwrap_or(()),
            "password" => q::set_password(&mut u, &value).unwrap_or(()),
            "host" => q::set_host(&mut u, &value).unwrap_or(()),
            "hostname" => q::set_hostname(&mut u, &value).unwrap_or(()),
            "port" => q::set_port(&mut u, &value).unwrap_or(()),
            "pathname" => q::set_pathname(&mut u, &value),
            "search" => q::set_search(&mut u, &value),
            "hash" => q::set_hash(&mut u, &value),
            _ => return None,
        }
        Some(url_parts(&u))
    });

    let s = st.clone();
    op!("postMessage", move |body: String| {
        if let Some(ipc) = &s.ipc {
            let url = s.url.lock().unwrap().clone();
            if let Ok(req) = http::Request::builder().uri(url).body(body) {
                ipc(req);
            }
        }
    });

    let s = st.clone();
    op!("fetchId", move || {
        s.fetches.set(s.fetches.get() + 1);
        s.fetches.get()
    });

    let s = st;
    op!("fetch", move |id: u32,
                       url: String,
                       method: String,
                       headers: Vec<String>,
                       body: Option<ArrayBuffer<'js>>|
          -> Option<String> {
        let parsed = Url::parse(&url).ok()?;
        // BLITZ_TAURI_TRACE_FETCH=1: each fetch (Tauri IPC included) and its answer on stderr.
        if std::env::var_os("BLITZ_TAURI_TRACE_FETCH").is_some() {
            eline!("fetch #{id} {method} @{:.1} {url}", t_ms());
        }
        // The webview's custom schemes (Tauri's IPC and asset protocols), else the network.
        let handler = protocol_for(&s.protocols, &parsed);
        if handler.is_none() && !matches!(parsed.scheme(), "http" | "https") {
            return Some(format!("no handler for {}:", parsed.scheme()));
        }
        let mut req = http::Request::builder()
            .uri(url.as_str())
            .method(method.as_str());
        for kv in headers.as_chunks::<2>().0 {
            req = req.header(kv[0].as_str(), kv[1].as_str());
        }
        let body = body
            .and_then(|b| b.as_bytes().map(<[u8]>::to_vec))
            .unwrap_or_default();
        let req = match req.body(body) {
            Ok(r) => r,
            Err(e) => return Some(e.to_string()),
        };
        let (tx, webview) = (s.tx.clone(), s.id);
        let done = move |response: FetchResult| {
            if std::env::var_os("BLITZ_TAURI_TRACE_FETCH").is_some() {
                eline!(
                    "fetch #{id} responded @{:.1} on {:?}",
                    t_ms(),
                    std::thread::current().name()
                );
            }
            let _ = tx.send(Message::FetchDone {
                webview,
                id,
                response,
            });
        };
        match handler {
            Some(handler) => handler(&s.label, req, Box::new(move |res| done(Ok(res)))),
            None => crate::net::send(req, done),
        }
        None
    });
    ctx.globals().set("__tauri", t).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `script` after web.js, as on a page; returns the console.log lines.
    fn page(script: &str) -> Vec<String> {
        let mut doc = page_doc(script, std::sync::mpsc::channel().0);
        logs(&mut doc)
    }

    /// The page `script` runs on, whose runtime messages (fetch answers) go to `tx`.
    fn page_doc(script: &str, tx: Sender<Message>) -> QjsDocument {
        page_doc_in(script, tx, None, Protocols::default())
    }

    /// `page_doc` for a webview whose data directory is `data_dir`, with the app's `protocols`.
    fn page_doc_in(
        script: &str,
        tx: Sender<Message>,
        data_dir: Option<&std::path::Path>,
        protocols: Protocols,
    ) -> QjsDocument {
        page_on(op_state(tx, data_dir, protocols), script)
    }

    fn op_state(
        tx: Sender<Message>,
        data_dir: Option<&std::path::Path>,
        protocols: Protocols,
    ) -> Rc<OpState> {
        Rc::new(OpState {
            id: 0,
            label: "test".into(),
            protocols,
            blobs: Blobs::default(),
            ipc: None,
            tx,
            url: Arc::new(Mutex::new("tauri://localhost/".into())),
            data_dir: data_dir.map(Into::into),
            session: Default::default(),
            hold: Default::default(),
            fetches: Default::default(),
        })
    }

    /// The page that the webview of `st` loads next.
    fn page_on(st: Rc<OpState>, script: &str) -> QjsDocument {
        let url = Url::parse("tauri://localhost/").unwrap();
        // At the app's URL, as a page is (fetch resolves against it).
        let config = DocumentConfig {
            base_url: Some(url.to_string()),
            ..Default::default()
        };
        let mut doc = QjsDocument::from_html("<html><body></body></html>", config);
        doc.context().with(|ctx| install_ops(&ctx, st, &url));
        doc.eval(STREAMS_JS, "web-streams-polyfill.js");
        doc.eval(WEB_JS, "web.js");
        doc.eval(script, "test");
        doc.run_jobs();
        doc
    }

    /// The page's console.log lines so far; fails on a JS error.
    fn logs(doc: &mut QjsDocument) -> Vec<String> {
        assert_eq!(doc.take_js_errors(), Vec::<String>::new());
        doc.take_messages()
            .into_iter()
            .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
            .collect()
    }

    /// `importNode` copies a node of another document into this one, the original left where it
    /// is: readest-app puts the SVG filters it parses with DOMParser into each book page's head
    /// (imageBackground.ts). Lite had no `importNode`, so the page's load handler threw before it
    /// wired up taps, and taps on a book did nothing.
    #[test]
    fn import_node_copies_a_node_of_another_document() {
        let mut doc = page_doc("", std::sync::mpsc::channel().0);
        doc.eval(DOM_PARSER_JS, "dom-parser.js");
        doc.eval(
            r#"const svg = new DOMParser().parseFromString(
                 '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"><filter id="ink" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="1 0 0 0 0"/><feComposite in="tinted" in2="ink" operator="in"/></filter></svg>',
                 'image/svg+xml');
               document.head.appendChild(document.importNode(svg.documentElement, true));
               const f = document.getElementById('ink');
               console.log([f.localName, f.namespaceURI, f.getAttribute('color-interpolation-filters'),
                 f.firstElementChild.localName, f.lastElementChild.getAttribute('operator'),
                 svg.documentElement.childNodes.length].join(' '));
               const html = new DOMParser().parseFromString('<p id="q" class="c">a<b>b</b></p>', 'text/html');
               const p = html.getElementById('q');
               document.body.appendChild(document.importNode(p, true));
               console.log([document.getElementById('q').outerHTML, p.parentNode.localName,
                 document.importNode(p).childNodes.length].join(' '));"#,
            "test",
        );
        assert_eq!(
            logs(&mut doc),
            [
                "filter http://www.w3.org/2000/svg sRGB feColorMatrix in 1",
                r#"<p id="q" class="c">a<b>b</b></p> body 0"#,
            ]
        );
    }

    /// readest-app reads a book on Linux through `http://rangefile.localhost/?path=…`, where
    /// Tauri serves a custom scheme on Windows, Android and CEF. The fetch goes to the app's
    /// `rangefile` scheme, not to the network, where a web server on the machine's port 80
    /// answered it with an empty book.
    #[test]
    fn a_custom_scheme_answers_at_its_localhost_host() {
        let handler: Box<UriSchemeProtocolHandler> = Box::new(|_, req, respond| {
            let query = req.uri().query().unwrap_or_default().to_owned();
            respond(http::Response::new(query.into_bytes().into()));
        });
        let protocols = Arc::new(HashMap::from([("rangefile".to_owned(), handler)]));
        assert_eq!(
            page_fetching_from(
                "fetch('http://rangefile.localhost/?path=%2Fb.epub&start=0&end=0')
                   .then((r) => r.text())
                   .then((t) => console.log('body ' + t), (e) => console.log('failed ' + e));",
                protocols,
            ),
            ["body path=%2Fb.epub&start=0&end=0"]
        );
    }

    /// A `type:` step presses a key per character into the focused field. A character has no
    /// key code of its own (`KeyA` is a place on the keyboard, not "a").
    #[test]
    fn a_typed_character_goes_into_the_focused_field() {
        let mut doc = page_doc(
            "const input = document.createElement('input');
             document.body.append(input);
             input.focus();
             input.addEventListener('input', () => console.log('input ' + input.value));",
            std::sync::mpsc::channel().0,
        );
        doc.inner_mut().resolve(0.0);
        for c in ["H", "i"] {
            assert!(
                send_key(&mut doc, c, true) && send_key(&mut doc, c, false),
                "{c}"
            );
            doc.run_jobs();
        }
        assert_eq!(logs(&mut doc), ["input H", "input Hi"]);
    }

    /// Runs `script`, hands its one fetch answer from the runtime back to it, and returns the
    /// console.log lines; with no answer, fails with what the page logged.
    fn page_fetching(script: &str) -> Vec<String> {
        page_fetching_from(script, Protocols::default())
    }

    /// `page_fetching` for an app with the custom schemes `protocols`.
    fn page_fetching_from(script: &str, protocols: Protocols) -> Vec<String> {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut doc = page_doc_in(script, tx, None, protocols);
        match rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Message::FetchDone { id, response, .. }) => answer_fetch(&mut doc, id, response),
            _ => panic!("no fetch answer; the page logged {:?}", logs(&mut doc)),
        }
        logs(&mut doc)
    }

    /// Readest keeps its session (and more) in localStorage: what a page stores there is
    /// back after a relaunch, from the webview's data directory, as in a browser.
    /// sessionStorage starts empty again, and a webview without a data directory keeps
    /// nothing.
    #[test]
    fn local_storage_survives_a_relaunch() {
        let dir = std::env::temp_dir().join(format!("blitz-storage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let launch = |script: &str, data_dir| {
            logs(&mut page_doc_in(
                script,
                std::sync::mpsc::channel().0,
                data_dir,
                Protocols::default(),
            ))
        };
        launch(
            r#"localStorage.setItem("sb-auth-token", "session");
               localStorage.setItem("gone", "x");
               localStorage.removeItem("gone");
               sessionStorage.setItem("tab", "1");"#,
            Some(&dir),
        );
        let read = r#"console.log(localStorage.getItem("sb-auth-token"), localStorage.getItem("gone"),
                          sessionStorage.getItem("tab"), localStorage.length)"#;
        assert_eq!(launch(read, Some(&dir)), ["session null null 1"]);
        assert_eq!(launch(read, None), ["null null null 0"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The blobs of a page go with it, as in a browser: a book's files and covers, on a Kindle with
    /// 512 MB of memory.
    #[test]
    fn the_blobs_of_a_page_go_with_it() {
        let st = op_state(std::sync::mpsc::channel().0, None, Protocols::default());
        let kept = || st.blobs.lock().unwrap().len();
        page_on(st.clone(), "URL.createObjectURL(new Blob(['a cover']))");
        assert_eq!(kept(), 1);
        page_on(st.clone(), "");
        assert_eq!(kept(), 0);
    }

    /// The error page's "Your Library" sets `location.href`, and Readest's "Reload Page" calls
    /// `location.reload()`: the window loads the page, once, with the sessionStorage of the last one
    /// (the error page counts its reloads there, so a page that always fails isn't loaded for ever).
    #[test]
    fn location_loads_another_page() {
        let (tx, rx) = std::sync::mpsc::channel();
        let st = op_state(tx, None, Protocols::default());
        let left = |doc: &mut QjsDocument| {
            let urls = rx.try_iter().filter_map(|m| match m {
                Message::Navigate { url, .. } => Some(url),
                _ => None,
            });
            (urls.collect::<Vec<_>>(), logs(doc))
        };
        let mut doc = page_on(
            st.clone(),
            "sessionStorage.setItem('reloads', '1');
             history.pushState(null, '', '/reader?ids=a');
             for (const t of ['beforeunload', 'pagehide'])
                 window.addEventListener(t, () => console.log(t));
             location.reload();
             location.reload();",
        );
        assert_eq!(
            left(&mut doc),
            (
                vec!["tauri://localhost/reader?ids=a".to_owned()],
                vec!["beforeunload".to_owned(), "pagehide".to_owned()]
            )
        );
        let mut doc = page_on(
            st.clone(),
            "console.log(sessionStorage.getItem('reloads')); location.href = '/library';",
        );
        assert_eq!(
            left(&mut doc),
            (
                vec!["tauri://localhost/library".to_owned()],
                vec!["1".to_owned()]
            )
        );
        // Not to another site, which the window can't show.
        let mut doc = page_on(st, "location.assign('https://readest.com/');");
        assert_eq!(left(&mut doc).0, Vec::<String>::new());
    }

    /// An answer that comes after its page is gone is nobody's: the next page numbered its own
    /// fetches from 1 again.
    #[test]
    fn a_late_answer_is_not_the_next_pages() {
        let (tx, rx) = std::sync::mpsc::channel();
        let app: Box<UriSchemeProtocolHandler> = Box::new(|_, req, respond| {
            let path = req.uri().path().to_owned();
            respond(http::Response::new(path.into_bytes().into()));
        });
        let st = op_state(
            tx,
            None,
            Arc::new(HashMap::from([("tauri".to_owned(), app)])),
        );
        let fetch = |path: &str| {
            format!("fetch('/{path}').then((r) => r.text()).then((x) => console.log(x));")
        };
        page_on(st.clone(), &fetch("old"));
        let mut doc = page_on(st, &fetch("new"));
        for m in rx.try_iter() {
            if let Message::FetchDone { id, response, .. } = m {
                answer_fetch(&mut doc, id, response);
            }
        }
        assert_eq!(logs(&mut doc), ["/new"]);
    }

    /// Readest's sign-in and sync talk to its servers: `fetch` to an http(s) URL goes out to
    /// the network, with the page's method, headers and body, and answers with the server's
    /// status, headers and body whatever the status.
    #[test]
    fn fetch_reaches_the_network() {
        use std::io::{BufRead, BufReader, Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let request = std::thread::spawn(move || {
            let (stream, _) = server.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                reader.read_line(&mut head).unwrap();
            }
            let len = head
                .lines()
                .find_map(|l| {
                    l.to_ascii_lowercase()
                        .strip_prefix("content-length: ")
                        .map(str::to_owned)
                })
                .map_or(0, |n| n.trim().parse().unwrap());
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let answer = r#"{"error":"authorization_pending"}"#;
            write!(
                reader.get_mut(),
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                answer.len()
            )
            .unwrap();
            (head, String::from_utf8(body).unwrap())
        });

        let logged = page_fetching(&format!(
            r#"fetch("http://127.0.0.1:{port}/api/crosspoint/device/token", {{
                 method: "POST",
                 headers: {{ "Content-Type": "application/json" }},
                 body: JSON.stringify({{ device_code: "d", grant: "session" }}),
               }})
               .then((r) => r.json().then((b) => console.log(r.status, r.headers.get("content-type"), b.error)))
               .catch((e) => console.log(String(e)));"#
        ));

        assert_eq!(logged, ["400 application/json authorization_pending"]);
        let (head, body) = request.join().unwrap();
        assert!(
            head.starts_with("POST /api/crosspoint/device/token HTTP/1.1\r\n"),
            "{head}"
        );
        assert!(
            head.to_ascii_lowercase()
                .contains("content-type: application/json\r\n"),
            "{head}"
        );
        assert_eq!(body, r#"{"device_code":"d","grant":"session"}"#);
    }

    /// With no server to answer, `fetch` rejects with a TypeError, as in a browser, and the
    /// page's own error handling (Readest's "check your network connection") takes over.
    #[test]
    fn fetch_rejects_when_the_network_fails() {
        let port = {
            let gone = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            gone.local_addr().unwrap().port()
        };
        let logged = page_fetching(&format!(
            r#"fetch("http://127.0.0.1:{port}/api/crosspoint/device/code", {{ method: "POST" }})
               .then((r) => console.log("answered", r.status))
               .catch((e) => console.log(e.name, e.message.startsWith("Failed to fetch http://127.0.0.1:")));"#
        ));
        assert_eq!(logged, ["TypeError true"]);
    }

    /// readest-app's image viewer shows a book image as a `data:` URL.
    #[test]
    fn data_urls_load() {
        let get = |url: &str| {
            let protocols = Arc::new(HashMap::new());
            get_sync(
                &protocols,
                &Blobs::default(),
                "test",
                &Url::parse(url).unwrap(),
            )
        };
        assert_eq!(
            get("data:image/png;base64,iVBORw0KGgo="),
            Some(b"\x89PNG\r\n\x1a\n".to_vec())
        );
        assert_eq!(get("data:text/plain,a%20b"), Some(b"a b".to_vec()));
        assert_eq!(get("data:;base64,%"), None);
    }

    #[test]
    fn a_changed_page_waits_for_its_timers_but_not_for_long() {
        let now = Instant::now();
        let ms = |n| Duration::from_millis(n);
        // settled: nothing due within a frame
        assert!(should_paint(Some(now), None, false, now));
        assert!(should_paint(Some(now), Some(now + ms(100)), false, now));
        // a timer is about to run and may change the page again: wait for it
        assert!(!should_paint(Some(now), Some(now + ms(5)), false, now));
        assert!(!should_paint(Some(now - ms(50)), Some(now), false, now));
        // but a page that keeps its timers busy still paints once it has waited long enough
        // (on a Kindle a page turn's new page waited behind half a second of timers)
        assert!(should_paint(Some(now - ms(100)), Some(now), false, now));
    }

    #[test]
    fn a_page_changed_by_input_paints_before_its_timers_run() {
        let now = Instant::now();
        // a page turn scrolls the book in the key handler; the work it schedules (a progress
        // update, the reader's re-render) runs after the new page is on screen
        assert!(should_paint(Some(now), Some(now), true, now));
    }

    // foliate shows a turned page before measuring it: it scrolls, then waits for a frame
    // (`requestAnimationFrame`, then a task) before the relocate work. A browser paints right
    // after a frame's callbacks; so must the loop, not wait for the task they queue (on a Kindle
    // the turned page then waited behind over half a second of relocate work).
    #[test]
    fn a_page_paints_after_its_animation_frame_before_the_task_it_queues() {
        let dir = std::env::temp_dir().join(format!("blitz-frame-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("turn.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body><p id='p'>start</p><script>
            const p = document.getElementById('p');
            setTimeout(() => {
                p.textContent = 'turned';
                requestAnimationFrame(() => setTimeout(() => { p.textContent = 'measured'; }, 0));
            }, 50);
            </script></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let mut painted: Vec<String> = Vec::new();
        let end = Instant::now() + Duration::from_secs(5);
        while painted.last().is_none_or(|t| t != "measured") && Instant::now() < end {
            let frames = wv.frames;
            wv.tick();
            if wv.frames > frames {
                let doc = wv.doc.as_ref().unwrap().inner();
                let p = doc.get_element_by_id("p").unwrap();
                painted.push(doc.get_node(p).unwrap().text_content());
            }
            if let Some(d) = wv.deadline() {
                std::thread::sleep(d.saturating_duration_since(Instant::now()));
            }
        }
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(painted, ["start", "turned", "measured"]);
    }

    // A quick tap on a page busy with its press: the finger lifts before the long press's time, and
    // its release waits for the page. On a Kindle a tap on the book's close button did nothing once:
    // the page took 470 ms for the press, and then the timer made it a long press. A finger that did
    // stay down that long is one, however busy the page.
    #[test]
    fn a_tap_on_a_busy_page_is_not_a_long_press() {
        let dir = std::env::temp_dir().join(format!("blitz-tap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tap.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body><button id='b' style='width: 200px; height: 100px'></button><p id='p'></p><script>
            const b = document.getElementById('b');
            for (const t of ['click', 'contextmenu'])
                b.addEventListener(t, () => { document.getElementById('p').textContent += t; });
            b.addEventListener('pointerdown', () => {
                const t = Date.now();
                while (Date.now() - t < 550) {}
            });
            </script></body></html>",
        )
        .unwrap();
        let press = |held_ms| {
            let mut wv = BlitzWebview::new(WebviewInit {
                id: 0,
                label: "test".into(),
                url: Arc::new(Mutex::new(String::new())),
                protocols: Arc::new(HashMap::new()),
                ipc: None,
                init_scripts: Vec::new(),
                page_load: None,
                tx: std::sync::mpsc::channel().0,
                data_dir: None,
            });
            wv.navigate(Url::from_file_path(&file).unwrap().as_str());
            wv.tick();
            let landed = Instant::now();
            wv.lifts.seen(true, landed);
            wv.pointer(50.0, 50.0, true);
            wv.lifts
                .seen(false, landed + Duration::from_millis(held_ms));
            wv.tick();
            wv.pointer(50.0, 50.0, false);
            wv.tick();
            let doc = wv.doc.as_ref().unwrap().inner();
            let p = doc.get_element_by_id("p").unwrap();
            doc.get_node(p).unwrap().text_content()
        };
        let got = [100, 900].map(press);
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(got, ["click", "contextmenu"]);
    }

    // A book opens in pieces (an empty page, the sidebar, a spinner, the text), each a refresh of an
    // e-ink screen: the library stays until the page says it is ready. Meanwhile the page goes on,
    // with its layout and observers, and what is tapped in the picture isn't what lies under it.
    #[test]
    fn a_held_screen_shows_the_page_once_it_is_ready() {
        let dir = std::env::temp_dir().join(format!("blitz-hold-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("hold.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body><div id='box' style='width: 200px; height: 100px'>shelf</div><p id='p'></p><script>
            const box = document.getElementById('box');
            const log = (s) => { document.getElementById('p').textContent += s + ' '; };
            box.addEventListener('click', () => log('click'));
            addEventListener('keydown', (e) => log(e.key));
            new ResizeObserver(() => log(box.clientWidth)).observe(box);
            const hold = (on) => globalThis.__blitzHoldScreen?.(on);
            </script></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        let settle = |wv: &mut BlitzWebview| {
            for _ in 0..5 {
                wv.tick();
            }
            wv.frames
        };
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let shelf = settle(&mut wv);
        wv.eval("hold(true); box.textContent = ''; box.style.width = '300px'");
        let held = settle(&mut wv);
        wv.pointer(50.0, 50.0, true);
        wv.eval("box.textContent = 'page'");
        wv.key("PageDown");
        settle(&mut wv);
        wv.eval("hold(false)");
        let ready = settle(&mut wv);
        // The finger that landed on the picture lifts from the page.
        wv.pointer(50.0, 50.0, false);
        settle(&mut wv);
        let text = |wv: &BlitzWebview| {
            let doc = wv.doc.as_ref().unwrap().inner();
            let p = doc.get_element_by_id("p").unwrap();
            doc.get_node(p).unwrap().text_content()
        };
        assert_eq!((held - shelf, ready - shelf), (0, 1), "frames");
        assert_eq!(text(&wv), "200 300 ");

        // A page that is never ready shows all the same.
        wv.eval("hold(true); box.textContent = 'stuck'");
        let before = settle(&mut wv);
        wv.ops.hold.set(Some(Instant::now()));
        assert!(wv.deadline().is_some_and(|t| t <= Instant::now()));
        assert_eq!(settle(&mut wv) - before, 1);
        wv.pointer(50.0, 50.0, true);
        wv.pointer(50.0, 50.0, false);
        settle(&mut wv);
        assert_eq!(text(&wv), "200 300 click ");
        // One that ran out while the page was busy is over: the loop would turn without a pause.
        wv.eval("hold(true)");
        wv.ops.hold.set(Some(Instant::now()));
        settle(&mut wv);
        assert_eq!(wv.ops.hold.get(), None);
        std::fs::remove_dir_all(&dir).ok();
    }

    // A task that changes the page and then runs on: a browser's next frame comes due while it
    // runs, and the page paints as soon as it ends, before the timer it queued. A book opening
    // shows its page that way: foliate reveals the page, then ~0.9 s of relocate work runs on a
    // Kindle and queues React's render of the header and footer.
    #[test]
    fn a_page_changed_early_in_a_long_task_paints_when_the_task_ends() {
        let dir = std::env::temp_dir().join(format!("blitz-long-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("long.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body><p id='p'>start</p><script>
            const p = document.getElementById('p');
            setTimeout(() => {
                p.textContent = 'shown';
                const t = Date.now();
                while (Date.now() - t < 150) {}
                setTimeout(() => { p.textContent = 'rendered'; }, 0);
            }, 50);
            </script></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let mut painted: Vec<String> = Vec::new();
        let end = Instant::now() + Duration::from_secs(5);
        while painted.last().is_none_or(|t| t != "rendered") && Instant::now() < end {
            let frames = wv.frames;
            wv.tick();
            if wv.frames > frames {
                let doc = wv.doc.as_ref().unwrap().inner();
                let p = doc.get_element_by_id("p").unwrap();
                painted.push(doc.get_node(p).unwrap().text_content());
            }
            if let Some(d) = wv.deadline() {
                std::thread::sleep(d.saturating_duration_since(Instant::now()));
            }
        }
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(painted, ["start", "shown", "rendered"]);
    }

    // A browser runs ResizeObserver callbacks between layout and paint, and lays out again only
    // if they changed something. foliate-js observes each section's body; on a Kindle its
    // callback, which changed nothing, threw away the opened book's first frame, and the page
    // waited for the next task's React render (~130 ms).
    #[test]
    fn a_resize_observer_that_changes_nothing_does_not_hold_the_frame_back() {
        let dir = std::env::temp_dir().join(format!("blitz-ro-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("ro.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body><p id='p'>start</p><div id='box' style='width: 10px'></div><script>
            const p = document.getElementById('p');
            const box = document.getElementById('box');
            new ResizeObserver(() => {}).observe(box);
            setTimeout(() => {
                p.textContent = 'shown';
                box.style.width = '20px';
                const t = Date.now();
                while (Date.now() - t < 150) {}
                setTimeout(() => { p.textContent = 'rendered'; }, 0);
            }, 50);
            </script></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let mut painted: Vec<String> = Vec::new();
        let end = Instant::now() + Duration::from_secs(5);
        while painted.last().is_none_or(|t| t != "rendered") && Instant::now() < end {
            let frames = wv.frames;
            wv.tick();
            if wv.frames > frames {
                let doc = wv.doc.as_ref().unwrap().inner();
                let p = doc.get_element_by_id("p").unwrap();
                painted.push(doc.get_node(p).unwrap().text_content());
            }
            if let Some(d) = wv.deadline() {
                std::thread::sleep(d.saturating_duration_since(Instant::now()));
            }
        }
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(painted, ["start", "shown", "rendered"]);
    }

    // foliate-js lays out the section it preloads in a view scrolled out of sight, and each of
    // its writes there asked for a paint: on a Kindle ~90 ms of rasterizing and presenting a
    // frame identical to the one before, about once a page turn.
    #[test]
    fn a_change_out_of_sight_paints_nothing() {
        let dir = std::env::temp_dir().join(format!("blitz-same-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("same.html");
        // #h is below the 40px box that clips it
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body style='margin: 0'>
            <div style='width: 40px; height: 40px; overflow: hidden'>
              <div id='v' style='width: 20px; height: 20px; background: red'></div>
              <div id='h' style='margin-top: 40px; width: 20px; height: 20px; background: red'></div>
            </div><script>
            const step = (s) => { document.body.title = s; };
            step('start');
            setTimeout(() => { document.getElementById('h').style.background = 'blue'; step('hidden'); }, 50);
            setTimeout(() => { document.getElementById('v').style.background = 'blue'; step('shown'); }, 150);
            </script></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let step = |wv: &BlitzWebview| {
            let doc = wv.doc.as_ref().unwrap().inner();
            let body = doc.root_element().children[1];
            doc.get_node(body)
                .unwrap()
                .attr(blitz_dom::local_name!("title"))
                .map(str::to_owned)
        };
        let mut painted = Vec::new();
        let end = Instant::now() + Duration::from_secs(5);
        while painted
            .last()
            .is_none_or(|s: &Option<String>| s.as_deref() != Some("shown"))
            && Instant::now() < end
        {
            let frames = wv.frames;
            wv.tick();
            if wv.frames > frames {
                painted.push(step(&wv));
            }
            if let Some(d) = wv.deadline() {
                std::thread::sleep(d.saturating_duration_since(Instant::now()));
            }
        }
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(painted, [Some("start".into()), Some("shown".into())]);
    }

    // On e-ink a loading spinner turns in steps: a box ~120 px square of a Kindle's screen, where
    // each step rasterized the whole frame and compared it with the last (~120 ms a step there).
    // A frame draws only where its drawing commands changed, and looks as if drawn whole.
    #[test]
    fn a_frame_draws_only_what_changed_and_looks_as_if_drawn_whole() {
        let dir = std::env::temp_dir().join(format!("blitz-part-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("part.html");
        let arc = "data:image/svg+xml,%3Csvg width='24' height='24' viewBox='0 0 24 24' \
            xmlns='http://www.w3.org/2000/svg'%3E%3Ccircle cx='12' cy='12' r='9.5' fill='none' \
            stroke='black' stroke-width='3' stroke-dasharray='42 150'/%3E%3C/svg%3E";
        std::fs::write(
            &file,
            format!(
                "<!DOCTYPE html><html><body style='margin: 0'>
            <h1 id='t' style='text-align: center; font-style: italic'>Loading</h1>
            <div id='s' style='width: 40px; height: 120px; overflow: hidden'>
              <p style='margin: 0'>one</p><p style='margin: 0; opacity: .5'>two</p>
              <p style='margin: 0'>three</p><p style='margin: 0'>four</p>
              <p style='margin: 0'>five</p><p style='margin: 0'>six</p>
            </div>
            <style>#spin {{ display: block; margin: 20px; width: 40px; height: 40px;
              background: black; mask-image: url(\"{arc}\") }}</style>
            <span id='spin'></span>
            <script>
            const spin = document.getElementById('spin').style;
            const steps = [
              ['turn', () => {{ spin.transform = 'rotate(45deg)'; }}],
              ['turn', () => {{ spin.transform = 'rotate(90deg)'; }}],
              ['text', () => {{ document.getElementById('t').textContent = 'Opened the book'; }}],
              ['scroll', () => {{ document.getElementById('s').scrollTop = 30; }}],
              ['done', () => {{ spin.display = 'none'; }}],
            ];
            document.body.title = 'start';
            // the test takes the next step once the page is quiet: one step a frame
            globalThis.next = () => {{
              const [step, f] = steps.shift();
              f();
              document.body.title = step;
              return steps.length;
            }};
            </script></body></html>"
            ),
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        // the last frame's commands drawn whole on a white page, as RGB
        let whole = |wv: &mut BlitzWebview| {
            let (w, h, scene) = wv.last_scene.clone().unwrap();
            let mut s =
                cairo::ImageSurface::create(cairo::Format::Rgb24, w as i32, h as i32).unwrap();
            {
                let cr = cairo::Context::new(&s).unwrap();
                let mut cs = cairo_scene::CairoScene::new(cr, &mut wv.caches);
                let all = Rect::new(0.0, 0.0, f64::from(w), f64::from(h));
                cs.fill(Fill::NonZero, Default::default(), Color::WHITE, None, &all);
                cs.append_scene(scene, Default::default());
            }
            rgb(&mut s)
        };
        let mut drawn = Vec::new();
        let (mut quiet_since, mut left) = (Instant::now(), 1.0);
        let end = Instant::now() + Duration::from_secs(10);
        while drawn.last().is_none_or(|(s, _)| s != "done") && Instant::now() < end {
            let frames = wv.frames;
            wv.tick();
            let quiet = quiet_since.elapsed() > Duration::from_millis(300);
            if wv.frames == frames && quiet && left > 0.0 && wv.deadline().is_none() {
                left = wv.doc.as_mut().unwrap().call_global("next", ()).unwrap();
                quiet_since = Instant::now();
            }
            if wv.frames > frames {
                quiet_since = Instant::now();
                let step = {
                    let doc = wv.doc.as_ref().unwrap().inner();
                    let body = doc.root_element().children[1];
                    let title = doc
                        .get_node(body)
                        .unwrap()
                        .attr(blitz_dom::local_name!("title"));
                    title.unwrap_or_default().to_owned()
                };
                let shown = rgb(wv.surface.as_mut().unwrap());
                assert!(
                    shown == whole(&mut wv),
                    "the {step} frame differs from it drawn whole"
                );
                let r = wv.drawn;
                drawn.push((step, r.area() / f64::from(wv.w * wv.h)));
            }
            let wake = wv
                .deadline()
                .unwrap_or(Instant::now() + Duration::from_millis(10));
            std::thread::sleep(wake.saturating_duration_since(Instant::now()));
        }
        std::fs::remove_dir_all(&dir).ok();
        let steps: Vec<_> = drawn.iter().map(|(s, _)| s.as_str()).collect();
        for s in ["turn", "text", "scroll", "done"] {
            assert!(steps.contains(&s), "no {s} frame in {steps:?}");
        }
        // a turn draws the box the spinner turns in (100 px turned 45°, ~1% of the screen)
        for (s, part) in &drawn {
            if s == "turn" {
                assert!(
                    *part < 0.02,
                    "a turn drew {:.1}% of the screen",
                    part * 100.0
                );
            }
        }
    }

    // Only the end of a line that runs past the screen's right edge changed: the box to draw started
    // past that edge, and comparing its pixels with the window's ended the app.
    #[test]
    fn a_change_off_the_screen_draws_nothing() {
        let dir = std::env::temp_dir().join(format!("blitz-off-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("off.html");
        std::fs::write(
            &file,
            format!(
                "<!DOCTYPE html><html><body style='margin: 0'>
            <p style='white-space: nowrap'>{}<span id='end'>to its end</span></p>
            <script>globalThis.next = () => {{
              document.getElementById('end').style.color = 'red';
              return 0;
            }}</script></body></html>",
                "A line that runs past the edge ".repeat(40)
            ),
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let frames = |wv: &mut BlitzWebview| {
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(400) {
                wv.tick();
                std::thread::sleep(Duration::from_millis(10));
            }
            wv.frames
        };
        let first = frames(&mut wv);
        let _: f64 = wv.doc.as_mut().unwrap().call_global("next", ()).unwrap();
        assert!(frames(&mut wv) > first, "the change made no frame");
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(wv.drawn, Rect::ZERO);
    }

    // On e-ink a spinner turns in steps(8): it changes every 250 ms, and the loop woke for its
    // animation every 33 ms, each time recording the whole page's drawing commands to find them
    // the same (~10 ms on a Kindle: a fifth of the CPU while a book opened).
    #[test]
    fn a_stepped_animation_records_a_frame_only_when_it_steps() {
        let dir = std::env::temp_dir().join(format!("blitz-steps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("steps.html");
        std::fs::write(
            &file,
            "<!DOCTYPE html><html><body style='margin: 0'><p>A page</p>
            <style>@keyframes turn { to { transform: rotate(360deg) } }</style>
            <div style='width: 40px; height: 40px; background: black;
              animation: turn 1s steps(4) infinite'></div></body></html>",
        )
        .unwrap();
        let mut wv = BlitzWebview::new(WebviewInit {
            id: 0,
            label: "test".into(),
            url: Arc::new(Mutex::new(String::new())),
            protocols: Arc::new(HashMap::new()),
            ipc: None,
            init_scripts: Vec::new(),
            page_load: None,
            tx: std::sync::mpsc::channel().0,
            data_dir: None,
        });
        wv.navigate(Url::from_file_path(&file).unwrap().as_str());
        let start = Instant::now();
        let mut first = None;
        while start.elapsed() < Duration::from_millis(1600) {
            wv.tick();
            if wv.frames > 0 && first.is_none() {
                first = Some((Instant::now(), wv.frames, wv.recorded));
            }
            let wake = wv
                .deadline()
                .unwrap_or(Instant::now() + Duration::from_millis(10));
            std::thread::sleep(wake.saturating_duration_since(Instant::now()));
        }
        std::fs::remove_dir_all(&dir).ok();
        let (t0, frames0, recorded0) = first.unwrap();
        let ms = t0.elapsed().as_millis();
        let (frames, recorded) = (wv.frames - frames0, wv.recorded - recorded0);
        // a step every 250 ms is painted
        assert!(frames as u128 >= ms / 250 - 1, "{frames} frames in {ms} ms");
        // and the ticks between steps record nothing
        assert!(
            recorded <= frames + 2,
            "{recorded} recorded for {frames} frames in {ms} ms"
        );
    }

    /// The RGB of each pixel of `s` (an RGB24 surface's fourth byte is unused).
    fn rgb(s: &mut cairo::ImageSurface) -> Vec<[u8; 3]> {
        s.flush();
        let (w, stride) = (s.width() as usize, s.stride() as usize);
        let data = s.data().unwrap();
        data.chunks(stride)
            .flat_map(|row| {
                row[..w * 4]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|p| [p[0], p[1], p[2]])
            })
            .collect()
    }

    // Page-turn timing runs pressed a key every 12 s to be sure the last turn's work was done;
    // a quiet page lets the next key go as soon as it is.
    #[test]
    fn a_scripted_input_goes_once_the_page_is_quiet() {
        let now = Instant::now();
        let q = Duration::from_millis(1000);
        let ago = |ms| Some(now - Duration::from_millis(ms));
        let later = |ms| Some(now + Duration::from_millis(ms));
        assert!(page_is_quiet(ago(1200), None, q, now));
        assert!(page_is_quiet(ago(1200), later(5000), q, now));
        assert!(!page_is_quiet(ago(400), None, q, now)); // painted recently
        assert!(!page_is_quiet(ago(1200), later(300), q, now)); // a timer is about to run
    }

    #[test]
    fn file_reader_reads_a_blob() {
        // readest-app's convertBlobUrlToDataUrl: onloadend, then `result`
        let logs = page(
            "const b = new Blob([new Uint8Array([0xff, 0, 0x80, 0x41]), 'é'], { type: 'image/png' });
            const r = new FileReader();
            r.onloadend = () => console.log('url', r.readyState, r.result);
            r.readAsDataURL(b);
            const a = new FileReader();
            a.addEventListener('load', (e) => console.log('buffer', e.target === a, new Uint8Array(a.result).join(' ')));
            a.readAsArrayBuffer(b.slice(0, 3));
            const s = new FileReader();
            s.onload = () => console.log('text', s.result);
            s.readAsText(new Blob(['héllo']));
            const p = new FileReader();
            p.onload = () => console.log('padded', p.result);
            p.readAsDataURL(new Blob(['ab']));
            console.log('sync', r.readyState, r.result);",
        );
        assert_eq!(
            logs,
            [
                "sync 1 null",
                "buffer true 255 0 128",
                "text héllo",
                "padded data:application/octet-stream;base64,YWI=",
                // loadend follows load
                "url 2 data:image/png;base64,/wCAQcOp",
            ]
        );
    }

    #[test]
    fn a_request_reads_its_body() {
        // @tauri-apps/plugin-http's fetch: `new Request(input, init).arrayBuffer()` is the body it
        // sends. Chromium's values.
        let logs = page(
            "const show = (b) => new Uint8Array(b).join(' ');
            const url = 'https://example.com/';
            new Request(url, { method: 'POST', body: 'hé' }).arrayBuffer().then((b) => console.log('text', show(b)));
            new Request(url, { method: 'PUT', body: new Uint8Array([1, 2]) }).arrayBuffer().then((b) => console.log('bytes', show(b)));
            new Request(url).arrayBuffer().then((b) => console.log('none', b.byteLength));",
        );
        assert_eq!(logs, ["text 104 195 169", "bytes 1 2", "none 0"]);
    }
}
