__license__ = 'AGPL v3'
__copyright__ = '2026, Bilingify LLC'

"""Background push worker: one QThread, one book at a time, rows sent in batches."""

import io
import os
import shutil
import tempfile
import time
import traceback
from collections import namedtuple
from itertools import chain

from qt.core import QThread, pyqtSignal

from calibre_plugins.readest.api import (
    AuthRequiredError,
    QuotaExceededError,
    RateLimitedError,
    partial_md5,
    partial_md5_bytes,
)
from calibre_plugins.readest.wire import (
    EXTS,
    PLAN_MARKS,
    book_file_name,
    build_wire_book,
    calibre_columns,
    carry_config,
    cloud_book_hashes,
    cover_file_name,
    index_rows_by_uuid,
    merge_for_push,
    ms_to_iso,
    pick_format,
    pick_server_row,
    plan_push,
    should_bulk_list,
    tombstone_record,
)

try:
    load_translations()
except NameError:
    pass

STATUS_LABELS = {
    'uploaded': _('Uploaded'),
    'replaced': _('Replaced'),
    'updated': _('Updated'),
    'skipped': _('Up to date'),
    'failed': _('Failed'),
}
PUSH_ORDER = ('uploaded', 'replaced', 'updated', 'skipped', 'failed')

# The summary line gives each status its own plural message, so translators
# control agreement and word order.
PUSH_SUMMARY = {
    'uploaded': lambda n: ngettext('%d uploaded', '%d uploaded', n) % n,
    'replaced': lambda n: ngettext('%d replaced', '%d replaced', n) % n,
    'updated': lambda n: ngettext('%d updated', '%d updated', n) % n,
    'skipped': lambda n: ngettext('%d up to date', '%d up to date', n) % n,
    'failed': lambda n: ngettext('%d failed', '%d failed', n) % n,
}

# A status check reports plan_push's actions verbatim, so its keys are the
# plan names rather than the past-tense push outcomes.
CHECK_LABELS = {
    'skip': _('In Readest'),
    'update': _('Metadata differs'),
    'replace': _('Out of date'),
    'new': _('Not in Readest'),
    'failed': _('Failed'),
}
CHECK_ORDER = ('skip', 'update', 'replace', 'new', 'failed')

CHECK_SUMMARY = {
    'skip': lambda n: ngettext('%d in Readest', '%d in Readest', n) % n,
    'update': lambda n: ngettext('%d metadata differs', '%d metadata differs', n) % n,
    'replace': lambda n: ngettext('%d out of date', '%d out of date', n) % n,
    'new': lambda n: ngettext('%d not in Readest', '%d not in Readest', n) % n,
    'failed': PUSH_SUMMARY['failed'],
}

# Every push outcome except a failure leaves the book present in the cloud.
PUSHED_MARK = PLAN_MARKS['skip']

# Rows of finished books go out together, in a request every
# PUSH_INTERVAL_SECONDS or for every PUSH_BATCH books, the number the server
# handles at once. A book that takes longer to upload is saved right away.
PUSH_BATCH = 100
PUSH_INTERVAL_SECONDS = 3

# Every remaining book would fail the same way, so these end the run.
STOP_ERRORS = (QuotaExceededError, RateLimitedError, AuthRequiredError)

# How the server answers a request with a row it can't store, or one that is too
# large. Such a request is halved until only the book at fault fails.
SPLIT_STATUSES = (413, 500)

_PendingPush = namedtuple('_PendingPush', 'book_id status records uuid replaced_hash config')

_BookPlan = namedtuple(
    '_BookPlan',
    'mi fmt path source_hash cover_bytes cover_hash now_ms wire uuid server_row plan',
)


def _user_metadata(mi):
    # mi.get() evaluates composite columns, which the raw '#value#' may not hold.
    user_metadata = {}
    for key in mi.custom_field_keys():
        try:
            fm = dict(mi.get_user_metadata(key, make_copy=False) or {})
            fm['#value#'] = mi.get(key)
            fm['#extra#'] = mi.get_extra(key)
        except Exception:
            continue
        user_metadata[key] = fm
    return user_metadata


def _book_dict(mi, include_custom_columns, source_hash):
    pubdate = getattr(mi, 'pubdate', None)
    # calibre uses year-101 dates as "undefined".
    if pubdate is not None and getattr(pubdate, 'year', 0) < 1000:
        pubdate = None
    return {
        'title': mi.title,
        'authors': [a for a in (mi.authors or []) if a],
        'languages': list(mi.languages or []),
        'publisher': mi.publisher,
        'pubdate': pubdate.isoformat() if pubdate else None,
        'comments': mi.comments,
        'tags': sorted(mi.tags or []),
        'series': mi.series,
        'series_index': mi.series_index if mi.series else None,
        'uuid': getattr(mi, 'uuid', None),
        'isbn': (mi.get_identifiers() or {}).get('isbn'),
        'custom_columns': calibre_columns(_user_metadata(mi)) if include_custom_columns else None,
        'source_hash': source_hash,
    }


