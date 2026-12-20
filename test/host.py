import json
import os
import socket
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path

HOST = Path(__file__).resolve().parents[1] / 'bitter-browser'


class Host(unittest.TestCase):
    def message(self):
        n, = struct.unpack('=I', self.host.stdout.read(4))
        return json.loads(self.host.stdout.read(n))

    def connect(self, payload):
        client = socket.socket(socket.AF_UNIX)
        client.settimeout(2)
        self.addCleanup(client.close)
        client.connect(str(self.path))
        client.sendall(payload + b'\n')
        return client

    def test_round_trip(self):
        with tempfile.TemporaryDirectory() as d:
            self.path = Path(d) / 'bitter-browser/control.sock'
            with subprocess.Popen([HOST, 'chrome-extension://fixture/'],
                                  env={**os.environ, 'XDG_RUNTIME_DIR': d},
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as self.host:
                try:
                    self.assertEqual(self.message(), {'ready': True})
                    self.assertEqual(self.path.stat().st_mode & 0o777, 0o700)
                    for bad in (b'{', b'null', b'{"ready":true}', b'{"action":"read","tab":{}}'):
                        self.assertEqual(self.connect(bad).recv(1), b'')
                    client = self.connect(b'{"action":"read","tab":10,"ready":true}')
                    self.assertEqual(self.message(), {'action': 'read', 'tab': 10})
                    data = json.dumps({'data': 'x' * 32768}).encode()
                    self.host.stdin.write(struct.pack('=I', len(data)) + data)
                    self.host.stdin.flush()
                    with client.makefile('rb') as reply:
                        self.assertEqual(reply.readline(), data + b'\n')
                finally:
                    self.host.stdin.close()
                    self.host.wait(3)
            self.assertFalse(self.path.exists())


if __name__ == '__main__':
    unittest.main()
