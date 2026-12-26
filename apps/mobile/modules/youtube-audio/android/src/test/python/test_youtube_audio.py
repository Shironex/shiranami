import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

import support
import release_signature
import youtube_audio as ya

ID = 'abcdefghijk'
URL = 'https://rr1---sn-x.googlevideo.com/videoplayback?expire=2000000000&itag=140'
BUNDLED = '2026.12.12'
NEWER = '2027.01.05'


def info(**changes):
    return {'url': URL, 'ext': 'm4a', 'format_id': '140', 'http_headers': {'User-Agent': 'x'}, **changes}


class WithFakes(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.files = os.path.join(temp.name, 'files')
        bundled = os.path.join(temp.name, 'bundled')
        os.makedirs(self.files)
        support.write_fake(bundled, BUNDLED)
        path = list(sys.path)
        sys.path.insert(0, bundled)
        self.addCleanup(lambda: sys.path.__setitem__(slice(None), path))
        ya.configure(self.files, '/lib/libqjs.so', BUNDLED)
        ya._forget()
        self.addCleanup(ya._forget)

    def ask(self, name, *args):
        return json.loads(getattr(ya, name)(*args))

    def answers(self, *answers):
        yt_dlp = ya._yt_dlp()
        yt_dlp.answers[:] = answers
        yt_dlp.calls.clear()
        return yt_dlp.calls


class ResolveAudio(WithFakes):
    def test_takes_the_route_without_javascript_first(self):
        calls = self.answers(info(available_at=5))
        answer = self.ask('resolve_audio', ID)
        self.assertEqual(answer, {
            'ok': True, 'url': URL, 'headers': {'User-Agent': 'x'}, 'availableAt': 5,
            'expiresAt': 2000000000, 'ext': 'm4a', 'itag': '140', 'solved': False,
        })
        self.assertEqual(calls[0][0], f'https://www.youtube.com/watch?v={ID}')
        self.assertEqual(calls[0][1]['js_runtimes'], {})

    def test_goes_through_quickjs_when_that_fails(self):
        calls = self.answers(Exception('Sign in to confirm your age'), info(format_id='18', ext='mp4'))
        answer = self.ask('resolve_audio', ID)
        self.assertEqual((answer['itag'], answer['solved']), ('18', True))
        self.assertEqual(calls[1][1]['js_runtimes'], {'quickjs': {'path': '/lib/libqjs.so'}})

    def test_solve_skips_the_first_route_and_keeps_the_format(self):
        calls = self.answers(info())
        self.assertTrue(self.ask('resolve_audio', ID, '140', True)['solved'])
        self.assertEqual([c[1]['format'] for c in calls], ['140'])

    def test_a_final_answer_is_not_asked_for_twice(self):
        calls = self.answers(Exception("Sign in to confirm you're not a bot"))
        self.assertEqual(self.ask('resolve_audio', ID)['code'], 'bot_check')
        self.assertEqual(len(calls), 1)

    def test_a_new_client_for_every_call(self):
        self.answers(info(), info())
        with mock.patch.object(ya, '_new_client', wraps=ya._new_client) as made:
            self.ask('resolve_audio', ID)
            self.ask('resolve_audio', ID)
        self.assertEqual(made.call_count, 2)

    def test_refuses_what_is_not_a_video_id_before_asking(self):
        calls = self.answers()
        for bad in ('', 'abc', ID + '\n', '../../etc/x', 'abcdefghij;', 'https://evil', None):
            with self.subTest(id=bad):
                self.assertEqual(self.ask('resolve_audio', bad)['code'], 'unavailable')
        self.assertEqual(self.ask('resolve_audio', ID, 'best;rm')['code'], 'failed')
        self.assertEqual(calls, [])

    def test_refuses_audio_on_another_host(self):
        for url in ('http://a.googlevideo.com/x', 'https://evil.example/x', 'https://googlevideo.com.evil.example/x',
                    'file:///data/x'):
            self.answers(info(url=url))
            with self.subTest(url=url):
                self.assertEqual(self.ask('resolve_audio', ID)['code'], 'failed')

    def test_a_live_stream_is_told_apart(self):
        for status in ('is_live', 'is_upcoming', 'post_live'):
            self.answers(info(live_status=status))
            self.assertEqual(self.ask('resolve_audio', ID)['code'], 'live')


class Failures(unittest.TestCase):
    # The words yt-dlp used for these in real answers.
    MESSAGES = {
        'removed for violating': ("This video has been removed for violating YouTube's Terms of Service", 'unavailable'),
        'region': ('The uploader has not made this video available in your country\nThis video is available in Japan.', 'region'),
        'private': ('Private video. If the owner of this video has granted you access, please sign in.', 'private'),
        'missing': ('This video is unavailable', 'unavailable'),
        'age': ('Sign in to confirm your age. This video may be inappropriate for some users.', 'age_restricted'),
        'bot': ("Sign in to confirm you’re not a bot. Use --cookies", 'bot_check'),
        'members': ("Join this channel to get access to members-only content like this video", 'members'),
        'premiere': ('Premieres in 3 hours', 'live'),
        'busy': ('HTTP Error 429: Too Many Requests', 'rate_limited'),
        'offline': ("Failed to resolve 'www.youtube.com' ([Errno 7] No address associated with hostname)", 'network'),
        'youtube down': ('Unable to download API page: HTTP Error 503: Service Unavailable', 'network'),
        'update offline': ('<urlopen error [Errno 7] No address associated with hostname>', 'network'),
        'format': ('Requested format is not available. Use --list-formats', 'failed'),
        'else': ('Something new', 'failed'),
    }

    def test_kinds(self):
        for name, (message, kind) in self.MESSAGES.items():
            with self.subTest(name):
                self.assertEqual(ya._kind(Exception(message)), kind)


class Search(WithFakes):
    def test_keeps_playable_videos_and_builds_the_cover_address(self):
        entry = {'id': ID, 'title': 'T' * 500, 'channel': 'C', 'duration': 61.0,
                 'thumbnails': [{'url': 'https://evil.example/x.jpg'}]}
        calls = self.answers({'entries': [entry, {'id': ID, 'title': 'live now'}, {**entry, 'id': '../x'}]})
        self.assertEqual(self.ask('search', 'rain & "snow"')['results'], [{
            'id': ID, 'title': 'T' * 300, 'uploader': 'C', 'duration': 61.0,
            'thumbnail': f'https://i.ytimg.com/vi/{ID}/hqdefault.jpg',
        }])
        self.assertEqual(calls[0][0], 'ytsearch20:rain & "snow"')


class Update(WithFakes):
    def install(self, tag, archive=None, signature_ok=True):
        github = support.FakeGitHub(tag, archive or support.zipped(support.fake_files(tag)))
        verify = mock.Mock(side_effect=None if signature_ok else release_signature.BadSignature('no'))
        with mock.patch.object(ya, '_get', github), mock.patch.object(release_signature, 'verify', verify):
            return self.update(), github

    def update(self):
        fetched = self.ask('fetch_update')
        if not fetched['ok'] or not fetched['version']:
            return fetched
        used = self.ask('use_update', fetched['version'])
        return {**used, 'version': fetched['version']}

    def left(self):
        folder = pathlib.Path(self.files, 'yt-dlp')
        return sorted(p.name for p in folder.iterdir()) if folder.exists() else []

    def using(self):
        return ya._yt_dlp().version.__version__

    def restart(self):
        ya._forget()
        return self.using()

    def test_installs_a_newer_release_and_keeps_it_after_a_restart(self):
        answer, _ = self.install(NEWER)
        self.assertEqual(answer, {'ok': True, 'version': NEWER})
        self.assertEqual(self.left(), [NEWER, 'active'])
        self.assertEqual(self.restart(), NEWER)

    def test_the_next_update_removes_the_one_before(self):
        self.install(NEWER)
        self.install('2027.02.01')
        self.assertEqual(self.left(), ['2027.02.01', 'active'])

    def test_downloads_nothing_when_there_is_nothing_newer(self):
        for tag in (BUNDLED, '2026.11.30', '2025.12.31'):
            answer, github = self.install(tag)
            self.assertEqual(answer, {'ok': True, 'version': None})
            self.assertEqual(github.asked, ['latest'])

    def test_a_bad_signature_stops_it_before_the_program_is_fetched(self):
        answer, github = self.install(NEWER, signature_ok=False)
        self.assertEqual(answer['code'], 'signature')
        self.assertNotIn('yt-dlp', github.asked)
        self.assertEqual((self.left(), self.using()), ([], BUNDLED))

    def test_a_bad_checksum_leaves_nothing_behind(self):
        github = support.FakeGitHub(NEWER, support.zipped(support.fake_files(NEWER)))
        github.archive += b'x'
        with mock.patch.object(ya, '_get', github), mock.patch.object(release_signature, 'verify'):
            self.assertEqual(self.update()['code'], 'checksum')
        self.assertEqual((self.left(), self.using()), ([], BUNDLED))

    def test_an_old_release_under_a_new_name_is_refused(self):
        answer, _ = self.install(NEWER, support.zipped(support.fake_files('2026.01.01')))
        self.assertEqual(answer['code'], 'signature')
        self.assertEqual((self.left(), self.using()), ([], BUNDLED))

    def test_refuses_files_outside_its_folders(self):
        for name in ('../evil.py', 'requests/__init__.py', 'yt_dlp/../../x', '/abs'):
            with self.subTest(name):
                answer, _ = self.install(NEWER, support.zipped({**support.fake_files(NEWER), name: ''}))
                self.assertEqual(answer['code'], 'failed')
                self.assertEqual(self.left(), [])

    def test_a_release_that_does_not_start_is_dropped_and_not_fetched_again(self):
        broken = support.zipped(support.fake_files(NEWER, init='raise ImportError("needs a newer Python")'))
        answer, _ = self.install(NEWER, broken)
        self.assertEqual(answer['code'], 'failed')
        self.assertEqual((self.left(), self.using()), (['rejected'], BUNDLED))
        answer, github = self.install(NEWER, broken)
        self.assertEqual((answer['version'], github.asked), (None, ['latest']))

    def test_a_release_that_does_not_start_leaves_the_update_before_it_in_use(self):
        self.install(NEWER)
        broken = support.zipped(support.fake_files('2027.02.01', init='raise ImportError("x")'))
        self.install('2027.02.01', broken)
        self.assertEqual(self.using(), NEWER)
        self.assertEqual(self.restart(), NEWER)

    def test_an_installed_release_that_breaks_later_falls_back_to_the_bundled_one(self):
        self.install(NEWER)
        pathlib.Path(self.files, 'yt-dlp', NEWER, 'yt_dlp', '__init__.py').write_text('raise SyntaxError("x")')
        self.assertEqual(self.restart(), BUNDLED)
        self.assertEqual(self.restart(), BUNDLED)
        self.assertIn('rejected', self.left())

    def test_passing_trouble_keeps_the_installed_release_for_the_next_start(self):
        self.install(NEWER)
        start = pathlib.Path(self.files, 'yt-dlp', NEWER, 'yt_dlp', '__init__.py')
        works = start.read_text()
        for trouble in ('OSError(5, "I/O error")', 'MemoryError()'):
            with self.subTest(trouble):
                start.write_text(f'raise {trouble}')
                self.assertEqual(self.restart(), BUNDLED)
                self.assertEqual(self.using(), BUNDLED)
                self.assertEqual(self.left(), [NEWER, 'active'])
                start.write_text(works)
                self.assertEqual(self.restart(), NEWER)

    def test_says_which_one_is_loaded_and_nothing_before_that(self):
        self.install(NEWER)
        ya._forget()
        self.assertEqual(self.ask('loaded_version'), {'ok': True, 'version': None})
        pathlib.Path(self.files, 'yt-dlp', NEWER, 'yt_dlp', '__init__.py').write_text('raise MemoryError()')
        self.using()
        self.assertEqual(self.ask('loaded_version'), {'ok': True, 'version': BUNDLED})

    def test_passing_trouble_during_an_update_lets_it_be_fetched_again(self):
        broken = support.zipped(support.fake_files(NEWER, init='raise OSError(28, "No space left on device")'))
        answer, _ = self.install(NEWER, broken)
        self.assertEqual(answer['code'], 'failed')
        self.assertEqual((self.left(), self.using()), ([], BUNDLED))
        answer, _ = self.install(NEWER)
        self.assertEqual((answer, self.using()), ({'ok': True, 'version': NEWER}, NEWER))

    def test_an_app_update_that_bundles_a_newer_one_wins(self):
        self.install(NEWER)
        ya.configure(self.files, '/lib/libqjs.so', '2027.03.01')
        self.assertEqual(self.restart(), BUNDLED)

    def test_a_damaged_note_counts_as_none(self):
        self.install(NEWER)
        for text in ('', '../../x', '\0', 'x' * 100):
            pathlib.Path(self.files, 'yt-dlp', 'active').write_text(text)
            self.assertEqual(self.restart(), BUNDLED)

    def test_asks_known_hosts_only(self):
        for url in ('http://github.com/x', 'https://evil.example/x', 'https://github.com.evil.example/x', 'file:///x'):
            with self.subTest(url), self.assertRaises(ya.Failure):
                ya._get(url)
            with self.subTest(redirect=url), self.assertRaises(ya.Failure):
                ya._KnownHosts().redirect_request(None, None, 302, 'Found', {}, url)

    def test_a_strange_tag_is_refused(self):
        answer, _ = self.install('../../latest')
        self.assertEqual(answer['code'], 'failed')


if __name__ == '__main__':
    unittest.main()
