require("spec_helper")
local StatusSync = require("library.statussync")
local LibraryStore = require("library.librarystore")

local function fake_deps(summaries, writes, meta_hashes)
  return {
    now_ms = function() return 1750000000000 end,
    meta_hash = function(path) return (meta_hashes or {})[path] end,
    open_summary = function(path) return summaries[path] end,           -- {status, modified}
    write_status = function(path, ko_status) writes[path] = ko_status end,
  }
end

describe("statussync.reconcileLocalStatuses", function()
  it("applies a newer cloud status down to the sidecar", function()
    local store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    store:upsertBook({ hash = "h1", title = "T", file_path = "/b1.epub", local_present = 1,
                       reading_status = "finished", reading_status_updated_at = 1770000000000 })
    local summaries = { ["/b1.epub"] = { status = "reading", modified = "2026-01-01" } }
    local writes = {}
    StatusSync.reconcileLocalStatuses(store, fake_deps(summaries, writes))
    assert.are.equal("complete", writes["/b1.epub"])
    store:close()
  end)

  it("captures a newer sidecar status into the store and bumps updated_at", function()
    local RS = require("library.readingstatus")
    local expected_ts = RS.parse_modified_ms("2026-06-18")
    local store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    store:upsertBook({ hash = "h2", title = "T", file_path = "/b2.epub", local_present = 1,
                       reading_status = "reading", reading_status_updated_at = 100 })
    local summaries = { ["/b2.epub"] = { status = "complete", modified = "2026-06-18" } }
    StatusSync.reconcileLocalStatuses(store, fake_deps(summaries, {}))
    local row = store:_getRowRaw("h2")
    assert.are.equal("finished", row.reading_status)
    -- reading_status_updated_at must equal parse_modified_ms("2026-06-18")
    assert.are.equal(expected_ts, row.reading_status_updated_at)
    -- updated_at must have advanced past the pre-set 100ms value
    assert.is_true(row.updated_at > 100, "updated_at should have advanced past 100")
    store:close()
  end)

  it("skips rows without a local file", function()
    local store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    store:upsertBook({ hash = "h3", title = "T", uploaded_at = 1, local_present = 0,
                       reading_status = "finished", reading_status_updated_at = 1 })
    local writes = {}
    StatusSync.reconcileLocalStatuses(store, fake_deps({}, writes))
    assert.are.same({}, writes)
    store:close()
  end)

  it("first sync: pushes a bootstrap 'finished' to an opened KO book AND stamps the store", function()
    -- Reported case 1: finished in Readest (never-stamped baseline), opened in
    -- KOReader so its sidecar is the auto 'reading'. Must push complete down and
    -- stamp the store so the book leaves bootstrap.
    local store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    store:upsertBook({ hash = "h4", title = "T", file_path = "/b4.epub", local_present = 1,
                       reading_status = "finished", reading_status_updated_at = 0 })
    local summaries = { ["/b4.epub"] = { status = "reading", modified = "2026-01-01" } }
    local writes = {}
    StatusSync.reconcileLocalStatuses(store, fake_deps(summaries, writes))
    assert.are.equal("complete", writes["/b4.epub"]) -- pushed down, no downgrade
    local row = store:_getRowRaw("h4")
    assert.are.equal("finished", row.reading_status)
    assert.are.equal(1750000000000, row.reading_status_updated_at) -- stamped with now_ms
    store:close()
  end)

  it("first sync: does not touch a book that is undefined in Readest and only 'reading' in KO (case 2)", function()
    local store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    store:upsertBook({ hash = "h5", title = "T", file_path = "/b5.epub", local_present = 1,
                       reading_status = nil, reading_status_updated_at = 0 })
    local summaries = { ["/b5.epub"] = { status = "reading", modified = "2026-01-01" } }
    local writes = {}
    StatusSync.reconcileLocalStatuses(store, fake_deps(summaries, writes))
    assert.are.same({}, writes)
    local row = store:_getRowRaw("h5")
    assert.is_nil(row.reading_status)
    store:close()
  end)
end)

