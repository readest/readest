// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression guard: Audiobookshelf tracks from a server on plain http with a
 * host name never played on iOS (#8998). AVPlayer is subject to App Transport
 * Security, which refuses such a URL (-1022) before a byte is requested, while
 * the sign-in, sync and playback session went through the HTTP plugin, which
 * ATS doesn't cover. The exception is for media only: the rest of the app stays
 * under ATS, so the broad keys must stay out.
 *
 * Asserted on the tracked seed `src-tauri/Info-ios.plist`, which Tauri merges
 * into the generated, gitignored `gen/apple/Readest_iOS/Info.plist`.
 */

const infoPlist = readFileSync(resolve(process.cwd(), 'src-tauri/Info-ios.plist'), 'utf-8');

describe('iOS App Transport Security for streamed media (#8998)', () => {
  it('allows AVFoundation media loads over plain http', () => {
    expect(infoPlist).toMatch(
      /<key>NSAppTransportSecurity<\/key>\s*<dict>[\s\S]*?<key>NSAllowsArbitraryLoadsForMedia<\/key>\s*<true\/>[\s\S]*?<\/dict>/,
    );
  });

  it('keeps App Transport Security on for everything else', () => {
    expect(infoPlist).not.toContain('<key>NSAllowsArbitraryLoads</key>');
    expect(infoPlist).not.toContain('<key>NSAllowsArbitraryLoadsInWebContent</key>');
  });
});
