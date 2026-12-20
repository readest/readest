local Event = require("ui/event")
local InfoMessage = require("ui/widget/infomessage")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local logger = require("logger")
local sha2 = require("ffi/sha2")
local SyncError = require("readest_syncerror")
local iso_to_ms = require("readest_synctime")
local T = require("ffi/util").template
local _ = require("readest_i18n")

local SyncAnnotations = {}

-- KOReader color name → Readest color value
local KO_TO_READEST_COLOR = {
    yellow = "yellow",
    red = "red",
    green = "green",
    blue = "blue",
    purple = "violet",
    orange = "#ff8800",
    cyan = "#00bcd4",
    olive = "#808000",
    gray = "#9e9e9e",
}

-- Readest color value → KOReader color name
local READEST_TO_KO_COLOR = {
    yellow = "yellow",
    red = "red",
    green = "green",
    blue = "blue",
    violet = "purple",
    ["#ff8800"] = "orange",
    ["#00bcd4"] = "cyan",
    ["#808000"] = "olive",
    ["#9e9e9e"] = "gray",
}

-- KOReader drawers with a style of their own in Readest; any other is a "highlight"
local KO_TO_READEST_STYLE = { underscore = "underline", strikeout = "squiggly" }
local READEST_TO_KO_DRAWER = { underline = "underscore", squiggly = "strikeout" }

function SyncAnnotations:parseDatetimeToMs(dt)
    if not dt then return os.time() * 1000 end
    local y, m, d, h, min, s = dt:match("(%d+)-(%d+)-(%d+) (%d+):(%d+):(%d+)")
    if y then
        return os.time({
            year = tonumber(y), month = tonumber(m), day = tonumber(d),
            hour = tonumber(h), min = tonumber(min), sec = tonumber(s),
        }) * 1000
    end
    return os.time() * 1000
end

-- Server times are UTC; KOReader's own datetimes (parseDatetimeToMs) are local.
function SyncAnnotations:parseISODatetime(dt)
    local ms = iso_to_ms(dt)
    return ms and math.floor(ms / 1000) or os.time()
end

function SyncAnnotations:generateNoteId(book_hash, note_type, pos0, pos1)
    local raw = "ko:" .. book_hash .. ":" .. note_type .. ":" .. (pos0 or "") .. ":" .. (pos1 or "")
    return sha2.md5(raw):sub(1, 7)
end

-- PDF (paged) positions are tables ({page, x, y, ...}) rather than xpointers.
-- Serialize them to a stable string so a native PDF highlight gets the same
-- generated note id on every push.
local function pagedPosKey(pos)
    return string.format("page:%d:%.2f:%.2f", pos.page, pos.x or 0, pos.y or 0)
end

local function isPagedPos(pos)
    return type(pos) == "table" and type(pos.page) == "number"
end

-- The id a local item is (or was) pushed under: its stored id, else the one
-- derived from its positions. Nil for items that aren't syncable notes.
function SyncAnnotations:getLocalNoteId(item, book_hash)
    if item.id then return item.id end
    if item.drawer then
        if isPagedPos(item.pos0) then
            local pos1 = isPagedPos(item.pos1) and item.pos1 or item.pos0
            return self:generateNoteId(book_hash, "annotation", pagedPosKey(item.pos0), pagedPosKey(pos1))
        elseif item.pos0 and type(item.pos0) ~= "table" then
            local pos1 = item.pos1
            if type(pos1) == "table" then pos1 = nil end
            return self:generateNoteId(book_hash, "annotation", tostring(item.pos0), pos1 and tostring(pos1))
        end
    elseif type(item.page) == "string" then
        return self:generateNoteId(book_hash, "bookmark", item.page)
    elseif type(item.page) == "number" then
        return self:generateNoteId(book_hash, "bookmark", "page:" .. item.page)
    end
    return nil
end

-- An id for a note made where the one called `id` was.
local function freshId(book_hash, id)
    return SyncAnnotations:generateNoteId(book_hash, "new", id, os.time() .. ":" .. math.random())
end

-- Store an id for a note whose place tells the wrong one: a moved highlight keeps
-- the id it was pushed under, and a note made where another was moved away or
-- deleted gets its own, or it would be taken for that one. Any other note keeps
-- the id derived from its place, as the app's BookOrbit sync derives the same one
-- (bookOrbitNoteId). `items` is what KOReader sends with AnnotationsModified;
-- items[2] is a moved highlight as it was.
function SyncAnnotations:assignNoteId(ui, items)
    local item, before = items[1], items[2]
    if not item or item.id then return end
    local book_hash = ui.doc_settings:readSetting("partial_md5_checksum")
    if not book_hash then return end
    local id = self:getLocalNoteId(before or item, book_hash)
    if before then
        item.id = id
    elseif id then
        local sync = ui.doc_settings:readSetting("readest_sync") or {}
        local taken = sync.deleted_ids and sync.deleted_ids[id]
        for _, other in ipairs(ui.annotation.annotations) do
            if other ~= item and other.id == id then taken = true end
        end
        if taken then
            item.id = freshId(book_hash, id)
        end
    end
end

-- A pulled bookmark for a page that has one already isn't added. The bookmark
-- there remembers its id, to delete every copy when it is deleted.
local function addOtherId(item, id)
    item.readest_ids = item.readest_ids or {}
    table.insert(item.readest_ids, id)
end

