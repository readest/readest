//! `fetch` sends the page's `navigator.userAgent` as its User-Agent, as a browser does. Lite's
//! went out with ureq's own agent (`ureq/3.5.2`), which names no device: Readest's device list
//! showed each Lite sign-in as an "Unknown device" of its own.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

/// The User-Agent each fetch in `script` hands the runtime.
fn agents(script: &str) -> Vec<String> {
    let mut doc = QjsDocument::from_html("<!DOCTYPE html><html></html>", DocumentConfig::default());
    doc.eval(
        // URL parts: href, protocol, username, password, host, hostname, port, pathname,
        // search, hash, origin
        "globalThis.__tauri = {
            origin: 'tauri://localhost',
            storageLoad() {},
            sessionLoad() {},
            fetchId: () => 1,
            parseUrl: (href) => [href, 'https:', '', '', 'example.com', 'example.com', '', '/', '', '', 'https://example.com'],
            fetch(id, url, method, headers) {
                const i = headers.indexOf('user-agent');
                console.log(i < 0 ? '(none)' : headers[i + 1]);
            },
        };",
        "stub",
    );
    doc.eval(include_str!("../src/web.js"), "web.js");
    doc.eval(script, "test");
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

#[test]
fn fetch_sends_the_page_s_user_agent() {
    let logs = agents(
        "fetch('https://example.com/a');
        fetch(new Request('https://example.com/b', { method: 'POST' }));
        navigator.userAgent = 'Mozilla/5.0 (Linux; Readest Lite; Kindle) Blitz QuickJS';
        fetch('https://example.com/c');",
    );
    assert_eq!(
        logs,
        [
            "Mozilla/5.0 (Linux; Readest Lite) Blitz QuickJS",
            "Mozilla/5.0 (Linux; Readest Lite) Blitz QuickJS",
            "Mozilla/5.0 (Linux; Readest Lite; Kindle) Blitz QuickJS",
        ]
    );
}

#[test]
fn a_user_agent_the_page_sets_is_the_one_sent() {
    let logs = agents("fetch('https://example.com/a', { headers: { 'User-Agent': 'mine/1' } });");
    assert_eq!(logs, ["mine/1"]);
}
