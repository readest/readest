//! A textarea's value is its text until script sets one or someone types in it. foliate-js
//! unescapes a MOBI or AZW3 book's title, authors and TOC labels through a textarea
//! (`textarea.innerHTML = str; return textarea.value`, mobi.js): Lite's value was the `value`
//! attribute alone, so each came back empty. Expected values are Chromium's.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

const SCRIPT: &str = "
const out = [];
// mobi.js's unescapeHTML
const t = document.createElement('textarea');
t.innerHTML = 'Tom &amp; Jerry &lt;3';
out.push(t.value);
// a value set by script wins over the text, which stays
const u = document.createElement('textarea');
u.textContent = 'text';
u.value = 'set';
out.push(u.value + '|' + u.textContent);
// parsed markup
document.body.innerHTML = '<textarea id=\"x\">Hi &amp; bye</textarea>';
out.push(document.getElementById('x').value);
console.log(out.join(','));";

#[test]
fn a_textarea_value_is_its_text_until_one_is_set() {
    let mut doc = QjsDocument::from_html(
        "<!DOCTYPE html><html><body></body></html>",
        DocumentConfig::default(),
    );
    doc.eval(SCRIPT, "test");
    let log: Vec<String> = doc
        .take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect();
    assert_eq!(log, ["Tom & Jerry <3,set|text,Hi & bye"]);
}
