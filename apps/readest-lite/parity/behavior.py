"""behavior.py BACKEND OUT LITE READEST [CASE...]: the first sync, a restart and Cloud Sync, on both apps, against backend.py's
server (BACKEND is its DIR, already up).

Each app (LITE: a Readest Lite release, READEST: a Readest desktop release built from the same
readest-app) starts signed in with an empty library: it pulls the books, then opens one
(scenarios/sync-first.json). Then it starts again on the home that left (sync-restart.json). Writes
OUT/{lite,cef}-{first,restart} (the runs), OUT/report-{first,restart} (compare.py: the screens and
the commands) and OUT/behavior.json: per run and app, the library entries, each book's files on disk,
the session (session-probe.js) and the downloads. Then Readest Cloud Sync, a case at a time
(CASE..., by default notes, settings, fonts and library): each app makes the same changes on its
own account (scenarios/sync-CASE.json: a highlight, a note, a bookmark and a page turn; custom CSS;
a book imported and another deleted; a font imported through the file picker, pick.js), and the
other app opens on that account (sync-CASE-see.json, PARITY_ACCOUNT). behavior.json gets the rows
each app pushed (the account's rows in the synced tables, without ids, times, the user and which
device wrote a replica's field when) and what each pulled (per book its library entry, files,
notes and place, the synced settings, and the imported fonts and images with their files);
OUT/report-CASE compares the screens that show the other app's changes. The backend keeps what
each run syncs: start it fresh (backend.py up) for a run.
Exits 1 when the apps differ in any of these.
"""
import functools, json, os, subprocess, sys

from backend import EMAILS, PROJECT

here = os.path.dirname(os.path.abspath(__file__))
backend, out, lite_bin, readest_bin = (os.path.abspath(a) for a in sys.argv[1:5])
apps = {'lite': (['python3', f'{here}/run_lite.py'], lite_bin, 'com.bilingify.readest-lite'),
        'cef': (['node', f'{here}/run_cef.mjs'], readest_bin, 'com.bilingify.readest')}


def state(d, app_id):
    books = f'{d}/home/.local/share/{app_id}/Readest/Books'
    lib = json.load(open(f'{books}/library.json')) if os.path.exists(f'{books}/library.json') else []
    titles = {b['hash']: b['title'] for b in lib}
    ipc = json.load(open(f'{d}/ipc.json'))
    downloads = [x['ok'] for x in ipc if x['cmd'] == 'download_file']
    return dict(
        library=sorted([b['title'], bool(b.get('downloadedAt')), bool(b.get('coverDownloadedAt')), bool(b.get('deletedAt'))]
                       for b in lib),
        files={titles.get(h, h): sorted(os.listdir(f'{books}/{h}')) for h in sorted(os.listdir(books))
               if os.path.isdir(f'{books}/{h}')} if os.path.isdir(books) else {},
        session=[json.loads(line)['probe'] for line in open(f'{d}/captures.jsonl')],
        downloads=dict(ok=downloads.count(True), failed=downloads.count(False)))


result, failed = {}, False
for run, scenario in (('first', 'sync-first'), ('restart', 'sync-restart')):
    for app, (runner, binary, _) in apps.items():
        env = dict(os.environ, PARITY_BACKEND=backend)
        if run == 'restart':
            env['PARITY_HOME'] = f'{out}/{app}-first/home'
        subprocess.run(runner + [f'{here}/scenarios/{scenario}.json', f'{out}/{app}-{run}', binary], env=env,
                       cwd=os.path.dirname(here), check=True)
    report = subprocess.run(['python3', f'{here}/compare.py', f'{out}/lite-{run}', f'{out}/cef-{run}', f'{out}/report-{run}'])
    got = {app: state(f'{out}/{app}-{run}', app_id) for app, (_, _, app_id) in apps.items()}
    differs = [k for k in got['lite'] if got['lite'][k] != got['cef'][k]]
    result[run] = dict(got, differs=differs)
    failed |= bool(differs) or report.returncode != 0
    print(f"behavior {run}: {'same' if not differs else 'differs in ' + ', '.join(differs)}")
    for k in differs:
        print(f"  {k}: lite {json.dumps(got['lite'][k])}\n  {' ' * len(k)}  cef  {json.dumps(got['cef'][k])}")

# Columns that differ by run, not by app: ids, the account, and times.
RUN_COLUMNS = {'user_id', 'id', 'created_at', 'updated_at', 'modified_at', 'synced_at', 'start_time', 'duration',
               'reading_status_updated_at', 'cover_updated_at', 'metadata_updated_at', 'group_updated_at',
               'updated_at_ts', 'reincarnation'}
# Times that matter only as set or not.
SET_COLUMNS = {'deleted_at', 'uploaded_at', 'deleted_at_ts'}
TABLES = ('books', 'book_configs', 'book_notes', 'files', 'replicas', 'stat_books', 'stat_pages', 'vocabulary')


def fields(f):
    """A replica's fields without who wrote each and when (`s`, the device; `t`, its clock), and a
    font's or image's download time only as set or not."""
    if not isinstance(f, dict):
        return f
    got = {k: v.get('v') if isinstance(v, dict) else v for k, v in f.items()}
    return {k: bool(v) if k == 'downloadedAt' else v for k, v in got.items()}


