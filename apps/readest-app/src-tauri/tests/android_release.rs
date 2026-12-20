use std::{fs::File, process::Command, time::SystemTime};

// Run after exporting the app, with the Android SDK and arm64 target installed.
#[test]
#[ignore = "builds release APKs"]
fn android_reuses_the_library_until_an_asset_changes() {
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

    // The CLI and Gradle both call Cargo. Only the first may compile the app.
    assert!(builds() <= 1);
    assert_eq!(builds(), 0);
    File::open("../out/index.html")
        .unwrap()
        .set_modified(SystemTime::now())
        .unwrap();
    assert_eq!(builds(), 1);
}