def _embed_metadata_copy(path, mi, fmt):
    """Copy the library file to a temp path and embed `mi` into it.

    The library file itself is never touched. Formats without a metadata
    writer (or a failing writer) fall back to the unmodified copy.
    """
    fd, tmp = tempfile.mkstemp(suffix='.' + EXTS[fmt], prefix='readest-')
    os.close(fd)
    shutil.copyfile(path, tmp)
    try:
        from calibre.ebooks.metadata.meta import set_metadata

        with open(tmp, 'r+b') as stream:
            set_metadata(stream, mi, EXTS[fmt])
    except Exception:
        traceback.print_exc()
    return tmp


class _CloudWorker(QThread):
    """Pulls the cloud state once, then classifies each selected book.

    `PushWorker` acts on the plan; `StatusWorker` only reports it.
    """

    progress = pyqtSignal(int, int)  # done, total
    book_status = pyqtSignal(int, str, str)  # book_id, status key, detail
    done = pyqtSignal(bool, str)  # ok, message

    def __init__(self, parent, db, book_ids, client, include_custom_columns):
        QThread.__init__(self, parent)
        self.db = db  # calibre new_api (thread-safe)
        self.book_ids = list(book_ids)
        self.client = client
        self.include_custom_columns = include_custom_columns
        self.canceled = False
        self.marks = {}  # book_id -> calibre mark label
        self.cloud_hashes = None  # whole-account listing, when it is worth paging
        self._blob_cache = {}  # book_hash -> in storage? (per-book fallback)

    def cancel(self):
        self.canceled = True

    def _load_cloud_state(self):
        """Server rows + storage listing. Returns an error message, or None."""
        try:
            rows = [r for r in self.client.pull_books() if r.get('book_hash')]
        except AuthRequiredError as err:
            return _('Please log in to Readest first. (%s)') % err
        except RateLimitedError as err:
            return str(err)
        except Exception as err:
            return _('Could not reach Readest: %s') % err
        self.by_hash = {r['book_hash']: r for r in rows}
        self.by_uuid = index_rows_by_uuid(rows)
        self.cloud_hashes = self._bulk_listing()
        return None

    def _bulk_listing(self):
        """Every book hash in storage, or None to look them up one at a time.

        Paging the whole listing costs a request per page whatever the
        selection size, so for a handful of books it is far cheaper to ask
        about just those. Page 1 tells us how long the listing is, and we need
        it anyway when we do go on to page the rest.
        """
        try:
            files, total_pages = self.client.list_files_page(1)
            if not should_bulk_list(total_pages, len(self.book_ids)):
                return None
            for page in range(2, total_pages + 1):
                if self.canceled:
                    return None
                more, _ = self.client.list_files_page(page)
                files.extend(more)
            return cloud_book_hashes(files)
        except Exception:
            # Fall back to per-book lookups, which degrade on their own.
            traceback.print_exc()
            return None

    def _blob_present(self, book_hash):
        """Whether this book's file is really in cloud storage."""
        if self.cloud_hashes is not None:
            return book_hash in self.cloud_hashes
        if book_hash not in self._blob_cache:
            try:
                self._blob_cache[book_hash] = book_hash in cloud_book_hashes(
                    self.client.list_files(book_hash)
                )
            except Exception:
                # Without an answer we can only trust uploaded_at, which is
                # what the plugin did before. The run goes on.
                traceback.print_exc()
                self._blob_cache[book_hash] = True
        return self._blob_cache[book_hash]

    def _plan_for(self, book_id):
        """(_BookPlan, '') for one book, or (None, reason) when it cannot be pushed."""
        mi = self.db.get_metadata(book_id)
        fmt = pick_format(self.db.formats(book_id))
        if fmt is None:
            return None, _('No Readest-supported format (EPUB, PDF, ...)')
        path = self.db.format_abspath(book_id, fmt)
        if not path or not os.path.exists(path):
            return None, _('Book file is missing from the calibre library')

        source_hash = partial_md5(path)
        cover_bytes = self.db.cover(book_id)
        cover_hash = partial_md5_bytes(cover_bytes) if cover_bytes else None

        now_ms = int(time.time() * 1000)
        book = _book_dict(mi, self.include_custom_columns, source_hash)
        wire = build_wire_book(book, source_hash, fmt, now_ms)
        uuid = (book.get('uuid') or '').lower()
        server_row = pick_server_row(
            self.by_hash.get(source_hash), self.by_uuid.get(uuid) if uuid else None
        )
        plan = plan_push(server_row, wire, cover_hash, source_hash, self._blob_present)
        return (
            _BookPlan(
                mi, fmt, path, source_hash, cover_bytes, cover_hash,
                now_ms, wire, uuid, server_row, plan,
            ),
            '',
        )

    def _summary(self, counts, summary, order, empty):
        parts = ', '.join(summary[key](counts[key]) for key in order if key in counts)
        return parts or empty


