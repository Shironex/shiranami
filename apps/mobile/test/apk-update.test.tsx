import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Linking from 'expo-linking';
import { ApkUpdateNotice } from '@/components/ApkUpdateNotice';
import { ApkUpdateRow } from '@/components/settings/ApkUpdateRow';
import { useApkUpdateStore } from '@/stores/useApkUpdateStore';
import { openTestDb } from './support/sqlite';

let mockDb: ReturnType<typeof openTestDb>;

jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => true) }));
jest.mock('expo-constants', () => ({ expoConfig: { version: '0.2.0' } }));

const PAGE = 'https://github.com/Shironex/shiranami/releases/tag/v2.3.0';
const DAY_MS = 24 * 60 * 60 * 1000;
const fetchMock = jest.fn();
const fresh = useApkUpdateStore.getState();
const check = (manual = false) => useApkUpdateStore.getState().check(mockDb, { manual });

function publish(version: string) {
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => [{ html_url: PAGE, assets: [{ name: `Shiranami-${version}-android.apk` }] }],
  });
}

/** What a new app start begins with: an empty store over the same database. */
const restart = () => useApkUpdateStore.setState(fresh, true);

beforeEach(async () => {
  mockDb = openTestDb();
  await mockDb.execAsync('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  restart();
  publish('0.3.0');
});

afterEach(() => mockDb.close());

describe('automatic check', () => {
  it('runs at most once a day across starts', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000);
    await check();
    restart();
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useApkUpdateStore.getState().latest?.version).toBe('0.3.0');

    now.mockReturnValue(1_000_000_000 + DAY_MS);
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('stays silent offline and does not use up the day', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await check();
    expect(useApkUpdateStore.getState()).toMatchObject({ failed: false, checkedAt: null });

    await check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('notice', () => {
  it('opens the release page, and stays dismissed for that version only', async () => {
    const first = await render(<ApkUpdateNotice bottom={0} />);
    await waitFor(() => expect(screen.getByText('Shiranami 0.3.0 is out')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Open the release page for 0.3.0'));
    expect(Linking.openURL).toHaveBeenCalledWith(PAGE);

    await fireEvent.press(screen.getByLabelText('Dismiss'));
    expect(screen.queryByText('Shiranami 0.3.0 is out')).toBeNull();
    await first.unmount();

    restart();
    await check(true);
    const second = await render(<ApkUpdateNotice bottom={0} />);
    expect(screen.queryByText('Shiranami 0.3.0 is out')).toBeNull();

    publish('0.4.0');
    await act(() => check(true));
    await waitFor(() => expect(screen.getByText('Shiranami 0.4.0 is out')).toBeTruthy());
    await second.unmount();
  });

  it('says nothing when the installed version is the newest', async () => {
    publish('0.2.0');
    await render(<ApkUpdateNotice bottom={0} />);
    await waitFor(() => expect(useApkUpdateStore.getState().checkedAt).not.toBeNull());
    expect(screen.queryByLabelText('Dismiss')).toBeNull();
  });
});

describe('settings row', () => {
  it('shows the installed version and the result of a check asked for', async () => {
    await render(<ApkUpdateRow />);
    expect(screen.getByText('Android app 0.2.0')).toBeTruthy();
    expect(screen.getByText('Not checked yet')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Check for a new Android app'));

    await waitFor(() =>
      expect(screen.getByText('0.3.0 is available, checked just now')).toBeTruthy()
    );
    expect(screen.getByRole('button', { name: 'Open release page' })).toBeTruthy();
  });

  it('keeps the result when only saving it fails', async () => {
    await render(<ApkUpdateRow />);
    jest.spyOn(mockDb, 'runAsync').mockRejectedValue(new Error('disk full'));

    await fireEvent.press(screen.getByLabelText('Check for a new Android app'));

    await waitFor(() =>
      expect(screen.getByText('0.3.0 is available, checked just now')).toBeTruthy()
    );
  });

  it('says so when a check asked for fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await render(<ApkUpdateRow />);

    await fireEvent.press(screen.getByLabelText('Check for a new Android app'));

    await waitFor(() => expect(screen.getByText('Could not check. Try again later.')).toBeTruthy());
  });
});
