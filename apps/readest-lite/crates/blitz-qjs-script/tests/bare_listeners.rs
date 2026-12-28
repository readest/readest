//! `addEventListener`, `removeEventListener` and `dispatchEvent` called without an object act on the
//! window, as in a browser. react-colorful, Readest's color picker, calls the first two so: a drag in
//! it changed nothing, and closing it threw while React took the picker away, which replaced the app
//! with its error page.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

#[test]
fn listeners_called_without_an_object_are_the_windows() {
    let mut doc = QjsDocument::from_html("<p></p>", DocumentConfig::default());
    doc.eval(
        "'use strict';
        const { addEventListener: add, removeEventListener: remove, dispatchEvent: send } = window;
        let heard = '';
        const on = (e) => (heard += `${e.type}:${e.target === window} `);
        add('a', on);
        window.dispatchEvent(new Event('a'));
        send(new Event('a'));
        remove('a', on);
        window.dispatchEvent(new Event('a'));
        remove('never', on);
        console.log(heard);",
        "test",
    );
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    assert_eq!(doc.take_messages(), ["log: a:true a:true "]);
}