def _stop_message(err):
    if isinstance(err, QuotaExceededError):
        return _('Readest storage quota exceeded — push stopped.')
    if isinstance(err, AuthRequiredError):
        return _('Session expired — please log in again.')
    return str(err)


class PushWorker(_CloudWorker):
    def run(self):
        error = self._load_cloud_state()
        if error:
            self.done.emit(False, error)
            return

        self.counts = {}
        self.pending = []  # _PendingPush of the books whose rows are not sent yet
        self.pending_keys = set()
        self.last_sent = time.monotonic()
        stop = None
        try:
            for book_id in self.book_ids:
                if self.canceled:
                    stop = _('Canceled.')
                    break
                self._push_book(book_id)
                if (
                    len(self.pending) >= PUSH_BATCH
                    or time.monotonic() - self.last_sent >= PUSH_INTERVAL_SECONDS
                ):
                    self._send_pending()
        except STOP_ERRORS as err:
            stop = _stop_message(err)
        try:
            # Their files are uploaded, so save these rows however the run ended.
            self._send_pending()
        except STOP_ERRORS as err:
            stop = stop or _stop_message(err)

        if stop:
            self.done.emit(False, stop)
            return
        self.done.emit(
            'failed' not in self.counts,
            self._summary(self.counts, PUSH_SUMMARY, PUSH_ORDER, _('Nothing to push.')),
        )

    def _report(self, book_id, status, detail=''):
        self.counts[status] = self.counts.get(status, 0) + 1
        if status != 'failed':
            # Whatever the outcome, the book is now in the cloud, so keep
            # any marks a previous status check left from going stale.
            self.marks[book_id] = PUSHED_MARK
        self.book_status.emit(book_id, status, detail)
        self.progress.emit(sum(self.counts.values()), len(self.book_ids))

    def _push_book(self, book_id):
        try:
            ctx, reason = self._plan_for(book_id)
            if ctx and not self.pending_keys.isdisjoint(self._keys(ctx)):
                # Another calibre entry of a book whose row is waiting. Plan it
                # on the saved row; the server also refuses a request that
                # holds the same book twice.
                self._send_pending()
                ctx, reason = self._plan_for(book_id)
            if ctx is None:
                self._report(book_id, 'failed', reason)
            elif ctx.plan['action'] == 'skip':
                self._report(book_id, 'skipped')
            else:
                push = self._prepare(book_id, ctx)
                self.pending.append(push)
                self.pending_keys.update(self._keys(ctx), (r['hash'] for r in push.records))
        except STOP_ERRORS as err:
            self._report(book_id, 'failed', str(err))
            raise
        except Exception as err:
            traceback.print_exc()
            self._report(book_id, 'failed', str(err))

    @staticmethod
    def _keys(ctx):
        """What another calibre entry of the same book would share with this one."""
        row_hash = ctx.server_row and ctx.server_row['book_hash']
        return {key for key in (ctx.source_hash, ctx.uuid, row_hash) if key}

    def _send_pending(self):
        pending, self.pending, self.pending_keys = self.pending, [], set()
        if pending:
            self._send(pending)
            self.last_sent = time.monotonic()

    def _send(self, pending):
        """Pushes the rows of these books in one request, then reports each book."""
        batches = [pending]
        while batches:
            batch = batches.pop(0)
            configs = [push.config for push in batch if push.config]
            try:
                # The positions first: a book whose new row is saved is skipped
                # by the next push, which could not make up for a lost one.
                if configs:
                    self.client.push_configs(configs)
                self.client.push_books([record for push in batch for record in push.records])
            except STOP_ERRORS as err:
                for push in chain(batch, *batches):
                    self._report(push.book_id, 'failed', str(err))
                raise
            except Exception as err:
                if getattr(err, 'status', None) in SPLIT_STATUSES and len(batch) > 1:
                    middle = len(batch) // 2
                    batches[:0] = [batch[:middle], batch[middle:]]
                    continue
                traceback.print_exc()
                for push in batch:
                    self._report(push.book_id, 'failed', str(err))
                continue
            for push in batch:
                if push.replaced_hash:
                    self._delete_cloud_files(push.replaced_hash)
                self._remember(push.records[0], push.uuid)
                self._report(push.book_id, push.status)

    def _upload(self, file_name, fileobj, size, book_hash):
        upload = self.client.get_upload_url(file_name, size, book_hash)
        self.client.put_file(upload['uploadUrl'], fileobj, size)

    def _upload_cover(self, book_hash, cover_bytes):
        self._upload(cover_file_name(book_hash), io.BytesIO(cover_bytes), len(cover_bytes), book_hash)

    def _delete_cloud_files(self, book_hash):
        # Best-effort quota reclaim for a replaced book, mirroring the
        # koplugin's deleteCloudFiles: list to learn exact keys, then DELETE.
        try:
            for record in self.client.list_files(book_hash):
                if record.get('file_key'):
                    self.client.delete_file(record['file_key'])
        except Exception:
            traceback.print_exc()

    def _remember(self, record, uuid):
        # Keep the lookup maps current so a duplicate calibre entry later in
        # this run resolves to what we just pushed.
        row = {
            'book_hash': record['hash'],
            'title': record['title'],
            'author': record['author'],
            'tags': record.get('tags'),
            'metadata': record['metadata'],
            'uploaded_at': ms_to_iso(record.get('uploadedAt')),
            'cover_hash': record.get('coverHash'),
        }
        self.by_hash[record['hash']] = row
        if uuid:
            self.by_uuid[uuid] = row
        # We just uploaded it, so don't go asking storage about it again.
        self._blob_cache[record['hash']] = True
        if self.cloud_hashes is not None:
            self.cloud_hashes.add(record['hash'])

    def _prepare(self, book_id, ctx):
        """Uploads what the plan asks for. Returns the rows left to push."""
        wire, server_row, now_ms, plan = ctx.wire, ctx.server_row, ctx.now_ms, ctx.plan
        cover_bytes, cover_hash = ctx.cover_bytes, ctx.cover_hash
        pushed_cover = plan['upload_cover'] and cover_bytes

        if plan['action'] in ('new', 'replace'):
            blob_path = _embed_metadata_copy(ctx.path, ctx.mi, ctx.fmt)
            try:
                blob_hash = partial_md5(blob_path)
                wire['hash'] = wire['bookHash'] = blob_hash
                replaced_hash = config = None
                if server_row is not None and server_row['book_hash'] != blob_hash:
                    replaced_hash = server_row['book_hash']
                    # Before the upload: a book that fails here is left as it is.
                    if server_row.get('progress'):
                        row = self.client.pull_config(replaced_hash)
                        config = row and carry_config(row, wire)
                size = os.path.getsize(blob_path)
                with open(blob_path, 'rb') as f:
                    self._upload(book_file_name(blob_hash, ctx.fmt), f, size, blob_hash)
            finally:
                try:
                    os.unlink(blob_path)
                except OSError:
                    pass
            if pushed_cover:
                self._upload_cover(blob_hash, cover_bytes)
            records = [
                merge_for_push(
                    wire,
                    server_row,
                    now_ms,
                    uploaded_at_ms=now_ms,
                    cover_hash=cover_hash if pushed_cover else None,
                )
            ]
            if replaced_hash:
                records.append(tombstone_record(server_row, now_ms))
            status = 'replaced' if plan['action'] == 'replace' else 'uploaded'
            return _PendingPush(book_id, status, records, ctx.uuid, replaced_hash, config)

        # action == 'update': the cloud file is current, only the row (and
        # possibly the cover) changed. Keep the row's hash namespace.
        wire['hash'] = wire['bookHash'] = server_row['book_hash']
        if pushed_cover:
            self._upload_cover(server_row['book_hash'], cover_bytes)
        record = merge_for_push(
            wire, server_row, now_ms, cover_hash=cover_hash if pushed_cover else None
        )
        return _PendingPush(book_id, 'updated', [record], ctx.uuid, None, None)


class StatusWorker(_CloudWorker):
    """Plans every selected book without uploading, and marks the results."""

    def run(self):
        error = self._load_cloud_state()
        if error:
            self.done.emit(False, error)
            return

        counts = {}
        for index, book_id in enumerate(self.book_ids):
            if self.canceled:
                self.done.emit(False, _('Canceled.'))
                return
            try:
                ctx, reason = self._plan_for(book_id)
                status, detail = (ctx.plan['action'], '') if ctx else ('failed', reason)
            except Exception as err:
                traceback.print_exc()
                status, detail = 'failed', str(err)
            if status in PLAN_MARKS:
                self.marks[book_id] = PLAN_MARKS[status]
            counts[status] = counts.get(status, 0) + 1
            self.book_status.emit(book_id, status, detail)
            self.progress.emit(index + 1, len(self.book_ids))

        self.done.emit(
            'failed' not in counts,
            self._summary(counts, CHECK_SUMMARY, CHECK_ORDER, _('Nothing to check.')),
        )
