---
name: sync-fixes
description: "Aggregator index for resolved/stable sync memories (providers, WebDAV, Google Drive, KOSync, koplugin sync, transfer queue)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4af4f927-b772-4650-bb93-26ccd73ba1cb
  modified: 2026-08-16T09:36:39.438Z
---

Moved from MEMORY.md to keep the index small. One line per memory; open the linked file for detail.

- [Cloud Sync provider selection](cloud-sync-provider-selection-plan.md) MERGED #4971-#4976
- [Grimmory native sync](grimmory-native-sync.md) REVERTED
- KOSync: [CFI spine resolution](kosync-cfi-spine-resolution.md); [#4692 connect false-positive](kosync-connect-false-positive-4692.md); #5063 pull dropped
- #5068 sync passphrase unverified trial-decrypt before persist
- [Empty-start CFI sync](empty-start-cfi-sync.md) · [Custom fonts vanish #4410](custom-fonts-reincarnation-4410.md) CRDT remove-wins
- [#5180 OPDS catalog reincarnates](opds-catalog-reincarnate-restart-5180.md) MERGED #5191; remove-wins; addCatalog carries a token
- [#5307 RSS feeds don't sync](rss-feed-books-not-syncing-5307.md) MERGED #5314; feed books fileless; peer gate needs uploadedAt
- koplugin: [note deletion](koplugin-note-deletion-sync.md); [#4666 stats](koplugin-stats-sync.md); [#4751 bulk download](koplugin-bulk-download-4751.md); #4861 dup rows
- [Statusless re-pin #4677](sync-statusless-book-rebump-4677.md) · [pull cursor synced_at #4678](sync-synced-at-cursor-4678.md)
- [koplugin library stale #4934](koplugin-library-stale-synced-cursor-4934.md) synced_at cursor + push watermark
- [#5006 koplugin push crash](koplugin-json-null-function-sentinel-5006.md) MERGED #5186; sanitize null→dkjson.null; dead Turbo looper blocks UI
- [WebDAV sync fixes](webdav-sync-fixes.md) metadata#4756 groups#4942 creds#4810 connect#4780 serverUrl#5141
- WebDAV deletion + upload-after-enable edit-wins LWW + tombstone union
- File sync: [refactor #4784](webdav-filesync-refactor-plan.md) `FileSyncEngine`; [third-party auto-sync #4835](third-party-library-autosync-4835.md)
- [Transfer Queue clear not persisted](transfer-queue-clear-persistence.md) · [Multi-window settings clobber #4580](multiwindow-settings-clobber-4580.md)
- Google Drive: [research](gdrive-sync-provider-research.md); [multi-PR status](gdrive-provider-multipr-status.md); [full walk every sync](gdrive-fullwalk-every-sync-no-source-cursor.md)
- [S3/R2 provider](s3-r2-sync-provider.md) MERGED #5051 · [OneDrive provider](onedrive-sync-provider.md) MERGED #5048
- [Hardcover edition_id #4792](hardcover-progress-edition-id-4792.md)
- [#5444 CORS preflight cache fix](cors-preflight-cache-fix-5444.md) VERIFIED prod: OPTIONS -83%; wrangler OAuth token works for CF GraphQL analytics (1d max range)
- [#5253 OneDrive OAuth trailing slash](onedrive-oauth-callback-slash-5253.md) MERGED #5479; Rust drops unknown TS fields · [OneDrive AADSTS90023 Origin](onedrive-token-origin-aadsts90023.md) MERGED #5604, verified; needs `unsafe-headers` + `Origin: ''`
- [#5465 dictionary prefs vs toggle](dictionary-prefs-settings-replica-category-5465.md) MERGED #5470 · [10k library breaks /sync pull](sync-pull-10k-worker-1102.md) MERGED #5364
- [#5426 BookOrbit integration](bookorbit-integration-5426.md) MERGED #5487
- [#5720 mixed-fleet toast REMOVED](mixed-fleet-toast-removed-5720.md) MERGED #5726; fixed anchor re-warned every launch; user chose removal; ack-cursor design saved if it returns
- #5067 shelf progress never pulled `mergeBookMetadata` subset = what travels
- koplugin: [#4374 cover upload](koplugin-cover-upload.md); #5094 gesture + upload current; [#4954 slow open](koplugin-library-open-mosaic-cache-4954.md)
- [#5666 Push stats now wedged](koplugin-stats-push-chunking-5666.md) MERGED #5670; 500-event chunks w/ per-chunk cursor
- [#5507 auth nil response](koplugin-auth-nil-response-5507.md) MERGED; busted = ONE state · [#5527 conflict re-prompt on refocus](kosync-conflict-reprompt-5527.md) MERGED #5528
- Calibre: [plugin push #4863](calibre-plugin-push-4863.md); `uploaded_at` != blob #5325; status marks #5332; [custom columns #4811](calibre-custom-columns-4811.md)
- [#6237 OPDS batch persist](opds-batch-persist-retry-reset-6237.md) MERGED d48ad3450; batching a loop…
- [#6029 manual sync](kosync-manual-sync-6029.md) MERGED #6034 (9e316c7d7)…
- [#5838 koplugin auto sync Wi-Fi prompts](koplugin-auto-sync-no-wifi-bringup-5838.md) MERGED #5848; OP's turn_on shape…
- [ABS cover before shelving](abs-cover-before-shelving-6564.md) MERGED #6564 (2e0b689f3)…
- [#6428 koplugin session expired](koplugin-session-expired-6428.md) MERGED #6445 (489eb705d)…
- [Scrolled-mode cover never relocates = no progress sync](scrolled-cover-no-relocate-progress-sync.md) MERGED #6130 (fff0a08ad) +…
- [#6896 KOSync FB2 → KOReader cover](kosync-fb2-docfragment-xpointer-6896.md) MERGED #6905 (2d37bbfc2); FB2 ↔ /FictionBook/body[1]/<tag>[N]; headless CREngine recipe
- [#6700 sign-out logged out all devices](signout-global-scope-6700.md) fixed #6709
- [#6663 deletes undeleted by pull merge](book-tombstone-updatedat-6663.md) MERGED #6682
- [#5570 KOSync/BookOrbit custom headers](custom-headers-kosync-bookorbit-5570.md) MERGED
- [#5661 "Synced in an hour"](sync-clock-skew-lastsynced-5661.md) clamp MERGED #5674
- [#5931 S3 Full Sync never restores covers](pr-6116-cover-repair-review.md) MERGED #6116
- [#6933 macOS 26+ forked worker getaddrinfo](koplugin-macos-fork-getaddrinfo-6933.md) MERGED #7021
- [Cloud delete missed hash-named files](storage-delete-hash-key-and-desktop-cache-7063.md) #7063 + #7066 MERGED
- [#6816 synced cover stuck after failed download](cover-sync-failed-download-stuck-6816.md) MERGED #7116
- [#6685 exit leaves sync workers running](koplugin-exit-orphan-sync-workers-6685.md) MERGED #7293
- [#8095 stats push 500: NUL in a KOReader title](postgres-nul-unicode-escape-stats-push-8095.md) "unsupported Unicode escape sequence"; MERGED #8097


## Moved from the index 2026-12-16
- [#7538 sign-in every launch: auth-cf proxy fallback](signin-every-launch-auth-proxy-7538.md) MERGED #7540
- [Auth proxy can't forward a browser UA with the secret key](auth-proxy-secret-key-browser-ua.md) broke prod sign-in 11-28; FIXED #8046, deployed
- [Sign-up "email rate limit exceeded"](private-auth-email-rate-limit-2026-11-28.md) project email cap raised 11-28; not the proxy
- [#6623 shelf % stale after quit](library-progress-lost-on-quit-6623.md)
- [#6544 note text wiped on reopen](note-edit-clock-skew-sync-wipe-6544.md)
- [#5675 font sync "Unknown error"](font-sync-download-unknown-error-5675.md) PR #5700
- [#6427 OneDrive create folder 400](onedrive-approot-create-folder-400-6427.md)
- [#7503 Kavita KOSync zero-based percentage](kavita-kosync-zero-based-percentage-7503.md) MERGED #7513
