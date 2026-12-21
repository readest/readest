//! `innerText` of an element that isn't rendered is its text, and setting it sets the text.
//! foliate-js labels a MOBI book's table of contents with the `innerText` of the links in a
//! section DOMParser made (`a.innerText?.trim() ?? ''`, mobi.js); Lite's elements had no
//! `innerText`, so every label was empty. readest-app sets a Wikipedia entry's description with
//! it (wikipediaProvider.ts). Expected values are Chromium's.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

#[test]
fn inner_text_is_the_text_of_an_element_not_rendered() {
    let mut doc = QjsDocument::from_html("<html><body></body></html>", DocumentConfig::default());
    doc.eval(include_str!("../src/dom-parser.js"), "dom-parser.js");
    doc.eval(
        r#"
        const doc = new DOMParser().parseFromString('<p><a filepos="0000001">Chapter <b>One</b></a></p>', 'text/html');
        const a = doc.querySelector('a[filepos]');
        const d = document.createElement('div');
        d.innerText = 'Hi there';
        console.log([JSON.stringify(a.innerText), d.textContent, d.innerText].join('|'));
        "#,
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    let log: Vec<String> = doc
        .take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect();
    assert_eq!(log, [r#""Chapter One"|Hi there|Hi there"#]);
}
