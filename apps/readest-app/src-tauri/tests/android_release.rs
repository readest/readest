use std::{fs, process::Command, time::SystemTime};

// Run after `pnpm build`, with the Android SDK and arm64 target installed.
#[test]
#[ignore = "builds release APKs"]
fn android_compiles_the_app_once_for_a_changed_page() {
    let builds = || {
        let output = Command::new("pnpm")
            .current_dir("..")
            .args([
                "tauri", "android", "build", "--ci", "--apk", "--target", "aarch64",
            ])
            .args([
                "--features",
                "devtools",
                "--config",
                r#"{"build":{"beforeBuildCommand":""}}"#,
            ])
            .output()
            .unwrap();
        let log = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{log}");
        log.lines()
            .filter(|line| line.contains("Compiling") && line.contains(" Readest v"))
            .count()
    };

    // The first build of a new Android project writes the Kotlin files that
    // tauri and wry watch, so Gradle's Cargo pass compiles everything again.
    builds();
    assert_eq!(builds(), 0, "nothing changed");

    // The CLI and Gradle both call Cargo. Only the first may compile the app.
    let page = "../out/index.html";
    let html = fs::read_to_string(page).unwrap();
    fs::write(page, format!("{html}<!-- {:?} -->", SystemTime::now())).unwrap();
    let compiled = builds();
    fs::write(page, html).unwrap();
    assert_eq!(compiled, 1, "one page changed");
}
