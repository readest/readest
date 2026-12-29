import io
import json
import os
import sys
import time
import unittest
from unittest import mock
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

from api import (  # noqa: E402
    LIST_PAGE_SIZE,
    AuthRequiredError,
    QuotaExceededError,
    ReadestAPIError,
    ReadestClient,
)

API_BASE = 'https://web.example.com/api'
SUPABASE = 'https://sb.example.com'
ANON_KEY = 'anon-key'


class FakeTransport:
    """Records requests; replies from a queue of (status, json_body) tuples."""

    def __init__(self):
        self.requests = []
        self.responses = []

    def queue(self, status, body):
        self.responses.append((status, body))

    def __call__(self, request, timeout):
        data = request.data
        if hasattr(data, 'read'):
            data = data.read()
        self.requests.append(
            {
                'method': request.get_method(),
                'url': request.full_url,
                'headers': {k.lower(): v for k, v in request.header_items()},
                'body': data,
            }
        )
        status, body = self.responses.pop(0)
        payload = body if isinstance(body, bytes) else json.dumps(body).encode('utf-8')
        return status, payload


def make_client(transport, tokens=None, saved=None):
    def on_tokens(t):
        if saved is not None:
            saved.append(t)

    return ReadestClient(
        api_base=API_BASE,
        supabase_url=SUPABASE,
        anon_key=ANON_KEY,
        tokens=tokens,
        on_tokens=on_tokens,
        transport=transport,
    )


def valid_tokens(expires_in=3600):
    return {
        'access_token': 'at',
        'refresh_token': 'rt',
        'expires_at': int(time.time()) + expires_in,
        'expires_in': expires_in,
    }


class SignInTest(unittest.TestCase):
    def test_password_sign_in_stores_tokens(self):
        transport = FakeTransport()
        saved = []
        transport.queue(
            200,
            {
                'access_token': 'new-at',
                'refresh_token': 'new-rt',
                'expires_at': 1234,
                'expires_in': 3600,
                'user': {'id': 'u1', 'email': 'a@b.c'},
            },
        )
        client = make_client(transport, saved=saved)
        user = client.sign_in_password('a@b.c', 'pw')

        req = transport.requests[0]
        self.assertEqual(req['method'], 'POST')
        self.assertEqual(req['url'], f'{SUPABASE}/auth/v1/token?grant_type=password')
        self.assertEqual(req['headers']['apikey'], ANON_KEY)
        self.assertEqual(json.loads(req['body']), {'email': 'a@b.c', 'password': 'pw'})
        self.assertEqual(user['id'], 'u1')
        self.assertEqual(saved[-1]['access_token'], 'new-at')

    def test_failed_sign_in_raises_with_message(self):
        transport = FakeTransport()
        transport.queue(400, {'error_description': 'Invalid login credentials'})
        client = make_client(transport)
        with self.assertRaises(ReadestAPIError) as ctx:
            client.sign_in_password('a@b.c', 'bad')
        self.assertIn('Invalid login credentials', str(ctx.exception))


class TokenRefreshTest(unittest.TestCase):
    def test_fresh_token_not_refreshed(self):
        transport = FakeTransport()
        transport.queue(200, {'books': []})
        client = make_client(transport, tokens=valid_tokens())
        client.pull_books()
        self.assertEqual(len(transport.requests), 1)  # no refresh round-trip

    def test_expiring_token_refreshed_before_call(self):
        transport = FakeTransport()
        saved = []
        transport.queue(
            200,
            {'access_token': 'at2', 'refresh_token': 'rt2', 'expires_at': 99, 'expires_in': 3600},
        )
        transport.queue(200, {'books': []})
        tokens = valid_tokens()
        tokens['expires_at'] = int(time.time()) + 10  # nearly expired
        client = make_client(transport, tokens=tokens, saved=saved)
        client.pull_books()

        self.assertEqual(
            transport.requests[0]['url'],
            f'{SUPABASE}/auth/v1/token?grant_type=refresh_token',
        )
        self.assertEqual(json.loads(transport.requests[0]['body']), {'refresh_token': 'rt'})
        self.assertEqual(transport.requests[1]['headers']['authorization'], 'Bearer at2')
        self.assertEqual(saved[-1]['access_token'], 'at2')

    def test_no_tokens_raises_auth_required(self):
        client = make_client(FakeTransport())
        with self.assertRaises(AuthRequiredError):
            client.pull_books()


