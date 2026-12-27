import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adbShell } from './helpers/adb';
import { APP_PKG, detectAndroidEnv, waitFor } from './helpers/reader';

// The launcher starts Readest through an activity alias, and an e-ink reader
// switches to the alias with the monochrome icon (#9721). Android closes a task
// whose root intent names a component that was just disabled, so a switch during
// the first launch closed Readest about two seconds after the tap. It has to wait
// until the user leaves the app.
//
// Which icon the device wants doesn't matter here: enable the other one, launch
// through it, and the app has to switch back on its way out.

const ALIASES = ['LauncherDefault', 'LauncherEink'] as const;
type Alias = (typeof ALIASES)[number];

const component = (alias: Alias) => `${APP_PKG}/.${alias}`;

const enabledAlias = async (): Promise<Alias | undefined> => {
  const resolved = await adbShell(
    `cmd package resolve-activity --brief -a android.intent.action.MAIN ` +
      `-c android.intent.category.LAUNCHER ${APP_PKG}`,
  );
  return ALIASES.find((alias) => resolved.includes(component(alias)));
};

const launch = (alias: Alias) =>
  adbShell(
    `am start -W -n ${component(alias)} -a android.intent.action.MAIN ` +
      `-c android.intent.category.LAUNCHER`,
  );

const appPid = async () => (await adbShell(`pidof ${APP_PKG}`).catch(() => '')).trim();

const RESUMED = new RegExp(`(topResumedActivity|mResumedActivity)[:=].*${APP_PKG}/`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const env = await detectAndroidEnv();
// Only root may change another app's components: emulators have it, phones don't.
const root = !!env && (await adbShell('su 0 id').catch(() => '')).includes('uid=0(root)');
if (!root) {
  console.warn('[test:android] no rooted adb device with Readest — skipping the launcher alias');
}

describe.runIf(root)('Android launcher icon switch', () => {
  let wanted: Alias;
  let other: Alias;

  // Back in the library closes the app, but a dialog or a restored book takes the
  // first one.
  const leave = () =>
    waitFor(
      async () => {
        await adbShell('input keyevent KEYCODE_BACK');
        await sleep(1_000);
        return !(await adbShell('dumpsys activity activities')).match(RESUMED);
      },
      { label: 'the app to close' },
    );

  beforeAll(async () => {
    // Leaving the app once settles which icon this device wants.
    await adbShell(`am force-stop ${APP_PKG}`);
    await adbShell(`am start -W -n ${APP_PKG}/.MainActivity`);
    await sleep(5_000);
    await leave();
    await sleep(2_000);
    wanted = (await enabledAlias())!;
    other = ALIASES.find((alias) => alias !== wanted)!;
  });

  afterAll(async () => {
    await adbShell(`su 0 pm enable ${component(wanted)}`);
    await adbShell(`su 0 pm disable ${component(other)}`);
  });

  it('switches when the user leaves, not while the app is open', async () => {
    await adbShell(`am force-stop ${APP_PKG}`);
    await adbShell(`su 0 pm enable ${component(other)}`);
    await adbShell(`su 0 pm disable ${component(wanted)}`);
    expect(await enabledAlias()).toBe(other);

    await launch(other);
    const pid = await waitFor(appPid, { label: 'the app process' });
    // Android closes the task a second or two after its alias is disabled.
    await sleep(6_000);
    expect(await appPid(), 'the process the launcher started').toBe(pid);
    expect(await adbShell('dumpsys activity activities')).toMatch(RESUMED);

    await leave();
    await waitFor(async () => (await enabledAlias()) === wanted, { label: 'the icon switch' });
  });
});
