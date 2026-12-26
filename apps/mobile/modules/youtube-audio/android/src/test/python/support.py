"""Puts the module's Python on the path and stands in for yt-dlp and GitHub."""

import hashlib
import io
import pathlib
import sys
import textwrap
import zipfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).parents[2] / 'main' / 'python'))

# The part of yt-dlp that youtube_audio.py touches. `answers` holds one entry
# per expected extract_info call: a dict to return, or an exception to raise.
FAKE_INIT = '''
from . import globals, version
calls = []
answers = []

class YoutubeDL:
    def __init__(self, options):
        self.options = options
    def __enter__(self):
        return self
    def __exit__(self, *_):
        pass
    def extract_info(self, url, **kwargs):
        calls.append((url, self.options))
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer
    def process_ie_result(self, raw, download):
        return raw
'''
FAKE_GLOBALS = '''
class _Box:
    value = ['default']
plugin_dirs = _Box()
'''


def fake_files(version, init=FAKE_INIT):
    return {
        'yt_dlp/__init__.py': textwrap.dedent(init),
        'yt_dlp/globals.py': textwrap.dedent(FAKE_GLOBALS),
        'yt_dlp/version.py': f"__version__ = '{version}'\n",
    }


def write_fake(folder, version):
    for name, text in fake_files(version).items():
        path = pathlib.Path(folder, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)


def zipped(files):
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as z:
        for name, text in files.items():
            z.writestr(name, text)
    return data.getvalue()


class FakeGitHub:
    """Answers youtube_audio._get for one release."""

    def __init__(self, tag, archive):
        self.tag = tag
        self.archive = archive
        self.sums = f'{hashlib.sha256(archive).hexdigest()}  yt-dlp\n{"0" * 64}  yt-dlp.exe\n'.encode()
        self.asked = []

    def __call__(self, url):
        name = url.rsplit('/', 1)[-1]
        self.asked.append(name)
        if name == 'latest':
            return b'', f'https://github.com/yt-dlp/yt-dlp/releases/tag/{self.tag}'
        return {'SHA2-256SUMS': self.sums, 'SHA2-256SUMS.sig': b'signed', 'yt-dlp': self.archive}[name], url
