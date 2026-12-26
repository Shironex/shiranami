import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { YouTubeRow } from '@/components/settings/YouTubeRow';
import { useYtDlpStore } from '@/stores/useYtDlpStore';
import { openTestDb } from './support/sqlite';

let mockDb: ReturnType<typeof openTestDb>;
const mockUpdate = jest.fn();
const mockVersion = jest.fn();

jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/modules/youtube-audio', () => ({
  ...jest.requireActual('@/modules/youtube-audio'),
  ytDlpVersion: () => mockVersion(),
  updateYtDlp: () => mockUpdate(),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const fresh = useYtDlpStore.getState();
const check = () => useYtDlpStore.getState().check(mockDb);
/** What a new app start begins with: an empty store over the same database. */
const restart = () => useYtDlpStore.setState(fresh, true);

beforeEach(async () => {
  mockDb = openTestDb();
  await mockDb.execAsync('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  mockUpdate.mockResolvedValue('2026.12.12');
  mockVersion.mockResolvedValue('2026.12.12');
  restart();
});

afterEach(() => {
  mockDb.close();
  jest.restoreAllMocks();
});

describe('automatic update', () => {
  it('looks every three days, across starts', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000);
    await check();
    restart();
    now.mockReturnValue(1_000_000_000 + 3 * DAY_MS - 1);
    await check();
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000_000 + 3 * DAY_MS);
    await check();
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });

  const failWith = (code: string) =>
    mockUpdate.mockRejectedValueOnce(Object.assign(new Error('x'), { code }));

  it.each(['offline', 'network'])('tries again next time when it was %s', async code => {
    failWith(code);
    await check();
    expect(useYtDlpStore.getState()).toMatchObject({ failure: null, checkedAt: null });
    restart();
    await check();
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });

  it('waits the usual time after another failure, without calling it up to date', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000);
    failWith('failed');
    await check();
    expect(useYtDlpStore.getState()).toMatchObject({ failure: null, checkedAt: null });
    await check();
    restart();
    await check();
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000_000 + 3 * DAY_MS);
    await check();
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });

  it('can still be asked for in Settings after a failure', async () => {
    failWith('failed');
    await check();
    await useYtDlpStore.getState().check(mockDb, { manual: true });
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });
});

describe('settings row', () => {
  it('shows the version, and the new one after an update', async () => {
    mockUpdate.mockResolvedValue('2027.01.05');
    await render(<YouTubeRow />);
    await waitFor(() => expect(screen.getByText('YouTube 2026.12.12')).toBeTruthy());

    await fireEvent.press(screen.getByLabelText('Check for new YouTube support'));

    await waitFor(() => expect(screen.getByText('YouTube 2027.01.05')).toBeTruthy());
    expect(screen.getByText('Up to date, checked just now')).toBeTruthy();
  });

  it('asks again which version is in use each time it opens', async () => {
    mockVersion.mockResolvedValueOnce('2027.01.05');
    const first = await render(<YouTubeRow />);
    await waitFor(() => expect(screen.getByText('YouTube 2027.01.05')).toBeTruthy());
    await first.unmount();

    // Python has started since, and that release did not load.
    await render(<YouTubeRow />);
    await waitFor(() => expect(screen.getByText('YouTube 2026.12.12')).toBeTruthy());
  });

  it('says when an update was refused and keeps the version', async () => {
    mockUpdate.mockRejectedValue(Object.assign(new Error('x'), { code: 'signature' }));
    await render(<YouTubeRow />);
    await fireEvent.press(screen.getByLabelText('Check for new YouTube support'));

    await waitFor(() => expect(screen.getByText(/couldn't be verified/)).toBeTruthy());
    expect(screen.getByText('YouTube 2026.12.12')).toBeTruthy();
  });
});
