"""yt-dlp behind a small JSON interface for YtDlp.kt.

Every public function returns a JSON string: {"ok": true, ...} or
{"ok": false, "code": <kind>, "message": <yt-dlp's words>}. Kotlin calls them
from one thread, except fetch_update, so nothing here is locked.
"""

import functools
import hashlib
import importlib
import json
import os
import re
import shutil
import sys
import urllib.parse
import urllib.request
import zipfile

import release_signature

RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases'
# GitHub sends downloads on to its storage hosts.
RELEASE_HOSTS = {'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'}
# The program is 3 MB today; anything much larger is not it.
MAX_RELEASE_BYTES = 30 * 1024 * 1024

AUDIO_HOST = '.googlevideo.com'
M4A = '140/bestaudio[ext=m4a]/bestaudio'
SEARCH_RESULTS = 20
MAX_TEXT = 300

_files = _quickjs = _bundled = None


class Failure(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


# yt-dlp has no error codes, so its messages are matched. First hit wins.
_KINDS = [
    ('failed', r'Requested format is not available'),
    ('bot_check', r"confirm you.re not a bot"),
    ('age_restricted', r'confirm your age|age.restricted|inappropriate for some users'),
    ('rate_limited', r'HTTP Error 429|rate.limited'),
    ('region', r'not (made this video )?available in your (country|location)'),
    ('private', r'private video|video is private'),
    ('members', r'members.only|join this channel'),
    ('live', r'live event|premieres|is live'),
    ('network', r'urlopen error|HTTP Error 5\d\d|timed out|failed to resolve|No address associated|'
                r'Network is unreachable|Connection (aborted|refused|reset|broken)|Remote end closed|\bSSL'),
    ('unavailable', r'unavailable|removed|terminated|not available'),
]

# A second try through another client cannot help with these (or, for the bot
# check, would only make it worse).
_FINAL = {'bot_check', 'rate_limited', 'region', 'private', 'members', 'unavailable', 'live', 'network'}


def _kind(error):
    code = getattr(error, 'code', None)
    if isinstance(code, str):
        return code
    return next((code for code, pattern in _KINDS if re.search(pattern, str(error), re.I)), 'failed')


def _answer(job):
    @functools.wraps(job)
    def run(*args):
        try:
            return json.dumps({'ok': True, **job(*args)})
        except Exception as error:
            message = re.sub(r'\x1b\[[0-9;]*m', '', str(error)) or type(error).__name__
            return json.dumps({'ok': False, 'code': _kind(error), 'message': message[:600]})
    return run


class _Quiet:
    """Failures reach the caller as exceptions; the rest is noise on a phone."""

    def debug(self, message):
        pass

    info = warning = error = debug


def configure(files_dir, quickjs_path, bundled_version):
    global _files, _quickjs, _bundled
    _files, _quickjs, _bundled = files_dir, quickjs_path, bundled_version


# region: which yt-dlp

def _updates():
    return os.path.join(_files, 'yt-dlp')


def _number(version):
    """2026.12.06 as (2026, 12, 6), to compare. PyPI writes the same version as 2026.12.6."""
    return tuple(int(part) for part in version.split('.'))


def _is_version(text):
    return re.fullmatch(r'\d{4}\.\d{1,2}\.\d{1,2}(\.\d{1,6})?', text) is not None


def _read(name):
    """A version noted in the updates folder, or None. A damaged note counts as none."""
    try:
        with open(os.path.join(_updates(), name)) as f:
            text = f.read(40).strip()
        return text if _is_version(text) else None
    except (OSError, ValueError):
        return None


def _write(name, version):
    path = os.path.join(_updates(), name)
    if version is None:
        if os.path.exists(path):
            os.remove(path)
        return
    os.makedirs(_updates(), exist_ok=True)
    with open(path + '.new', 'w') as f:
        f.write(version)
        f.flush()
        os.fsync(f.fileno())
    os.replace(path + '.new', path)


def _active():
    """The downloaded yt-dlp in use, or None for the bundled one. A new APK can
    bundle a newer one than was downloaded; then the bundled one wins."""
    version = _read('active')
    if version and _number(version) > _number(_bundled) and os.path.isdir(os.path.join(_updates(), version)):
        return version
    return None


def _forget():
    """Drops the loaded yt-dlp, so the next import reads the active one."""
    for name in [n for n in sys.modules if n.split('.')[0] in ('yt_dlp', 'yt_dlp_ejs')]:
        del sys.modules[name]
    sys.path[:] = [p for p in sys.path if not p.startswith(_updates())]
    importlib.invalidate_caches()


def _load(version):
    """Imports the given downloaded yt-dlp (None: the bundled one) in place of the loaded one."""
    _forget()
    if version:
        sys.path.insert(0, os.path.join(_updates(), version))
    yt_dlp = importlib.import_module('yt_dlp')
    # No plugins: this app has none, and yt-dlp would look for them in several folders.
    yt_dlp.globals.plugin_dirs.value = []
    _cache_parsed_player()
    # Building one runs yt-dlp's start-up code, so a release that cannot start fails here.
    with _new_client(yt_dlp):
        pass
    return yt_dlp


def _is_passing(error):
    """Trouble of the phone (storage, memory), which says nothing about the release."""
    return isinstance(error, (OSError, MemoryError))


def _yt_dlp():
    if 'yt_dlp' in sys.modules:
        return sys.modules['yt_dlp']
    version = _active()
    if version is None:
        return _load(None)
    try:
        return _load(version)
    except Exception as error:
        # A release that does not start here (it may need a newer Python) must
        # not lock the app out: go back to the bundled one, and do not fetch
        # that release again. After passing trouble it gets another chance when
        # the app starts next.
        if not _is_passing(error):
            _write('rejected', version)
            _write('active', None)
        return _load(None)


@_answer
def loaded_version():
    """The yt-dlp that is loaded, which after passing trouble is not the one
    noted as active. None until something has needed it."""
    loaded = sys.modules.get('yt_dlp')
    return {'version': loaded.version.__version__ if loaded else None}


def _cache_parsed_player():
    """Parsing YouTube's player script takes QuickJS seconds. yt-dlp can keep the
    parsed script on disk but has that switched off, since it never trims it."""
    try:
        from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
        EJSBaseJCP._ENABLE_PREPROCESSED_PLAYER_CACHE = True
        folder = os.path.join(_files, 'yt-dlp-cache', EJSBaseJCP._CACHE_SECTION)
    except (ImportError, AttributeError):
        return
    if os.path.isdir(folder):
        paths = sorted((os.path.join(folder, n) for n in os.listdir(folder)), key=os.path.getmtime)
        for path in paths[:-2]:
            os.remove(path)

# endregion


def _new_client(yt_dlp, **options):
    return yt_dlp.YoutubeDL({
        'logger': _Quiet(),
        'noplaylist': True,
        'allowed_extractors': ['youtube', 'youtube:search'],
        'cachedir': os.path.join(_files, 'yt-dlp-cache'),
        'js_runtimes': {'quickjs': {'path': _quickjs}},
        'extractor_args': {'youtube': {'skip': ['hls', 'dash', 'translated_subs']}},
        'socket_timeout': 20,
        **options,
    })


def _client(**options):
    """A new one per call, like a run of the yt-dlp command. A reused one keeps
    YouTube's session: urls of later videos came back refused, and clearing its
    cookies loses the consent it sets up only once."""
    return _new_client(_yt_dlp(), **options)


def _extract(video_id, **options):
    # The video's web page is always loaded: skipping it brings the bot check.
    with _client(**options) as ydl:
        raw = ydl.extract_info(f'https://www.youtube.com/watch?v={video_id}', download=False, process=False)
        if raw.get('live_status') in ('is_live', 'is_upcoming', 'post_live'):
            raise Failure('live', f"live_status is {raw['live_status']}")
        return ydl.process_ie_result(raw, download=False)


def _audio_url(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != 'https' or not (parts.hostname or '').endswith(AUDIO_HOST):
        raise Failure('failed', f'the audio is on an unexpected host: {parts.hostname}')
    return url, urllib.parse.parse_qs(parts.query)


def _is_video_id(text):
    return isinstance(text, str) and re.fullmatch(r'[A-Za-z0-9_-]{11}', text) is not None


@_answer
def resolve_audio(video_id, itag=None, solve=False):
    """Two tries. Without a JavaScript runtime yt-dlp asks a client that needs no
    challenge solved: about a second, and the url works at once. It does not cover
    every video and yt-dlp may drop it, so anything it cannot do goes through
    QuickJS: slower, and YouTube refuses that url until an ad would have played.
    `solve` goes straight there, for a url of the first kind that was refused.
    `itag` asks for the format a half finished download already has."""
    if not _is_video_id(video_id):
        raise Failure('unavailable', 'not a video id')
    if itag is not None and not re.fullmatch(r'[0-9A-Za-z-]{1,12}', itag):
        raise Failure('failed', 'not a format')
    info = None
    if not solve:
        try:
            info = _extract(video_id, format=itag or M4A, js_runtimes={})
        except Exception as error:
            if _kind(error) in _FINAL:
                raise
    solved = info is None
    if solved:
        # Some videos have no audio-only stream; format 18 is a small mp4 with sound.
        info = _extract(video_id, format=itag or f'{M4A}/18/best[protocol=https]')
    url, query = _audio_url(info['url'])
    return {
        'url': url,
        'headers': dict(info.get('http_headers') or {}),
        'availableAt': info.get('available_at') or 0,
        'expiresAt': int(query.get('expire', ['0'])[0]),
        'ext': info['ext'],
        'itag': info['format_id'],
        'solved': solved,
    }


def thumbnail(video_id):
    return f'https://i.ytimg.com/vi/{video_id}/hqdefault.jpg'


@_answer
def search(query):
    with _client(extract_flat=True) as ydl:
        found = ydl.extract_info(f'ytsearch{SEARCH_RESULTS}:{query}', download=False)
    # Channels, playlists and live streams have no duration.
    return {'results': [{
        'id': e['id'],
        'title': (e.get('title') or '')[:MAX_TEXT],
        'uploader': (e.get('channel') or e.get('uploader') or '')[:MAX_TEXT],
        'duration': e['duration'],
        'thumbnail': thumbnail(e['id']),
    } for e in found.get('entries') or [] if e.get('duration') and _is_video_id(e.get('id'))]}


# region: updates

class _KnownHosts(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, url):
        _check_release_host(url)
        return super().redirect_request(request, fp, code, message, headers, url)


def _check_release_host(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != 'https' or parts.hostname not in RELEASE_HOSTS:
        raise Failure('failed', f'the update is on an unexpected host: {parts.hostname}')


def _get(url):
    """The answer's body and the address it finally came from."""
    _check_release_host(url)
    with urllib.request.build_opener(_KnownHosts).open(url, timeout=30) as response:
        body = response.read(MAX_RELEASE_BYTES + 1)
        if len(body) > MAX_RELEASE_BYTES:
            raise Failure('failed', 'the update is too large')
        return body, response.url


@_answer
def fetch_update():
    """Downloads the newest yt-dlp release when it is newer than the one in use,
    and answers with its version, ready for use_update. Takes a while and does
    not touch the loaded yt-dlp, so it may run next to the other functions.

    A release is used only when its checksum file carries a signature by the key
    pinned in this app, the program matches that file, and the program itself
    says it is that version (the signed file does not name one, so an old
    release could otherwise be passed off as a new one)."""
    tag = _get(f'{RELEASES}/latest')[1].rsplit('/', 1)[-1]
    if not _is_version(tag):
        raise Failure('failed', f'unexpected release tag {tag[:40]!r}')
    if _number(tag) <= _number(_active() or _bundled) or tag == _read('rejected'):
        return {'version': None}

    sums = _get(f'{RELEASES}/download/{tag}/SHA2-256SUMS')[0]
    signature = _get(f'{RELEASES}/download/{tag}/SHA2-256SUMS.sig')[0]
    try:
        release_signature.verify(sums, signature)
    except release_signature.BadSignature as error:
        raise Failure('signature', f'yt-dlp {tag}: {error}') from error
    archive = _get(f'{RELEASES}/download/{tag}/yt-dlp')[0]
    expected = next((line.split()[0] for line in sums.decode().splitlines() if line.split()[1:] == ['yt-dlp']), None)
    if hashlib.sha256(archive).hexdigest() != expected:
        raise Failure('checksum', f'yt-dlp {tag} does not match its signed checksum')
    folder = os.path.join(_updates(), tag)
    try:
        _unpack(archive, tag, folder)
    except Exception:
        shutil.rmtree(folder + '.part', ignore_errors=True)
        raise
    return {'version': tag}


@_answer
def use_update(tag):
    """Switches to the release fetch_update left. When it does not start, the one
    from before stays."""
    before = _active()
    try:
        _load(tag)
    except Exception as error:
        if not _is_passing(error):
            _write('rejected', tag)
        shutil.rmtree(os.path.join(_updates(), tag), ignore_errors=True)
        _load(before)
        raise Failure('failed', f'yt-dlp {tag} does not start here: {error}') from error
    _write('active', tag)
    for name in os.listdir(_updates()):
        if name not in ('active', 'rejected', tag):
            shutil.rmtree(os.path.join(_updates(), name), ignore_errors=True)
    return {}


def _unpack(archive, tag, folder):
    """Unpacked rather than imported from the zip, so Python keeps its bytecode."""
    part = folder + '.part'
    for old in (part, folder):
        shutil.rmtree(old, ignore_errors=True)
    os.makedirs(part)
    path = os.path.join(part, 'release.zip')
    with open(path, 'wb') as f:
        f.write(archive)
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        inside = re.search(r"^__version__ = '([^']+)'$", z.read('yt_dlp/version.py').decode(), re.M)
        if inside is None or inside[1] != tag:
            raise Failure('signature', f'the release called {tag} holds {inside and inside[1]}')
        if any(name.split('/')[0] not in ('__main__.py', 'yt_dlp', 'yt_dlp_ejs') or '..' in name for name in names):
            raise Failure('failed', f'yt-dlp {tag} holds files outside its own folders')
        z.extractall(part)
    os.remove(path)
    os.replace(part, folder)

# endregion
