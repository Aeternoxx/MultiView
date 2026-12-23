use std::cell::Cell;
thread_local! {static ENGLISH:Cell<bool>=const{Cell::new(false)};}
pub fn set(english: bool) {
    ENGLISH.set(english)
}
pub fn tr<'a>(fr: &'a str, en: &'a str) -> &'a str {
    if ENGLISH.get() { en } else { fr }
}
