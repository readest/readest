---
name: ios-picker-inbox-copies-deleted-60s-6297
description: "#6297 iOS bulk import 'no such file': the dialog picker's asCopy Inbox copies are deleted by iOS ~60 s after each is copied; fix (stage picks into tmp/picked-files) built and verified on the iOS 27.0 sim 2026-12-09, MERGED #8551 (292e85252) 2026-12-09"
metadata:
  type: project
---

#6297 (iPadOS 27.0, 300+ EPUBs, about half fail with "Failed to copy file: 未能打开文件“X”，因为它不存在") is deterministic, not flaky. Reproduced 2026-12-09 on the iPhone 17 Pro iOS 27.0 sim with Readest 0.12.26.

- `selectFiles` uses tauri-plugin-dialog 2.7.3, whose default `fileAccessMode` is nil, so the picker runs `asCopy: true`. iOS copies every picked file into `tmp/com.bilingify.readest-Inbox/` and hands those URLs over.
- Apple's in-process DocumentManager then deletes each Inbox copy ~60 s after copying it (coordinated `Write options: 1` = forDeleting claims in Readest's own process). Clean run: copies done 00:33:49, all 320 deleted at 00:34:49–50.
- Import opens each file lazily (`openFile` → `copy_uri_to_path` from the Inbox URL, IMPORT_CONCURRENCY 4). Any book not opened within the window fails with Foundation error 260 (source missing). Error 4 would mean the destination dir was missing instead. Small books finish in time; big manga EPUBs don't.
- Side leak: `openFile` (nativeAppService.ts ~line 343) copies every picked file into `Library/Caches/<identifier>/` and nothing deletes it. Not fixed by the change below (separate issue).
- The failed-list ordering in the report was already fixed (#7939 sort, #7949 copy names).
- Not checked: iOS 18 (no 18.5 sim device existed); a real device; the external-SSD path.

Fix chosen by the owner 2026-12-09: option 2 "for now" (option 1, a native picker with `asCopy: false`, stays the longer-term idea). `NativeAppService.selectFiles` on iOS copies each pick to `Temp/picked-files/<uuid>/<name>` with plugin-fs `copyFile` (std::fs::copy → APFS clone) and returns `file://` URIs of the copies, so the rest of the pipeline is unchanged. A failed copy hands on the original URI. iOS `init()` removes `picked-files`. Known limit: if the picker's own copy takes >60 s, the earliest Inbox files are gone before Readest gets control.

Verified on the sim, 960 books × 256 KB, each run the first pick after a reboot: 0.12.26 failed 469/960 (Inbox deleted 18:23:35–46, 491 opened by then); fix build imported 960/960 (Inbox deleted 19:03:35–40 with ~416 opened; staging of 960 took ~5 s). Relaunch removed the staged folder. Unit tests in `native-app-service-share.test.ts`. MERGED 2026-12-09 as 292e85252 (#8551); worktree removed. #6297 left open on purpose (the PR doesn't auto-close it): its retry-button request remains, and the reporter hasn't been replied to. Review round: the cleanup runs once per launch as a module-level promise (several NativeAppService instances run init() at startup, since environment.ts publishes the instance only after init; CodeRabbit), the launch doesn't await it, and stagePickedFiles awaits it. Same-name picks (two different files both named X.epub, picked together via picker search) leave ONE file in iOS's flat Inbox (the last pick wins) before Readest sees them, so staging by basename adds no collision; the dialog plugin's photo path (saveTemporaryFile into Caches) also overwrites by name. Sim picker search: pasting with cmd-V doesn't reach the picker (remote view); type on the on-screen keyboard (123 key, then digits).

Sim gotchas: (1) the 27.0 sim (67FB533F) is signed in with Book sync on, so every test import uploads to that account (owner said proceed, 2026-12-09); test titles are "知音漫客 — 第NNNN期". (2) see [[ios-sim-build-without-matching-runtime]]: a CODE_SIGNING_ALLOWED=NO build stalls the Files picker at 64 copies. (3) On a sim that had been up 10 days, `revisiond` stopped answering, and the picker's `copyURLToInbox` stalled in 64-file batches (the GCD thread limit). Reboot the sim first. In the picker, "Select All" only appears after one file is selected; see [[ios-sim-tap-driver-source]].
