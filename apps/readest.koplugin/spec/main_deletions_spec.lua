-- main_deletions_spec.lua
-- A note removed in KOReader has to be recorded, or Readest keeps it. KOReader
-- doesn't always say that one was removed: a plain bookmark removed from the
-- bookmark list sends no event, and up to v2024.11 the event for a removal
-- looks like the one for an edit.

require("spec_helper")
local stubs = require("spec.koreader_stubs")

local UIManagerStub = stubs.UIManager
local ReadestSync = require("main")

-- What ReaderBookmark:removeItemByIndex and :toggleBookmark do in each release.
local KOREADER = {
    ["v2024.11"] = {
        removeItemByIndex = function(ui, index)
            local item = ui.annotation.annotations[index]
            if item.note then ui:send({ item, nb_notes_added = -1 })
            elseif item.drawer then ui:send({ item, nb_highlights_added = -1 }) end
            table.remove(ui.annotation.annotations, index)
        end,
        toggled = function(ui, item) ui:send({ item }) end,
    },
    ["v2025.08"] = {
        removeItemByIndex = function(ui, index)
            local item = ui.annotation.annotations[index]
            if item.note then ui:send({ item, nb_notes_added = -1, index_modified = -index })
            elseif item.drawer then ui:send({ item, nb_highlights_added = -1, index_modified = -index }) end
            table.remove(ui.annotation.annotations, index)
        end,
        toggled = function(ui, item, index) ui:send({ item, index_modified = index }) end,
    },
    ["v2026.07"] = {
        removeItemByIndex = function(ui, index)
            local item = table.remove(ui.annotation.annotations, index)
            if item.note then ui:send({ item, nb_notes_added = -1, index_modified = -index })
            elseif item.drawer then ui:send({ item, nb_highlights_added = -1, index_modified = -index }) end
        end,
        toggled = function(ui, item, index) ui:send({ item, index_modified = index }) end,
    },
}

local function makePlugin(koreader, annotations, signed_out)
    local plugin = stubs.makePullPlugin(ReadestSync, {
        auto_sync = true, access_token = not signed_out and "tok" or nil, document = {},
    })
    plugin.pushed = 0
    plugin.pushBookNotes = function(self) self.pushed = self.pushed + 1 end
    local ui = plugin.ui
    ui.annotation = { annotations = annotations }
    ui.sidecar = { partial_md5_checksum = "book", readest_sync = { meta_hash_v1 = "meta" } }
    ui.doc_settings = {
        readSetting = function(_, key) return ui.sidecar[key] end,
        saveSetting = function(_, key, value) ui.sidecar[key] = value end,
    }
    ui.send = function(_, items) plugin:onAnnotationsModified(items) end
    ui.bookmark = { removeItemByIndex = function(_, index) koreader.removeItemByIndex(ui, index) end }
    plugin:onReaderReady()
    return plugin
end

local function deleted(plugin)
    local ids = {}
    for _, note in ipairs(plugin.ui.sidecar.readest_sync.deleted_notes or {}) do ids[#ids + 1] = note.id end
    return ids
end

describe("a note removed in KOReader", function()
    before_each(function() stubs.reset() end)

    for version, koreader in pairs(KOREADER) do
        describe(version, function()
            it("is recorded when removed from the bookmark list", function()
                for _, item in ipairs({
                    { id = "n1", page = "/p[1].0" },
                    { id = "n1", page = 5 },
                    { id = "n1", page = 5, note = "a thought" },
                    { id = "n1", page = "/p[1].0", pos0 = "/p[1].0", pos1 = "/p[1].9", drawer = "lighten" },
                }) do
                    local plugin = makePlugin(koreader, { { id = "other", page = "/p[1].0" }, item })
                    plugin.ui.bookmark:removeItemByIndex(2)
                    assert.are.same({ "n1" }, deleted(plugin))
                    assert.are.equal(1, #plugin.ui.annotation.annotations)
                end
            end)

            it("is recorded when the bookmark is toggled off", function()
                local item = { id = "n1", page = "/p[1].0" }
                local plugin = makePlugin(koreader, {})
                koreader.toggled(plugin.ui, item, -1)
                assert.are.same({ "n1" }, deleted(plugin))
            end)
        end)
    end

    it("isn't confused with a bookmark added or edited", function()
        local item = { id = "n1", page = "/p[1].0" }
        local plugin = makePlugin(KOREADER["v2024.11"], { item })
        plugin.ui:send({ item })
        -- KOReader can send a copy made for its bookmark list.
        plugin.ui:send({ { id = "n1", page = "/p[1].0" }, nb_highlights_added = 1, nb_notes_added = -1 })
        assert.are.same({}, deleted(plugin))
    end)

    it("is uploaded with one request when several are removed together", function()
        local annotations = {}
        for i = 1, 20 do annotations[i] = { id = "n" .. i, page = i } end
        local plugin = makePlugin(KOREADER["v2026.07"], annotations)
        UIManagerStub:drain()
        for i = 20, 1, -1 do plugin.ui.bookmark:removeItemByIndex(i) end
        UIManagerStub:drain()
        assert.are.equal(20, #deleted(plugin))
        assert.are.equal(1, plugin.pushed)

        plugin.ui.annotation.annotations[1] = { id = "later", page = 1 }
        plugin.ui.bookmark:removeItemByIndex(1)
        UIManagerStub:drain()
        assert.are.equal(2, plugin.pushed)
    end)

    it("isn't recorded when signed out", function()
        local plugin = makePlugin(KOREADER["v2026.07"], { { id = "n1", page = 5 } }, true)
        plugin.ui.bookmark:removeItemByIndex(1)
        assert.are.same({}, deleted(plugin))
        assert.are.equal(0, #plugin.ui.annotation.annotations)
    end)
end)
