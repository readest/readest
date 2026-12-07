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

#[test]
fn selectors_match_through_combinators() {
    // foliate-js reads an FB2 book's metadata with descendant selectors (`title-info book-title`,
    // fb2.js) and a KF8 book's page spreads with `spine > itemref` (mobi.js); Readest's feed
    // parser takes a feed's image from `enclosure[type^="image"]`. The parser matched single
    // compounds only and ignored attribute operators, so an imported FB2 book showed its file name
    // and no author. Expected values: the same script under jsdom.
    let logs = run(r#"
        const fb2 = new DOMParser().parseFromString(
          '<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">' +
            '<description><title-info><genre>prose</genre><author><first-name>Readest</first-name></author>' +
            '<book-title>Parity FB2</book-title><sequence name="S" number="2"/><lang>en</lang></title-info>' +
            '<document-info><author><nickname>maker</nickname></author></document-info></description>' +
            '<body><section><title><p>One</p></title><p>text</p></section></body></FictionBook>',
          'application/xml',
        );
        const $ = (s) => fb2.querySelector(s);
        const $$ = (s) => [...fb2.querySelectorAll(s)];
        console.log(
          [
            $('title-info book-title')?.textContent,
            $$('title-info author').length,
            $$('title-info > sequence').length,
            $$('description > title-info > lang').length,
            $$('description > lang').length,
            $$('document-info author').length,
            $$('FictionBook author').length,
            $('title-info  >  book-title')?.textContent,
            $$('title-info book-title, title-info lang').length,
          ].join(),
        );
        const x = new DOMParser().parseFromString(
          '<html xmlns="http://www.w3.org/1999/xhtml"><body><div id="s">' +
            '<section><h2 class="title big">A</h2><section><p class="title">B</p></section></section>' +
            '<section><p class="subtitle" title="a &gt; b">C</p><p>D</p><p class="title">E</p></section>' +
            '</div></body></html>',
          'application/xhtml+xml',
        );
        const s = x.getElementById('s');
        const t = (list) => [...list].map((e) => e.textContent).join('|');
        console.log(
          [
            t(s.querySelectorAll(':scope > section > .title')),
            t(s.querySelectorAll('section > .title')),
            s.querySelector('.title, .subtitle, p').textContent,
            t(x.querySelectorAll('.title.big')),
            t(x.querySelectorAll('#s > section p')),
            t(x.querySelectorAll('.subtitle + p')),
            t(x.querySelectorAll('.subtitle ~ p')),
            t(x.querySelectorAll('[title="a > b"]')),
            t(s.querySelectorAll('section section p')),
            x.querySelector('h2').closest('div > section')?.localName,
          ].join(),
        );
        const opf = new DOMParser().parseFromString(
          '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a"/></manifest>' +
            '<spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
          'application/xml',
        );
        console.log(
          opf.querySelectorAll('spine > itemref').length +
            ',' +
            opf.querySelectorAll('manifest > itemref').length,
        );
        const rss = new DOMParser().parseFromString(
          '<rss><channel><item><enclosure type="audio/mpeg" url="a.mp3"/>' +
            '<enclosure type="image/png" url="c.png"/></item>' +
            '<item lang="en-US" class="x big y"><link href="https://a.example/mid/p.png"/></item></channel></rss>',
          'application/xml',
        );
        console.log(
          [
            rss.querySelector('enclosure[type^="image"]')?.getAttribute('url'),
            rss.querySelectorAll('[class~="big"]').length,
            rss.querySelectorAll('[class~="bi"]').length,
            rss.querySelectorAll('[lang|="en"]').length,
            rss.querySelectorAll('[href$=".png"]').length,
            rss.querySelectorAll('[href*="/mid/"]').length,
            rss.querySelectorAll('[href^=""]').length,
            rss.querySelectorAll("enclosure[type='image/png']").length,
          ].join(),
        );
    "#);
    assert_eq!(
        logs,
        [
            "Parity FB2,1,1,1,0,1,2,Parity FB2,2",
            "A|E,A|B|E,A,A,B|C|D|E,D,D|E,C,B,section",
            "2,0",
            "c.png,1,0,1,1,1,0,1"
        ]
    );
}
