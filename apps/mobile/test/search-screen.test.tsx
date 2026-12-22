import { render, screen } from '@testing-library/react-native';
import SearchScreen from '@/app/(tabs)/search';

const mockSettings = { serverUrl: '' };
const mockSearch = jest.fn();

jest.mock('@/context/SettingsContext', () => ({
  useSettingsContext: () => ({ settings: mockSettings, loaded: true, update: jest.fn() }),
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/window/WindowHeader', () => ({
  WindowHeader: () => null,
  useWindowInset: () => 0,
  useWindowScroll: () => ({ scrollY: { value: 0 } }),
}));
jest.mock('@/components/nav/Dock', () => ({ useDockInset: () => 0 }));
jest.mock('@/hooks/useYouTubeSearch', () => ({ useYouTubeSearch: () => mockSearch() }));
jest.mock('@/hooks/useYouTubeSave', () => ({ useYouTubeSave: jest.fn() }));
jest.mock('@/hooks/useYouTubeStream', () => ({ useYouTubeStream: jest.fn() }));

describe('search without a server', () => {
  it('explains what is missing and offers no search', async () => {
    await render(<SearchScreen />);

    expect(screen.getByText('No server set')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a server' })).toBeTruthy();
    expect(screen.queryByLabelText('Search YouTube')).toBeNull();
    expect(mockSearch).not.toHaveBeenCalled();
  });
});
