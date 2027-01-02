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

#[test]
fn a_tag_without_its_closing_bracket_parses_in_linear_time() {
    // A chapter's markup comes from the book. The tokenizer could read an attribute value `""` as
    // quoted or as unquoted, and a doctype's `][` as one internal subset or two, so a start tag or
    // doctype with no `>` after it was tried every way it splits before the parser gave up: twice
    // the time for each attribute more. These are CodeQL's strings.
    let logs = run(r#"
        const ms = (str) => {
          const t = Date.now();
          new DOMParser().parseFromString(str, 'application/xhtml+xml');
          return Date.now() - t;
        };
        console.log('attributes ' + ms('<r><"\t!=' + '""\t!='.repeat(22)));
        console.log('doctype ' + ms('<r><!doctype[' + ']['.repeat(26) + '</r>'));
    "#);
    // Milliseconds for each: about 2 s and 12 s in Lite's QuickJS before.
    let slow: Vec<_> = logs
        .iter()
        .filter(|log| log.rsplit_once(' ').unwrap().1.parse::<u64>().unwrap() >= 250)
        .collect();
    assert_eq!(logs.len(), 2);
    assert!(
        slow.is_empty(),
        "an unclosed tag took this long to parse (ms): {slow:?}"
    );
}

#[test]
fn markup_parses_as_before_and_a_comment_ends_at_htmls_end_too() {
    // The linear tokenizer reads well-formed markup as it did: quoted, unquoted and empty values,
    // a doctype with an internal subset. A comment also ends at `--!>`, as in HTML; XML has no
    // `--` inside a comment, so no well-formed chapter changes.
    let logs = run(r#"
        const doc = new DOMParser().parseFromString(
          '<!DOCTYPE html [ <!ENTITY e "x"> ]><r><a b="" c=\'q\' d=u/e f>t</a><!-- x --!>y</r>',
          'application/xhtml+xml');
        const a = doc.querySelector('a');
        console.log([...a.attributes].map((x) => `${x.name}=${x.value}`).join('|') + ' ' + a.textContent);
        const r = doc.documentElement;
        console.log([...r.childNodes].map((n) => n.nodeType + ':' + (n.nodeType === 1 ? n.nodeName : n.data)).join('|'));
    "#);
    assert_eq!(logs, ["b=|c=q|d=u/e|f= t", "1:a|8: x |3:y"]);
}

#[test]
fn x_ray_reads_a_chapter_and_points_back_into_it() {
    // X-Ray walks a chapter's text (`classList.contains('cfi-inert')` on each element), finds the
    // page being read with `comparePoint(text, text.length)`, and makes a CFI from a range it only
    // gave a start (services/xray/bookText.ts). Each was missing, so Update X-Ray always failed
    // (#10284). Expected values: the same script in Chromium.
    let logs = run(r#"
        const doc = new DOMParser().parseFromString(
          '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head>' +
            '<body><p class="a\n b">One <i>two</i> three</p><p>four</p></body></html>',
          'application/xhtml+xml');
        const [p, q] = doc.body.children;
        const [one, i, three] = p.childNodes;
        const two = i.firstChild, four = q.firstChild;
        console.log([
          p.classList.contains('a'), p.classList.contains('b'), p.classList.contains('a b'),
          p.classList.contains('c'), q.classList.contains('a'), one.length, four.length,
        ].join());

        const names = new Map([[doc, 'doc'], [p, 'p'], [one, 'one'], [two, 'two'], [three, 'three'], [four, 'four']]);
        const show = (r) => [
          names.get(r.startContainer), r.startOffset, names.get(r.endContainer), r.endOffset, r.collapsed,
        ].join(' ');
        const r = doc.createRange();
        r.setStart(two, 1); // past the end, which was the document's start
        const moves = [show(r)];
        r.setEnd(three, 4);
        moves.push(show(r));
        r.setStart(one, 2); // before the end: it stays
        moves.push(show(r));
        r.setEnd(one, 1); // before the start
        moves.push(show(r));
        r.setEnd(p, 2);
        moves.push(show(r));
        r.setStart(p, 3);
        moves.push(show(r));
        console.log(moves.join(', '));

        r.setStart(two, 1);
        r.setEnd(three, 2);
        console.log([
          r.comparePoint(one, one.length), r.comparePoint(p, 1), r.comparePoint(two, 0),
          r.comparePoint(two, 1), r.comparePoint(p, 2), r.comparePoint(three, 2),
          r.comparePoint(three, 3), r.comparePoint(p, 3), r.comparePoint(four, 0), r.comparePoint(doc, 0),
        ].join());
    "#);
    assert_eq!(
        logs,
        [
            "true,true,false,false,false,4,4",
            "two 1 two 1 true, two 1 three 4 false, one 2 three 4 false, one 1 one 1 true, \
             one 1 p 2 false, p 3 p 3 true",
            "-1,-1,-1,0,0,0,1,1,1,-1"
        ]
    );
}

#[test]
fn a_tree_walker_reads_a_parsed_chapter() {
    // Importing Moon+ Reader and ReadEra annotations looks a note's text up in the chapter parsed
    // for it, with `doc.createTreeWalker(doc.body, ...)` (services/annotation/providers/mrexpt.ts
    // and readera.ts), which only the page's own document had. Expected values: the same script in
    // Chromium.
    let logs = run(r#"
        const doc = new DOMParser().parseFromString(
          '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head>' +
            '<body><p>One <i>two</i><!-- c --> three</p><script>skip()</script><p>four</p></body></html>',
          'application/xhtml+xml');
        const walk = (w, step) => {
          const out = [];
          while (w[step]()) out.push(w.currentNode.nodeType === 1 ? w.currentNode.localName : w.currentNode.data);
          return out.join('|');
        };
        const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        console.log(walk(texts, 'nextNode'));
        console.log(walk(texts, 'previousNode'));
        console.log(walk(doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) =>
            n.parentElement.tagName === 'script' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        }), 'nextNode'));
        console.log(walk(doc.createTreeWalker(doc.querySelector('p'), NodeFilter.SHOW_ELEMENT), 'nextNode'));
        const from = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
        from.currentNode = doc.querySelector('i').firstChild;
        console.log(from.nextNode().data, from.nextNode() === doc.querySelector('script').firstChild);
    "#);
    assert_eq!(
        logs,
        [
            "One |two| three|skip()|four",
            "skip()| three|two|One ",
            "One |two| three|four",
            "i",
            " three true"
        ]
    );
}
