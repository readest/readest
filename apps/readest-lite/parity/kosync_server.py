"""kosync_server.py PORT OUT: a KOReader Sync server for a scenario (`server`), on 127.0.0.1:PORT.

Answers the calls Readest's KOSyncClient makes: register (POST /users/create), log in (GET
/users/auth with X-Auth-User and X-Auth-Key), and push and pull a book's progress (PUT
/syncs/progress, GET /syncs/progress/DOCUMENT). Each request goes to OUT/server.jsonl (method,
path, the body without its timestamp and device fields), which compare.py compares between the apps.
"""
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

port, out = int(sys.argv[1]), sys.argv[2]
users, progress = {}, {}
log = open(f'{out}/server.jsonl', 'a', buffering=1)
VOLATILE = {'timestamp', 'device', 'device_id'}


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_one(self, method):
        length = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(length) or b'null') if length else None
        shown = {k: v for k, v in body.items() if k not in VOLATILE} if isinstance(body, dict) else body
        log.write(json.dumps({'method': method, 'path': self.path, 'body': shown}) + '\n')
        user, key = self.headers.get('X-Auth-User'), self.headers.get('X-Auth-Key')
        authorized = user in users and users[user] == key
        if method == 'POST' and self.path == '/users/create':
            if body['username'] in users:
                return self.reply(402, {'code': 2002, 'message': 'Username is already registered.'})
            users[body['username']] = body['password']
            return self.reply(201, {'username': body['username']})
        if not authorized:
            return self.reply(401, {'code': 2001, 'message': 'Unauthorized'})
        if method == 'GET' and self.path == '/users/auth':
            return self.reply(200, {'authorized': 'OK'})
        if method == 'PUT' and self.path == '/syncs/progress':
            progress[(user, body['document'])] = body
            return self.reply(200, {'document': body['document'], 'timestamp': 1767225600})
        if method == 'GET' and self.path.startswith('/syncs/progress/'):
            return self.reply(200, progress.get((user, self.path.rsplit('/', 1)[1]), {}))
        self.reply(404, {'message': 'Not found'})

    def do_GET(self):
        self.handle_one('GET')

    def do_POST(self):
        self.handle_one('POST')

    def do_PUT(self):
        self.handle_one('PUT')

    def log_message(self, *args):
        pass


ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
