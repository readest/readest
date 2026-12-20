-- main_notes_push_spec.lua
-- KOReader announces every changed note by itself, and so does a pull for every
-- note it adds. Each push is a request in a process of its own.

require("spec_helper")
local stubs = require("spec.koreader_stubs")
local ReadestSync = require("main")

describe("ReadestSync:onAnnotationsModified", function()
    before_each(function() stubs.reset() end)

    it("uploads all the notes changed at once with one request", function()
        local plugin = stubs.makePullPlugin(ReadestSync, { auto_sync = true, access_token = "tok", document = {} })
        local pushed = 0
        plugin.pushBookNotes = function() pushed = pushed + 1 end
        for i = 1, 30 do plugin:onAnnotationsModified({ { id = "n" .. i, page = i }, index_modified = i }) end
        stubs.UIManager:drain()
        assert.are.equal(1, pushed)

        plugin:onAnnotationsModified({ { id = "later", page = 31 }, index_modified = 31 })
        stubs.UIManager:drain()
        assert.are.equal(2, pushed)
    end)
end)
