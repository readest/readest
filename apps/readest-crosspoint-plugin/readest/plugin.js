// Readest sign-in for CrossPoint. Signing in links this reader to a Readest
// account with a code its owner approves on the Readest web app; the reader
// then gets its own key, never a password. The on-device Readest screen
// (device.json) uses the key for the library and reading statistics, and with
// Sync reading progress on, the reader's built-in KOReader Sync uses it to
// sync progress with Readest, without setting up a sync server. This page is
// the only place to sign in: the firmware won't let a plugin set KOReader Sync
// from the reader's own screen, so a sign-in there left progress sync off.
// It also sends the words the reader looked up (its /vocabulary.jsonl) to
// Readest's Vocabulary, since the reader sends no event for them.
CrossPoint.registerPlugin(async (container, api) => {
  const API = 'https://web.readest.com/api/crosspoint';
  // Device sign-in, shared with KOReader and Readest's own QR code sign-in.
  const SIGN_IN = 'https://web.readest.com/api/auth/device';
  // The key lives in a dotfile, which the device web server refuses to serve.
  // The account file records who is signed in and the ids of keys to revoke.
  const TOKEN_PATH = '/.crosspoint/.readest-token.json';
  const ACCOUNT_PATH = '/.crosspoint/readest-account.json';
  const NO_SYNC = { koServerUrl: '', koUsername: '', koPassword: '' };
  const VOCABULARY_PATH = '/vocabulary.jsonl';
  // The key this browser sends lookups with: this page can't read the reader's
  // key file, and the device's relay won't add the key. It is the key this
  // browser signed in with, or one approved for it, kept in the account's
  // revoke list so the next sign-in or sign-out revokes it.
  const BROWSER_KEY = 'readest-key';
  // The device's relay holds a whole request in its small memory (its
  // /api/fetch refuses bodies over 4 KB), and Readest takes at most 100
  // lookups at once.
  const BATCH_BYTES = 4 * 1024;
  const BATCH_LOOKUPS = 100;

  container.innerHTML =
    '<h2>Readest</h2>' +
    '<p data-status>Checking sign-in…</p>' +
    '<p data-code hidden>Open <a data-link target="_blank" rel="noopener"></a> ' +
    'and approve the code <b data-user-code></b>.</p>' +
    '<div class="setting-row" data-kosync-row><span class="setting-name">Sync reading progress<span data-kosync-note></span></span>' +
    '<span class="setting-control"><input type="checkbox" name="kosync" checked></span></div>' +
    '<div class="setting-row">' +
    '<button type="button" class="btn-small btn-add" name="signin">Sign in</button> ' +
    '<button type="button" class="btn-small" name="signout">Sign out</button>' +
    '</div>' +
    '<div class="setting-row" data-vocabulary-row><span class="setting-name">Vocabulary</span>' +
    '<span class="setting-control">' +
    '<button type="button" class="btn-small" name="vocabulary">Send vocabulary</button>' +
    '</span></div>' +
    '<p data-vocabulary hidden></p>' +
    '<p style="color:#666">After you sign in, your Readest library appears on the reader under ' +
    'Plugins → Readest. With Sync reading progress on, KOReader Sync on the reader syncs your ' +
    'position with Readest. With Save Vocabulary Lookups on, the words you look up on the ' +
    'reader go to Readest’s Vocabulary each time this page opens.</p>' +
    '<div class="setting-row"><span class="setting-name">Version <span data-version></span></span>' +
    '<span class="setting-control">' +
    '<button type="button" class="btn-small" name="check">Check for update</button> ' +
    '<button type="button" class="btn-small btn-add" name="update" style="display:none">Update</button>' +
    '</span></div>' +
    '<p data-update hidden></p>';

  const $ = (selector) => container.querySelector(selector);
  const status = (text) => {
    $('[data-status]').textContent = text;
  };
  const vocabularyStatus = (text) => {
    $('[data-vocabulary]').textContent = text;
    $('[data-vocabulary]').hidden = !text;
  };
  // Offer what applies now: Sign in, with the progress sync choice it applies,
  // while signed out; Sign out and Send vocabulary while signed in.
  const showSignedIn = (signedIn) => {
    $('[name="signin"]').style.display = signedIn ? 'none' : '';
    $('[data-kosync-row]').style.display = signedIn ? 'none' : '';
    $('[name="signout"]').style.display = signedIn ? '' : 'none';
    $('[data-vocabulary-row]').style.display = signedIn ? '' : 'none';
    if (!signedIn) vocabularyStatus('');
  };
  // btoa() alone throws on characters outside Latin-1.
  const writeJson = (path, value) =>
    api.writeFile(
      path,
      btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))),
    );
  const postSettings = async (settings) => {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!res.ok) throw new Error(`could not update KOReader Sync settings (HTTP ${res.status})`);
  };
  const readSettings = async () => {
    const res = await fetch('/api/settings');
    return res.ok ? await res.json() : [];
  };
  const settingValue = (settings, key) => settings.find((s) => s.key === key)?.value;
  const syncsWithReadest = (settings) => settingValue(settings, 'koServerUrl') === API;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const relayJson = async (url, body) => {
    const res = await api.relay(
      'POST',
      url,
      { 'Content-Type': 'application/json' },
      JSON.stringify(body),
    );
    try {
      return { status: res.status, data: JSON.parse(res.body) };
    } catch {
      return { status: res.status, data: {} };
    }
  };
  // Returns the ids Readest could not be reached to revoke, to retry later.
  const revokeKeys = async (ids) => {
    const failed = [];
    for (const id of ids) {
      const res = await api.relay('DELETE', `${API}/keys/${id}`, {}, '').catch(() => null);
      if (res?.status !== 200) failed.push(id);
    }
    return failed;
  };

  let account = {};
  const saveAccount = async (value) => {
    account = value;
    await writeJson(ACCOUNT_PATH, value);
  };
  // Keys this page handed out that the next sign-in or sign-out revokes.
  const replacedKeys = () => [...(account.revoke ?? []), account.keyId].filter(Boolean);
  // A key approved after the user signed out or in again: revoked, or left
  // for the next sign-in or sign-out to revoke.
  const dropKey = async (key) => {
    const failed = await revokeKeys([key.id]);
    if (failed.length)
      await saveAccount({ ...account, revoke: [...(account.revoke ?? []), ...failed] });
  };
  const keepKey = (key) =>
    localStorage.setItem(
      BROWSER_KEY,
      JSON.stringify({ id: key.id, access_token: key.access_token }),
    );
  const forgetKey = () => localStorage.removeItem(BROWSER_KEY);
  // Only a key this reader's account handed out: another reader may have had
  // this address, or a sign-in elsewhere revoked it.
  const browserKey = () => {
    try {
      const key = JSON.parse(localStorage.getItem(BROWSER_KEY));
      return key && replacedKeys().includes(key.id) ? key : null;
    } catch {
      return null;
    }
  };
  // Sign-in and sign-out change the reader's files one at a time.
  let queue = Promise.resolve();
  const exclusive = (fn) => (queue = queue.then(fn, fn));
  // Bumped by each sign-in and sign-out, so a sign-in still waiting for
  // approval gives up when another one starts or the user signs out.
  let attempt = 0;

  // Polls until the code is approved. Null when the sign-in was superseded.
  const waitForKey = async (code, current) => {
    let interval = (code.interval || 5) * 1000;
    const deadline = Date.now() + (code.expires_in || 600) * 1000;
    while (Date.now() < deadline) {
      await sleep(interval);
      if (current !== attempt) return null;
      const res = await relayJson(`${SIGN_IN}/token`, { device_code: code.device_code }).catch(
        () => null, // offline for a moment: keep polling
      );
      if (res?.data.access_token) return res.data;
      if (res?.data.error === 'slow_down') interval += 5000;
      if (res?.data.error === 'expired_token' || res?.data.error === 'access_denied') break;
    }
    throw new Error('the code expired');
  };

  // Shows a code to approve on Readest and waits for it. Null when superseded.
  const approveCode = async (current, onCode) => {
    const { status: httpStatus, data: code } = await relayJson(`${SIGN_IN}/code`, {});
    if (!code.device_code) throw new Error(`Readest is unreachable (HTTP ${httpStatus})`);
    $('[data-link]').href = code.verification_uri_complete;
    $('[data-link]').textContent = code.verification_uri;
    $('[data-user-code]').textContent = code.user_code;
    $('[data-code]').hidden = false;
    onCode();
    try {
      return await waitForKey(code, current);
    } finally {
      $('[data-code]').hidden = true;
    }
  };

  const useKey = async (key, current) => {
    // Signed out while the code was being approved.
    if (current !== attempt) return dropKey(key);
    const replaced = replacedKeys();
    // Kept for the account it names, so signing in again sends only new lookups.
    const { vocabularySent } = account;
    // Recorded before the key is handed out, so a failure below can't leave a
    // key that nothing revokes.
    await saveAccount({ revoke: [...replaced, key.id], vocabularySent });
    await writeJson(TOKEN_PATH, { access_token: key.access_token });
    const settings = await readSettings();
    if ($('[name="kosync"]').checked) {
      await postSettings({
        koServerUrl: API,
        koUsername: key.username, // a label: the key alone authenticates
        koPassword: key.access_token,
        koMatchMethod: 1, // Binary: Readest identifies books by partial MD5
        koSyncBehavior: 1, // Smart
        // Title and authors let Readest place a book CrossPoint rewrote on
        // upload (Optimize EPUB), whose partial MD5 no longer matches.
        koSendMetadata: 1,
      });
    } else if (syncsWithReadest(settings)) {
      await postSettings(NO_SYNC);
    }
    await saveAccount({
      username: key.username,
      keyId: key.id,
      revoke: await revokeKeys(replaced),
      vocabularySent,
    });
    keepKey(key);
    status(`Signed in as ${key.username}.`);
    showSignedIn(true);
    sendVocabulary(false);
  };

  const signinButton = $('[name="signin"]');
  signinButton.onclick = async () => {
    const current = ++attempt;
    signinButton.disabled = true;
    try {
      const key = await approveCode(current, () => status('Waiting for approval…'));
      if (key) await exclusive(() => useKey(key, current));
    } catch (e) {
      if (current === attempt) status(`Sign-in failed: ${e.message}`);
    } finally {
      signinButton.disabled = false;
    }
  };

  $('[name="signout"]').onclick = () => {
    attempt++;
    return exclusive(async () => {
      status('Signing out…');
      try {
        // Revoked first: a key left anywhere on the card is then useless.
        const failed = await revokeKeys(replacedKeys());
        const { vocabularySent } = account;
        await saveAccount(failed.length ? { revoke: failed, vocabularySent } : { vocabularySent });
        forgetKey();
        // Signed out from here on: a reload shows Sign in even if the cleanup
        // below fails, so the buttons say so too.
        showSignedIn(false);
        await writeJson(TOKEN_PATH, {});
        if (syncsWithReadest(await readSettings())) await postSettings(NO_SYNC);
        status(
          failed.length
            ? 'Signed out. Readest could not be reached to revoke the key; the next sign-in or sign-out retries.'
            : 'Signed out.',
        );
      } catch (e) {
        status(`Error: ${e.message}`);
      }
    });
  };

  // The lookups the reader saved after the last one sent to this account, all
  // of them when the file no longer holds that one. Null when it saved none.
  const newLookups = async () => {
    const res = await fetch(`/download?path=${encodeURIComponent(VOCABULARY_PATH)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`could not read ${VOCABULARY_PATH} (HTTP ${res.status})`);
    const lookups = [];
    for (const line of (await res.text()).split('\n')) {
      try {
        const lookup = JSON.parse(line);
        if (lookup?.id) lookups.push(lookup);
      } catch {}
    }
    const { username, id } = account.vocabularySent ?? {};
    const last = username === account.username ? id : undefined;
    return lookups.slice(lookups.findIndex((lookup) => lookup.id === last) + 1);
  };
  // What Readest uses: the definition and the reader's layout stay on the card.
  const lookupFields = ({ word, title, author, timestamp }) => ({ word, title, author, timestamp });
  const byteLength = (text) => new TextEncoder().encode(text).length;

  // Sends in batches and records each one sent, so a failure resumes after it.
  const sendLookups = async (key, lookups, current) => {
    const send = async (batch) => {
      if (current !== attempt) throw new Error('signed out');
      const res = await api.relay(
        'POST',
        `${API}/vocabulary`,
        { Authorization: `Bearer ${key.access_token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ lookups: batch.map(lookupFields) }),
      );
      if (res.status === 401) {
        forgetKey();
        throw new Error('Readest refused this browser’s key. Send again to approve a new one.');
      }
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const vocabularySent = { username: account.username, id: batch[batch.length - 1].id };
      // Not after a sign-out: the account file is the next account's then.
      await exclusive(() => current === attempt && saveAccount({ ...account, vocabularySent }));
    };
    let batch = [];
    for (const lookup of lookups) {
      const next = [...batch, lookup];
      const bytes = byteLength(JSON.stringify({ lookups: next.map(lookupFields) }));
      if (batch.length && (bytes > BATCH_BYTES || next.length > BATCH_LOOKUPS)) {
        await send(batch);
        batch = [lookup];
      } else {
        batch = next;
      }
    }
    if (batch.length) await send(batch);
  };

  // An approved key goes in the account's revoke list, then this browser,
  // unless the user signed out or in again while it was being approved.
  const keepApprovedKey = async (key, current) => {
    if (current !== attempt) {
      await dropKey(key);
      return false;
    }
    // Approved in a browser signed in to Readest as someone else.
    if (key.username !== account.username) {
      await dropKey(key);
      throw new Error(
        `the code was approved as ${key.username}, but this reader is signed in as ${account.username}.`,
      );
    }
    await saveAccount({ ...account, revoke: [...(account.revoke ?? []), key.id] });
    keepKey(key);
    return true;
  };

  const count = (n, kind = '') => `${n} ${kind}lookup${n === 1 ? '' : 's'}`;
  const vocabularyButton = $('[name="vocabulary"]');
  // Sends the lookups saved since the last send. Unless asked, only with a key
  // this browser already has. The disabled button marks a send in progress.
  const sendVocabulary = async (asked) => {
    if (vocabularyButton.disabled) return;
    vocabularyButton.disabled = true;
    const current = attempt;
    try {
      const lookups = await newLookups();
      if (!lookups?.length) {
        if (asked)
          vocabularyStatus(
            lookups
              ? 'No new lookups to send.'
              : 'The reader has saved no lookups. Turn on Save Vocabulary Lookups in its Reader settings.',
          );
        return;
      }
      let key = browserKey();
      if (!key && !asked) return vocabularyStatus(`${count(lookups.length, 'new ')} to send.`);
      if (!key) {
        key = await approveCode(current, () => vocabularyStatus('Waiting for approval…'));
        if (!key || !(await exclusive(() => keepApprovedKey(key, current)))) return;
      }
      vocabularyStatus(`Sending ${count(lookups.length)}…`);
      await sendLookups(key, lookups, current);
      vocabularyStatus(`Sent ${count(lookups.length)} to Readest.`);
    } catch (e) {
      if (current === attempt) vocabularyStatus(`Failed to send lookups: ${e.message}`);
    } finally {
      vocabularyButton.disabled = false;
    }
  };
  vocabularyButton.onclick = () => sendVocabulary(true);

  // Updates come from Readest releases, like the KOReader plugin's: latest.json
  // names the version, and each release carries the plugin zip.
  const RELEASES = 'https://download.readest.com/releases';
  // Firmware older than api.dir loads a plugin from /.crosspoint/plugins
  // before the other roots, so an update written there is the one it runs.
  const DIR = api.dir ?? `/.crosspoint/plugins/${api.name}`;
  const checkButton = $('[name="check"]');
  const updateButton = $('[name="update"]');
  const updateStatus = (text) => {
    $('[data-update]').textContent = text;
    $('[data-update]').hidden = false;
  };
  let version = '';
  let latest = '';
  const showVersion = (value) => {
    version = value;
    $('[data-version]').textContent = value;
  };
  const loadJsZip = () =>
    window.JSZip ??
    new Promise((resolve, reject) => {
      // The device serves the JSZip its File Manager page uses.
      const script = document.createElement('script');
      script.src = '/js/jszip.min.js';
      script.onload = () => resolve(window.JSZip);
      script.onerror = () => reject(new Error('could not load JSZip'));
      document.head.appendChild(script);
    });

  checkButton.onclick = async () => {
    checkButton.disabled = true;
    updateStatus('Checking for update…');
    try {
      const res = await api.relay('GET', `${RELEASES}/latest.json`, {}, '');
      latest = res.status === 200 ? JSON.parse(res.body).version : '';
      if (!latest) throw new Error(`HTTP ${res.status}`);
      const available = latest.localeCompare(version, 'en', { numeric: true }) > 0;
      updateButton.style.display = available ? '' : 'none';
      updateStatus(
        available
          ? `A new version is available: v${latest} (current: v${version}).`
          : `You are up to date (v${version}).`,
      );
    } catch {
      updateStatus('Failed to check for update. Please try again later.');
    } finally {
      checkButton.disabled = false;
    }
  };

  updateButton.onclick = async () => {
    checkButton.disabled = updateButton.disabled = true;
    updateStatus('Downloading update…');
    const zipPath = `${DIR}/update.zip`;
    try {
      const res = await api.fetchToSd(
        `${RELEASES}/v${latest}/Readest-${latest}.crosspoint-plugin.zip`,
        zipPath,
        {},
      );
      if (res.error)
        throw new Error(res.error === 'http status' ? `HTTP ${res.status}` : res.error);
      const data = await (
        await fetch(`/download?path=${encodeURIComponent(zipPath)}`)
      ).arrayBuffer();
      const zip = await (await loadJsZip()).loadAsync(data);
      // The zip holds the readest/ folder. manifest.json goes last: it records
      // the installed version, so an update cut short is offered again.
      const isManifest = (entry) => entry.name.endsWith('/manifest.json');
      const entries = Object.values(zip.files).filter((entry) => !entry.dir);
      for (const entry of entries.sort((a, b) => isManifest(a) - isManifest(b))) {
        const path = `${DIR}/${entry.name.replace(/^[^/]+\//, '')}`;
        await api.writeFile(path, await entry.async('base64'));
      }
      await fetch('/delete', { method: 'POST', body: new URLSearchParams({ path: zipPath }) });
      showVersion(latest);
      updateButton.style.display = 'none';
      updateStatus(`Updated to v${latest}. Reload this page to use it.`);
    } catch (e) {
      updateStatus(`Failed to install update: ${e.message}`);
    } finally {
      checkButton.disabled = updateButton.disabled = false;
    }
  };

  try {
    showVersion((await (await fetch(api.pluginFile('manifest.json'))).json()).version);
  } catch {}

  try {
    const res = await fetch(`/download?path=${encodeURIComponent(ACCOUNT_PATH)}`);
    account = res.ok ? await res.json() : {};
  } catch {
    account = {};
  }
  status(account.username ? `Signed in as ${account.username}.` : 'Not signed in.');
  showSignedIn(!!account.username);
  if (account.username) sendVocabulary(false);
  try {
    // Don't take over a KOReader Sync server the user set up without asking
    // (an empty URL with a username means CrossPoint's own sync server).
    const settings = await readSettings();
    const server = settingValue(settings, 'koServerUrl');
    if (settingValue(settings, 'koUsername') && server !== API) {
      $('[name="kosync"]').checked = false;
      $('[data-kosync-note]').textContent = ` (replaces ${server || 'the CrossPoint sync server'})`;
    }
  } catch {}
});