-- Forget one id of a bookmark. Returns whether it has another one left.
local function dropId(item, id)
    local others = item.readest_ids or {}
    if #others == 0 then return false end
    for i, other in ipairs(others) do
        if other == id then
            table.remove(others, i)
            return true
        end
    end
    item.id = table.remove(others, 1)
    return true
end

-- Remove the empty fields of notes from the server: KOReader up to v2024.11
-- decodes a JSON null as a function, which would pass for a value.
local function dropNulls(notes)
    for _, note in ipairs(notes or {}) do
        for key, value in pairs(note) do
            if type(value) == "function" then note[key] = nil end
        end
    end
    return notes
end

-- The parts of a note that can be edited on either side, as one string.
local function noteContent(note)
    return table.concat({ note.style or "", note.color or "", note.note or "", note.text or "" }, "\0")
end

-- A version of a note that both sides have.
local function versionOf(note)
    return { hash = sha2.md5(noteContent(note)), at = iso_to_ms(note.updated_at) }
end

-- Remember it, so that a pull can tell an edit made in Readest from this device's
-- own push. Answers can arrive out of order, so an older version never replaces a
-- newer one.
local function setSynced(item, version)
    if item.readest_synced_at and (version.at or 0) <= item.readest_synced_at then return end
    item.readest_synced = version.hash
    item.readest_synced_at = version.at
    -- The answer to an older upload says nothing about a later one.
    if item.readest_sent == version.hash then item.readest_sent = nil end
end

-- Whether the server has this content of a note, as far as this device knows. An
-- upload without an answer (readest_sent, the hash of the last one) may have
-- replaced it.
local function isSynced(item, content)
    return not item.readest_sent and item.readest_synced == sha2.md5(content)
end

-- 1-based page of a Readest PDF note. Readest's fixed-layout cfis start with
-- the page's section step /6/{2 * page}, which is exact; the note's page field
-- is the fallback.
function SyncAnnotations:getNotePage(note)
    local step = type(note.cfi) == "string" and note.cfi:match("^epubcfi%(/6/(%d+)")
    if step then
        local page = math.floor(tonumber(step) / 2)
        if page >= 1 then return page end
    end
    local page = tonumber(note.page)
    if page and page >= 1 then return math.floor(page) end
    return nil
end

-- Characters MuPDF and pdf.js space or hyphenate differently: whitespace,
-- control characters, soft hyphen (U+00AD), hyphen-minus, hyphen (U+2010) and
-- non-breaking hyphen (U+2011). Text is compared without them, as the Readest
-- side does (IGNORED_CHARS in its pageTextAnchor.ts).
local IGNORED_CHARS = {
    ["\194\173"] = true,
    ["-"] = true,
    ["\226\128\144"] = true,
    ["\226\128\145"] = true,
}
-- Unicode whitespace beyond ASCII, the set JavaScript's \s covers (the app
-- side ignores the same): no-break space, ogham space, U+2000..U+200A,
-- line/paragraph separators, narrow no-break space, medium mathematical
-- space, ideographic space and the BOM.
IGNORED_CHARS["\194\160"] = true
IGNORED_CHARS["\225\154\128"] = true
for cp = 0x80, 0x8A do IGNORED_CHARS["\226\128" .. string.char(cp)] = true end
IGNORED_CHARS["\226\128\168"] = true
IGNORED_CHARS["\226\128\169"] = true
IGNORED_CHARS["\226\128\175"] = true
IGNORED_CHARS["\226\129\159"] = true
IGNORED_CHARS["\227\128\128"] = true
IGNORED_CHARS["\239\187\191"] = true
-- Control characters beyond ASCII.
for cp = 0x80, 0x9F do IGNORED_CHARS["\194" .. string.char(cp)] = true end
-- Bullets KOReader drops from the start of a line (is_unicode_bullet in its
-- ffi/mupdf.lua) and pdf.js keeps: * U+2022 U+2023 U+2043 U+2219 U+25A0 U+25CB
-- U+25CF U+25E6.
for _, bullet in ipairs({ "*", "\226\128\162", "\226\128\163", "\226\129\131", "\226\136\153",
        "\226\150\160", "\226\151\139", "\226\151\143", "\226\151\166" }) do
    IGNORED_CHARS[bullet] = true
end

local function forEachNormalizedChar(text, fn)
    for char in text:gmatch("[%z\1-\127\194-\244][\128-\191]*") do
        if not char:match("^[%s%c]$") and not IGNORED_CHARS[char] then
            fn(char:lower())
        end
    end
end

