//! `new FormData(form, submitter)` in web.js: the form's entry list, as Chromium builds it.
//! Readest's sign-in form reads the email and password that way (EmailPasswordAuth: password
//! managers fill fields without events React tracks); Lite's FormData ignored the form, so every
//! email sign-in sent no email ("missing email or phone"). Expected values are Chromium's for the
//! same form (Playwright).

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

const FORM: &str = r#"<form id="f">
<input name="email" type="email" value="a@b.c">
<input name="password" type="password">
<input type="text" value="no name">
<input name="" value="empty name">
<input name="hidden" type="hidden" value="h">
<input name="off" value="x" disabled>
<fieldset disabled><input name="infs" value="y"></fieldset>
<input name="c1" type="checkbox" checked>
<input name="c2" type="checkbox" value="v2" checked>
<input name="c3" type="checkbox" value="v3">
<input name="r" type="radio" value="r1">
<input name="r" type="radio" value="r2" checked>
<select name="s"><option value="o1">One</option><option selected>Two</option></select>
<select name="m" multiple><option value="m1" selected>A</option><option value="m2">B</option><option value="m3" selected>C</option></select>
<input name="sub" type="submit" value="Go">
<button name="btn" value="b">B</button>
<input name="rst" type="reset" value="R">
</form>
<input name="outside" form="f" value="o">
<input name="elsewhere" value="e">"#;

fn run(script: &str) -> Vec<String> {
    let html = format!("<!DOCTYPE html><html><body>{FORM}</body></html>");
    let mut doc = QjsDocument::from_html(&html, DocumentConfig::default());
    doc.eval(
        "globalThis.__tauri = { storageLoad() {}, sessionLoad() {} };",
        "stub",
    );
    doc.eval(include_str!("../src/web.js"), "web.js");
    doc.eval(
        &format!(
            "const f = document.getElementById('f');
            const show = (fd) => [...fd].map(([k, v]) => k + '=' + v).join('&');
            {script}"
        ),
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

#[test]
fn a_form_s_entries_are_its_named_enabled_controls_values_in_tree_order() {
    // a value set by script (as a password manager fills it), checked boxes ("on" without a
    // value), the selected options, a control outside the form through `form=`; no buttons
    let logs = run(
        "f.querySelector('[name=password]').value = 'pw';
        console.log(show(new FormData(f)));",
    );
    assert_eq!(
        logs,
        ["email=a@b.c&password=pw&hidden=h&c1=on&c2=v2&r=r2&s=Two&m=m1&m=m3&outside=o"]
    );
}

#[test]
fn the_submitter_is_among_them() {
    let logs = run(
        "f.querySelector('[name=password]').value = 'pw';
        console.log(show(new FormData(f, f.querySelector('[name=btn]'))));
        console.log(show(new FormData()), new FormData().get('email'));",
    );
    assert_eq!(
        logs,
        [
            "email=a@b.c&password=pw&hidden=h&c1=on&c2=v2&r=r2&s=Two&m=m1&m=m3&btn=b&outside=o",
            " null"
        ]
    );
}
