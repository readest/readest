//! The XML DOM that `DOMParser` makes in Lite (dom-parser.js) answers the node API Readest reads
//! from a chapter parsed as XHTML, as a browser's DOM does.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

fn run(script: &str) -> Vec<String> {
    let mut doc = QjsDocument::from_html("<html><body></body></html>", DocumentConfig::default());
    doc.eval(include_str!("../src/dom-parser.js"), "dom-parser.js");
    doc.eval(script, "test");
    doc.run_jobs();
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

#[test]
fn a_node_tells_whether_it_contains_another() {
    // Readest builds a CFI for each table-of-contents fragment only for an element inside the
    // chapter's <body> (`body.contains(element)`, services/nav/fragments.ts). Without it, every
    // chapter with fragments logged "Failed to build section ... for fragment CFIs: TypeError:
    // not a function" and lost its fragment CFIs.
    let logs = run(r#"
        const doc = new DOMParser().parseFromString(
          '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head>' +
            '<body><section><h2 id="c1">One</h2>text</section></body></html>',
          'application/xhtml+xml');
        const { body, head, documentElement } = doc;
        const h2 = doc.getElementById('c1');
        const text = h2.firstChild;
        const other = new DOMParser().parseFromString('<p xmlns="http://www.w3.org/1999/xhtml"/>', 'application/xhtml+xml');
        console.log([
          body.contains(h2), body.contains(text), body.contains(body), documentElement.contains(h2),
          doc.contains(h2), h2.contains(text), h2.contains(h2.parentNode.lastChild) === false,
        ].join());
        console.log([
          body.contains(head), body.contains(documentElement), h2.contains(body), body.contains(null),
          body.contains(other.documentElement),
        ].join());
        h2.remove();
        console.log(body.contains(h2));
    "#);
    assert_eq!(
        logs,
        [
            "true,true,true,true,true,true,true",
            "false,false,false,false,false",
            "false"
        ]
    );
}
