// @vitest-environment node
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Closing the iOS sign-in sheet showed the system's own error text. The handler
// sits in the plugin class, which needs iOS, so this builds it, as it is in the
// file, with a stand-in for the sheet and Apple's own error type. Where there is
// no swiftc (Linux CI) the suite is skipped.
const SOURCE = resolve(
  process.cwd(),
  'src-tauri/plugins/tauri-plugin-native-bridge/ios/Sources/NativeBridgePlugin.swift',
);

const handler = (swift: string) => {
  const start = swift.indexOf('func auth_with_safari(');
  const end = swift.indexOf('@objc public func', start);
  if (start < 0 || end < 0) throw new Error('NativeBridgePlugin.swift: no auth_with_safari');
  return swift.slice(start, end);
};

// Opens the sheet, ends it with the error code given and prints the rejection.
const driver = (swift: string) => `
import AuthenticationServices

struct SafariAuthRequestArgs { let authUrl = "https://example.com", callbackScheme: String? = nil }
final class Invoke {
  func parseArgs(_: SafariAuthRequestArgs.Type) throws -> SafariAuthRequestArgs { .init() }
  func reject(_ message: String) { print(message) }
  func resolve(_: [String: String]) {}
}
struct Log { func log(_: String) {} ; func error(_: String) {} }
let logger = Log()

final class ASWebAuthenticationSession {
  let ended: (URL?, Error?) -> Void
  var presentationContextProvider: AnyObject?
  init(url: URL, callbackURLScheme: String?, completionHandler: @escaping (URL?, Error?) -> Void) {
    ended = completionHandler
  }
  func start() -> Bool { true }
  func cancel() {}
}

final class Plugin {
  var authSession: ASWebAuthenticationSession?
  ${handler(swift)}
}

let plugin = Plugin()
try plugin.auth_with_safari(Invoke())
let code = Int(CommandLine.arguments[1])!
plugin.authSession!.ended(nil, NSError(domain: ASWebAuthenticationSessionErrorDomain, code: code))
`;

const hasSwiftc =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

describe.skipIf(!hasSwiftc)('an iOS sign-in sheet that ends without a sign-in', () => {
  let dir: string;
  const rejection = (code: number) =>
    spawnSync(join(dir, 'driver'), [String(code)], { encoding: 'utf-8' }).stdout.trim();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ios-sign-in-cancel-'));
    const source = join(dir, 'main.swift');
    writeFileSync(source, driver(readFileSync(SOURCE, 'utf-8')));
    const built = spawnSync('xcrun', ['swiftc', source, '-o', join(dir, 'driver')], {
      encoding: 'utf-8',
    });
    if (built.status !== 0) throw new Error(built.stderr);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('says so when the reader closed it', () => {
    expect(rejection(1)).toBe('Sign-in cancelled');
  });

  it('keeps the system’s text for anything else', () => {
    expect(rejection(2)).toContain('WebAuthenticationSession');
  });
});