-- A catalog such as calibre's gives each device a file of its own, so the
-- status is on another row, with the same metadata (#10256).
describe("statussync.reconcileLocalStatuses, another copy of the book", function()
  local DAY = 86400000
  local now = 1750000000000
  local function on(ms) return os.date("%Y-%m-%d", ms / 1000) end
  local store, writes

  local function copy(fields)
    local row = { hash = "ipad", title = "T", format = "EPUB", meta_hash = "m1", cloud_present = 1,
                  created_at = now - 30 * DAY, updated_at = now - DAY,
                  reading_status = "finished", reading_status_updated_at = now - DAY }
    for k, v in pairs(fields or {}) do row[k] = v end
    store:upsertBook(row)
  end
  -- As the scan of the reading history leaves it: no metadata hash, no date added.
  local function scanned(fields)
    local row = { hash = "ko", title = "T", format = "EPUB", file_path = "/k.epub", local_present = 1 }
    for k, v in pairs(fields or {}) do row[k] = v end
    store:upsertBook(row)
  end
  local function sync(status, modified)
    StatusSync.reconcileLocalStatuses(store, fake_deps(
      { ["/k.epub"] = { status = status, modified = modified } }, writes, { ["/k.epub"] = "m1" }))
    return store:_getRowRaw("ko")
  end

  before_each(function()
    store = LibraryStore.new({ user_id = "u1", db_path = ":memory:" })
    writes = {}
  end)
  after_each(function() store:close() end)

  it("takes over finished, and sends it on", function()
    copy()
    scanned({ last_read_at = 5 })
    local row = sync("reading", on(now - 10 * DAY))
    assert.are.equal("complete", writes["/k.epub"])
    assert.are.equal("finished", row.reading_status)
    assert.are.equal(now - DAY, tonumber(row.reading_status_updated_at))
    assert.are.equal(1, #store:getChangedBooks(now - 1))
    assert.are.equal(5, tonumber(row.last_read_at)) -- it wasn't read here
  end)

  it("takes over on hold, the newest of several", function()
    copy()
    copy({ hash = "iphone", reading_status = "abandoned", reading_status_updated_at = now - 1000 })
    scanned()
    assert.are.equal("abandoned", sync("reading", on(now - 10 * DAY)).reading_status)
    assert.are.equal("abandoned", writes["/k.epub"])
  end)

  for name, fields in pairs({
    ["is unread"] = { reading_status = "unread" },
    ["is deleted"] = { deleted_at = now - 1000 },
    ["has another format"] = { format = "PDF" },
    ["is another book"] = { meta_hash = "m2" },
    ["was finished before this file came"] = { reading_status_updated_at = now - 20 * DAY },
  }) do
    it("changes nothing when the copy " .. name, function()
      copy(fields)
      scanned()
      assert.is_nil(sync("reading", on(now - 10 * DAY)).reading_status)
      assert.are.same({}, writes)
    end)
  end

  it("keeps a newer status of its own", function()
    copy()
    scanned({ reading_status = "unread", reading_status_updated_at = now - 1000 })
    assert.are.equal("unread", sync("reading", on(now - 10 * DAY)).reading_status)
  end)

  it("sends the metadata hash with a status set in KOReader, for the other copies", function()
    -- As the scan of the book folder leaves it: no format either.
    store:upsertBook({ hash = "ko", title = "T", file_path = "/k.epub", local_present = 1 })
    local row = sync("complete", on(now - DAY))
    assert.are.equal("finished", row.reading_status)
    assert.are.equal("m1", row.meta_hash)
    assert.are.equal("EPUB", row.format)
  end)

  it("sends a status again that went out without the metadata hash", function()
    scanned({ reading_status = "finished", reading_status_updated_at = now - DAY, updated_at = now - DAY })
    sync("complete", on(now - DAY))
    assert.are.equal(1, #store:getChangedBooks(now - 1))
    sync("complete", on(now - DAY))
    store:upsertBook({ hash = "ko", title = "T", updated_at = now - DAY })
    sync("complete", on(now - DAY))
    assert.are.equal(0, #store:getChangedBooks(now - 1)) -- only once
  end)

  it("sends nothing for a book without a status", function()
    scanned()
    assert.are.equal("m1", sync("reading", on(now - DAY)).meta_hash)
    assert.are.equal(0, #store:getChangedBooks(0))
  end)
end)
