"""Writes lib/licenses.json, the notices the Licenses screen shows for the
components modules/youtube-audio adds to the Android app.

    python3 scripts/make-licenses.py                 # after a version changes
    python3 scripts/make-licenses.py --check app.apk # does an APK match the list

(A python.org Python on a Mac needs SSL_CERT_FILE=/etc/ssl/cert.pem for the first.)

The texts come from each project's own release, by tag. The check reads the
versions out of the native libraries in the APK and names any library or Python
package that is in there but not in the list.
"""

import io
import json
import re
import sys
import urllib.request
import zipfile
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
OUT = APP / 'lib/licenses.json'
GRADLE = (APP / 'modules/youtube-audio/android/build.gradle').read_text()

RAW = 'https://raw.githubusercontent.com'
SETUPTOOLS = f'{RAW}/pypa/setuptools/v68.2.2'

PYTHON = '3.14.8'
CHAQUOPY = '17.2.0'
QUICKJS = '0.18.0'

SQLITE_TEXT = (
    'SQLite is in the public domain. All of the code and documentation in SQLite has been '
    'dedicated to the public domain by the authors. See https://www.sqlite.org/copyright.html.'
)
XZ_TEXT = (
    'This app contains liblzma from XZ Utils, which is in the public domain. '
    'See https://tukaani.org/xz/.'
)

# Name, version, license, texts (an address, or the words themselves).
FIXED = [
    ('Python', PYTHON, 'PSF License 2', [f'{RAW}/python/cpython/v{PYTHON}/Doc/license.rst']),
    ('Chaquopy', CHAQUOPY, 'MIT', [f'{RAW}/chaquo/chaquopy/{CHAQUOPY}/LICENSE.txt']),
    ('QuickJS-NG', QUICKJS, 'MIT', [f'{RAW}/quickjs-ng/quickjs/v{QUICKJS}/LICENSE']),
    ('astring', '1.9.0', 'MIT', [f'{RAW}/davidbonnet/astring/v1.9.0/LICENSE']),
    ('meriyah', '7.4.2', 'ISC', [f'{RAW}/meriyah/meriyah/v7.4.2/LICENSE.md']),
    ('OpenSSL', '3.5.9', 'Apache 2.0', [f'{RAW}/openssl/openssl/openssl-3.5.9/LICENSE.txt']),
    ('SQLite', '3.53.4', 'Public domain', [SQLITE_TEXT]),
    ('Expat', '2.8.5', 'MIT', [f'{RAW}/libexpat/libexpat/R_2_8_5/COPYING']),
    ('libffi', '3.4.4', 'MIT', [f'{RAW}/libffi/libffi/v3.4.4/LICENSE']),
    ('bzip2', '1.0.8', 'bzip2 license', ['https://gitlab.com/bzip2/bzip2/-/raw/bzip2-1.0.8/LICENSE']),
    ('XZ Utils (liblzma)', '5.4.6', 'Public domain', [XZ_TEXT]),
    ('Zstandard', '1.5.7', 'BSD', [f'{RAW}/facebook/zstd/v1.5.7/LICENSE']),
    ('HACL*', '', 'MIT', [f'{RAW}/python/cpython/v{PYTHON}/Modules/_hacl/Hacl_Hash_SHA3.c']),
    ('pyelftools', '0.26', 'Public domain, MIT', [
        f'{RAW}/eliben/pyelftools/v0.26/LICENSE',
        f'{RAW}/eliben/pyelftools/v0.26/elftools/construct/LICENSE',
    ]),
    ('setuptools (pkg_resources)', '68.2.2', 'MIT, BSD, Apache 2.0, PSF', [f'{SETUPTOOLS}/LICENSE'] + [
        f'{SETUPTOOLS}/pkg_resources/_vendor/{path}' for path in (
            'importlib_resources-5.10.2.dist-info/LICENSE',
            'jaraco.text-3.7.0.dist-info/LICENSE',
            'more_itertools-9.1.0.dist-info/LICENSE',
            'packaging-23.1.dist-info/LICENSE.BSD',
            'platformdirs-2.6.2.dist-info/licenses/LICENSE',
            'typing_extensions-4.4.0.dist-info/LICENSE',
            'zipp-3.7.0.dist-info/LICENSE',
        )
    ]),
]

LICENSES = {
    'yt-dlp': 'Unlicense', 'yt-dlp-ejs': 'Unlicense', 'requests': 'Apache 2.0', 'urllib3': 'MIT',
    'idna': 'BSD', 'certifi': 'MPL 2.0', 'charset-normalizer': 'MIT',
}