def pushed(app):
    """What the server holds for APP's account in the synced tables, without what differs by run."""
    rows = {}
    for table in TABLES:
        sql = (f"select coalesce(json_agg(t), '[]') from public.{table} t where user_id = "
               f"(select id from auth.users where email = '{EMAILS[app]}')")
        got = subprocess.run(['docker', 'exec', f'{PROJECT}-db', 'psql', '-U', 'postgres', '-At', '-c', sql],
                             capture_output=True, text=True, check=True).stdout
        uid = subprocess.run(['docker', 'exec', f'{PROJECT}-db', 'psql', '-U', 'postgres', '-At', '-c',
                              f"select id from auth.users where email = '{EMAILS[app]}'"],
                             capture_output=True, text=True, check=True).stdout.strip()
        rows[table] = sorted(json.dumps({k: (bool(v) if k in SET_COLUMNS else fields(v) if k == 'fields_jsonb' else v)
                                         for k, v in r.items() if k not in RUN_COLUMNS},
                                        sort_keys=True).replace(uid, '<user>')
                             for r in json.loads(got))
    return rows


def pulled(d, app_id):
    """What the app holds after pulling: per book its library entry, notes and place, and the settings
    the settings replica syncs."""
    books = f'{d}/home/.local/share/{app_id}/Readest/Books'
    lib = json.load(open(f'{books}/library.json')) if os.path.exists(f'{books}/library.json') else []
    got = {}
    for b in sorted(lib, key=lambda b: b['title']):
        config = f"{books}/{b['hash']}/config.json"
        c = json.load(open(config)) if os.path.exists(config) else {}
        got[b['title']] = dict(
            deleted=bool(b.get('deletedAt')), downloaded=bool(b.get('downloadedAt')),
            files=sorted(os.listdir(f"{books}/{b['hash']}")) if os.path.isdir(f"{books}/{b['hash']}") else [],
            location=c.get('location'),
            notes=sorted([n.get('type'), n.get('style'), n.get('color'), n.get('text'), n.get('note'), n.get('cfi')]
                         for n in c.get('booknotes', []) if not n.get('deletedAt')))
    settings = f'{d}/home/.config/{app_id}/settings.json'
    s = json.load(open(settings)) if os.path.exists(settings) else {}
    got['settings'] = {path: functools.reduce(lambda o, k: (o or {}).get(k), path.split('.'), s)
                       for path in ('globalViewSettings.userStylesheet', 'globalViewSettings.proofreadRules',
                                    'globalReadSettings.customThemes', 'globalReadSettings.customHighlightColors')}
    # Imported fonts and images (the font and texture replicas): each entry without its local id, its
    # folder (named at random per import), path and load state, and the files the app holds for them.
    for key in ('customFonts', 'customTextures'):
        got[key] = sorted(json.dumps({k: (bool(v) if k in ('downloadedAt', 'deletedAt') else v) for k, v in e.items()
                                      if k not in ('id', 'bundleDir', 'path', 'blobUrl', 'loaded', 'error',
                                                   'reincarnation')},
                                     sort_keys=True) for e in s.get(key, []))
    data = f'{d}/home/.local/share/{app_id}/Readest'
    got['assets'] = sorted(f'{top}/{f}' for top in ('Fonts', 'Images') for _, _, fs in os.walk(f'{data}/{top}') for f in fs)
    return got


# A sync case: each app makes the same changes on its own account (scenarios/sync-CASE.json), and the
# other app opens on that account (sync-CASE-see.json, PARITY_ACCOUNT). The two accounts' rows must be
# the same, as must what each app pulled from the other's and the screens that show it.
# library deletes the book the others open: it goes last.
for case in sys.argv[5:] or ('notes', 'settings', 'fonts', 'library'):
    for app, (runner, binary, _) in apps.items():
        env = dict(os.environ, PARITY_BACKEND=backend, PARITY_ACCOUNT=app)
        subprocess.run(runner + [f'{here}/scenarios/sync-{case}.json', f'{out}/{app}-{case}', binary], env=env,
                       cwd=os.path.dirname(here), check=True)
    rows = {app: pushed(app) for app in apps}
    for maker, seer in (('lite', 'cef'), ('cef', 'lite')):
        runner, binary, _ = apps[seer]
        env = dict(os.environ, PARITY_BACKEND=backend, PARITY_ACCOUNT=maker)
        subprocess.run(runner + [f'{here}/scenarios/sync-{case}-see.json', f'{out}/{seer}-sees-{maker}-{case}', binary],
                       env=env, cwd=os.path.dirname(here), check=True)
    report = subprocess.run(['python3', f'{here}/compare.py', f'{out}/lite-sees-cef-{case}',
                             f'{out}/cef-sees-lite-{case}', f'{out}/report-{case}'])
    seen = {seer: pulled(f'{out}/{seer}-sees-{maker}-{case}', apps[seer][2])
            for maker, seer in (('lite', 'cef'), ('cef', 'lite'))}
    differs = [f'pushed {t}' for t in TABLES if rows['lite'][t] != rows['cef'][t]] + \
              [f'pulled {k}' for k in sorted(set(seen['lite']) | set(seen['cef'])) if seen['lite'].get(k) != seen['cef'].get(k)]
    result[case] = dict(pushed=rows, pulled=seen, differs=differs)
    failed |= bool(differs) or report.returncode != 0
    print(f"behavior {case}: {'same' if not differs else 'differs in ' + ', '.join(differs)}")
    for k in differs:
        kind, key = k.split(' ', 1)
        a, b = (rows['lite'][key], rows['cef'][key]) if kind == 'pushed' else (seen['lite'].get(key), seen['cef'].get(key))
        print(f"  {k}:\n    lite {json.dumps(a, ensure_ascii=False)[:1500]}\n    cef  {json.dumps(b, ensure_ascii=False)[:1500]}")
json.dump(result, open(f'{out}/behavior.json', 'w'), indent=1)
sys.exit(1 if failed else 0)
