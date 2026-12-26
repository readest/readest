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

    -- KOReader's bookmark module, which draws the page corner.
    local function makeBookmark()
        return {
            getCurrentPageNumber = function() return 3 end,
            setDogearVisibility = function(self, page) self.dogear_checked = page end,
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
                view = {},
                bookmark = makeBookmark(),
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
            assert.is_true(doc_settings:readSetting("readest_sync").notes_pushed_at < started * 1000)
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
                { id = pushed.id, type = "annotation", page = 3, deleted_at = "2026-12-11T00:00:00" },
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
                    bookmark = makeBookmark(),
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

    -- A note keeps one identity on the server for as long as it exists, and an
    -- edit made on either side reaches the other.
    describe("note identity and edits", function()
        local BOOK = "book-1"
        local generateNoteId
        before_each(function()
            generateNoteId = SyncAnnotations.generateNoteId
            -- See "PDF annotations": ids have to differ whichever md5 stub won.
            SyncAnnotations.generateNoteId = function(_, book_hash, note_type, pos0, pos1)
                return table.concat({ book_hash, note_type, pos0 or "", pos1 or "" }, "|")
            end
        end)
        after_each(function()
            SyncAnnotations.generateNoteId = generateNoteId
        end)

        local function highlight(overrides)
            local item = {
                drawer = "lighten", color = "yellow", page = "/p[1].0", pos0 = "/p[1].0", pos1 = "/p[1].9",
                text = "old words", datetime = "2026-12-09 10:00:00",
            }
            for k, v in pairs(overrides or {}) do item[k] = v end
            return item
        end

        local function row(overrides)
            local note = {
                id = "n1", type = "annotation", xpointer0 = "/p[1].0", xpointer1 = "/p[1].9",
                text = "old words", style = "highlight", color = "yellow",
                created_at = "2026-12-09T10:00:00Z", updated_at = "2027-01-05T10:00:00Z",
            }
            for k, v in pairs(overrides or {}) do note[k] = v end
            return note
        end

        local function makeUi(annotations, document)
            local ui = {
                doc_settings = makeDocSettings({
                    partial_md5_checksum = BOOK,
                    readest_sync = { meta_hash_v1 = "meta" },
                }),
                document = document or {
                    file = "/books/a.epub",
                    info = { has_pages = false },
                    getPageFromXPointer = function(_, xp) return xp:match("^/p%[2%]") and 2 or 1 end,
                },
                toc = { getTocTitleByPage = function() return "Chapter" end },
                annotation = { annotations = annotations, addItem = function(self, item)
                    self.annotations[#self.annotations + 1] = item
                    return #self.annotations
                end, sortItems = function(_, items) items.sorted = true end },
                view = { resetHighlightBoxesCache = function(self) self.cache_reset = true end },
                bookmark = makeBookmark(),
                highlight = { written = {}, writePdfAnnotation = function(self, action, item, content)
                    self.written[#self.written + 1] = { action, item.color, content }
                end },
            }
            -- What main.lua and KOReader's ReaderAnnotation do with the event.
            ui.handleEvent = function(_, event)
                local items = event.data
                if items.index_modified == nil then items[1].datetime_updated = "2030-01-01 00:00:00" end
                SyncAnnotations:assignNoteId(ui, items)
            end
            return ui
        end

        local function pull(ui, notes)
            SyncAnnotations:pull(ui, {}, {
                pullChanges = function(_, _, cb) cb(true, { notes = notes }) end,
            }, BOOK, "meta", nil, false, true)
        end

        local function push(ui, respond)
            local sent
            SyncAnnotations:push(ui, {}, { pushChanges = function(_, payload, cb)
                sent = payload.notes
                if respond then respond(cb, sent) end
            end }, false, true)
            return sent or {}
        end

        local function event(ui, items)
            SyncAnnotations:assignNoteId(ui, items)
        end

        describe("id", function()
            it("stays the same when the highlight's edge is moved", function()
                local item = highlight()
                local ui = makeUi({ item })
                local pushed = push(ui)[1].id
                item.pos1 = "/p[1].20"
                event(ui, { item, highlight() })
                local sent = push(ui)
                assert.are.equal(pushed, sent[1].id)
                assert.are.equal("/p[1].20", sent[1].xpointer1)
            end)

            it("stays the same when a PDF highlight's edge is moved", function()
                local function pdf(x)
                    return { drawer = "lighten", page = 3, pos0 = { page = 3, x = 1, y = 1 },
                        pos1 = { page = 3, x = x, y = 1 }, datetime = "2026-12-09 10:00:00" }
                end
                local item = pdf(50)
                local pushed = SyncAnnotations:buildNoteDescriptor(item, BOOK, "meta").id
                item.pos1.x = 80
                event(makeUi({ item }), { item, pdf(50) })
                assert.are.equal(pushed, SyncAnnotations:buildNoteDescriptor(item, BOOK, "meta").id)
            end)

            it("is the one the app's BookOrbit sync gives the same note", function()
                -- bookOrbitNoteId in noteMapping.ts derives it from the place too.
                local item = highlight()
                event(makeUi({ item }), { item, index_modified = 1 })
                assert.are.equal("book-1|annotation|/p[1].0|/p[1].9", SyncAnnotations:getLocalNoteId(item, BOOK))
            end)

            it("is a new one for a bookmark made where one was deleted", function()
                for _, page in ipairs({ "/p[1].0", 5 }) do
                    local ui = makeUi({})
                    local first = { page = page, datetime = "2026-12-09 10:00:00" }
                    event(ui, { first, index_modified = 1 })
                    SyncAnnotations:recordDeletion(ui.doc_settings, first)
                    local again = { page = page, datetime = "2026-12-09 10:00:00" }
                    event(ui, { again, index_modified = 1 })
                    ui.annotation.annotations = { again }

                    local sent = push(ui, function(cb) cb(true, {}) end)
                    assert.are.equal(2, #sent)
                    assert.is_nil(sent[1].deletedAt)
                    assert.is_truthy(sent[2].deletedAt)
                    assert.are_not.equal(sent[1].id, sent[2].id)

                    -- The server hands the deletion back; the new one stays.
                    pull(ui, { { id = sent[2].id, type = "bookmark", page = 5, deleted_at = "2026-12-09T10:00:00Z",
                        xpointer0 = type(page) == "string" and page or nil } })
                    assert.are.same({ again }, ui.annotation.annotations)

                    -- Nor does it come back to the deleted one's id the next time.
                    SyncAnnotations:recordDeletion(ui.doc_settings, again)
                    local third = { page = page, datetime = "2026-12-09 10:00:00" }
                    event(ui, { third })
                    assert.are_not.equal(sent[1].id, SyncAnnotations:getLocalNoteId(third, BOOK))
                    assert.are_not.equal(sent[2].id, SyncAnnotations:getLocalNoteId(third, BOOK))
                end
            end)

            it("is a new one for a highlight made where another was moved away", function()
                local moved, new = highlight({ pos1 = "/p[1].20" }), highlight()
                local ui = makeUi({ moved, new })
                event(ui, { moved, highlight() })
                event(ui, { new }) -- before v2025.04 KOReader doesn't say it is new
                local sent = push(ui)
                assert.are.equal(2, #sent)
                assert.are_not.equal(sent[1].id, sent[2].id)
            end)

            it("doesn't change when an older note is edited", function()
                local item = highlight()
                event(makeUi({ item }), { item })
                assert.is_nil(item.id) -- still derived from its position, as pushed
            end)
        end)

        describe("a page bookmarked in both apps", function()
            local function deletedIds(ui)
                local ids = {}
                for _, note in ipairs(ui.doc_settings:readSetting("readest_sync").deleted_notes) do
                    ids[#ids + 1] = note.id
                end
                table.sort(ids)
                return ids
            end

            it("loses every copy when the bookmark is deleted in KOReader", function()
                local item = { id = "ko", page = "/p[1].0", datetime = "2026-12-09 10:00:00" }
                local ui = makeUi({ item })
                local copies = {
                    { id = "r1", type = "bookmark", xpointer0 = "/p[1].0" },
                    { id = "r2", type = "bookmark", xpointer0 = "/p[1].0" },
                }
                pull(ui, copies)
                pull(ui, copies)
                assert.are.equal(1, #ui.annotation.annotations)
                SyncAnnotations:recordDeletion(ui.doc_settings, item)
                assert.are.same({ "ko", "r1", "r2" }, deletedIds(ui))
            end)

            it("works the same in a PDF", function()
                local document = { info = { has_pages = true }, getPageCount = function() return 9 end }
                local item = { id = "ko", page = 5, datetime = "2026-12-09 10:00:00" }
                local ui = makeUi({ item }, document)
                pull(ui, { { id = "r1", type = "bookmark", cfi = "epubcfi(/6/10!)" } })
                SyncAnnotations:recordDeletion(ui.doc_settings, item)
                assert.are.same({ "ko", "r1" }, deletedIds(ui))
            end)

            it("stays until every copy is deleted in Readest", function()
                local function tombstone(id)
                    return { id = id, type = "bookmark", xpointer0 = "/p[1].0", deleted_at = "2026-12-09T11:00:00Z" }
                end
                local copy = { id = "r1", type = "bookmark", xpointer0 = "/p[1].0" }
                for _, case in ipairs({ { "ko", "r1" }, { "r1", "ko" } }) do
                    local item = { id = "ko", page = "/p[1].0", datetime = "2026-12-09 10:00:00" }
                    local ui = makeUi({ item })
                    pull(ui, { copy })
                    pull(ui, { tombstone(case[1]) })
                    assert.are.equal(1, #ui.annotation.annotations)
                    assert.are.equal(case[2], SyncAnnotations:getLocalNoteId(item, BOOK))
                    pull(ui, { tombstone(case[2]) })
                    assert.are.equal(0, #ui.annotation.annotations)

                    ui = makeUi({ { id = "ko", page = "/p[1].0", datetime = "2026-12-09 10:00:00" } })
                    pull(ui, { copy })
                    pull(ui, { tombstone(case[1]), tombstone(case[2]) })
                    assert.are.equal(0, #ui.annotation.annotations)
                end
            end)

            it("stays when the deletion of one copy is pulled again", function()
                local item = { page = "/p[1].0", datetime = "2026-12-09 10:00:00" }
                local id = SyncAnnotations:getLocalNoteId(item, BOOK)
                local ui = makeUi({ item })
                pull(ui, { { id = "r1", type = "bookmark", xpointer0 = "/p[1].0" } })
                for _ = 1, 2 do
                    pull(ui, { { id = "r1", type = "bookmark", xpointer0 = "/p[1].0",
                        deleted_at = "2026-12-09T11:00:00Z" } })
                    assert.are.equal(1, #ui.annotation.annotations)
                end
                assert.are.equal(id, SyncAnnotations:getLocalNoteId(item, BOOK))
            end)
        end)

        describe("an edit made in Readest", function()
            it("updates the color, style and comment KOReader has", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                pull(ui, { row({ color = "blue", style = "underline", note = "a thought" }) })
                assert.are.equal(1, #ui.annotation.annotations)
                assert.are.equal("blue", item.color)
                assert.are.equal("underscore", item.drawer)
                assert.are.equal("a thought", item.note)
                assert.is_true(ui.view.cache_reset)
                -- Not stamped as an edit made here, which would be pushed back.
                local note = SyncAnnotations:buildNoteDescriptor(item, BOOK, "meta")
                assert.are.equal(SyncAnnotations:parseISODatetime("2027-01-05T10:00:00Z") * 1000, note.updatedAt)

                pull(ui, { row({ color = "blue", style = "underline", updated_at = "2027-01-06T10:00:00Z" }) })
                assert.is_nil(item.note)
            end)

            it("reaches a highlight made in KOReader before ids were stored", function()
                local item = highlight()
                local id = SyncAnnotations:getLocalNoteId(item, BOOK)
                local ui = makeUi({ item })
                pull(ui, { row({ id = id, color = "red" }) })
                assert.are.equal("red", item.color)
                assert.are.equal(id, push(ui)[1].id)
            end)

            it("moves the highlight when its text changed", function()
                local item = highlight({ id = "n1", epubcfi = "stale", chapter = "Old chapter" })
                local ui = makeUi({ item })
                pull(ui, { row({ text = "new words", xpointer0 = "/p[2].1", xpointer1 = "/p[2].8" }) })
                assert.are.same({ "/p[2].1", "/p[2].1", "/p[2].8", 2, "new words" },
                    { item.page, item.pos0, item.pos1, item.pageno, item.text })
                assert.is_nil(item.epubcfi)
                assert.are.equal("Chapter", item.chapter)
                -- KOReader searches its list by position.
                assert.is_true(ui.annotation.annotations.sorted)
            end)

            it("makes room for a new highlight where the moved one was", function()
                local moved = row({ text = "new words", xpointer0 = "/p[2].1", xpointer1 = "/p[2].8" })
                local new = row({ id = "n2" })
                for _, rows in ipairs({ { moved, new }, { new, moved } }) do
                    local ui = makeUi({ highlight({ id = "n1" }) })
                    pull(ui, rows)
                    assert.are.equal(2, #ui.annotation.annotations)
                    assert.are.equal("/p[2].1", ui.annotation.annotations[1].pos0)
                    assert.are.equal("n2", ui.annotation.annotations[2].id)
                end
            end)

            it("leaves the position alone when only the color changed", function()
                local item = highlight({ id = "n1" })
                pull(makeUi({ item }), { row({ color = "red", xpointer0 = "/old/dom.0", xpointer1 = "/old/dom.9" }) })
                assert.are.equal("red", item.color)
                assert.are.equal("/p[1].0", item.pos0)
            end)

            it("keeps KOReader's own styles and colors that Readest doesn't have", function()
                local item = highlight({ id = "n1", drawer = "invert", color = "teal" })
                local note = row({ note = "a thought" })
                note.color = nil -- what a color Readest doesn't know was pushed as
                pull(makeUi({ item }), { note })
                assert.are.same({ "invert", "teal", "a thought" }, { item.drawer, item.color, item.note })
            end)

            it("rewrites a PDF highlight in the file and on the page", function()
                local document = {
                    info = { has_pages = true },
                    getPageCount = function() return 9 end,
                    getPageTextBoxes = function()
                        return { {
                            { word = "old", x0 = 0, y0 = 0, x1 = 10, y1 = 10 },
                            { word = "words", x0 = 20, y0 = 0, x1 = 30, y1 = 10 },
                            { word = "here", x0 = 40, y0 = 0, x1 = 50, y1 = 10 },
                        } }
                    end,
                }
                local pos = { page = 3, x = 1, y = 1 }
                local item = highlight({ id = "n1", page = 3, pos0 = pos, pos1 = pos, ext = {} })
                local ui = makeUi({ item }, document)
                pull(ui, { row({ page = 3, color = "red", note = "hi", text = "words here" }) })
                assert.are.equal(25, item.pos0.x)
                assert.are.equal(45, item.pos1.x)
                assert.are.same({ { x = 20, y = 0, w = 30, h = 10 } }, item.pboxes)
                assert.is_nil(item.ext)
                assert.are.same({ { "delete", "yellow" }, { "save", "red" }, { "content", "red", "hi" } },
                    ui.highlight.written)

                -- Corrected text the page doesn't have: same place, new text.
                pull(ui, { row({ page = 3, color = "red", note = "hi", text = "w0rds here",
                    updated_at = "2027-01-06T10:00:00Z" }) })
                assert.are.equal("w0rds here", item.text)
                assert.are.equal(25, item.pos0.x)
            end)

            it("doesn't undo a later change made in KOReader", function()
                local item = highlight({ id = "n1", color = "green", datetime_updated = "2027-01-07 10:00:00" })
                pull(makeUi({ item }), { row({ color = "red" }) })
                assert.are.equal("green", item.color)
            end)

            it("doesn't take KOReader's own earlier push for one, whatever the clocks say", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                -- The server stamps a new note with its own clock, here far ahead.
                push(ui, function(cb)
                    item.color = "green" -- recolored while the request was running
                    item.datetime_updated = "2026-12-09 10:00:01"
                    cb(true, { notes = { row() } })
                end)
                pull(ui, { row({ updated_at = "2027-01-06T10:00:00Z" }) })
                assert.are.equal("green", item.color)
                -- A real edit made in Readest after that is newer, and wins.
                pull(ui, { row({ color = "red", updated_at = "2027-01-07T10:00:00Z" }) })
                assert.are.equal("red", item.color)
            end)

            it("isn't confused with an older version that arrives late", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                push(ui, function(cb) cb(true, { notes = { row() } }) end)
                local late
                SyncAnnotations:pull(ui, {}, { pullChanges = function(_, _, cb) late = cb end },
                    BOOK, "meta", nil, false, true)
                item.color = "green"
                item.datetime_updated = "2027-01-06 10:00:00"
                push(ui, function(cb)
                    cb(true, { notes = { row({ color = "green", updated_at = "2027-01-06T02:00:00Z" }) } })
                end)
                late(true, { notes = { row() } }) -- read before the green one was stored
                assert.are.equal("green", item.color)
            end)

            it("isn't missed after a push whose answer arrives late", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                local late
                push(ui, function(cb) late = cb end)
                pull(ui, { row({ color = "red", updated_at = "2027-01-06T10:00:00Z" }) })
                late(true, { notes = { row() } })
                pull(ui, { row({ updated_at = "2027-01-07T10:00:00Z" }) }) -- back to yellow
                assert.are.equal("yellow", item.color)
            end)

            it("arrives on a device whose clock runs ahead", function()
                local ui = makeUi({})
                pull(ui, { row() })
                local item = ui.annotation.annotations[1]
                item.datetime_updated = "2029-01-01 00:00:00"
                pull(ui, { row({ color = "red", updated_at = "2027-01-06T10:00:00Z" }) })
                assert.are.equal("red", item.color)
            end)
        end)

        -- A book keeps its own times, one for what it sent and one for what it got.
        describe("what is sent and asked for", function()
            local settings -- shared by every book
            before_each(function() settings = {} end)

            local function pullNew(ui, notes)
                local since
                SyncAnnotations:pull(ui, settings, { pullChanges = function(_, params, cb)
                    since = params.since
                    cb(true, { notes = notes })
                end }, BOOK, "meta", nil, false, false)
                return since
            end

            local function pushNew(ui, respond)
                local sent = {}
                SyncAnnotations:push(ui, settings, { pushChanges = function(_, payload, cb)
                    for _, note in ipairs(payload.notes) do sent[#sent + 1] = note end
                    cb(true, { notes = respond and respond(payload.notes) or {} })
                end }, false, false)
                return sent
            end

            -- The server's answer when it takes every note.
            local function stored(notes)
                local rows = {}
                for i, note in ipairs(notes) do
                    rows[i] = { id = note.id, type = note.type, text = note.text, note = note.note,
                        style = note.style, color = note.color, updated_at = "2026-12-09T08:00:00Z" }
                end
                return rows
            end

            local function pushUnanswered(ui)
                SyncAnnotations:push(ui, settings, { pushChanges = function() end }, false, false)
            end

            it("sends a highlight made offline after a pull brought something", function()
                local offline = highlight()
                local ui = makeUi({ offline })
                pullNew(ui, { row({ xpointer0 = "/p[2].1", xpointer1 = "/p[2].8" }) })
                assert.are.equal(2, #ui.annotation.annotations)

                local sent = pushNew(ui)
                assert.are.equal(1, #sent) -- and not the one just pulled
                assert.are.equal(SyncAnnotations:getLocalNoteId(offline, BOOK), sent[1].id)
                assert.are.equal(0, #pushNew(ui))
            end)

            it("sends a highlight made offline after another book was uploaded", function()
                pushNew(makeUi({ highlight({ datetime = "2026-12-10 10:00:00" }) }))
                assert.are.equal(1, #pushNew(makeUi({ highlight() })))
            end)

            it("sends a highlight made after a clock that was ahead is set back", function()
                local ui, time = makeUi({ highlight() }), os.time
                os.time = function(t) return t and time(t) or time() + 10 * 86400 end
                pushNew(ui, stored)
                os.time = time
                table.insert(ui.annotation.annotations,
                    highlight({ pos0 = "/p[2].1", datetime = os.date("%Y-%m-%d %H:%M:%S") }))
                assert.are.equal(1, #pushNew(ui, stored))
                assert.are.equal(0, #pushNew(ui))
            end)

            it("asks for what is newer than the book's last change", function()
                local one, other = makeUi({}), makeUi({})
                assert.are.equal(0, pullNew(one, {
                    row({ updated_at = "2026-12-09T12:00:00.250Z" }),
                    row({ id = "n2", updated_at = "2026-12-09T11:00:00Z", deleted_at = "2026-12-09T11:00:00Z" }),
                }))
                assert.are.equal(0, pullNew(other, {}))
                -- Not the time of the pull, as this device's clock can be ahead.
                assert.are.equal(SyncAnnotations:parseISODatetime("2026-12-09T12:00:00Z") * 1000 + 250, pullNew(one, {}))
            end)

            it("isn't held up by a change stamped in the future", function()
                local ui = makeUi({})
                pullNew(ui, { row({ updated_at = "2099-01-01T00:00:00Z" }) })
                assert.is_true(pullNew(ui, {}) <= os.time() * 1000)
            end)

            it("sends every note once after the update, without replacing newer versions", function()
                settings.last_notes_sync_at = SyncAnnotations:parseDatetimeToMs("2026-12-10 00:00:00")
                local ui = makeUi({
                    highlight(),
                    highlight({ pos0 = "/p[2].1", datetime = "2026-12-11 10:00:00" }),
                })
                local sent = pushNew(ui)
                assert.are.equal(2, #sent)
                -- The server takes it only if it has no version at all.
                assert.are.equal(0, sent[1].updatedAt)
                assert.are.equal(SyncAnnotations:parseDatetimeToMs("2026-12-11 10:00:00"), sent[2].updatedAt)
                assert.are.equal(0, #pushNew(ui))
            end)

            it("goes on from the old shared time in a book that an older plugin synced", function()
                settings.last_notes_sync_at = 1797000000000
                local ui = makeUi({ highlight() })
                pushNew(ui)
                assert.are.equal(1797000000000, pullNew(ui, {}))
                assert.are.equal(1797000000000, pullNew(ui, { row({ updated_at = "2026-12-14T10:00:00Z" }) }))
                assert.are.equal(SyncAnnotations:parseISODatetime("2026-12-14T10:00:00Z") * 1000, pullNew(ui, {}))
                assert.are.equal(1797000000000, settings.last_notes_sync_at)
            end)

            it("asks for everything in a PDF, whose notes older plugins didn't sync", function()
                settings.last_notes_sync_at = 1797000000000
                assert.are.equal(0, pullNew(makeUi({}, { info = { has_pages = true } }), {}))
            end)

            it("asks for everything in a book that is new here", function()
                settings.last_notes_sync_at = 1797000000000
                local ui = makeUi({ highlight() })
                ui.doc_settings:saveSetting("readest_sync", nil)
                ui.doc_settings:saveSetting("doc_props", { title = "Dune" })
                require("readest_syncconfig"):getMetaHash(ui, nil)
                pushNew(ui)
                assert.are.equal(0, pullNew(ui, {}))
            end)

            it("sends a change that was undone after an upload without an answer", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                pullNew(ui, { row() })
                assert.are.equal(0, #pushNew(ui))
                item.color, item.datetime_updated = "red", "2027-01-06 10:00:00"
                pushUnanswered(ui)
                item.color, item.datetime_updated = "yellow", "2027-01-08 10:00:00"
                pullNew(ui, { row({ color = "red", updated_at = "2027-01-06T10:00:00Z" }) })
                assert.are.equal("yellow", item.color)
                assert.are.equal("yellow", pushNew(ui)[1].color)
            end)

            it("sends a change that was undone when only an older upload was answered", function()
                local item = highlight({ id = "n1" })
                local ui, answer = makeUi({ item }), nil
                SyncAnnotations:push(ui, settings, { pushChanges = function(_, payload, cb)
                    local rows = stored(payload.notes)
                    answer = function() cb(true, { notes = rows }) end
                end }, false, false)
                item.color, item.datetime_updated = "red", os.date("%Y-%m-%d %H:%M:%S", os.time() + 60)
                pushUnanswered(ui)
                answer() -- to the first one
                item.color, item.datetime_updated = "yellow", os.date("%Y-%m-%d %H:%M:%S", os.time() + 120)
                pullNew(ui, { row({ color = "red", updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ", os.time() + 60) }) })
                assert.are.equal("yellow", item.color)
                local sent = pushNew(ui)
                assert.are.equal(1, #sent)
                assert.are.equal("yellow", sent[1].color)
            end)

            it("takes a newer change from Readest after an upload without an answer, and the next one", function()
                local item = highlight({ id = "n1" })
                local ui = makeUi({ item })
                pullNew(ui, { row() })
                item.color, item.datetime_updated = "red", "2027-01-06 10:00:00"
                pushUnanswered(ui)
                pullNew(ui, { row({ color = "green", updated_at = "2027-01-08T10:00:00Z" }) })
                assert.are.equal("green", item.color)
                item.datetime_updated = "2027-01-20 10:00:00" -- a clock that is ahead
                pullNew(ui, { row({ color = "blue", updated_at = "2027-01-10T10:00:00Z" }) })
                assert.are.equal("blue", item.color)
            end)

            it("never goes back when pulls are answered out of order", function()
                local ui, answers = makeUi({}), {}
                local client = { pullChanges = function(_, _, cb) answers[#answers + 1] = cb end }
                SyncAnnotations:pull(ui, settings, client, BOOK, "meta", nil, false, false)
                SyncAnnotations:pull(ui, settings, client, BOOK, "meta", nil, false, false)
                answers[2](true, { notes = { row({ updated_at = "2026-12-14T10:00:00Z" }) } })
                answers[1](true, { notes = { row({ updated_at = "2026-12-10T10:00:00Z" }) } })
                assert.are.equal(SyncAnnotations:parseISODatetime("2026-12-14T10:00:00Z") * 1000,
                    ui.doc_settings:readSetting("readest_sync").notes_pulled_at)
            end)

            -- KOReader saves the sidecar right after the push made when a book closes,
            -- so its answer comes too late for it. Returns the book opened again.
            local function pushAndClose(ui)
                local answer, saved
                SyncAnnotations:push(ui, settings, { pushChanges = function(_, payload, cb)
                    local rows = stored(payload.notes)
                    answer = function() cb(true, { notes = rows }) end
                end }, false, false)
                saved = makeUi({})
                for _, item in ipairs(ui.annotation.annotations) do
                    local copy = {}
                    for k, v in pairs(item) do copy[k] = v end
                    table.insert(saved.annotation.annotations, copy)
                end
                ui.document = nil
                answer()
                return saved
            end

            it("takes a change made in Readest after an upload when the book was closed", function()
                -- Uploaded by a device whose clock is days ahead, with a comment added before that.
                for _, change in ipairs({ { color = "red", note = "mine" }, { deleted_at = "2026-12-09T09:00:00Z" } }) do
                    local ui = makeUi({ highlight({ datetime = "2026-12-11 10:00:00" }) })
                    pushUnanswered(ui)
                    ui.annotation.annotations[1].note = "mine"
                    ui = pushAndClose(ui)
                    local item = ui.annotation.annotations[1]
                    assert.are.equal(0, #pushNew(ui)) -- nothing to send before the pull either
                    change.id, change.updated_at = SyncAnnotations:getLocalNoteId(item, BOOK), "2026-12-09T09:00:00Z"
                    pullNew(ui, { row(change) })
                    assert.are.equal(change.deleted_at and 0 or 1, #ui.annotation.annotations)
                    assert.are.equal(change.color or "yellow", item.color)
                    assert.are.equal(0, #pushNew(ui))
                end
            end)

            it("keeps an edit made after an upload when the book was closed", function()
                local ui = pushAndClose(makeUi({ highlight({ note = "mine" }) }))
                local item = ui.annotation.annotations[1]
                item.note = nil -- KOReader up to v2024.11 doesn't stamp an edit
                pullNew(ui, { row({ id = SyncAnnotations:getLocalNoteId(item, BOOK), note = "mine" }) })
                assert.is_nil(item.note)
            end)

            it("keeps every answer that comes after closing, in any order", function()
                for _, order in ipairs({ { 1, 2 }, { 2, 1 } }) do
                    local ui, answers = makeUi({ highlight() }), {}
                    local client = { pushChanges = function(_, payload, cb)
                        local rows = stored(payload.notes)
                        for _, note in ipairs(rows) do note.updated_at = "2026-12-09T08:00:0" .. #answers .. "Z" end
                        answers[#answers + 1] = function() cb(true, { notes = rows }) end
                    end }
                    SyncAnnotations:recordDeletion(ui.doc_settings, { id = "gone", page = 5 })
                    local gone = ui.doc_settings:readSetting("readest_sync").deleted_notes[1]
                    SyncAnnotations:push(ui, settings, client, false, false)
                    ui.annotation.annotations = { highlight({ color = "red" }), highlight({ pos0 = "/p[2].1" }) }
                    SyncAnnotations:push(ui, settings, client, false, false)
                    ui.document = nil
                    for _, i in ipairs(order) do answers[i]() end

                    ui = makeUi({ highlight({ color = "red" }), highlight({ pos0 = "/p[2].1" }) })
                    SyncAnnotations:recordDeletion(ui.doc_settings, { id = "later", page = 6 })
                    table.insert(ui.doc_settings:readSetting("readest_sync").deleted_notes, 1, gone)
                    local sent = pushNew(ui)
                    assert.are.equal(1, #sent) -- the server has the rest
                    assert.are.equal("later", sent[1].id)
                    settings.notes_answers = nil
                end
            end)

            it("keeps the last deletion of a note when answers come late and out of order", function()
                local ui = makeUi({})
                for _, deleted_at in ipairs({ 2000, 1000 }) do
                    SyncAnnotations:keepLateAnswer(settings, { versions = {}, deletions = { gone = deleted_at }, pushed_at = deleted_at }, ui.document.file)
                end
                ui.doc_settings:readSetting("readest_sync").deleted_notes = { { id = "gone", deletedAt = 2000 } }
                assert.are.same({}, pushNew(ui))
            end)

            it("keeps an answer that came after closing apart from another copy of the book", function()
                local ui = pushAndClose(makeUi({ highlight() }))
                local other = makeUi({ highlight() })
                other.document.file = "/books/copy.epub"
                assert.are.equal(1, #pushNew(other))
                assert.are.equal(0, #pushNew(ui))
                assert.is_nil(next(settings.notes_answers))
            end)

            it("keeps an edit that an older plugin missed during a full sync", function()
                settings.last_notes_sync_at = SyncAnnotations:parseDatetimeToMs("2027-01-20 00:00:00")
                local item = highlight({ note = "typed here", datetime_updated = "2027-01-06 10:00:00" })
                local ui = makeUi({ item })
                pushUnanswered(ui)
                SyncAnnotations:push(ui, settings, { pushChanges = function() end }, false, true)
                pullNew(ui, { row({ id = SyncAnnotations:getLocalNoteId(item, BOOK) }) })
                assert.are.equal("typed here", item.note)
            end)

            it("keeps a note made again where one was deleted before", function()
                local deleted_at = "2026-12-08T00:00:00Z"
                for _, case in ipairs({
                    { highlight(), { type = "annotation", xpointer0 = "/p[1].0", xpointer1 = "/p[1].9" } },
                    { { page = "/p[1].0", datetime = "2026-12-09 10:00:00" }, { type = "bookmark", xpointer0 = "/p[1].0" } },
                }) do
                    local item, tombstone = case[1], case[2]
                    local derived = SyncAnnotations:getLocalNoteId(item, BOOK)
                    for _, id in ipairs({ derived, "fromapp" }) do
                        item.id, item.readest_synced = nil, nil
                        tombstone.id, tombstone.deleted_at, tombstone.updated_at = id, deleted_at, deleted_at
                        local ui = makeUi({ item })
                        pushUnanswered(ui)
                        pullNew(ui, { tombstone })
                        assert.are.equal(1, #ui.annotation.annotations)
                        -- The server still has the deleted one under that id.
                        assert.are_not.equal(id, pushNew(ui)[1].id)
                        pullNew(ui, { tombstone })
                        assert.are.equal(1, #ui.annotation.annotations)
                    end
                end
            end)

            it("keeps a note made again where several were deleted before", function()
                for _, first in ipairs({ "derived", "fromapp" }) do
                    for _, item in ipairs({ highlight(), { page = "/p[1].0", datetime = "2026-12-09 10:00:00" } }) do
                        local id = SyncAnnotations:getLocalNoteId(item, BOOK)
                        local ui, gone = makeUi({ item }), {}
                        for i, name in ipairs({ first, first == "derived" and "fromapp" or "derived" }) do
                            gone[i] = row({ id = name == "derived" and id or name, type = item.drawer and "annotation" or "bookmark",
                                deleted_at = "2026-12-07T00:00:00Z", updated_at = "2026-12-07T00:00:00Z" })
                        end
                        pullNew(ui, gone)
                        assert.are.same({ item }, ui.annotation.annotations)
                        assert.are_not.equal(id, item.id)
                    end
                end
            end)

            it("sends a note kept that way even if the server refused it before", function()
                -- Older than the shared time, so the first push only offers it.
                settings.last_notes_sync_at = SyncAnnotations:parseDatetimeToMs("2026-12-10 00:00:00")
                local item = highlight()
                local ui = makeUi({ item }, { info = { has_pages = true } })
                local id = pushNew(ui)[1].id
                pullNew(ui, { row({ id = id, deleted_at = "2026-12-07T00:00:00Z", updated_at = "2026-12-07T00:00:00Z" }) })
                local sent = pushNew(ui)
                assert.are.equal(item.id, sent[1].id)
                assert.are_not.equal(id, item.id)
            end)

            it("leaves one copy of a note made again when a full sync uploads it meanwhile", function()
                -- The upload brings the deleted one back, after the pull read it.
                for _, item in ipairs({ highlight(), { page = "/p[1].0", datetime = "2026-12-09 10:00:00" } }) do
                    item.readest_ids = not item.drawer and { "fromapp" } or nil
                    local id = SyncAnnotations:getLocalNoteId(item, BOOK)
                    local ui = makeUi({ item })
                    pushUnanswered(ui)
                    pullNew(ui, { row({ id = id, type = item.drawer and "annotation" or "bookmark",
                        deleted_at = "2026-12-07T00:00:00Z", updated_at = "2026-12-07T00:00:00Z" }) })
                    local sent = pushNew(ui)
                    assert.are.equal(2, #sent)
                    assert.are.same({ item.id, nil }, { sent[1].id, sent[1].deletedAt })
                    assert.are.equal(id, sent[2].id)
                    assert.is_truthy(sent[2].deletedAt)
                end
            end)

            it("keeps a note made again when its upload is answered while a pull is running", function()
                for _, case in ipairs({
                    { highlight(), "push first" }, -- as in a full sync
                    { highlight(), "pull first" },
                    { { page = "/p[1].0", datetime = "2026-12-09 10:00:00" }, "push first" },
                }) do
                    local item, order = case[1], case[2]
                    local ui, uploaded, answer = makeUi({ item }), nil, nil
                    local gone = row({ id = SyncAnnotations:getLocalNoteId(item, BOOK), type = item.drawer and "annotation" or "bookmark",
                        deleted_at = "2026-12-07T00:00:00Z", updated_at = "2026-12-07T00:00:00Z" })
                    local function push()
                        SyncAnnotations:push(ui, settings, { pushChanges = function(_, payload, cb)
                            uploaded = function() cb(true, { notes = stored(payload.notes) }) end
                        end }, false, true)
                    end
                    if order == "push first" then push() end
                    SyncAnnotations:pull(ui, settings, { pullChanges = function(_, _, cb)
                        answer = function() cb(true, { notes = { gone } }) end
                    end }, BOOK, "meta", nil, false, true)
                    if order == "pull first" then push() end
                    uploaded()
                    answer()
                    assert.are.same({ item }, ui.annotation.annotations)
                    -- A pull that begins later takes the same deletion, whatever its time.
                    pullNew(ui, { gone })
                    assert.are.equal(0, #ui.annotation.annotations)
                end
            end)

            it("takes a deletion from a pull that overlaps with another one", function()
                for _, uploading in ipairs({ false, true }) do
                    local ui, answers = makeUi({ highlight({ id = "n1" }) }), {}
                    local client = { pullChanges = function(_, _, cb) answers[#answers + 1] = cb end }
                    if uploading then pushUnanswered(ui) end
                    SyncAnnotations:pull(ui, settings, client, BOOK, "meta", nil, false, false)
                    SyncAnnotations:pull(ui, settings, client, BOOK, "meta", nil, false, false)
                    answers[1](true, { notes = { row() } })
                    answers[2](true, { notes = { row({ deleted_at = "2027-01-06T10:00:00Z" }) } })
                    assert.are.equal(0, #ui.annotation.annotations)
                end
            end)

            it("goes by the id alone for a note known under that id, whatever the clocks say", function()
                local deleted = { deleted_at = "2026-12-01T00:00:00Z", updated_at = "2026-12-01T00:00:00Z" }
                local ui = makeUi({ highlight({ id = "n1" }) })
                pullNew(ui, { row(deleted) })
                assert.are.equal(0, #ui.annotation.annotations)

                -- The copy of a bookmark made in both apps.
                local bookmark = { page = "/p[1].0", datetime = "2026-12-09 10:00:00", readest_ids = { "n1" } }
                local id = SyncAnnotations:getLocalNoteId(bookmark, BOOK)
                deleted.type = "bookmark"
                ui = makeUi({ bookmark })
                pullNew(ui, { row(deleted) })
                assert.are.same({ bookmark }, ui.annotation.annotations)
                assert.are.same({ id, {} }, { bookmark.id, bookmark.readest_ids })
            end)

            it("keeps an uploaded note when another at its place is deleted in Readest", function()
                for _, item in ipairs({ highlight(), { page = "/p[1].0", datetime = "2026-12-09 10:00:00" } }) do
                    local ui = makeUi({ item })
                    local kind = item.drawer and "annotation" or "bookmark"
                    pushNew(ui, stored)
                    pullNew(ui, { row({ id = "fromapp", type = kind, deleted_at = "2026-12-11T00:00:00Z" }) })
                    assert.are.same({ item }, ui.annotation.annotations)
                end
            end)
        end)

        it("reads an empty field that KOReader up to v2024.11 decodes as a function", function()
            local function null() end
            local function nulls(note)
                for _, key in ipairs({ "note", "cfi", "page", "deleted_at" }) do note[key] = null end
                return note
            end
            local item = highlight({ id = "n1" })
            local ui = makeUi({ item })
            push(ui, function(cb) cb(true, { notes = { nulls(row()) } }) end)
            pull(ui, {
                nulls(row({ color = "red", updated_at = "2027-01-06T10:00:00Z" })),
                nulls(row({ id = "n2", xpointer0 = "/p[2].1", xpointer1 = "/p[2].8" })),
                nulls({ id = "r1", type = "bookmark", xpointer0 = "/p[2].1", text = null, style = null, color = null,
                    created_at = "2026-12-09T10:00:00Z", updated_at = "2027-01-05T10:00:00Z" }),
            })
            assert.are.equal(3, #ui.annotation.annotations)
            assert.are.equal("red", item.color)
            assert.is_nil(ui.annotation.annotations[2].note)
            assert.are.equal("", ui.annotation.annotations[3].text)
        end)

        it("redraws the page corner when a pull changed the bookmarks", function()
            local ui = makeUi({})
            pull(ui, {})
            assert.is_nil(ui.bookmark.dogear_checked)
            pull(ui, { { id = "r1", type = "bookmark", xpointer0 = "/p[1].0" } })
            assert.are.equal(3, ui.bookmark.dogear_checked)
            ui.bookmark.dogear_checked = nil
            pull(ui, { { id = "r1", type = "bookmark", deleted_at = "2026-12-09T11:00:00Z" } })
            assert.are.equal(3, ui.bookmark.dogear_checked)
        end)
    end)
end)
