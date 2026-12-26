/**
 * Runs the Maestro flows against a release APK: installs it from scratch, puts a
 * test tone on the device, runs one flow at a time and exits non-zero if any fails.
 *
 *   pnpm --filter @shiranami/mobile test:e2e --apk <path> [--device <serial>]
 *        [--flow <name>]... [--out <dir>]
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { toneWav } from './tone.mjs';

const APP_ID = 'com.shiranami.mobile';
const FLOWS = ['smoke', 'library', 'playback', 'radio', 'settings'];
/** The flows name this file and the title the app reads from it. */
const TONE_PATH = '/sdcard/Download/Shiranami E2E - Maestro Test Tone.wav';
const windows = process.platform === 'win32';

/** Checks the device after a flow passed, for what the screen cannot show. */
const AFTER_FLOW = { radio: waitForAudio };

class SetupError extends Error {}

function run(command, args, options = {}) {
  // Windows starts a .bat only through the shell, which needs the quoting done here.
  const shell = windows && command.endsWith('.bat');
  const quote = value => (shell ? `"${value}"` : value);
  return spawnSync(quote(command), args.map(quote), { encoding: 'utf8', shell, ...options });
}

function findTool(name, candidates) {
  const found = [name, ...candidates].find(command => run(command, ['--version']).status === 0);
  if (!found) {
    throw new SetupError(
      `${name} is missing or does not run. See apps/mobile/README.md, "E2E tests".`
    );
  }
  return found;
}

function findAdb() {
  const binary = windows ? 'adb.exe' : 'adb';
  const sdks = [
    process.env.ANDROID_HOME,
    join(homedir(), 'Library', 'Android', 'sdk'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ];
  return findTool(
    'adb',
    sdks.filter(Boolean).map(sdk => join(sdk, 'platform-tools', binary))
  );
}

function findMaestro() {
  const binary = windows ? 'maestro.bat' : 'maestro';
  return findTool(binary, [join(homedir(), '.maestro', 'bin', binary)]);
}

/**
 * The only emulator, or the serial the user named. A run wipes the app and its
 * library, so a real phone is never picked, only named.
 */
function pickDevice(adb, named) {
  const listed = run(adb, ['devices']).stdout ?? '';
  const ready = [...listed.matchAll(/^(\S+)\tdevice\b/gm)].map(match => match[1]);
  if (named) {
    if (!ready.includes(named)) throw new SetupError(`Device ${named} is not connected.`);
    return named;
  }
  const emulators = ready.filter(serial => serial.startsWith('emulator-'));
  if (emulators.length === 1) return emulators[0];
  throw new SetupError(
    emulators.length === 0
      ? 'No running emulator. Start one, or name a device with --device <serial>.'
      : `Several emulators (${emulators.join(', ')}). Pick one with --device <serial>.`
  );
}

/** Waits until Android reports that the app's media session is really playing. */
async function waitForAudio(device) {
  // The state must belong to this app's session, not to the next one in the dump.
  const playing = new RegExp(
    `package=${APP_ID.replaceAll('.', '\\.')}\\b(?:(?!package=)[\\s\\S])*?state=PLAYING`
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (playing.test(device.shell('dumpsys media_session').stdout)) return;
    await delay(500);
  }
  throw new Error('The media session never reached PLAYING.');
}

function connect(adb, serial) {
  const call = args => run(adb, ['-s', serial, ...args], { maxBuffer: 16 * 1024 * 1024 });
  return {
    call,
    shell: command => call(['shell', command]),
    must(args) {
      const result = call(args);
      if (result.status !== 0) {
        throw new SetupError(`adb ${args[0]} failed: ${result.stderr || result.stdout}`);
      }
      return result;
    },
  };
}

function prepare(device, apk, out) {
  // Removing first drops the data, the granted permissions and any downloaded update.
  device.call(['uninstall', APP_ID]);
  device.must(['install', apk]);
  const tone = join(out, 'tone.wav');
  writeFileSync(tone, toneWav());
  device.must(['push', tone, TONE_PATH]);
  scanTone(device);
}

/** The picker lists what MediaStore knows, which lags behind a push or a removal. */
function scanTone(device) {
  device.shell(`content call --uri content://media/ --method scan_file --arg '${TONE_PATH}'`);
}

async function runFlow({ maestro, device, serial, out }, name) {
  const flow = fileURLToPath(new URL(`./flows/${name}.yaml`, import.meta.url));
  const started = Date.now();
  const { status } = run(
    maestro,
    ['test', '--udid', serial, '--test-output-dir', join(out, name), flow],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        MAESTRO_CLI_NO_ANALYTICS: '1',
        MAESTRO_DISABLE_UPDATE_CHECK: 'true',
      },
    }
  );
  let failure = status === 0 ? null : `maestro exited with ${status}`;
  if (!failure) {
    try {
      await AFTER_FLOW[name]?.(device);
    } catch (error) {
      failure = error.message;
    }
  }
  // Stops playback so that nothing carries into the next flow.
  device.shell(`am force-stop ${APP_ID}`);
  return { name, failure, seconds: Math.round((Date.now() - started) / 1000) };
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter(arg => arg !== '--'),
    options: {
      apk: { type: 'string' },
      device: { type: 'string' },
      flow: { type: 'string', multiple: true },
      out: { type: 'string' },
    },
  });
  // pnpm runs the script in apps/mobile; relative paths mean the caller's directory.
  const fromCaller = path => resolve(process.env.INIT_CWD ?? process.cwd(), path);

  if (!values.apk) throw new SetupError('Pass the release APK with --apk <path>.');
  const apk = fromCaller(values.apk);
  if (!existsSync(apk)) throw new SetupError(`No APK at ${apk}.`);
  const unknown = values.flow?.filter(name => !FLOWS.includes(name)) ?? [];
  if (unknown.length > 0) {
    throw new SetupError(`Unknown flow ${unknown.join(', ')}. Flows: ${FLOWS.join(', ')}.`);
  }

  const maestro = findMaestro();
  const adb = findAdb();
  const serial = pickDevice(adb, values.device);
  const device = connect(adb, serial);
  const out = values.out ? fromCaller(values.out) : mkdtempSync(join(tmpdir(), 'shiranami-e2e-'));
  mkdirSync(out, { recursive: true });

  console.log(`Device ${serial}, artifacts in ${out}`);
  prepare(device, apk, out);

  const results = [];
  try {
    for (const name of values.flow ?? FLOWS) {
      console.log(`\n=== ${name} ===`);
      results.push(await runFlow({ maestro, device, serial, out }, name));
    }
  } finally {
    device.shell(`rm -f '${TONE_PATH}'`);
    scanTone(device);
  }

  console.log('');
  for (const { name, failure, seconds } of results) {
    console.log(
      `${failure ? 'FAIL' : 'PASS'}  ${name} (${seconds} s)${failure ? `: ${failure}` : ''}`
    );
  }
  if (results.some(result => result.failure)) process.exitCode = 1;
}

main().catch(error => {
  const expected = error instanceof SetupError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(expected ? error.message : error);
  process.exitCode = 1;
});
