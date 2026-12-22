---
name: web-import-quota-exceeded-firefox-10gb
description: "Web import toast \"Quota exceeded\" = Firefox OPFS hitting its 10 GB per-site cap for non-persisted storage; unrelated to Readest Cloud quota or free disk"
metadata:
  node_type: memory
  type: project
  originSessionId: 535e148c-3683-429f-83e8-02effe936a61
  modified: 2026-12-09T13:10:22.219Z
---

A web import that fails with the toast "Failed to import book(s): X / Quota exceeded" (reported 2026-12-09, with free disk and Readest Cloud space left) is the browser's storage quota, not Readest Cloud. `importBook` writes the book into OPFS (`webFileSystem.writeFile` in `src/services/webAppService.ts`, `File.stream().pipeTo(createWritable())`) and the raw DOMException message goes straight into the toast (`getImportErrorMessage` has no entry for quota).

The wording identifies the browser:
- Firefox OPFS: `QuotaExceededError: Quota exceeded` (`dom/fs/api/FileSystemWritableFileStream.cpp`, mapped from `NS_ERROR_FILE_NO_DEVICE_SPACE`).
- Chromium OPFS: "The operation failed because it would cause the application to exceed its storage quota." Chromium IndexedDB: empty message.
- Safari/WebKit OPFS: "Requested space above quota" (`FileSystemStorageError.h`).

Firefox limit (`dom/quota/ActorsParent.cpp`): temporary storage limit = 50% of disk capacity; a non-persisted site's group (eTLD+1, so all of readest.com) gets min(limit / 5, 10 GB) = 10 GB on any disk over 100 GB. Free space doesn't enter it. A persisted origin is bound by the 50% limit instead. Readest never calls `navigator.storage.persist()`. WebKit's origin quota is a ratio of disk capacity (`NetworkStorageManager::originQuotaManagerParameters`), Chrome's 60% of disk.

Every book imported or opened on web is stored in the browser, so a large cloud comic library fills 10 GB in Firefox. User workaround: "Remove from Device Only" on books already in the cloud, or use the desktop app.

Fix: on `QuotaExceededError`, `webFileSystem.writeFile` asks `navigator.storage.persist()` (one shared request for concurrent imports) and writes once more if granted. MERGED #8565 (7ae2fb798) 2026-12-10; web deploy pending (owner runs it). Reporter not yet replied to. Firefox's Page Info "Store Data in Persistent Storage" = Allow does NOT lift the cap alone: only a page's persist() call marks the origin persisted (`dom/quota/StorageManager.cpp` Allow -> qms->Persist).

Firefox repro recipe: started from this shell (Playwright's or Firefox.app) it fails with "Could not find profile folder"; launch through launchd instead: `open -n -a Firefox --args -no-remote -profile <dir> -headless --remote-debugging-port <p>` and drive it over WebDriver BiDi (`ws://127.0.0.1:<p>/session`, Node's global WebSocket). Prefs in the profile's user.js: `dom.quotaManager.temporaryStorage.fixedLimit` (KB; 51200 -> 10 MB per site) and `dom.storageManager.prompt.testing` + `.allow` to answer the persist prompt. Import by dispatching a synthetic `drop` with a DataTransfer on `.library-page`. curl to dev-web needs `--noproxy '*'`.