-- Find `text` on a PDF page and return KOReader positions for it: the centers
-- of the first and last matching word boxes, in native page coordinates (what
-- a highlight's pos0/pos1 hold), and the matched words' boxes merged per line,
-- also native (what a highlight's pboxes hold, whatever the reflow mode).
-- Nil when the page doesn't contain the text.
function SyncAnnotations:locatePageText(document, page, text)
    if not text or text == "" then return nil end
    local needle = {}
    forEachNormalizedChar(text, function(char) needle[#needle + 1] = char end)
    if #needle == 0 then return nil end
    needle = table.concat(needle)

    -- Not getTextBoxes: for a page with one line of text, or with Force OCR on,
    -- it returns boxes cut from the page image, without their words.
    local lines = document:getPageTextBoxes(page)
    if type(lines) ~= "table" then return nil end
    local haystack = {}
    local words = {} -- every text word in reading order, with its line index
    local owners = {} -- byte offset in haystack -> index into words
    local length = 0
    for line_index, line in ipairs(lines) do
        for _, word in ipairs(line) do
            if type(word) == "table" and type(word.word) == "string" then
                words[#words + 1] = { box = word, line = line_index }
                local word_index = #words
                forEachNormalizedChar(word.word, function(char)
                    haystack[#haystack + 1] = char
                    for i = 1, #char do owners[length + i] = word_index end
                    length = length + #char
                end)
            end
        end
    end
    local start = table.concat(haystack):find(needle, 1, true)
    if not start then return nil end
    local first = owners[start]
    local last = owners[start + #needle - 1]
    if not first or not last then return nil end

    local pboxes = {}
    local current_line, box
    for i = first, last do
        local w = words[i]
        if w.line ~= current_line then
            current_line = w.line
            box = { x0 = w.box.x0, y0 = w.box.y0, x1 = w.box.x1, y1 = w.box.y1 }
            pboxes[#pboxes + 1] = box
        else
            box.x0 = math.min(box.x0, w.box.x0)
            box.y0 = math.min(box.y0, w.box.y0)
            box.x1 = math.max(box.x1, w.box.x1)
            box.y1 = math.max(box.y1, w.box.y1)
        end
    end
    for i, b in ipairs(pboxes) do
        pboxes[i] = { x = b.x0, y = b.y0, w = b.x1 - b.x0, h = b.y1 - b.y0 }
    end

    local function center(word)
        return {
            page = page,
            x = (word.x0 + word.x1) / 2,
            y = (word.y0 + word.y1) / 2,
            zoom = 1,
            rotation = 0,
        }
    end
    return center(words[first].box), center(words[last].box), pboxes
end

-- Build the Readest note payload for a single KOReader annotation item, or nil
-- if the item isn't a syncable highlight/bookmark. Shared by the push walk
-- (getAnnotations) and the deletion path (recordDeletion) so a note's id is
-- derived identically however it was created.
function SyncAnnotations:buildNoteDescriptor(item, book_hash, meta_hash)
    local note_text = item.note
    if note_text == "" then note_text = nil end

    local style = KO_TO_READEST_STYLE[item.drawer] or "highlight"

    -- PDF (paged) notes: positions are page coordinates, which Readest can't
    -- use, so send the 1-based page and the text. Readest finds that text in
    -- its own rendering of the page and derives the cfi from it.
    if item.drawer and isPagedPos(item.pos0) then
        return {
            bookHash = book_hash,
            metaHash = meta_hash,
            id = self:getLocalNoteId(item, book_hash),
            type = "annotation",
            text = item.text or "",
            note = note_text,
            style = style,
            color = KO_TO_READEST_COLOR[item.color or "yellow"],
            page = item.pos0.page,
            createdAt = self:parseDatetimeToMs(item.datetime),
            updatedAt = self:parseDatetimeToMs(item.datetime_updated or item.datetime),
        }
    elseif not item.drawer and type(item.page) == "number" then
        return {
            bookHash = book_hash,
            metaHash = meta_hash,
            id = self:getLocalNoteId(item, book_hash),
            type = "bookmark",
            text = item.text or "",
            note = note_text,
            page = item.page,
            createdAt = self:parseDatetimeToMs(item.datetime),
            updatedAt = self:parseDatetimeToMs(item.datetime_updated or item.datetime),
        }
    end

    local pos0 = item.pos0
    local pos1 = item.pos1
    if type(pos0) == "table" then pos0 = nil end
    if type(pos1) == "table" then pos1 = nil end

    if item.drawer and pos0 then
        -- Annotation (highlight/underline/strikeout): has drawer and pos0/pos1
        local id = item.id or self:generateNoteId(book_hash, "annotation", tostring(pos0), pos1 and tostring(pos1))
        return {
            bookHash = book_hash,
            metaHash = meta_hash,
            id = id,
            type = "annotation",
            xpointer0 = tostring(pos0),
            xpointer1 = pos1 and tostring(pos1) or nil,
            text = item.text or "",
            note = note_text,
            style = style,
            color = KO_TO_READEST_COLOR[item.color or "yellow"],
            page = item.pageno,
            createdAt = self:parseDatetimeToMs(item.datetime),
            updatedAt = self:parseDatetimeToMs(item.datetime_updated or item.datetime),
        }
    elseif not item.drawer and type(item.page) == "string" then
        -- Bookmark: no drawer, position in page field (xpointer string)
        local page_xp = item.page
        local id = item.id or self:generateNoteId(book_hash, "bookmark", page_xp)
        return {
            bookHash = book_hash,
            metaHash = meta_hash,
            id = id,
            type = "bookmark",
            xpointer0 = page_xp,
            text = item.text or "",
            note = note_text,
            page = item.pageno,
            createdAt = self:parseDatetimeToMs(item.datetime),
            updatedAt = self:parseDatetimeToMs(item.datetime_updated or item.datetime),
        }
    end
    return nil
end

-- When the notes of a book were last sent. A time still to come is from before the
-- clock was set back, so a note made since can be older than that.
local function pushedAt(sync)
    local at = sync.notes_pushed_at
    return at and at > os.time() * 1000 and 0 or at
end

function SyncAnnotations:getAnnotations(ui, settings, book_hash, meta_hash, full_sync)
    local annotations = ui.annotation and ui.annotation.annotations
    if not annotations then return {} end

    local pushed_at = pushedAt(ui.doc_settings:readSetting("readest_sync"))
    -- Up to v0.12.26 all books shared this time, so any older note may never have
    -- been sent. The first push sends them all, the older ones stamped so that the
    -- server takes only those it doesn't have.
    local shared_at = not pushed_at and settings.last_notes_sync_at or 0

    local notes = {}
    for _, item in ipairs(annotations) do
        local updated_at = self:parseDatetimeToMs(item.datetime_updated or item.datetime)
        if full_sync or updated_at > (pushed_at or 0) then
            local note = self:buildNoteDescriptor(item, book_hash, meta_hash)
            local synced = note and isSynced(item, noteContent(note))
            if note and (full_sync or not synced) then
                if not synced then item.readest_sent = sha2.md5(noteContent(note)) end
                if not full_sync and updated_at <= shared_at then note.updatedAt = 0 end
                notes[#notes + 1] = note
            end
        end
    end
    return notes
end

-- Drop local annotations the server has tombstoned (deleted_at set), so a
-- highlight deleted on Readest also disappears in KOReader. Without this,
-- pull only skips deleted notes — the local copy lingers and any later
-- push resurrects it on the server, making it reappear (issue #4119).
-- `highlight` is KOReader's highlight module, which also takes a highlight out
-- of the PDF file when "Write highlights into PDF" put it there.
function SyncAnnotations:removeDeletedAnnotations(annotation_mgr, notes, book_hash, highlight, doc_settings)
    local annotations = annotation_mgr and annotation_mgr.annotations
    if not annotations or #annotations == 0 then return 0 end

    -- Map every local annotation to its index by id and by position so a
    -- tombstone can be matched however it was originally created: pulled
    -- notes carry a stored id, most native KOReader highlights don't (their id
    -- is derived from book hash + positions, matching what push uploads).
    -- One with a stored id, or that was uploaded, goes by its id alone, as it may
    -- have been made where the deleted note was.
    local index_by_id = {}
    local index_by_anno = {}
    local index_by_bookmark = {}
    for i, item in ipairs(annotations) do
        if item.id then
            index_by_id[item.id] = i
        end
        for _, id in ipairs(item.readest_ids or {}) do
            index_by_id[id] = i
        end
        if item.drawer and isPagedPos(item.pos0) or type(item.page) == "number" then
            -- PDF notes are matched by id only: their positions never reach
            -- the server.
            local id = self:getLocalNoteId(item, book_hash)
            if id then index_by_id[id] = i end
        elseif item.drawer then
            local pos0 = item.pos0
            local pos1 = item.pos1
            if type(pos0) == "table" then pos0 = nil end
            if type(pos1) == "table" then pos1 = nil end
            if pos0 and not item.id then
                local id = self:generateNoteId(book_hash, "annotation", tostring(pos0), pos1 and tostring(pos1))
                index_by_id[id] = i
                if not item.readest_synced then index_by_anno[tostring(pos0) .. "|" .. tostring(pos1 or "")] = i end
            end
        elseif type(item.page) == "string" and not item.id then
            local id = self:generateNoteId(book_hash, "bookmark", item.page)
            index_by_id[id] = i
            if not item.readest_synced then index_by_bookmark[item.page] = i end
        end
    end

    local to_remove = {}
    for _, note in ipairs(notes) do
        if note.deleted_at then
            local same_id = index_by_id[note.id]
            local idx = same_id
            if not idx and note.xpointer0 then
                if note.type == "bookmark" then
                    idx = index_by_bookmark[note.xpointer0]
                else
                    idx = index_by_anno[note.xpointer0 .. "|" .. (note.xpointer1 or "")]
                end
            end
            local item = annotations[idx]
            local by_place = item and not item.id and (not same_id or note.id == self:getLocalNoteId(item, book_hash))
            if item and item.id and not same_id then
                idx = nil -- it got that id from a deletion before this one
            elseif by_place and not item.readest_synced and item.datetime
                    and self:parseDatetimeToMs(item.datetime) > iso_to_ms(note.deleted_at) then
                -- Made here after that deletion.
                if same_id then
                    -- An upload on its way may bring the deleted one back.
                    if item.readest_sent then self:recordDeletion(doc_settings, item, note.id) end
                    item.id = freshId(book_hash, note.id)
                    -- A push may have passed it already.
                    item.datetime_updated = os.date("%Y-%m-%d %H:%M:%S")
                end
                idx = nil
            elseif same_id then
                -- With its id stored, a copy left here isn't found by its place
                -- when the same deletion is pulled again.
                item.id = self:getLocalNoteId(item, book_hash)
                if dropId(item, note.id) then idx = nil end
            end
            if idx then
                to_remove[idx] = true
            end
        end
    end

    -- Remove highest index first so earlier indexes stay valid.
    local indexes = {}
    for idx in pairs(to_remove) do
        indexes[#indexes + 1] = idx
    end
    table.sort(indexes, function(a, b) return a > b end)
    for _, idx in ipairs(indexes) do
        local item = table.remove(annotations, idx)
        if highlight and item.drawer then highlight:writePdfAnnotation("delete", item) end
    end
    return #indexes
end

-- Stash a tombstone for a note deleted locally. By the time auto-sync runs the
-- deleted item is already gone from ui.annotation.annotations, so the push walk
-- can't see it; without this the deletion never reaches the server and the
-- highlight resurrects on the next pull (issue #4119, push direction). The
-- tombstone is a normal note payload with deletedAt set, persisted in the
-- per-book sidecar and folded into the next push (see push()), then cleared
-- once the server accepts it. A bookmark can have several ids; `only_id` is the
-- one to delete when the others stay.
function SyncAnnotations:recordDeletion(doc_settings, item, only_id)
    if not doc_settings or not item then return end
    local book_hash = doc_settings:readSetting("partial_md5_checksum")
    if not book_hash then return end

    local doc_readest_sync = doc_settings:readSetting("readest_sync") or {}
    local deleted_ids = doc_readest_sync.deleted_ids or {}
    local recorded = {}
    local deleted = doc_readest_sync.deleted_notes or {}
    for _, t in ipairs(deleted) do recorded[t.id] = true end

    local ids = only_id and { only_id } or { self:getLocalNoteId(item, book_hash), unpack(item.readest_ids or {}) }
    for _, id in ipairs(ids) do
        local note = self:buildNoteDescriptor(item, book_hash, doc_readest_sync.meta_hash_v1)
        if not note then return end
        deleted_ids[id] = true
        if not recorded[id] then
            note.id = id
            note.deletedAt = os.time() * 1000
            note.updatedAt = note.deletedAt
            deleted[#deleted + 1] = note
        end
    end
    if #deleted == 0 then return end
    doc_readest_sync.deleted_notes = deleted
    doc_readest_sync.deleted_ids = deleted_ids
    doc_settings:saveSetting("readest_sync", doc_readest_sync)
end

-- An EPUB or other reflowable file opened with MuPDF has positions like a PDF's,
-- on pages that depend on the font size, so they mean nothing to Readest.
local function refuseReflowable(document, interactive)
    if not (document.info.has_pages and document.is_reflowable) then return false end
    if interactive then
        UIManager:show(InfoMessage:new{
            text = _("Annotation sync is not supported for PDF documents"),
            timeout = 3,
        })
    end
    return true
end

function SyncAnnotations:push(ui, settings, client, interactive, full_sync)
    if refuseReflowable(ui.document, interactive) then return end
    local doc_settings = ui.doc_settings
    local book_hash = doc_settings:readSetting("partial_md5_checksum")
    local doc_readest_sync = doc_settings:readSetting("readest_sync") or {}
    local meta_hash = doc_readest_sync.meta_hash_v1
    if not book_hash or not meta_hash then return end
    local document = ui.document
    self:rememberLateAnswer(ui, settings, book_hash)

    -- KOReader timestamps have second precision. Keep this second eligible so
    -- edits made after taking the snapshot are included in the next push.
    local sync_cursor = os.time() * 1000 - 1
    local annotations = self:getAnnotations(ui, settings, book_hash, meta_hash, full_sync)

    -- Fold in tombstones for notes deleted locally since the last push. These
    -- are gone from ui.annotation.annotations, so getAnnotations can't see them;
    -- re-stamp the current book/meta hash in case they were recorded before the
    -- book was registered for sync.
    local deleted_notes = doc_readest_sync.deleted_notes or {}
    local sent_deletions = {}
    for _, t in ipairs(deleted_notes) do
        t.bookHash = book_hash
        t.metaHash = meta_hash
        -- Older queued tombstones retain the highlight's creation/edit time.
        -- Advance it to the deletion so a stale live copy cannot win on push.
        t.updatedAt = math.max(t.updatedAt or 0, t.deletedAt)
        annotations[#annotations + 1] = t
        sent_deletions[t.id] = t.deletedAt
    end

    -- A stale pull may have restored a locally deleted note. Never send both
    -- versions: duplicate upsert keys reject the entire batch on the server.
    for i = #annotations, 1, -1 do
        local note = annotations[i]
        if sent_deletions[note.id] and not note.deletedAt then
            table.remove(annotations, i)
        end
    end
    local sent_content = {}
    for _, note in ipairs(annotations) do sent_content[note.id] = noteContent(note) end

    if #annotations == 0 then
        if interactive then
            UIManager:show(InfoMessage:new{
                text = _("No annotations to push"),
                timeout = 2,
            })
        end
        return
    end

    if interactive then
        UIManager:show(InfoMessage:new{
            text = _("Pushing annotations..."),
            timeout = 1,
        })
    end

    local payload = {
        books = {},
        notes = annotations,
        configs = {},
    }
    logger.dbg("ReadestSync: Pushing annotations, payload:", payload)

    client:pushChanges(
        payload,
        function(success, response, status)
            if interactive and not (type(response) == "table" and response.auth_required) then
                if success then
                    UIManager:show(InfoMessage:new{
                        text = T(_("%1 annotations pushed successfully"), #annotations),
                        timeout = 2,
                    })
                else
                    UIManager:show(InfoMessage:new{
                        text = SyncError.withDetail(_("Failed to push annotations"), response, status),
                        timeout = 5,
                    })
                end
            end
            if success then
                -- A note the server has a newer version of comes back as that one.
                local answer = { versions = {}, deletions = sent_deletions, pushed_at = sync_cursor }
                for _, row in ipairs(dropNulls(response.notes) or {}) do
                    if not row.deleted_at and sent_content[row.id] == noteContent(row) then
                        answer.versions[row.id] = versionOf(row)
                    end
                end
                if ui.document == document then
                    self:rememberAnswer(ui, answer, book_hash)
                else
                    self:keepLateAnswer(settings, answer, document.file)
                end
            end
        end
    )
end

-- Take in what the server answered to a push: the versions it took and the
-- deletions it got, by note id, and the time of that push.
function SyncAnnotations:rememberAnswer(ui, answer, book_hash)
    for _, item in ipairs(ui.annotation and ui.annotation.annotations or {}) do
        local version = answer.versions[self:getLocalNoteId(item, book_hash)]
        if version then setSynced(item, version) end
    end
    local sync = ui.doc_settings:readSetting("readest_sync") or {}
    sync.notes_pushed_at = math.max(pushedAt(sync) or 0, answer.pushed_at)
    sync.last_synced_at_notes = math.max(sync.last_synced_at_notes or 0, math.ceil(answer.pushed_at / 1000))
    -- Only acknowledge the tombstones in this request; deletions made while the
    -- worker was running must still be uploaded.
    local pending = {}
    for _, tombstone in ipairs(sync.deleted_notes or {}) do
        if answer.deletions[tombstone.id] ~= tombstone.deletedAt then
            pending[#pending + 1] = tombstone
        end
    end
    sync.deleted_notes = #pending > 0 and pending or nil
    ui.doc_settings:saveSetting("readest_sync", sync)
end

-- An answer that comes after the book was closed, when its sidecar is already
-- saved, waits in the settings until the book is opened again. Several can come,
-- in any order. They are kept by file, as another copy of the book has a sidecar
-- of its own.
function SyncAnnotations:keepLateAnswer(settings, answer, file)
    settings.notes_answers = settings.notes_answers or {}
    local kept = settings.notes_answers[file] or { versions = {}, deletions = {}, pushed_at = 0 }
    for id, version in pairs(answer.versions) do
        if not kept.versions[id] or kept.versions[id].at < version.at then kept.versions[id] = version end
    end
    for id, deleted_at in pairs(answer.deletions) do
        kept.deletions[id] = math.max(kept.deletions[id] or 0, deleted_at)
    end
    kept.pushed_at = math.max(kept.pushed_at, answer.pushed_at)
    settings.notes_answers[file] = kept
    G_reader_settings:saveSetting("readest_sync", settings)
end

function SyncAnnotations:rememberLateAnswer(ui, settings, book_hash)
    local file = ui.document.file
    local answer = settings.notes_answers and settings.notes_answers[file]
    if not answer then return end
    self:rememberAnswer(ui, answer, book_hash)
    settings.notes_answers[file] = nil
    G_reader_settings:saveSetting("readest_sync", settings)
end

-- Bring an edit made in Readest to the note KOReader has. Returns whether the
-- note changed. When both sides changed it the newer version wins, as it does
-- on the server; otherwise the clocks, which may disagree, aren't asked.
function SyncAnnotations:applyEdit(ui, item, note, book_hash)
    local updated = iso_to_ms(note.updated_at) or 0
    -- The server only replaces a version with a newer one, so this one was read
    -- before the last push was stored.
    if item.readest_synced_at and updated <= item.readest_synced_at then return false end
    local mine = self:buildNoteDescriptor(item, book_hash)
    local content, my_content = noteContent(note), noteContent(mine)
    if content == my_content then
        setSynced(item, versionOf(note))
        return false
    end
    if item.readest_synced == sha2.md5(content) then return false end -- only edited here
    if not isSynced(item, my_content) and updated <= mine.updatedAt then return false end

    local paged = ui.document.info.has_pages
    if paged and item.drawer then ui.highlight:writePdfAnnotation("delete", item) end
    item.id = note.id
    item.note = note.note ~= "" and note.note or nil
    if item.drawer then
        if note.style ~= mine.style then item.drawer = READEST_TO_KO_DRAWER[note.style] or "lighten" end
        if note.color ~= mine.color then item.color = READEST_TO_KO_COLOR[note.color] or "yellow" end
        -- Another range has another text. With the same text the place is the
        -- same too, however the other side writes it.
        if (note.text or "") ~= mine.text then
            local page, pos0, pos1, pboxes = note.xpointer0, note.xpointer0, note.xpointer1 or note.xpointer0, nil
            if paged then
                page = self:getNotePage(note) or item.page
                pos0, pos1, pboxes = self:locatePageText(ui.document, page, note.text)
            end
            if pos0 then
                item.page, item.pos0, item.pos1, item.pboxes = page, pos0, pos1, pboxes
                item.pageno = paged and page or ui.document:getPageFromXPointer(page) or item.pageno
                item.ext, item.epubcfi = nil, nil
                local chapter = ui.toc and ui.toc:getTocTitleByPage(page) or nil
                item.chapter = chapter ~= "" and chapter or nil
                ui.annotation:sortItems(ui.annotation.annotations)
            end
        end
    end
    item.text = note.text or ""
    if paged and item.drawer then
        ui.highlight:writePdfAnnotation("save", item)
        if item.note then ui.highlight:writePdfAnnotation("content", item, item.note) end
    end
    ui:handleEvent(Event:new("AnnotationsModified", { item }))
    -- KOReader stamps the note on that event, as if it was edited here.
    item.datetime_updated = os.date("%Y-%m-%d %H:%M:%S", math.floor(updated / 1000))
    item.readest_sent = nil -- this one is newer
    setSynced(item, versionOf(note))
    return true
end

-- Build a KOReader item for a note pulled into a PDF, or nil when it can't be
-- placed. Readest anchors PDF notes by a pdf.js cfi that KOReader can't
-- resolve, so the page comes from the cfi's section step and a highlight is
-- placed by finding its text on that page. `existing_page_bookmarks` (page ->
-- bookmark) keeps a page from getting a second bookmark.
function SyncAnnotations:buildPagedItem(ui, note, existing_page_bookmarks)
    local document = ui.document
    local page = self:getNotePage(note)
    if not page then return nil end
    if document.getPageCount and page > document:getPageCount() then return nil end

    local created = self:parseISODatetime(note.created_at)
    local updated = self:parseISODatetime(note.updated_at) or created
    local chapter = ui.toc and ui.toc:getTocTitleByPage(page) or nil
    if chapter == "" then chapter = nil end
    local note_text = note.note
    if note_text == "" then note_text = nil end

    local item = {
        id = note.id,
        page = page,
        pageno = page,
        text = note.text or "",
        note = note_text,
        chapter = chapter,
        datetime = os.date("%Y-%m-%d %H:%M:%S", created),
        datetime_updated = os.date("%Y-%m-%d %H:%M:%S", updated),
    }

    if note.type == "bookmark" then
        if existing_page_bookmarks[page] then
            addOtherId(existing_page_bookmarks[page], note.id)
            return nil
        end
        existing_page_bookmarks[page] = item
        return item
    elseif note.type ~= "annotation" then
        return nil
    end

    local pos0, pos1, pboxes = self:locatePageText(document, page, note.text)
    if not pos0 then
        logger.dbg("ReadestSync: PDF annotation text not found on page", page, note.id)
        return nil
    end
    item.pos0 = pos0
    item.pos1 = pos1
    -- Native boxes from the matched words, not getPageBoxesFromPositions,
    -- which returns reflowed boxes when reflow is on. Rendering recomputes its
    -- boxes per mode; pboxes are used as native (boundary edits, PDF export).
    item.pboxes = pboxes
    item.drawer = READEST_TO_KO_DRAWER[note.style] or "lighten"
    item.color = READEST_TO_KO_COLOR[note.color] or "yellow"
    return item
end

function SyncAnnotations:pull(ui, settings, client, book_hash, meta_hash, dialog, interactive, full_sync)
    local document = ui.document
    if refuseReflowable(document, interactive) then return end
    local paged = document.info.has_pages

    if interactive then
        UIManager:show(InfoMessage:new{
            text = full_sync and _("Full sync: pulling all annotations...") or _("Pulling annotations..."),
            timeout = 1,
        })
    end

    -- Keep the starting snapshot even if a concurrent push acknowledges it
    -- before this pull returns with an older, live copy of the note.
    local doc_settings = ui.doc_settings
    local pending_deletions = {}
    local doc_readest_sync = doc_settings and doc_settings:readSetting("readest_sync") or {}
    -- A book synced up to v0.12.26 goes on from the time all books shared: from 0
    -- it would get back what was deleted here since. PDFs weren't synced then.
    local pulled_at = doc_readest_sync.notes_pulled_at or not paged and settings.last_notes_sync_at or 0
    local function collectPendingDeletions()
        local sync = doc_settings and doc_settings:readSetting("readest_sync") or {}
        for _, note in ipairs(sync.deleted_notes or {}) do
            pending_deletions[note.id] = true
        end
    end
    collectPendingDeletions()
    local uploading = {}
    for _, item in ipairs(ui.annotation and ui.annotation.annotations or {}) do
        uploading[item] = item.readest_sent
    end

    client:pullChanges(
        {
            since = full_sync and 0 or pulled_at,
            type = "notes",
            book = book_hash,
            meta_hash = meta_hash,
        },
        function(success, response, status)
            if ui.document ~= document then return end -- book closed while the request was running
            if not success then
                if type(response) == "table" and response.auth_required then return end -- auth wrapper owns the prompt
                if interactive then
                    UIManager:show(InfoMessage:new{
                        text = SyncError.withDetail(_("Failed to pull annotations"), response, status),
                        timeout = 5,
                    })
                end
                return
            end

            local data = dropNulls(response.notes)
            if not data or #data == 0 then
                if interactive then
                    UIManager:show(InfoMessage:new{
                        text = _("No new annotations found"),
                        timeout = 2,
                    })
                end
                return
            end

            logger.dbg("ReadestSync: Pulled annotations from sync:", #data)
            local annotation_mgr = ui.annotation
            if not annotation_mgr then return end

            -- A note whose upload was answered while the request was running can be
            -- in it as the deleted one it replaced. The clocks can't tell, so go by
            -- the order.
            local uploaded = {}
            for _, item in ipairs(annotation_mgr.annotations) do
                if uploading[item] and not item.readest_sent then
                    uploaded[self:getLocalNoteId(item, book_hash)] = true
                end
            end
            for i = #data, 1, -1 do
                if data[i].deleted_at and uploaded[data[i].id] then table.remove(data, i) end
            end
            self:rememberLateAnswer(ui, settings, book_hash)

            -- Honor remote deletions before adding: drop local annotations
            -- the server has tombstoned so they don't reappear (issue #4119).
            local removed = self:removeDeletedAnnotations(annotation_mgr, data, book_hash, ui.highlight, doc_settings)

            local existing_ids = {}
            local other_ids = {}
            for _, item in ipairs(annotation_mgr.annotations) do
                local id = self:getLocalNoteId(item, book_hash)
                if id then existing_ids[id] = item end
                for _, other in ipairs(item.readest_ids or {}) do other_ids[other] = true end
            end

            -- Also include deletions made while the request was running.
            collectPendingDeletions()
            local added, updated_count = 0, 0
            -- Edits first: one can move a highlight away from where a new one is.
            for _, note in ipairs(data) do
                local item = existing_ids[note.id]
                if item and not note.deleted_at and not pending_deletions[note.id] and (paged or note.xpointer0)
                        and self:applyEdit(ui, item, note, book_hash) then
                    updated_count = updated_count + 1
                end
            end

            -- What is where, so that nothing is added twice.
            local existing_annotations = {}
            local existing_bookmarks = {}
            local existing_page_bookmarks = {}
            for _, item in ipairs(annotation_mgr.annotations) do
                if item.drawer then
                    if type(item.pos0) == "string" then
                        local pos1 = type(item.pos1) == "string" and item.pos1 or ""
                        existing_annotations[item.pos0 .. "|" .. pos1] = true
                    end
                elseif type(item.page) == "number" then
                    existing_page_bookmarks[item.page] = item
                elseif type(item.page) == "string" then
                    existing_bookmarks[item.page] = item
                end
            end

            for _, note in ipairs(data) do
                if note.deleted_at or pending_deletions[note.id] or other_ids[note.id] or existing_ids[note.id] then
                    goto continue
                end

                local xp0 = note.xpointer0
                if not paged and not xp0 then goto continue end

                if paged then
                    local paged_item = self:buildPagedItem(ui, note, existing_page_bookmarks)
                    if paged_item then
                        setSynced(paged_item, versionOf(note))
                        local index = annotation_mgr:addItem(paged_item)
                        ui:handleEvent(Event:new("AnnotationsModified", { paged_item, index_modified = index }))
                        logger.dbg("ReadestSync: Added PDF annotation from sync:", paged_item)
                        added = added + 1
                    end
                    goto continue
                end

                local note_type = note.type
                local item

                local created = self:parseISODatetime(note.created_at)
                local updated = self:parseISODatetime(note.updated_at) or created
                local datetime_str = os.date("%Y-%m-%d %H:%M:%S", created)
                local datetime_updated_str = os.date("%Y-%m-%d %H:%M:%S", updated)

                -- Resolve KOReader page number from xpointer
                local pageno = ui.document:getPageFromXPointer(xp0) or note.page
                -- Resolve chapter title so downstream tools can group by chapter,
                -- matching native KOReader highlight creation behavior.
                local chapter = ui.toc and ui.toc:getTocTitleByPage(xp0) or nil
                if chapter == "" then chapter = nil end

                local note_text = note.note
                if note_text == "" then note_text = nil end

                if note_type == "bookmark" then
                    if existing_bookmarks[xp0] then
                        addOtherId(existing_bookmarks[xp0], note.id)
                        goto continue
                    end

                    item = {
                        id = note.id,
                        page = xp0,
                        text = note.text or "",
                        note = note_text,
                        chapter = chapter,
                        pageno = pageno,
                        datetime = datetime_str,
                        datetime_updated = datetime_updated_str,
                    }
                    existing_bookmarks[xp0] = item
                else
                    local xp1 = note.xpointer1
                    local key = xp0 .. "|" .. (xp1 or "")
                    if existing_annotations[key] then goto continue end

                    item = {
                        id = note.id,
                        pos0 = xp0,
                        pos1 = xp1 or xp0,
                        page = xp0,
                        text = note.text or "",
                        note = note_text,
                        drawer = READEST_TO_KO_DRAWER[note.style] or "lighten",
                        color = READEST_TO_KO_COLOR[note.color] or "yellow",
                        chapter = chapter,
                        pageno = pageno,
                        datetime = datetime_str,
                        datetime_updated = datetime_updated_str,
                    }
                    existing_annotations[key] = true
                end

                setSynced(item, versionOf(note))
                local index = annotation_mgr:addItem(item)
                ui:handleEvent(Event:new("AnnotationsModified", { item, index_modified = index }))
                logger.dbg("ReadestSync: Added annotation from sync:", item)
                added = added + 1

                ::continue::
            end

            if ui.doc_settings then
                local synced = ui.doc_settings:readSetting("readest_sync") or {}
                -- The last change the server had, as this device's clock may be
                -- ahead. Not beyond it though: another device's may be too.
                local newest = math.max(pulled_at, synced.notes_pulled_at or 0)
                for _, note in ipairs(data) do
                    newest = math.max(newest, iso_to_ms(note.updated_at) or 0, iso_to_ms(note.deleted_at) or 0)
                end
                synced.notes_pulled_at = math.min(newest, os.time() * 1000)
                synced.last_synced_at_notes = os.time()
                ui.doc_settings:saveSetting("readest_sync", synced)
            end

            if interactive then
                -- What this device uploaded comes back once, and changes nothing.
                UIManager:show(InfoMessage:new{
                    text = added + updated_count + removed == 0 and _("No new annotations found")
                        or T(_("%1 annotations pulled"), added + updated_count),
                    timeout = 2,
                })
            end

            if added > 0 or removed > 0 or updated_count > 0 then
                -- KOReader (since v2025.04) caches each page's highlight boxes with
                -- their indexes, so a removed or moved highlight would stay drawn.
                if ui.view.resetHighlightBoxesCache then
                    ui.view:resetHighlightBoxesCache()
                end
                -- The bookmarked corner is otherwise only checked on a page turn.
                ui.bookmark:setDogearVisibility(ui.bookmark:getCurrentPageNumber())
                UIManager:setDirty(dialog, "ui")
            end
        end
    )
end

return SyncAnnotations
