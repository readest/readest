//! Feature `fbink`: links FBInk and generates its bindings, from the folder named by `FBINK`
//! (`fbink.h` and `libfbink.a`, which scripts/build-static.sh builds, and in `include/` the kernel's
//! headers for a target whose C library brings none).
fn main() {
    #[cfg(feature = "fbink")]
    {
        println!("cargo::rerun-if-env-changed=FBINK");
        let dir = std::env::var("FBINK")
            .expect("FBINK: the folder of fbink.h and libfbink.a (see scripts/build-static.sh)");
        println!("cargo::rerun-if-changed={dir}");
        println!("cargo::rustc-link-search=native={dir}");
        println!("cargo::rustc-link-lib=static=fbink");
        let out = std::env::var("OUT_DIR").unwrap();
        bindgen::Builder::default()
            .header(format!("{dir}/fbink.h"))
            .clang_arg(format!("-idirafter{dir}/include"))
            .allowlist_function("fbink_.*")
            .allowlist_type("(INPUT|FBINK|HW_DITHER)_.*")
            .prepend_enum_name(false)
            .generate()
            .expect("bindings for fbink.h")
            .write_to_file(format!("{out}/fbink.rs"))
            .unwrap();
    }
}