def _iso_ms(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat()


def _rows(start, count):
    """`count` book rows h<start>.. with synced_at at ms start+1, start+2, ..."""
    return [
        {'book_hash': 'h%d' % i, 'synced_at': _iso_ms(i + 1)} for i in range(start, start + count)
    ]


class SyncTest(unittest.TestCase):
    def test_pull_books(self):
        transport = FakeTransport()
        transport.queue(200, {'books': [{'book_hash': 'h1'}]})
        client = make_client(transport, tokens=valid_tokens())
        books = client.pull_books()

        req = transport.requests[0]
        self.assertEqual(req['method'], 'GET')
        self.assertEqual(req['url'], f'{API_BASE}/sync?type=books&since=0&limit=1000')
        self.assertEqual(req['headers']['authorization'], 'Bearer at')
        self.assertEqual(books, [{'book_hash': 'h1'}])

    # A 10k-book cloud library cannot come back in one response (the server
    # exceeded Cloudflare Worker limits serializing it — error 1102), so
    # pull_books walks synced_at-ascending pages, advancing `since` to the
    # newest row seen until a page comes back shorter than the limit.
    def test_pull_books_pages_until_short_page(self):
        transport = FakeTransport()
        transport.queue(200, {'books': _rows(0, 1000)})  # ms 1..1000
        transport.queue(200, {'books': _rows(1000, 500)})  # ms 1001..1500
        client = make_client(transport, tokens=valid_tokens())
        books = client.pull_books()

        self.assertEqual(len(books), 1500)
        self.assertEqual(len(transport.requests), 2)
        self.assertEqual(
            transport.requests[0]['url'], f'{API_BASE}/sync?type=books&since=0&limit=1000'
        )
        self.assertEqual(
            transport.requests[1]['url'], f'{API_BASE}/sync?type=books&since=1000&limit=1000'
        )

    def test_pull_books_dedupes_rows_reread_at_the_cursor_boundary(self):
        # The millisecond-truncated cursor re-includes rows whose synced_at
        # shares the boundary timestamp; they must not appear twice.
        transport = FakeTransport()
        page1 = _rows(0, 1000)
        page2 = [dict(page1[-1]), {'book_hash': 'h1000', 'synced_at': _iso_ms(2000)}]
        transport.queue(200, {'books': page1})
        transport.queue(200, {'books': page2})
        client = make_client(transport, tokens=valid_tokens())
        books = client.pull_books()

        hashes = [b['book_hash'] for b in books]
        self.assertEqual(len(hashes), len(set(hashes)))
        self.assertEqual(len(books), 1001)

    def test_pull_books_terminates_when_the_cursor_cannot_advance(self):
        # A full page whose rows all share the cursor timestamp is already
        # complete (the server tie-completes pages); asking again with the
        # same cursor would loop forever.
        transport = FakeTransport()
        same_ms = [{'book_hash': 'h%d' % i, 'synced_at': _iso_ms(500)} for i in range(1000)]
        transport.queue(200, {'books': same_ms})
        client = make_client(transport, tokens=valid_tokens())
        books = client.pull_books(since=500)

        self.assertIn('limit=1000', transport.requests[0]['url'])
        self.assertEqual(len(books), 1000)
        self.assertEqual(len(transport.requests), 1)

    def test_pull_books_handles_a_server_that_ignores_limit(self):
        # Old servers return the full delta in one response; the follow-up
        # request from the advanced cursor comes back empty and ends the walk.
        transport = FakeTransport()
        transport.queue(200, {'books': _rows(0, 1200)})
        transport.queue(200, {'books': []})
        client = make_client(transport, tokens=valid_tokens())
        books = client.pull_books()

        self.assertEqual(len(books), 1200)
        self.assertEqual(len(transport.requests), 2)

    def test_pull_config(self):
        transport = FakeTransport()
        client = make_client(transport, tokens=valid_tokens())
        transport.queue(200, {'configs': [{'book_hash': 'h1', 'location': 'cfi'}]})
        transport.queue(200, {'configs': []})
        self.assertEqual(client.pull_config('h1')['location'], 'cfi')
        self.assertIsNone(client.pull_config('h2'))
        self.assertEqual(
            transport.requests[0]['url'], API_BASE + '/sync?type=configs&since=0&book=h1'
        )

    def test_push_configs(self):
        transport = FakeTransport()
        client = make_client(transport, tokens=valid_tokens())
        transport.queue(200, {'configs': []})
        client.push_configs([{'bookHash': 'h1'}])
        self.assertEqual(
            json.loads(transport.requests[0]['body']),
            {'books': [], 'notes': [], 'configs': [{'bookHash': 'h1'}]},
        )

    def test_push_books(self):
        transport = FakeTransport()
        transport.queue(200, {'books': [{'book_hash': 'h1'}]})
        client = make_client(transport, tokens=valid_tokens())
        client.push_books([{'hash': 'h1', 'title': 'T'}])

        req = transport.requests[0]
        self.assertEqual(req['method'], 'POST')
        self.assertEqual(req['url'], f'{API_BASE}/sync')
        body = json.loads(req['body'])
        self.assertEqual(body['books'][0]['hash'], 'h1')
        self.assertEqual(body['notes'], [])
        self.assertEqual(body['configs'], [])


class StorageTest(unittest.TestCase):
    def test_get_upload_url(self):
        transport = FakeTransport()
        transport.queue(200, {'uploadUrl': 'https://s3/put', 'fileKey': 'k'})
        client = make_client(transport, tokens=valid_tokens())
        res = client.get_upload_url('Readest/Books/h/h.epub', 5, 'h')

        body = json.loads(transport.requests[0]['body'])
        self.assertEqual(body['fileName'], 'Readest/Books/h/h.epub')
        self.assertEqual(body['fileSize'], 5)
        self.assertEqual(body['bookHash'], 'h')
        self.assertEqual(res['uploadUrl'], 'https://s3/put')

    def test_quota_exceeded(self):
        transport = FakeTransport()
        transport.queue(403, {'error': 'Insufficient storage quota', 'usage': 1})
        client = make_client(transport, tokens=valid_tokens())
        with self.assertRaises(QuotaExceededError):
            client.get_upload_url('f', 5, 'h')

    # Readest Cloud throttles an account that re-downloads its library over and
    # over (429 with retryAfter seconds in the body). The push must stop and say
    # when to try again, not fail every remaining book against the same limit.
    def test_rate_limited_says_when_to_retry(self):
        transport = FakeTransport()
        transport.queue(
            429, {'error': 'Too many sync requests, try again later', 'retryAfter': 3600}
        )
        client = make_client(transport, tokens=valid_tokens())
        # One clock for the call and the expected time, so a minute boundary
        # between them cannot change the HH:MM.
        now = time.time()
        with mock.patch('time.time', return_value=now):
            with self.assertRaises(ReadestAPIError) as ctx:
                client.pull_books()

        self.assertEqual(ctx.exception.status, 429)
        self.assertEqual(getattr(ctx.exception, 'retry_after', None), 3600)
        when = time.strftime('%H:%M', time.localtime(now + 3600))
        self.assertIn(when, str(ctx.exception))
        self.assertEqual(type(ctx.exception).__name__, 'RateLimitedError')

    def test_rate_limited_without_retry_after(self):
        transport = FakeTransport()
        transport.queue(429, b'')
        client = make_client(transport, tokens=valid_tokens())
        with self.assertRaises(ReadestAPIError) as ctx:
            client.push_books([])

        self.assertEqual(type(ctx.exception).__name__, 'RateLimitedError')
        self.assertIsNone(ctx.exception.retry_after)
        self.assertIn('later', str(ctx.exception))

    def test_list_files(self):
        transport = FakeTransport()
        transport.queue(200, {'files': [{'file_key': 'u/Readest/Books/h/h.epub'}]})
        client = make_client(transport, tokens=valid_tokens())
        files = client.list_files('h')

        req = transport.requests[0]
        self.assertEqual(req['method'], 'GET')
        self.assertEqual(req['url'], f'{API_BASE}/storage/list?bookHash=h')
        self.assertEqual(files, [{'file_key': 'u/Readest/Books/h/h.epub'}])

    def test_list_all_files_paginates(self):
        transport = FakeTransport()
        transport.queue(200, {'files': [{'file_key': 'u/a'}], 'totalPages': 2})
        transport.queue(200, {'files': [{'file_key': 'u/b'}], 'totalPages': 2})
        client = make_client(transport, tokens=valid_tokens())
        files = client.list_all_files()

        self.assertEqual(files, [{'file_key': 'u/a'}, {'file_key': 'u/b'}])
        urls = [req['url'] for req in transport.requests]
        self.assertEqual(
            urls,
            [
                f'{API_BASE}/storage/list?page=1&pageSize={LIST_PAGE_SIZE}',
                f'{API_BASE}/storage/list?page=2&pageSize={LIST_PAGE_SIZE}',
            ],
        )

    def test_list_all_files_follows_a_clamping_server(self):
        # Servers cap pageSize and report totalPages for the size they served,
        # so asking for more than they allow must not truncate the listing.
        transport = FakeTransport()
        for page in range(1, 4):
            transport.queue(200, {'files': [{'file_key': 'u/%d' % page}], 'totalPages': 3})
        client = make_client(transport, tokens=valid_tokens())

        self.assertEqual(len(client.list_all_files()), 3)
        self.assertEqual(len(transport.requests), 3)

    def test_list_files_page_returns_total_pages(self):
        transport = FakeTransport()
        transport.queue(200, {'files': [{'file_key': 'u/a'}], 'totalPages': 7})
        client = make_client(transport, tokens=valid_tokens())

        self.assertEqual(client.list_files_page(1), ([{'file_key': 'u/a'}], 7))

    def test_list_all_files_stops_on_single_page(self):
        transport = FakeTransport()
        transport.queue(200, {'files': [], 'totalPages': 0})
        client = make_client(transport, tokens=valid_tokens())

        self.assertEqual(client.list_all_files(), [])
        self.assertEqual(len(transport.requests), 1)

    def test_delete_file(self):
        transport = FakeTransport()
        transport.queue(200, {'success': True})
        client = make_client(transport, tokens=valid_tokens())
        client.delete_file('u/Readest/Books/h/h.epub')

        req = transport.requests[0]
        self.assertEqual(req['method'], 'DELETE')
        self.assertEqual(
            req['url'],
            f'{API_BASE}/storage/delete?fileKey=u%2FReadest%2FBooks%2Fh%2Fh.epub',
        )

    def test_put_file_sends_content_length(self):
        transport = FakeTransport()
        transport.queue(200, b'')
        client = make_client(transport, tokens=valid_tokens())
        client.put_file('https://s3/put', io.BytesIO(b'12345'), 5)

        req = transport.requests[0]
        self.assertEqual(req['method'], 'PUT')
        self.assertEqual(req['headers']['content-length'], '5')
        self.assertEqual(req['body'], b'12345')

    def test_put_file_failure_raises(self):
        transport = FakeTransport()
        transport.queue(500, b'<Error><Code>InternalError</Code></Error>')
        client = make_client(transport, tokens=valid_tokens())
        with self.assertRaises(ReadestAPIError):
            client.put_file('https://s3/put', io.BytesIO(b'x'), 1)


if __name__ == '__main__':
    unittest.main()
