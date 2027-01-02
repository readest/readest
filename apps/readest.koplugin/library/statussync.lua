-- statussync.lua — bridge LibraryStore.reading_status <-> KOReader's per-book
-- summary.status. The decision is delegated to the pure readingstatus.reconcile;
-- this module only walks local-present rows and performs the chosen IO. The IO
-- is injected via `deps` so it unit-tests without DocSettings; production wires
-- a DocSettings-backed deps in librarywidget.
local readingstatus = require("library.readingstatus")

local M = {}

-- A book this device found by itself has no metadata hash in its row. Without
-- it, neither this device nor the others can tell which book the status is for
-- when their file is a different one (#10256). A status that went out without
-- it is sent again.
local function stamp_meta_hash(store, row, deps)
    if row.meta_hash and row.meta_hash ~= "" then return end
    row.meta_hash = deps.meta_hash(row.file_path)
    if not row.meta_hash then return end
    row.format = row.format or (row.file_path:match("%.([^.]+)$") or ""):upper()
    store:upsertBook({
        hash = row.hash,
        title = row.title,
        format = row.format,
        meta_hash = row.meta_hash,
        updated_at = row.reading_status and deps.now_ms() or nil,
    })
end

-- Give the row the newest Finished or On hold that another copy of the book got
-- since this file came here. KOReader dates its own "reading" on the first open.
local function take_copy_status(store, row, modified_ms, now_ms)
    local since = math.max(tonumber(row.created_at) or 0, modified_ms or 0)
    if since == 0 then return false end
    since = math.max(since, tonumber(row.reading_status_updated_at) or 0)
    local copy = store:getCopyStatus(row, since)
    if not copy then return false end
    row.reading_status = copy.reading_status
    row.reading_status_updated_at = copy.reading_status_updated_at
    -- Not touchBook: the book wasn't read here.
    store:upsertBook({
        hash = row.hash,
        title = row.title,
        reading_status = copy.reading_status,
        reading_status_updated_at = copy.reading_status_updated_at,
        updated_at = now_ms,
    })
    return true
end

-- deps: { now_ms(), open_summary(file_path) -> {status, modified}|nil,
--         write_status(file_path, ko_status_or_nil),
--         meta_hash(file_path) -> string|nil }
function M.reconcileLocalStatuses(store, deps)
    if not store or not deps then return 0 end
    -- Capture "now" once so every book baselines at the same instant.
    local now_ms = deps.now_ms()
    local changed = 0
    local rows = store:listBooks({})
    -- One transaction: the first pass writes a metadata hash for every book, and
    -- a commit per row stalls Android (see pullBooks).
    store.db:exec("BEGIN;")
    local ok, err = pcall(function()
        for _, row in ipairs(rows) do
            if row.local_present == 1 and row.file_path then
                stamp_meta_hash(store, row, deps)
                local summary = deps.open_summary(row.file_path) or {}
                local modified_ms = readingstatus.parse_modified_ms(summary.modified)
                local taken = take_copy_status(store, row, modified_ms, now_ms)
                local ko_ts = modified_ms or now_ms
                local r = readingstatus.reconcile(
                    { reading_status = row.reading_status,
                      reading_status_updated_at = row.reading_status_updated_at },
                    { status = summary.status, ts = ko_ts },
                    now_ms)
                -- Sidecar first (durable), then the store (durable + bumps
                -- updated_at for the push). A crash between re-reconciles this book
                -- identically next pass — convergent and idempotent.
                if r.write_ko then
                    deps.write_status(row.file_path, r.ko_status) -- ko_status may be nil (clear)
                end
                if r.write_store then
                    store:touchBook(row.hash, {
                        reading_status = r.readest_status,
                        reading_status_updated_at = r.ts,
                    })
                end
                if taken or r.write_ko or r.write_store then changed = changed + 1 end
            end
        end
    end)
    store.db:exec(ok and "COMMIT;" or "ROLLBACK;")
    if not ok then error(err, 0) end
    return changed
end

return M
