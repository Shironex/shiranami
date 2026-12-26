"""The fixtures are the real files of yt-dlp 2026.12.12."""

import pathlib
import unittest

import support  # noqa: F401  (puts the module on the path)
import release_signature as rs

FIXTURES = pathlib.Path(__file__).parent / 'fixtures'
SUMS = (FIXTURES / 'SHA2-256SUMS').read_bytes()
SIGNATURE = (FIXTURES / 'SHA2-256SUMS.sig').read_bytes()


class ReleaseSignature(unittest.TestCase):
    def refuse(self, document, signature):
        with self.assertRaises(rs.BadSignature):
            rs.verify(document, signature)

    def test_the_pinned_numbers_are_the_key_yt_dlp_names(self):
        self.assertEqual(rs.pinned_key_fingerprint(), rs.FINGERPRINT)

    def test_accepts_the_real_signature(self):
        rs.verify(SUMS, SIGNATURE)

    def test_refuses_a_changed_checksum_file(self):
        self.refuse(SUMS.replace(b'64dc', b'64dd', 1), SIGNATURE)
        self.refuse(SUMS + b'\n', SIGNATURE)
        self.refuse(b'', SIGNATURE)

    def test_refuses_every_changed_signed_byte(self):
        # Header, signed subpackets and the number itself. The unsigned part in
        # between (bytes 38 to 51) proves nothing either way.
        for at in [*range(0, 38), 53, 54, len(SIGNATURE) // 2, len(SIGNATURE) - 1]:
            changed = bytearray(SIGNATURE)
            changed[at] ^= 1
            with self.subTest(byte=at):
                self.refuse(SUMS, bytes(changed))

    def test_refuses_files_that_are_no_signature(self):
        for data in (b'', b'\x89', b'<html>Not Found</html>', SIGNATURE[:-1], SIGNATURE + b'\x00', SIGNATURE * 2):
            with self.subTest(data=data[:12]):
                self.refuse(SUMS, data)

    def test_refuses_numbers_without_a_signature(self):
        # 0 and 1 are their own power, whatever the key.
        for value in (0, 1):
            size = len(SIGNATURE) - 54
            self.refuse(SUMS, SIGNATURE[:-size] + value.to_bytes(size))


if __name__ == '__main__':
    unittest.main()
