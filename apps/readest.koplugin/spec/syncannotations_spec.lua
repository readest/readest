-- syncannotations_spec.lua
-- Tests for readest_syncannotations.lua. The push/pull entrypoints are
-- glued to KOReader's UI (UIManager, InfoMessage, the document/annotation
-- objects) and aren't unit-testable in isolation. These specs lock down the
-- pure reconciliation logic: removeDeletedAnnotations, which drops local
-- annotations the server has tombstoned so deletions sync across platforms
-- (issue #4119 — deleted highlights reappearing in KOReader).

require("spec_helper")

-- The module pulls a handful of KOReader globals at require-time. Stub the
-- minimum surface here so the require succeeds under busted.
package.preload["ui/event"] = function()
    return { new = function(_, name, data) return { name = name, data = data } end }
end
package.preload["ui/widget/infomessage"] = function()
    return { new = function() return {} end }
end
package.preload["ui/network/manager"] = function() return {} end
package.preload["ui/uimanager"] = function() return require("spec.koreader_stubs").UIManager end

package.preload["ffi/util"] = function()
    return { template = function(s) return s end }
end
package.preload["readest_i18n"] = function()
    return function(s) return s end
end
-- Deterministic stand-in for KOReader's FFI md5. Real cryptographic
-- strength is irrelevant to the matching logic; we only need a stable,
-- well-distributed hash so generated note IDs collide iff their inputs do.
package.preload["ffi/sha2"] = function()
    return {
        md5 = function(s)
            -- djb2: addition/multiplication only, so it compiles under
            -- LuaJIT (5.1), which rejects the `~` bitwise operator.
            local h = 5381
            for i = 1, #s do
                h = (h * 33 + s:byte(i)) % 4294967296
            end
            return string.format("%08x", h)
        end,
    }
end

describe("readest_syncannotations", function()
    local SyncAnnotations

    before_each(function()
        package.loaded["readest_syncannotations"] = nil
        SyncAnnotations = require("readest_syncannotations")
    end)

    it("ignores annotation responses after the document closes", function()
        local ui = { document = { info = { has_pages = false } },
            annotation = { annotations = {{id = "keep"}} } }
        local response
        local client = {pullChanges = function(_, _, cb) response = cb end}
        SyncAnnotations:pull(ui, {}, client, "book", "meta", nil, false)
        ui.document = nil
        response(true, {notes = {{id = "keep", deleted_at = "2026-09-20"}}})
        assert.are.equal(1, #ui.annotation.annotations)
    end)
    it("suppresses annotation failure toasts when auth owns the login prompt", function()
        local stubs = require("spec.koreader_stubs")
        stubs.reset()
        local ui = { document = { info = { has_pages = false } } }
        local client = { pullChanges = function(_, _, cb)
            cb(false, { error = "authentication required", auth_required = true }, 401)
        end }
        SyncAnnotations:pull(ui, {}, client, "book", "meta", nil, true)
        assert.are.equal(1, #stubs.UIManager._shown) -- pulling notice only
    end)

    describe("removeDeletedAnnotations", function()
        local BOOK_HASH = "book-hash-1"

        local function mgr(annotations)
            return { annotations = annotations }
        end

        it("removes a local annotation tombstoned by matching id", function()
            local annotation_mgr = mgr({
                { id = "keep1", drawer = "lighten", pos0 = "/a/1", pos1 = "/a/2" },
                { id = "gone1", drawer = "lighten", pos0 = "/b/1", pos1 = "/b/2" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "gone1", type = "annotation", xpointer0 = "/b/1", deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(1, removed)
            assert.are.equal(1, #annotation_mgr.annotations)
            assert.are.equal("keep1", annotation_mgr.annotations[1].id)
        end)

        it("removes a native annotation (no stored id) via the generated id", function()
            local annotation_mgr = mgr({
                { drawer = "lighten", pos0 = "/x/1", pos1 = "/x/2" },
            })
            -- The note id is what KOReader produced when it first pushed
            -- this highlight: a hash of the book + positions.
            local note_id = SyncAnnotations:generateNoteId(BOOK_HASH, "annotation", "/x/1", "/x/2")
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = note_id, type = "annotation", xpointer0 = "/x/1", xpointer1 = "/x/2",
                  deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(1, removed)
            assert.are.equal(0, #annotation_mgr.annotations)
        end)

        it("removes an annotation by position when the id is absent on both sides", function()
            local annotation_mgr = mgr({
                { drawer = "underscore", pos0 = "/p/1", pos1 = "/p/9" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { type = "annotation", xpointer0 = "/p/1", xpointer1 = "/p/9",
                  deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(1, removed)
            assert.are.equal(0, #annotation_mgr.annotations)
        end)

        it("removes a bookmark by page xpointer", function()
            local annotation_mgr = mgr({
                { id = "bm1", page = "/doc/bm" },
                { id = "hl1", drawer = "lighten", pos0 = "/h/1" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "bm1", type = "bookmark", xpointer0 = "/doc/bm",
                  deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(1, removed)
            assert.are.equal(1, #annotation_mgr.annotations)
            assert.are.equal("hl1", annotation_mgr.annotations[1].id)
        end)

        it("ignores notes without a deleted_at tombstone", function()
            local annotation_mgr = mgr({
                { id = "a1", drawer = "lighten", pos0 = "/a/1" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "a1", type = "annotation", xpointer0 = "/a/1" },
            }, BOOK_HASH)

            assert.are.equal(0, removed)
            assert.are.equal(1, #annotation_mgr.annotations)
        end)

        it("leaves annotations untouched when a tombstone has no local match", function()
            local annotation_mgr = mgr({
                { id = "a1", drawer = "lighten", pos0 = "/a/1" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "not-here", type = "annotation", xpointer0 = "/z/9",
                  deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(0, removed)
            assert.are.equal(1, #annotation_mgr.annotations)
        end)

        it("removes multiple tombstoned annotations without index shift errors", function()
            local annotation_mgr = mgr({
                { id = "a1", drawer = "lighten", pos0 = "/a/1" },
                { id = "a2", drawer = "lighten", pos0 = "/a/2" },
                { id = "a3", drawer = "lighten", pos0 = "/a/3" },
                { id = "a4", drawer = "lighten", pos0 = "/a/4" },
            })
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "a1", type = "annotation", xpointer0 = "/a/1", deleted_at = "2026-05-17T00:00:00" },
                { id = "a3", type = "annotation", xpointer0 = "/a/3", deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(2, removed)
            assert.are.equal(2, #annotation_mgr.annotations)
            assert.are.equal("a2", annotation_mgr.annotations[1].id)
            assert.are.equal("a4", annotation_mgr.annotations[2].id)
        end)

        it("returns 0 when the annotation manager has no annotations", function()
            local annotation_mgr = mgr({})
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = "a1", type = "annotation", xpointer0 = "/a/1", deleted_at = "2026-05-17T00:00:00" },
            }, BOOK_HASH)

            assert.are.equal(0, removed)
        end)
    end)

    -- A note deleted in KOReader is removed from ui.annotation.annotations, so
    -- the push walk (getAnnotations) can never see it. recordDeletion stashes a
    -- deletedAt-stamped tombstone in the per-book sidecar so the next push tells
    -- the server it's gone (issue #4119, push direction). Without this, the
    -- deletion stays local and a later pull resurrects the highlight.
    local function makeDocSettings(initial)
        local store = initial or {}
        return {
            readSetting = function(_, k) return store[k] end,
            saveSetting = function(_, k, v) store[k] = v end,
        }
    end

    describe("pull preserves local deletions", function()
        local function startPull(pending)
            local doc = makeDocSettings({
                partial_md5_checksum = "book",
                readest_sync = { meta_hash_v1 = "meta", deleted_notes = pending },
            })
            local ui = {
                doc_settings = doc,
                document = { info = { has_pages = false }, getPageFromXPointer = function() return 1 end },
                annotation = { annotations = {}, addItem = function(self, item)
                    self.annotations[#self.annotations + 1] = item
                    return #self.annotations
                end },
                handleEvent = function() end,
            }
            local respond
            SyncAnnotations:pull(ui, {}, {
                pullChanges = function(_, _, cb) respond = cb end,
            }, "book", "meta", nil, false, true)
            return ui, doc, function()
                respond(true, { notes = {
                    { id = "gone", type = "annotation", xpointer0 = "/one", xpointer1 = "/two" },
                    { id = "keep", type = "annotation", xpointer0 = "/three", xpointer1 = "/four" },
                } })
            end
        end

        it("does not restore a highlight awaiting deletion upload", function()
            local ui, _, respond = startPull({ { id = "gone", deletedAt = 123 } })
            respond()
            assert.are.equal(1, #ui.annotation.annotations)
            assert.are.equal("keep", ui.annotation.annotations[1].id)
        end)

        it("honors deletions made while the pull is in flight", function()
            local ui, doc, respond = startPull()
            SyncAnnotations:recordDeletion(doc, { id = "gone", drawer = "lighten", pos0 = "/one" })
            respond()
            assert.are.equal(1, #ui.annotation.annotations)
            assert.are.equal("keep", ui.annotation.annotations[1].id)
        end)

        it("remembers pending deletions acknowledged before a stale pull returns", function()
            local ui, doc, respond = startPull({ { id = "gone", deletedAt = 123 } })
            doc:readSetting("readest_sync").deleted_notes = nil
            respond()
            assert.are.equal(1, #ui.annotation.annotations)
            assert.are.equal("keep", ui.annotation.annotations[1].id)
        end)
    end)

    describe("recordDeletion", function()
        it("records a tombstone for a deleted highlight", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            SyncAnnotations:recordDeletion(doc_settings, {
                id = "n1", drawer = "lighten", pos0 = "/a/1", pos1 = "/a/2",
                text = "hello", datetime = "2026-05-17 10:00:00",
            })

            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(1, #deleted)
            assert.are.equal("n1", deleted[1].id)
            assert.are.equal("annotation", deleted[1].type)
            assert.are.equal("/a/1", deleted[1].xpointer0)
            assert.are.equal("/a/2", deleted[1].xpointer1)
            assert.is_truthy(deleted[1].deletedAt)
            assert.are.equal(deleted[1].deletedAt, deleted[1].updatedAt)
        end)

        it("derives the id for a native highlight (no stored id) from positions", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            SyncAnnotations:recordDeletion(doc_settings, {
                drawer = "lighten", pos0 = "/x/1", pos1 = "/x/2",
            })

            local expected = SyncAnnotations:generateNoteId("book-hash-1", "annotation", "/x/1", "/x/2")
            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(expected, deleted[1].id)
        end)

        it("records a tombstone for a deleted bookmark", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            SyncAnnotations:recordDeletion(doc_settings, { id = "bm1", page = "/doc/bm" })

            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(1, #deleted)
            assert.are.equal("bm1", deleted[1].id)
            assert.are.equal("bookmark", deleted[1].type)
            assert.are.equal("/doc/bm", deleted[1].xpointer0)
        end)

        it("dedupes by id so re-deleting the same note doesn't pile up", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            local item = { id = "n1", drawer = "lighten", pos0 = "/a/1" }
            SyncAnnotations:recordDeletion(doc_settings, item)
            SyncAnnotations:recordDeletion(doc_settings, item)

            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(1, #deleted)
        end)

        it("ignores items that aren't syncable notes", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            -- No drawer and no page → neither highlight nor bookmark. (A
            -- numeric page is a PDF bookmark, see "PDF annotations" below.)
            SyncAnnotations:recordDeletion(doc_settings, { text = "orphan" })

            local readest_sync = doc_settings:readSetting("readest_sync")
            assert.is_nil(readest_sync.deleted_notes)
        end)
    end)

    describe("push folds tombstones", function()
        local real_time = os.time
        after_each(function()
            os.time = real_time
        end)

        local function makeUi(doc_settings, annotations)
            return {
                doc_settings = doc_settings,
                document = { info = { has_pages = false } },
                annotation = { annotations = annotations or {} },
            }
        end

        it("includes recorded tombstones in the payload and clears them on success", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = {
                    meta_hash_v1 = "meta-1",
                    deleted_notes = {
                        { id = "gone1", type = "annotation", xpointer0 = "/b/1", updatedAt = 50, deletedAt = 111 },
                    },
                },
            })
            local captured
            local client = {
                pushChanges = function(_, payload, cb)
                    captured = payload
                    cb(true, {})
                end,
            }
            SyncAnnotations:push(makeUi(doc_settings), {}, client, false, false)

            assert.is_truthy(captured)
            assert.are.equal(1, #captured.notes)
            assert.are.equal("gone1", captured.notes[1].id)
            assert.are.equal(111, captured.notes[1].deletedAt)
            -- Upgrade queued tombstones from older plugin versions too: an
            -- unchanged remote copy must not beat the deletion's old timestamp.
            assert.are.equal(111, captured.notes[1].updatedAt)
            assert.are.equal("book-hash-1", captured.notes[1].bookHash)
            assert.are.equal("meta-1", captured.notes[1].metaHash)
            assert.is_nil(doc_settings:readSetting("readest_sync").deleted_notes)
        end)

        it("pushes only the tombstone if a stale pull already restored the highlight", function()
            local item = { id = "gone", drawer = "lighten", pos0 = "/one", pos1 = "/two" }
            local doc = makeDocSettings({
                partial_md5_checksum = "book",
                readest_sync = { meta_hash_v1 = "meta" },
            })
            SyncAnnotations:recordDeletion(doc, item)
            local captured
            SyncAnnotations:push(makeUi(doc, { item }), {}, {
                pushChanges = function(_, payload) captured = payload end,
            }, false, true)
            assert.are.equal(1, #captured.notes)
            assert.are.equal("gone", captured.notes[1].id)
            assert.is_truthy(captured.notes[1].deletedAt)
        end)

        it("keeps deletions recorded while the request is pending", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            SyncAnnotations:recordDeletion(doc_settings, { id = "gone1", page = "/one" })
            local callback
            SyncAnnotations:push(makeUi(doc_settings), {}, {
                pushChanges = function(_, _, cb) callback = cb end,
            }, false, false)
            SyncAnnotations:recordDeletion(doc_settings, { id = "gone2", page = "/two" })
            callback(true, {})

            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(1, #deleted)
            assert.are.equal("gone2", deleted[1].id)
        end)

        it("keeps edits made in the request's starting second eligible for the next push", function()
            local started = real_time({ year = 2026, month = 9, day = 20, hour = 10, min = 0, sec = 0 })
            local now = started
            os.time = function(date) return date and real_time(date) or now end
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = { meta_hash_v1 = "meta-1" },
            })
            local item = { id = "note1", page = "/one", note = "before", datetime = "2026-09-20 09:59:00" }
            local ui = makeUi(doc_settings, { item })
            local settings = {}
            local callback
            SyncAnnotations:push(ui, settings, {
                pushChanges = function(_, _, cb) callback = cb end,
            }, false, false)
            item.note = "edited while pending"
            item.datetime_updated = "2026-09-20 10:00:00"
            now = started + 10
            callback(true, {})

            local notes = SyncAnnotations:getAnnotations(ui, settings, "book-hash-1", "meta-1", false)
            assert.are.equal(1, #notes)
            assert.are.equal("edited while pending", notes[1].note)
            assert.is_true(settings.last_notes_sync_at < started * 1000)
        end)

        it("keeps tombstones when the push fails so a later push retries", function()
            local doc_settings = makeDocSettings({
                partial_md5_checksum = "book-hash-1",
                readest_sync = {
                    meta_hash_v1 = "meta-1",
                    deleted_notes = {
                        { id = "gone1", type = "annotation", xpointer0 = "/b/1", deletedAt = 111 },
                    },
                },
            })
            local client = {
                pushChanges = function(_, _payload, cb) cb(false, nil) end,
            }
            SyncAnnotations:push(makeUi(doc_settings), {}, client, false, false)

            local deleted = doc_settings:readSetting("readest_sync").deleted_notes
            assert.are.equal(1, #deleted)
            assert.are.equal("gone1", deleted[1].id)
        end)
    end)

    -- PDF annotations. KOReader anchors a PDF highlight by page coordinates
    -- (pos0/pos1 tables) and Readest by a cfi into its pdf.js text layer;
    -- neither side can compute the other's anchor. The plugin sends the page
    -- and the highlighted text, and places pulled notes by finding their text
    -- on the page.
    describe("parseISODatetime", function()
        local ffi = require("ffi")
        ffi.cdef[[
            int setenv(const char *name, const char *value, int overwrite);
            int unsetenv(const char *name);
            void tzset(void);
        ]]
        local tz
        local function setTZ(value)
            if value then ffi.C.setenv("TZ", value, 1) else ffi.C.unsetenv("TZ") end
            ffi.C.tzset()
        end
        before_each(function() tz = os.getenv("TZ") end)
        after_each(function() setTZ(tz) end)

        it("reads the server's UTC time as UTC on a device in any timezone", function()
            -- POSIX rules, so the result doesn't depend on installed zone files.
            for _, zone in ipairs({ "UTC0", "EST5EDT,M3.2.0,M11.1.0", "CST-8" }) do
                setTZ(zone)
                for _, time in ipairs({ "2026-12-09T10:00:00.5+00:00", "2026-12-09T10:00:00Z" }) do
                    assert.are.equal(1796810400, SyncAnnotations:parseISODatetime(time), zone)
                end
                assert.are.equal(1783591200, SyncAnnotations:parseISODatetime("2026-07-09T10:00:00Z"), zone)
            end
        end)

        it("stamps a pulled note with the time the server has for it", function()
            setTZ("EST5EDT,M3.2.0,M11.1.0")
            local item = SyncAnnotations:buildPagedItem({
                document = { getPageCount = function() return 9 end },
            }, {
                id = "b1", type = "bookmark", page = 3,
                created_at = "2026-12-09T10:00:00+00:00", updated_at = "2026-12-09T11:00:00+00:00",
            }, {})
            local note = SyncAnnotations:buildNoteDescriptor(item, "pdf-book", "meta")
            assert.are.equal(1796810400000, note.createdAt)
            assert.are.equal(1796814000000, note.updatedAt)
        end)
    end)

    describe("PDF annotations", function()
        local BOOK = "pdf-book"
        local SPIEGEL_TEXT = "Beginn des Wahl\194\173abends waren die Demokraten"

        -- Which ffi/sha2 stub wins depends on the spec files run together
        -- (koreader_stubs' marker md5 truncates every id to "md5:ko:"), so
        -- these specs compare the untruncated hash input instead.
        local generateNoteId
        before_each(function()
            generateNoteId = SyncAnnotations.generateNoteId
            SyncAnnotations.generateNoteId = function(_, book_hash, note_type, pos0, pos1)
                return table.concat({ book_hash, note_type, pos0 or "", pos1 or "" }, "|")
            end
        end)
        after_each(function()
            SyncAnnotations.generateNoteId = generateNoteId
        end)

        local function pdfHighlight(overrides)
            local item = {
                drawer = "lighten",
                color = "gray",
                page = 3,
                pageno = 3,
                pos0 = { page = 3, x = 43.6738, y = 211.7988, zoom = 2.58, rotation = 0 },
                pos1 = { page = 3, x = 90.4396, y = 332.3850, zoom = 2.58, rotation = 0 },
                text = SPIEGEL_TEXT,
                datetime = "2026-12-09 13:12:17",
            }
            for k, v in pairs(overrides or {}) do item[k] = v end
            return item
        end

        -- Page 3 as MuPDF splits it: words in lines, native coordinates.
        -- "Wahl-" / "abends" is hyphenated across the line break.
        local function pageWords()
            return {
                {
                    { word = "Am", x0 = 10, y0 = 200, x1 = 20, y1 = 210 },
                    { word = "Beginn", x0 = 22, y0 = 200, x1 = 50, y1 = 210 },
                    { word = "des", x0 = 52, y0 = 200, x1 = 64, y1 = 210 },
                    { word = "Wahl-", x0 = 66, y0 = 200, x1 = 90, y1 = 210 },
                },
                {
                    { word = "abends", x0 = 10, y0 = 212, x1 = 40, y1 = 222 },
                    { word = "waren", x0 = 42, y0 = 212, x1 = 62, y1 = 222 },
                    { word = "die", x0 = 64, y0 = 212, x1 = 74, y1 = 222 },
                    { word = "Demokraten", x0 = 76, y0 = 212, x1 = 120, y1 = 222 },
                    { word = "zurückhaltend", x0 = 122, y0 = 212, x1 = 170, y1 = 222 },
                },
            }
        end

        local function pdfDocument()
            return {
                info = { has_pages = true },
                getPageCount = function() return 116 end,
                getPageTextBoxes = function(_, page)
                    if page == 3 then return pageWords() end
                    return {}
                end,
                -- What KOReader returns for a page with one line of text, or
                -- with Force OCR on: boxes cut from the page image, no words.
                getTextBoxes = function()
                    return { { { x0 = 10, y0 = 200, x1 = 90, y1 = 210 } } }
                end,
                -- Stands in for reflow mode, where this returns reflowed
                -- (not native) boxes; pulled highlights must not store them.
                getPageBoxesFromPositions = function()
                    return { { x = 999, y = 999, w = 1, h = 1 } }
                end,
            }
        end

        describe("push", function()
            it("sends a PDF highlight with its page and text instead of dropping it", function()
                local note = SyncAnnotations:buildNoteDescriptor(pdfHighlight(), BOOK, "meta")
                assert.is_truthy(note)
                assert.are.equal("annotation", note.type)
                assert.are.equal(3, note.page)
                assert.are.equal(SPIEGEL_TEXT, note.text)
                assert.are.equal("highlight", note.style)
                assert.are.equal("#9e9e9e", note.color)
                assert.is_nil(note.xpointer0)
                assert.is_nil(note.cfi)
            end)

            it("derives the same id for a PDF highlight on every push", function()
                local a = SyncAnnotations:buildNoteDescriptor(pdfHighlight(), BOOK, "meta")
                local b = SyncAnnotations:buildNoteDescriptor(pdfHighlight({ note = "edited" }), BOOK, "meta")
                local other = SyncAnnotations:buildNoteDescriptor(
                    pdfHighlight({ pos0 = { page = 4, x = 1, y = 2 }, pos1 = { page = 4, x = 3, y = 4 } }),
                    BOOK, "meta")
                assert.are.equal(a.id, b.id)
                assert.are_not.equal(a.id, other.id)
            end)

            it("keeps a pulled PDF note's stored id", function()
                local note = SyncAnnotations:buildNoteDescriptor(pdfHighlight({ id = "readest-1" }), BOOK, "meta")
                assert.are.equal("readest-1", note.id)
            end)

            it("sends a PDF bookmark with its page", function()
                local note = SyncAnnotations:buildNoteDescriptor(
                    { page = 7, text = "Page 7", datetime = "2026-12-09 13:00:00" }, BOOK, "meta")
                assert.are.equal("bookmark", note.type)
                assert.are.equal(7, note.page)
                assert.is_nil(note.xpointer0)
            end)

            it("includes PDF highlights in the push payload", function()
                local doc_settings = makeDocSettings({
                    partial_md5_checksum = BOOK,
                    readest_sync = { meta_hash_v1 = "meta" },
                })
                local captured
                local ui = {
                    doc_settings = doc_settings,
                    document = pdfDocument(),
                    annotation = { annotations = { pdfHighlight() } },
                }
                local client = { pushChanges = function(_, payload) captured = payload end }
                SyncAnnotations:push(ui, {}, client, false, true)
                assert.is_truthy(captured)
                assert.are.equal(1, #captured.notes)
                assert.are.equal(3, captured.notes[1].page)

                -- An EPUB opened with MuPDF has pages too, but not the book's.
                captured = nil
                ui.document.is_reflowable = true
                SyncAnnotations:push(ui, {}, client, false, true)
                assert.is_nil(captured)
            end)

            it("records a PDF deletion under the id the highlight was pushed with", function()
                local doc_settings = makeDocSettings({
                    partial_md5_checksum = BOOK,
                    readest_sync = { meta_hash_v1 = "meta" },
                })
                local pushed = SyncAnnotations:buildNoteDescriptor(pdfHighlight(), BOOK, "meta")
                SyncAnnotations:recordDeletion(doc_settings, pdfHighlight())
                local deleted = doc_settings:readSetting("readest_sync").deleted_notes
                assert.are.equal(1, #deleted)
                assert.are.equal(pushed.id, deleted[1].id)
                assert.is_truthy(deleted[1].deletedAt)
            end)
        end)

        it("removes a native PDF highlight tombstoned on the server", function()
            local pushed = SyncAnnotations:buildNoteDescriptor(pdfHighlight(), BOOK, "meta")
            local annotation_mgr = { annotations = { pdfHighlight(), { page = 9 } } }
            local removed = SyncAnnotations:removeDeletedAnnotations(annotation_mgr, {
                { id = pushed.id, type = "annotation", page = 3, deleted_at = "2026-12-09T00:00:00" },
            }, BOOK)
            assert.are.equal(1, removed)
            assert.are.equal(1, #annotation_mgr.annotations)
            assert.are.equal(9, annotation_mgr.annotations[1].page)
        end)

        describe("getNotePage", function()
            it("reads the page from a Readest fixed-layout cfi", function()
                assert.are.equal(3, SyncAnnotations:getNotePage({ cfi = "epubcfi(/6/6!/4/2,/1:0,/3:5)", page = 99 }))
            end)

            it("falls back to the note's page", function()
                assert.are.equal(5, SyncAnnotations:getNotePage({ cfi = "", page = 5 }))
                assert.is_nil(SyncAnnotations:getNotePage({}))
            end)
        end)

        describe("locatePageText", function()
            it("finds text across spacing, soft hyphens and line-end hyphenation", function()
                local pos0, pos1 = SyncAnnotations:locatePageText(pdfDocument(), 3, SPIEGEL_TEXT)
                assert.is_truthy(pos0)
                -- Starts in "Beginn", ends in "Demokraten".
                assert.are.same({ page = 3, x = 36, y = 205, zoom = 1, rotation = 0 }, pos0)
                assert.are.same({ page = 3, x = 98, y = 217, zoom = 1, rotation = 0 }, pos1)
            end)

            it("matches pdf.js-spaced text case-insensitively", function()
                local pos0 = SyncAnnotations:locatePageText(pdfDocument(), 3, "BEGINN DES WAHL-ABENDS")
                assert.is_truthy(pos0)
            end)

            it("ignores Unicode whitespace the app side ignores too", function()
                -- thin space (U+2009), narrow no-break space (U+202F), ideographic space (U+3000)
                for _, space in ipairs({ "\226\128\137", "\226\128\175", "\227\128\128" }) do
                    local pos0 = SyncAnnotations:locatePageText(pdfDocument(), 3, "Beginn" .. space .. "des")
                    assert.is_truthy(pos0)
                end
            end)

            it("finds a list selection whose bullets KOReader drops from the page's words", function()
                local text = "\226\128\162 Beginn des Wahl-\n\226\150\160 abends\7"
                local pos0, pos1 = SyncAnnotations:locatePageText(pdfDocument(), 3, text)
                assert.is_truthy(pos0)
                assert.are.equal(36, pos0.x) -- center of "Beginn"
                assert.are.equal(25, pos1.x) -- center of "abends"
                assert.is_nil(SyncAnnotations:locatePageText(pdfDocument(), 3, "\226\128\162"))
            end)

            it("returns nil when the page doesn't contain the text", function()
                assert.is_nil(SyncAnnotations:locatePageText(pdfDocument(), 3, "nicht auf der Seite"))
                assert.is_nil(SyncAnnotations:locatePageText(pdfDocument(), 4, "Beginn"))
                assert.is_nil(SyncAnnotations:locatePageText(pdfDocument(), 3, ""))
            end)
        end)

        describe("pull", function()
            local function startPull(annotations)
                local ui = {
                    doc_settings = makeDocSettings({
                        partial_md5_checksum = BOOK,
                        readest_sync = { meta_hash_v1 = "meta" },
                    }),
                    document = pdfDocument(),
                    toc = { getTocTitleByPage = function() return "" end },
                    annotation = { annotations = annotations or {}, addItem = function(self, item)
                        self.annotations[#self.annotations + 1] = item
                        return #self.annotations
                    end },
                    handleEvent = function() end,
                    view = { cache_resets = 0, resetHighlightBoxesCache = function(self)
                        self.cache_resets = self.cache_resets + 1
                    end },
                    highlight = { written = {}, writePdfAnnotation = function(self, action, item)
                        self.written[#self.written + 1] = { action, item }
                    end },
                }
                local respond
                SyncAnnotations:pull(ui, {}, {
                    pullChanges = function(_, _, cb) respond = cb end,
                }, BOOK, "meta", nil, false, true)
                return ui, respond
            end

            it("adds a Readest PDF highlight at its text on the cfi's page", function()
                local ui, respond = startPull()
                assert.is_truthy(respond) -- PDFs are no longer refused before the request
                respond(true, { notes = {
                    { id = "r1", type = "annotation", cfi = "epubcfi(/6/6!/4/2,/1:0,/9:4)", page = 1,
                      text = "Beginn des Wahl-abends", style = "underline", color = "blue",
                      created_at = "2026-12-09T10:00:00", updated_at = "2026-12-09T10:00:00" },
                } })
                assert.are.equal(1, #ui.annotation.annotations)
                local item = ui.annotation.annotations[1]
                assert.are.equal("r1", item.id)
                assert.are.equal(3, item.page)
                assert.are.equal(3, item.pos0.page)
                assert.are.equal(36, item.pos0.x)
                assert.are.equal(25, item.pos1.x) -- center of "abends"
                assert.are.equal("underscore", item.drawer)
                assert.are.equal("blue", item.color)
                -- Native word boxes merged per line, whatever the reflow mode.
                assert.are.same({
                    { x = 22, y = 200, w = 68, h = 10 }, -- "Beginn des Wahl-"
                    { x = 10, y = 212, w = 30, h = 10 }, -- "abends"
                }, item.pboxes)
            end)

            it("leaves an EPUB opened with MuPDF alone", function()
                local requested
                SyncAnnotations:pull({ document = { info = { has_pages = true }, is_reflowable = true } }, {}, {
                    pullChanges = function() requested = true end,
                }, BOOK, "meta", nil, false, true)
                assert.is_nil(requested)
            end)

            it("takes a highlight deleted in Readest off the page and out of the PDF file", function()
                local kept = pdfHighlight({ id = "r8" })
                local gone = pdfHighlight({ id = "r9" })
                -- KOReader before v2026.03 reads pos0 without asking if it is a highlight.
                local bookmark = { id = "b9", page = 5, text = "Page 5" }
                local ui, respond = startPull({ kept, gone, bookmark })
                respond(true, { notes = {
                    { id = "r9", type = "annotation", deleted_at = "2026-12-09T10:00:00" },
                    { id = "b9", type = "bookmark", deleted_at = "2026-12-09T10:00:00" },
                } })
                assert.are.same({ kept }, ui.annotation.annotations)
                assert.are.equal(1, ui.view.cache_resets)
                assert.are.same({ { "delete", gone } }, ui.highlight.written)
            end)

            it("skips a highlight whose text isn't on its page", function()
                local ui, respond = startPull()
                respond(true, { notes = {
                    { id = "r2", type = "annotation", cfi = "epubcfi(/6/6!/4/2,/1:0,/1:4)", text = "woanders" },
                } })
                assert.are.equal(0, #ui.annotation.annotations)
            end)

            it("doesn't duplicate a local PDF highlight that comes back from the server", function()
                local pushed = SyncAnnotations:buildNoteDescriptor(pdfHighlight(), BOOK, "meta")
                local ui, respond = startPull({ pdfHighlight() })
                respond(true, { notes = {
                    { id = pushed.id, type = "annotation", cfi = "epubcfi(/6/6!/4/2,/1:0,/9:4)",
                      page = 3, text = SPIEGEL_TEXT },
                } })
                assert.are.equal(1, #ui.annotation.annotations)
            end)

            it("adds a Readest PDF bookmark once per page", function()
                local ui, respond = startPull()
                respond(true, { notes = {
                    { id = "b1", type = "bookmark", cfi = "epubcfi(/6/10!)", text = "" },
                    { id = "b2", type = "bookmark", cfi = "epubcfi(/6/10!)", text = "" },
                } })
                assert.are.equal(1, #ui.annotation.annotations)
                assert.are.equal(5, ui.annotation.annotations[1].page)
                assert.is_nil(ui.annotation.annotations[1].drawer)
            end)

            it("ignores pages past the end of the document", function()
                local ui, respond = startPull()
                respond(true, { notes = {
                    { id = "b3", type = "bookmark", page = 500, text = "" },
                } })
                assert.are.equal(0, #ui.annotation.annotations)
            end)
        end)
    end)
end)
