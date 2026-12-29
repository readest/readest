import builtins
import importlib
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

import api  # noqa: E402
import wire  # noqa: E402


class FakeSignal:
    def __init__(self, *_types):
        pass

    def __set_name__(self, _owner, name):
        self.name = name

    def __get__(self, worker, _owner):
        return types.SimpleNamespace(
            emit=lambda *args: worker.__dict__.setdefault('emitted', []).append((self.name, *args))
        )


def load_worker():
    """worker.py with stand-ins for Qt and for calibre's plugin namespace."""
    core = types.ModuleType('qt.core')
    core.QThread = type('QThread', (), {'__init__': lambda self, parent: None})
    core.pyqtSignal = FakeSignal
    modules = {
        'qt': types.ModuleType('qt'),
        'qt.core': core,
        'calibre_plugins': types.ModuleType('calibre_plugins'),
        'calibre_plugins.readest': types.ModuleType('calibre_plugins.readest'),
        'calibre_plugins.readest.api': api,
        'calibre_plugins.readest.wire': wire,
    }
    texts = {'_': lambda text: text, 'ngettext': lambda one, many, n: one if n == 1 else many}
    missing = {name: text for name, text in texts.items() if not hasattr(builtins, name)}
    for name, text in missing.items():
        setattr(builtins, name, text)
    with mock.patch.dict(sys.modules, modules):
        return importlib.import_module('worker')


worker = load_worker()


class FakeMetadata:
    publisher = pubdate = comments = series = series_index = None
    languages = tags = ()

    def __init__(self, title, uuid):
        self.title, self.authors, self.uuid = title, ['Author'], uuid

    def get_identifiers(self):
        return {}


class FakeLibrary:
    """calibre's new_api over {book_id: (title, uuid, path)}."""

    def __init__(self, books):
        self.books = books

    def get_metadata(self, book_id):
        return FakeMetadata(*self.books[book_id][:2])

    def formats(self, _book_id):
        return ('TXT',)

    def format_abspath(self, book_id, _fmt):
        return self.books[book_id][2]

    def cover(self, _book_id):
        return None


class FakeCloud:
    """The routes the worker calls. Like the server, one bad row fails a request."""

    def __init__(self, rows=()):
        self.rows = {row['book_hash']: row for row in rows}
        self.pushes = []
        self.deleted = []
        self.stored_configs = {}
        self.pushed_configs = []
        self.config_error = None
        self.bad_titles = set()
        self.push_error = None
        self.quota_after = None
        self.uploads = 0

    def pull_books(self):
        return list(self.rows.values())

    def list_files_page(self, _page):
        return [], 1000  # too long to list: look books up one at a time

    def list_files(self, book_hash):
        return [{'file_key': 'u/%s/%s/%s.txt' % (wire.CLOUD_BOOKS_SUBDIR, book_hash, book_hash)}]

    def get_upload_url(self, _name, _size, _book_hash):
        if self.quota_after is not None and self.uploads >= self.quota_after:
            raise api.QuotaExceededError('Insufficient storage quota', 403)
        self.uploads += 1
        return {'uploadUrl': 'https://upload'}

    def put_file(self, _url, _file, _size):
        pass

    def delete_file(self, key):
        self.deleted.append(key)

    def pull_config(self, book_hash):
        return self.stored_configs.get(book_hash)

    def push_configs(self, configs):
        if self.config_error:
            raise self.config_error
        self.pushed_configs.extend(configs)

    def push_books(self, records):
        self.pushes.append([r['title'] for r in records])
        if self.push_error:
            raise self.push_error
        hashes = [r['hash'] for r in records]
        if len(set(hashes)) < len(hashes):
            raise api.ReadestAPIError('ON CONFLICT DO UPDATE cannot affect row a second time', 500)
        if self.bad_titles & {r['title'] for r in records}:
            raise api.ReadestAPIError('unsupported Unicode escape sequence', 500)


class PushWorkerTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.now = 0.0
        clock = mock.patch.object(worker.time, 'monotonic', lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    def file(self, name):
        path = os.path.join(self.dir.name, name + '.txt')
        if not os.path.exists(path):
            with open(path, 'w') as f:
                f.write('text of ' + name)
        return path

    def pushed(self, count):
        """A library that is in the cloud, with every title edited since."""
        books, rows = {}, []
        for i in range(1, count + 1):
            path, uuid = self.file('b%d' % i), 'uuid-%d' % i
            books[i] = ('New %d' % i, uuid, path)
            book_hash = api.partial_md5(path)
            rows.append(
                {
                    'book_hash': book_hash,
                    'title': 'Old %d' % i,
                    'author': 'Author',
                    'metadata': {'identifier': 'urn:uuid:' + uuid, 'calibreSourceHash': book_hash},
                    'uploaded_at': '2026-01-01T00:00:00Z',
                }
            )
        return books, rows

    def run_worker(self, books, cloud, ids=None):
        push = worker.PushWorker(None, FakeLibrary(books), ids or list(books), cloud, False)
        push.run()
        self.statuses = {e[1]: e[2] for e in push.emitted if e[0] == 'book_status'}
        self.reports = [e[1] for e in push.emitted if e[0] == 'book_status']
        self.done = [e[1:] for e in push.emitted if e[0] == 'done']
        self.progress = [e[1:] for e in push.emitted if e[0] == 'progress']
        return push

    def test_pushes_edited_books_100_at_a_time(self):
        books, rows = self.pushed(250)
        cloud = FakeCloud(rows)
        push = self.run_worker(books, cloud)
        self.assertEqual([len(p) for p in cloud.pushes], [100, 100, 50])
        self.assertEqual(set(self.statuses.values()), {'updated'})
        self.assertEqual(self.done, [(True, '250 updated')])
        self.assertEqual(self.progress[-1], (250, 250))
        self.assertEqual(len(push.marks), 250)

    def test_saves_an_uploaded_book_within_seconds(self):
        books = {i: ('T%d' % i, 'uuid-%d' % i, self.file('n%d' % i)) for i in (1, 2, 3)}
        cloud = FakeCloud()

        def slow_upload(_url, _file, _size):
            self.now += worker.PUSH_INTERVAL_SECONDS

        cloud.put_file = slow_upload
        self.run_worker(books, cloud)
        self.assertEqual(cloud.pushes, [['T1'], ['T2'], ['T3']])

    def test_never_sends_a_book_twice_in_one_request(self):
        books, rows = self.pushed(2)
        books[3] = ('Copy', 'uuid-1', books[1][2])  # a second calibre entry of book 1
        cloud = FakeCloud(rows)
        self.run_worker(books, cloud)
        self.assertEqual(cloud.pushes, [['New 1', 'New 2'], ['Copy']])
        self.assertEqual(self.statuses, {1: 'updated', 2: 'updated', 3: 'updated'})

    def test_a_bad_row_fails_only_its_own_book(self):
        books, rows = self.pushed(20)
        cloud = FakeCloud(rows)
        cloud.bad_titles = {'New 7'}
        push = self.run_worker(books, cloud)
        self.assertEqual([i for i, s in self.statuses.items() if s == 'failed'], [7])
        self.assertEqual(self.done, [(False, '19 updated, 1 failed')])
        self.assertNotIn(7, push.marks)
        self.assertLess(len(cloud.pushes), 12)

    def test_does_not_repeat_a_push_that_got_no_answer(self):
        books, rows = self.pushed(5)
        cloud = FakeCloud(rows)
        cloud.push_error = OSError('timed out')
        self.run_worker(books, cloud)
        self.assertEqual(len(cloud.pushes), 1)
        self.assertEqual(self.done, [(False, '5 failed')])

    def test_does_not_split_a_push_when_the_server_is_down(self):
        books, rows = self.pushed(100)
        for status in (502, 503, 504):
            cloud = FakeCloud(rows)
            cloud.push_error = api.ReadestAPIError('Gateway Timeout', status)
            self.run_worker(books, cloud)
            self.assertEqual(len(cloud.pushes), 1)
            self.assertEqual(self.done, [(False, '100 failed')])

    def test_reports_every_book_when_throttled_while_splitting(self):
        books, rows = self.pushed(8)
        cloud = FakeCloud(rows)
        errors = [
            api.ReadestAPIError('unsupported Unicode escape sequence', 500),
            api.RateLimitedError('Try again after 12:00.', 429, 60),
        ]

        def push(records):
            cloud.pushes.append(records)
            raise errors.pop(0)

        cloud.push_books = push
        self.run_worker(books, cloud)
        self.assertEqual(len(cloud.pushes), 2)
        self.assertEqual(sorted(self.reports), list(range(1, 9)))
        self.assertEqual(set(self.statuses.values()), {'failed'})
        self.assertEqual(self.done, [(False, 'Try again after 12:00.')])

    def test_stops_when_throttled(self):
        books, rows = self.pushed(150)
        cloud = FakeCloud(rows)
        cloud.push_error = api.RateLimitedError('Try again after 12:00.', 429, 60)
        self.run_worker(books, cloud)
        self.assertEqual(len(cloud.pushes), 1)
        self.assertEqual(self.done, [(False, 'Try again after 12:00.')])
        self.assertEqual(set(self.statuses.values()), {'failed'})
        self.assertEqual(len(self.reports), len(set(self.reports)))

    def test_saves_the_uploaded_books_before_it_stops(self):
        books = {i: ('T%d' % i, 'uuid-%d' % i, self.file('n%d' % i)) for i in (1, 2, 3, 4)}
        cloud = FakeCloud()
        cloud.quota_after = 2
        self.run_worker(books, cloud)
        self.assertEqual(cloud.pushes, [['T1', 'T2']])
        self.assertEqual(self.statuses, {1: 'uploaded', 2: 'uploaded', 3: 'failed'})
        self.assertEqual(self.done, [(False, 'Readest storage quota exceeded — push stopped.')])

    def test_saves_the_uploaded_books_when_canceled(self):
        books = {i: ('T%d' % i, 'uuid-%d' % i, self.file('n%d' % i)) for i in (1, 2, 3)}
        cloud = FakeCloud()
        push = worker.PushWorker(None, FakeLibrary(books), list(books), cloud, False)
        cloud.put_file = lambda *_args: push.cancel()
        push.run()
        self.assertEqual(cloud.pushes, [['T1']])
        self.assertEqual(push.emitted[-1], ('done', False, 'Canceled.'))

    def test_deletes_a_replaced_file_only_after_its_row_is_saved(self):
        books, rows = self.pushed(1)
        rows[0]['book_hash'] = 'old-hash'
        rows[0]['metadata']['calibreSourceHash'] = 'an older file'
        cloud = FakeCloud(rows)
        cloud.push_error = api.ReadestAPIError('Server error', 500)
        self.run_worker(books, cloud)
        self.assertEqual((self.statuses, cloud.deleted), ({1: 'failed'}, []))
        cloud.push_error = None
        self.run_worker(books, cloud)
        self.assertEqual(self.statuses, {1: 'replaced'})
        self.assertEqual(cloud.deleted, ['u/Readest/Books/old-hash/old-hash.txt'])

    def replaced(self, progress):
        books, rows = self.pushed(1)
        rows[0]['book_hash'] = 'old-hash'
        rows[0]['metadata']['calibreSourceHash'] = 'an older file'
        rows[0]['progress'] = progress
        return books, FakeCloud(rows)

    def test_a_replaced_book_keeps_its_reading_position(self):
        books, cloud = self.replaced([12, 40])
        cloud.stored_configs['old-hash'] = {
            'book_hash': 'old-hash',
            'location': 'epubcfi(/6/8!/4/2/6)',
            'updated_at': '2026-01-02T00:00:00Z',
        }
        self.run_worker(books, cloud)
        self.assertEqual(self.statuses, {1: 'replaced'})
        self.assertEqual(
            [(c['bookHash'], c['location']) for c in cloud.pushed_configs],
            [(api.partial_md5(books[1][2]), 'epubcfi(/6/8!/4/2/6)')],
        )

    def test_does_not_replace_a_book_whose_position_was_not_saved(self):
        # The next push skips a book whose new row is saved, so it would never
        # hand the position over.
        books, cloud = self.replaced([12, 40])
        cloud.stored_configs['old-hash'] = {'updated_at': '2026-01-02T00:00:00Z'}
        cloud.config_error = api.ReadestAPIError('Server error', 500)
        self.run_worker(books, cloud)
        self.assertEqual((self.statuses, cloud.pushes, cloud.deleted), ({1: 'failed'}, [], []))

    def test_looks_up_the_position_of_books_that_were_read_only(self):
        books, cloud = self.replaced(None)
        cloud.pull_config = lambda _hash: self.fail('looked up a book nobody opened')
        self.run_worker(books, cloud)
        self.assertEqual((self.statuses, cloud.pushed_configs), ({1: 'replaced'}, []))

    def test_does_not_replace_a_book_whose_position_cannot_be_read(self):
        books, cloud = self.replaced([12, 40])

        def fail(_hash):
            raise api.ReadestAPIError('Server error', 500)

        cloud.pull_config = fail
        self.run_worker(books, cloud)
        self.assertEqual(self.statuses, {1: 'failed'})
        self.assertEqual((cloud.uploads, cloud.pushes, cloud.deleted), (0, [], []))


if __name__ == '__main__':
    unittest.main()