def get(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def python_packages():
    """The packages build.gradle installs, as (name, version)."""
    yt_dlp = re.search(r"def ytDlpVersion = '([^']+)'", GRADLE)[1]
    pins = re.findall(r"""install ['"]([\w-]+)==([^'"]+)['"]""", GRADLE)
    return [(name, version.replace('$ytDlpVersion', yt_dlp)) for name, version in pins]


def wheel_notices(name, version):
    """The license and notice files inside the package's own wheel."""
    files = json.loads(get(f'https://pypi.org/pypi/{name}/{version}/json'))['urls']
    # Android installs the pure Python wheel.
    url = next(f['url'] for f in files if f['filename'].endswith('-none-any.whl'))
    with zipfile.ZipFile(io.BytesIO(get(url))) as wheel:
        names = [n for n in sorted(wheel.namelist()) if re.search(r'dist-info/.*(LICENSE|NOTICE)', n)]
        return [wheel.read(n).decode() for n in names]


def plain(text):
    """The words of a reStructuredText page or a C file's opening comment."""
    if text.startswith('/*'):
        return re.sub(r'^ ?\* ?', '', text[2:text.index('*/')], flags=re.M).strip()
    if not text.startswith('.. '):
        return text.strip()
    text = re.sub(r'^\.\. .*\n(?:[ ]+.*\n)*', '', text, flags=re.M)
    # The terms, without the table of old releases above them.
    text = text[text.index('Terms and conditions'):]
    text = re.sub(r':[a-z:]+:`!?([^`<]+?)(?: <[^`]*>)?`', r'\1', text)
    text = re.sub(r'`+([^`<]+?)(?: <([^`>]*)>)?`+_*', lambda m: ' '.join(filter(None, m.groups())), text)
    text = re.sub(r'::$', ':', text, flags=re.M)
    text = re.sub(r'^[-=*]{4,}\n', '', text, flags=re.M)
    return text.strip()


def flowing(text):
    """Joins lines that were broken at 80 columns, which a phone would break again.
    Lines that start an item or a copyright notice stay their own."""
    start = r'(?:[-*]|\(?(?:\d{1,2}|[a-z])[.)])\s|Copyright|http'
    paragraphs = re.split(r'\n\s*\n', re.sub(r'^-{10,}$', '', text, flags=re.M).strip())
    return '\n\n'.join(
        '\n'.join(re.sub(r'\s+', ' ', line).strip() for line in re.split(rf'\n(?=\s*(?:{start}))', p))
        for p in paragraphs
    )


def write():
    entries = []
    for name, version in python_packages():
        entries.append((name, version, LICENSES[name], wheel_notices(name, version)))
    for name, version, license, sources in FIXED:
        texts = [plain(get(s).decode()) if s.startswith('https://') else s for s in sources]
        entries.append((name, version, license, texts))
    entries = [
        {
            'id': re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-'),
            'name': name, 'version': version, 'license': license,
            'text': '\n\n'.join(flowing(t) for t in texts),
        }
        for name, version, license, texts in entries
    ]
    entries.sort(key=lambda e: e['name'].lower())
    OUT.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + '\n')
    print(f'{len(entries)} components, {OUT.stat().st_size // 1024} KB')


def check(apk):
    listed = {e['name']: e['version'] for e in json.loads(OUT.read_text())}
    problems = []

    def expect(name, pattern, data):
        found = re.search(pattern, data)
        version = found and found[1].decode()
        print(f'{name:22} listed {listed.get(name)}, in the APK {version}')
        if version != listed.get(name):
            problems.append(name)

    with zipfile.ZipFile(apk) as z:
        libs = {n.rsplit('/', 1)[1]: n for n in z.namelist() if n.startswith('lib/arm64-v8a/')}
        crypto = z.read(libs['libcrypto_python.so'])
        expect('OpenSSL', rb'OpenSSL (\d+\.\d+\.\d+) ', crypto)
        expect('Python', rb'\0(3\.14\.\d+)\0', z.read(libs['libpython3.14.so']))
        expect('SQLite', rb'(3\.\d{2}\.\d+)\0', z.read(libs['libsqlite3_python.so']))
        expect('QuickJS-NG', rb'\0(0\.\d+\.\d+)\0', z.read(libs['libqjs.so']))

        def inside(name):
            return zipfile.ZipFile(io.BytesIO(z.read(f'assets/chaquopy/{name}')))

        natives = [inside(n) for n in ('stdlib-arm64-v8a.imy', 'bootstrap-native/arm64-v8a.imy')
                   if f'assets/chaquopy/{n}' in z.namelist()]
        modules = {n: a.read(n) for a in natives for n in a.namelist() if n.endswith('.so')}
        for n in z.namelist():
            if n.startswith('assets/chaquopy/bootstrap-native/arm64-v8a/') and n.endswith('.so'):
                modules[n.rsplit('/', 1)[1]] = z.read(n)

        def module(name):
            return next((data for n, data in modules.items() if n.startswith(name)), b'')

        expect('Expat', rb'expat_(\d+\.\d+\.\d+)', module('pyexpat'))
        expect('bzip2', rb'(\d+\.\d+\.\d+), \d+-\w+-\d{4}', module('_bz2'))
        expect('XZ Utils (liblzma)', rb'\0(5\.\d+\.\d+)\0', module('_lzma'))
        expect('Zstandard', rb'\0(1\.\d+\.\d+)\0', module('_zstd'))

        packages = set()
        for asset in ('requirements-common.imy', 'requirements-arm64-v8a.imy'):
            if f'assets/chaquopy/{asset}' in z.namelist():
                packages |= {
                    (m[1].replace('_', '-'), m[2]) for m in
                    (re.match(r'([\w.]+)-([\d.]+)\.dist-info/', n) for n in inside(asset).namelist()) if m
                }
        print('Python packages:', ', '.join(f'{n} {v}' for n, v in sorted(packages)))
        problems += [n for n, v in packages if listed.get(n) != v]
        problems += [n for n, _ in python_packages() if n not in dict(packages)]
        solver = inside('requirements-common.imy').read('yt_dlp_ejs/yt/solver/lib.min.js').decode()
        for name, version in re.findall(r'\* Name: (\S+).*?\* Version: (\S+)', solver, re.S):
            print(f'{name:22} listed {listed.get(name)}, in the APK {version}')
            if listed.get(name) != version:
                problems.append(name)
    sys.exit(f'Not as listed: {", ".join(problems)}' if problems else 0)


if __name__ == '__main__':
    check(sys.argv[2]) if sys.argv[1:2] == ['--check'] else write()
