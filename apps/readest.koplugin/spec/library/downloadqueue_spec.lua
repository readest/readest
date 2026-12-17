require("spec_helper")
local stubs = require("spec.koreader_stubs")

describe("library download queue", function()
    local queue, syncbooks, original_download, pending, calls, store, opts, saved_dialog
    local pickers, saved_chooser
    local temp_db
    before_each(function()
        temp_db = nil
        stubs.reset()
        pending, calls = {}, {}
        saved_dialog = package.loaded["ui/widget/buttondialog"]
        package.loaded["ui/widget/buttondialog"] = {
            new = function(_, o)
                o.setTitle = function(self, title) self.title = title end
                return o
            end,
        }
        pickers = {}
        saved_chooser = package.loaded["ui/widget/pathchooser"]
        package.loaded["ui/widget/pathchooser"] = {
            new = function(_, o)
                pickers[#pickers + 1] = o
                return o
            end,
        }
        syncbooks = require("library.syncbooks")
        original_download = syncbooks.downloadBook
        syncbooks.downloadBook = function(book, options, cb)
            calls[#calls + 1] = book.hash
            pending[#pending + 1] = { cb = cb, opts = options }
            return function() cb(false, "cancelled") end
        end
        store = require("library.librarystore").new({user_id = "alice"})
        opts = {settings = {user_id = "alice", library_download_dir = "/books"}, store = store}
        package.loaded["library.downloadqueue"] = nil
        queue = require("library.downloadqueue")
    end)
    after_each(function()
        if queue then queue.cancel() end
        syncbooks.downloadBook = original_download
        package.loaded["ui/widget/buttondialog"] = saved_dialog
        package.loaded["ui/widget/pathchooser"] = saved_chooser
        package.loaded["library.downloadqueue"] = nil
        store:close()
        if temp_db then
            os.remove(temp_db)
            os.remove(temp_db .. "-wal")
            os.remove(temp_db .. "-shm")
        end
    end)
    local function books()
        return {{hash = "h1", title = "One"}, {hash = "h2", title = "Two"}}
    end
    it("queues sequentially, skips duplicates, and records successes", function()
        queue.start(books(), opts)
        queue.start(books(), opts)
        assert.are.equal(0, #calls)
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
        pending[1].cb(true, "/books/one.epub")
        stubs.UIManager:drain()
        assert.same({"h1", "h2"}, calls)
        pending[2].cb(true, "/books/two.epub")
        stubs.UIManager:drain()
        assert.is_false(queue.isRunning())
        assert.are.equal(2, #store:listBooks({}))
    end)
    it("continues after failure and supports progress while its dialog is hidden", function()
        queue.start(books(), opts)
        stubs.UIManager:drain()
        local dialog = stubs.UIManager._shown[#stubs.UIManager._shown]
        dialog.buttons[1][1].callback() -- Run in background
        pending[1].opts.on_progress(1024)
        pending[1].cb(false, "download failed", 500)
        stubs.UIManager:drain()
        assert.same({"h1", "h2"}, calls)
        queue.show()
        assert.is_true(queue.isRunning())
    end)
    it("cancels the current transfer and never starts queued books", function()
        queue.start(books(), opts)
        stubs.UIManager:drain()
        queue.cancel()
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
        assert.is_false(queue.isRunning())
        assert.are.equal(0, #store:listBooks({}))
    end)
    it("opens a single completed book only when the download remains in the foreground", function()
        local opened
        opts.on_open = function(path) opened = path end
        queue.start({books()[1]}, opts)
        stubs.UIManager:drain()
        pending[1].cb(true, "/books/one.epub")
        stubs.UIManager:drain()
        assert.are.equal("/books/one.epub", opened)
    end)
    it("stops queued downloads when the account changes", function()
        queue.start(books(), opts)
        stubs.UIManager:drain()
        opts.settings.user_id = "bob"
        pending[1].cb(true, "/books/one.epub")
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
        assert.is_false(queue.isRunning())
        assert.are.equal(1, #store:listBooks({}))
    end)
    it("records a completed download for its original account after the store closes", function()
        local Store = require("library.librarystore")
        temp_db = os.tmpname()
        store:close()
        store = Store.new{user_id = "bob", db_path = temp_db}
        store:upsertBook{hash = "h1", title = "Bob's copy", cloud_present = 1}
        local bob_before = store:listBooks({})
        store:close()
        store = Store.new{user_id = "alice", db_path = temp_db}
        opts.store = store

        queue.start(books(), opts)
        stubs.UIManager:drain()
        store:close()
        opts.settings.user_id = "bob"
        pending[1].cb(true, "/books/one.epub")
        stubs.UIManager:drain()

        assert.same({"h1"}, calls)
        assert.is_false(queue.isRunning())
        assert.is_nil(opts.store.db)
        store = Store.new{user_id = "alice", db_path = temp_db}
        local alice = store:listBooks({})
        assert.are.equal(1, #alice)
        assert.are.equal("h1", alice[1].hash)
        assert.are.equal(1, alice[1].local_present)
        assert.are.equal("/books/one.epub", alice[1].file_path)
        store:close()
        store = Store.new{user_id = "bob", db_path = temp_db}
        assert.same(bob_before, store:listBooks({}))
    end)
    it("can cancel before the first transfer starts", function()
        queue.start(books(), opts)
        queue.cancel()
        stubs.UIManager:drain()
        assert.are.equal(0, #calls)
        assert.is_false(queue.isRunning())
    end)
    it("downloads to the saved folder without asking by default", function()
        queue.start(books(), opts)
        stubs.UIManager:drain()
        assert.are.equal(0, #pickers)
        assert.are.equal("/books", pending[1].opts.download_dir)
    end)
    it("asks for a folder before a new download and keeps it for the batch", function()
        opts.settings.library_ask_download_folder = true
        queue.start(books(), opts)
        stubs.UIManager:drain()
        assert.are.equal(1, #pickers)
        assert.are.equal("/books", pickers[1].path)
        assert.are.equal(0, #calls)
        assert.is_false(queue.isRunning())
        pickers[1].onConfirm("/series/one")
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
        assert.are.equal("/series/one", pending[1].opts.download_dir)
        queue.start({{hash = "h3", title = "Three"}}, opts)
        pending[1].cb(true, "/series/one/one.epub")
        stubs.UIManager:drain()
        pending[2].cb(true, "/series/one/two.epub")
        stubs.UIManager:drain()
        assert.same({"h1", "h2", "h3"}, calls)
        assert.are.equal("/series/one", pending[3].opts.download_dir)
        assert.are.equal(1, #pickers)
    end)
    it("opens the next picker at the folder chosen last and keeps the saved folder", function()
        opts.settings.library_ask_download_folder = true
        queue.start({books()[1]}, opts)
        pickers[1].onConfirm("/series/one")
        stubs.UIManager:drain()
        pending[1].cb(true, "/series/one/one.epub")
        stubs.UIManager:drain()
        assert.is_false(queue.isRunning())
        queue.start({books()[2]}, opts)
        assert.are.equal(2, #pickers)
        assert.are.equal("/series/one", pickers[2].path)
        assert.are.equal("/books", opts.settings.library_download_dir)
        local saved = G_reader_settings:readSetting("readest_sync")
        assert.are.equal("/series/one", saved.library_last_download_dir)
        assert.are.equal("/books", saved.library_download_dir)
    end)
    it("downloads nothing when the folder picker is dismissed", function()
        opts.settings.library_ask_download_folder = true
        queue.start(books(), opts)
        stubs.UIManager:drain()
        assert.are.equal(1, #pickers)
        assert.are.equal(0, #calls)
        assert.is_false(queue.isRunning())
    end)
    it("asks for a folder even with no saved or Home folder", function()
        opts.settings.library_ask_download_folder = true
        opts.settings.library_download_dir = nil
        queue.start(books(), opts)
        assert.are.equal(1, #pickers)
        assert.are.equal(require("datastorage"):getDataDir(), pickers[1].path)
        pickers[1].onConfirm("/series/one")
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
    end)
    it("adds a book requested while the folder picker is open to that choice", function()
        opts.settings.library_ask_download_folder = true
        queue.start({books()[1]}, opts)
        queue.start({books()[2]}, opts)
        assert.are.equal(1, #pickers)
        pickers[1].onConfirm("/series/one")
        stubs.UIManager:drain()
        assert.same({"h1"}, calls)
        pending[1].cb(true, "/series/one/one.epub")
        stubs.UIManager:drain()
        assert.same({"h1", "h2"}, calls)
        assert.are.equal("/series/one", pending[2].opts.download_dir)
    end)
    it("drops the books waiting on a dismissed picker and asks again next time", function()
        opts.settings.library_ask_download_folder = true
        queue.start({books()[1]}, opts)
        queue.start({books()[2]}, opts)
        pickers[1].close_callback()
        stubs.UIManager:drain()
        assert.are.equal(0, #calls)
        queue.start({{hash = "h3", title = "Three"}}, opts)
        assert.are.equal(2, #pickers)
        pickers[2].onConfirm("/series/three")
        stubs.UIManager:drain()
        assert.same({"h3"}, calls)
    end)
    it("adds a book to a running queue with no saved or Home folder", function()
        opts.settings.library_ask_download_folder = true
        opts.settings.library_download_dir = nil
        queue.start({books()[1]}, opts)
        pickers[1].onConfirm("/series/one")
        stubs.UIManager:drain()
        local shown = #stubs.UIManager._shown
        queue.start({books()[2]}, opts)
        assert.are.equal(1, #pickers)
        assert.are.equal(shown, #stubs.UIManager._shown) -- no "Set Home folder" message
        pending[1].cb(true, "/series/one/one.epub")
        stubs.UIManager:drain()
        assert.same({"h1", "h2"}, calls)
        assert.are.equal("/series/one", pending[2].opts.download_dir)
    end)
    it("does not auto-open a completed book after choosing background", function()
        local opened = false
        opts.on_open = function() opened = true end
        queue.start({books()[1]}, opts)
        stubs.UIManager:drain()
        stubs.UIManager._shown[1].buttons[1][1].callback()
        pending[1].cb(true, "/books/one.epub")
        stubs.UIManager:drain()
        assert.is_false(opened)
    end)
end)
