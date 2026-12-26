"""Checks yt-dlp's release signature (SHA2-256SUMS.sig) against its pinned key.

A release holds a file of checksums and an OpenPGP signature over it. Python has
no OpenPGP, but this one case is small: a detached version 4 signature by one
known RSA key. Everything else is refused. The RSA step builds the only padding
that is valid for the hash and compares the whole block, as RFC 8017, 8.2.2 says,
so there is no padding to parse and get wrong.
"""

import hashlib
import hmac

# "Simon Sawicki (yt-dlp signing key)", the key yt-dlp's README names for releases:
# https://github.com/yt-dlp/yt-dlp/blob/master/public.key
FINGERPRINT = 'ac0cbbe6848d6a873464af4e57cf65933b5a7581'
_CREATED = 1677455406
_E = 65537
_N = int(
    'f4ac5f738c63c0b74b6196de42d5e6f371c0155fb35bd6ff9ea908e4f961197531135428375803399e002b94'
    '7766fdf66acd480efa9018ac1eb418a7a0edf7d40dff92d1714a11975e44b61e01aaaa2a14a26d56a50e3bce'
    '04ecedbb75bad3b1cb113400a80ef04cfb88b765aa9a92fad0d21ccabdbb2f1aa681d37798dbd9da22cef9b3'
    'f49ca47f0be3e013d1f8cadcb00dad76cccc7a3e66429d538e3aee97644166754c71750f5f143a9df4b70129'
    '8d8b0ce712628d6c698d185a26561edcd5a19bb590ece39d2e458eaff204724b2260c7ee93711e6eecfcf9da'
    'baba66405b4316bba4b7eda58439e9294986aff23fdc81ea1ff5fef673e84b8ba2a90e47a5b941f012bee167'
    'e96a2120ef92e7bee38f7d920f298c976bfd00ed0a2333080eac3f3ca334fe54290a92427e8a35d9ee01cd8e'
    '670169474a2bb7c320439823adcbc9ce905a41904e28057df4945d61c308ef5a5cd84fdde8ea15680632d094'
    'b2b6e4709916b9663bab9011cbfd391db48cdcae0353d7aab67c66895d5643c9d7b88f49809411be1e4f4e49'
    'f2e4bb71ab3726aaf58ef538c705baecd7804f10ef5f717c4a2ff08505bcd70d2bef02002b76aaa53289dc43'
    'fca271395f2faab327c10a162a96d7840c4dd027e92bae653a1d5c24e2227c284fb5a38ee14f28a76f7c7d46'
    '3f86e7a9dcd39f32f10920c812d7f27cfb085fef4623b26493fcd98d',
    16,
)

_BINARY_DOCUMENT = 0x00
_RSA = 1
# OpenPGP hash id: name, and the DER prefix RFC 8017 puts before the digest.
_HASHES = {
    8: ('sha256', bytes.fromhex('3031300d060960864801650304020105000420')),
    10: ('sha512', bytes.fromhex('3051300d060960864801650304020305000440')),
}
_ISSUER_FINGERPRINT = 33


class BadSignature(Exception):
    pass


def verify(document, signature):
    """Returns when `signature` is the pinned key's signature over `document`, else raises."""
    try:
        _verify(document, signature)
    except (IndexError, ValueError) as error:
        raise BadSignature(f'not a signature: {error}') from error


def _verify(document, signature):
    body = _only_packet(signature)
    version, kind, algorithm, hash_id = body[0], body[1], body[2], body[3]
    if (version, kind, algorithm) != (4, _BINARY_DOCUMENT, _RSA) or hash_id not in _HASHES:
        raise BadSignature('not the kind of signature yt-dlp makes')
    hashed_end = 6 + int.from_bytes(body[4:6])
    hashed = body[:hashed_end]
    if _issuer(body[6:hashed_end]) != FINGERPRINT:
        raise BadSignature('made by another key')
    # The unhashed part proves nothing and is skipped, with the two check bytes after it.
    at = hashed_end + 2 + int.from_bytes(body[hashed_end:hashed_end + 2]) + 2
    bits = int.from_bytes(body[at:at + 2])
    value = body[at + 2:]
    if len(value) != (bits + 7) // 8:
        raise BadSignature('the signature is cut short')

    name, prefix = _HASHES[hash_id]
    trailer = b'\x04\xff' + len(hashed).to_bytes(4)
    digest = hashlib.new(name, document + hashed + trailer).digest()
    size = (_N.bit_length() + 7) // 8
    tail = b'\x00' + prefix + digest
    expected = b'\x00\x01' + b'\xff' * (size - 2 - len(tail)) + tail
    number = int.from_bytes(value)
    if number >= _N or not hmac.compare_digest(pow(number, _E, _N).to_bytes(size), expected):
        raise BadSignature('the signature does not match')


def _only_packet(data):
    """The body of the one signature packet in `data` (old header format, as GnuPG writes it)."""
    tag = data[0]
    if tag & 0xfc != 0x88 or tag & 3 == 3:
        raise BadSignature('not a signature packet')
    start = 1 + (1 << (tag & 3))
    if len(data) != start + int.from_bytes(data[1:start]):
        raise BadSignature('the signature file has the wrong length')
    return data[start:]


def _issuer(subpackets):
    """The fingerprint of the signing key, from the signed subpackets."""
    at = 0
    while at < len(subpackets):
        length = subpackets[at]
        if length >= 192 or length == 0:
            raise BadSignature('a subpacket this file never has')
        packet = subpackets[at + 1:at + 1 + length]
        if packet[0] == _ISSUER_FINGERPRINT and packet[1] == 4:
            return packet[2:].hex()
        at += 1 + length
    return None


def pinned_key_fingerprint():
    """The fingerprint computed from the pinned numbers, so a test can catch a typo in them."""
    def number(value):
        return value.bit_length().to_bytes(2) + value.to_bytes((value.bit_length() + 7) // 8)
    body = b'\x04' + _CREATED.to_bytes(4) + bytes([_RSA]) + number(_N) + number(_E)
    return hashlib.sha1(b'\x99' + len(body).to_bytes(2) + body).hexdigest()
