import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TOOLS = 'http://schemas.android.com/tools';
const manifest = new DOMParser().parseFromString(
  readFileSync(
    resolve(process.cwd(), 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'),
    'utf8',
  ),
  'application/xml',
);
const named = (tag: string, name: string) =>
  [...manifest.getElementsByTagName(tag)].find((el) => el.getAttribute('android:name') === name);

// AppCompat brings in androidx.emoji2, which asks Google Play Services for an
// emoji font at every start. Android then closes Readest when Play Services
// restarts, as it does after an update.
describe('emoji font from Play Services', () => {
  it('is not requested when the app starts', () => {
    const initializer = named('meta-data', 'androidx.emoji2.text.EmojiCompatInitializer');
    expect(initializer?.getAttributeNS(TOOLS, 'node')).toBe('remove');
  });

  it("leaves the provider that runs the app's other initializers in place", () => {
    const provider = named('provider', 'androidx.startup.InitializationProvider');
    expect(provider?.getAttributeNS(TOOLS, 'node')).toBe('merge');
  });
});
