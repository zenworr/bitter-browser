import json
import os
import select
import socket
import struct
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

HOST = Path(__file__).resolve().parents[1] / "bitter-browser"


class Host(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "bitter-browser/control.sock"
        self.host = subprocess.Popen(
            [HOST, "chrome-extension://fixture/"],
            env={**os.environ, "XDG_RUNTIME_DIR": temp.name},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            bufsize=0,
        )
        self.addCleanup(self.shutdown)
        self.assertEqual(self.message(), {"ready": 2})

    def shutdown(self):
        self.host.stdin.close()
        self.host.wait(3)
        self.host.stdout.close()
        self.assertEqual(self.host.returncode, 0)
        self.assertFalse(self.path.exists())

    def message(self):
        self.assertTrue(select.select([self.host.stdout], [], [], 2)[0])
        (n,) = struct.unpack("=I", self.host.stdout.read(4))
        data = bytearray()
        while len(data) < n:
            part = self.host.stdout.read(n - len(data))
            self.assertTrue(part)
            data.extend(part)
        return json.loads(data)

    def reply(self, request, result):
        payload = json.dumps([request["id"], result]).encode()
        chunk = memoryview(struct.pack("=I", len(payload)) + payload)
        while chunk:
            chunk = chunk[self.host.stdin.write(chunk):]

    def connect(self, payload):
        client = socket.socket(socket.AF_UNIX)
        client.settimeout(2)
        self.addCleanup(client.close)
        client.connect(str(self.path))
        client.sendall(payload + b"\n")
        return client

    def test_round_trip(self):
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o700)
        for bad in (b"{", b"null", b'{"ready":true}', b'{"action":"read","tab":{}}'):
            self.assertEqual(self.connect(bad).recv(1), b"")
        client = self.connect(b'{"action":"read","tab":10,"ready":true,"id":0,"offset":40}')
        request = self.message()
        self.assertEqual(request["request"], {"action": "read", "tab": 10, "offset": 40})
        self.assertNotEqual(request["id"], 0)
        self.assertGreater(request["deadline"], time.time() * 1000)
        result = {"data": "x" * 32768 + ",[]"}
        self.reply(request, result)
        with client.makefile("rb") as reply:
            self.assertEqual(json.loads(reply.readline()), result)

    def test_tabs_are_independent_but_same_tab_is_ordered(self):
        first = self.connect(b'{"action":"read","tab":1}')
        a = self.message()
        second = self.connect(b'{"action":"click","tab":1}')
        other = self.connect(b'{"action":"read","tab":2}')
        b = self.message()
        self.assertEqual(b["request"]["tab"], 2)
        self.reply(b, {"data": "other"})
        self.assertEqual(json.loads(other.recv(1024)), {"data": "other"})
        self.reply(a, {"data": "first"})
        self.assertEqual(json.loads(first.recv(1024)), {"data": "first"})
        c = self.message()
        self.assertEqual(c["request"]["action"], "click")
        self.reply(c, {"data": "second"})
        self.assertEqual(json.loads(second.recv(1024)), {"data": "second"})

    def test_disconnected_waiter_is_not_dispatched(self):
        self.connect(b'{"action":"read","tab":1}')
        a = self.message()
        self.connect(b'{"action":"click","tab":1}').close()
        self.connect(b'{"action":"list"}')
        self.assertEqual(self.message()["request"]["action"], "list")
        self.reply(a, {"data": "ok"})
        self.assertFalse(select.select([self.host.stdout], [], [], 0.08)[0])

    def test_queued_requests_count_toward_capacity(self):
        clients = [self.connect(b'{"action":"read","tab":1}') for _ in range(32)]
        first = self.message()
        busy = self.connect(b'{"action":"list"}')
        self.assertIn("busy", json.loads(busy.recv(1024))["error"])
        self.reply(first, {"data": "done"})
        self.assertEqual(json.loads(clients[0].recv(1024))["data"], "done")
        self.assertEqual(self.message()["request"]["tab"], 1)

    def test_blocked_reader_does_not_hold_the_tab(self):
        stalled = self.connect(b'{"action":"screenshot","tab":1}')
        self.reply(self.message(), {"image": "a" * 1800000})
        other = self.connect(b'{"action":"read","tab":1}')
        self.reply(self.message(), {"data": "ok"})
        self.assertEqual(json.loads(other.recv(1024))["data"], "ok")
        stalled.settimeout(6)
        # The host must abort blocked writes even if the client doesn't close.
        time.sleep(3.2)
        with stalled.makefile("rb") as stream:
            self.assertLess(len(stream.read()), 1800000)

    def test_hung_worker_disconnects_before_another_mutation(self):
        self.connect(b'{"action":"click","tab":1}')
        self.message()
        self.connect(b'{"action":"click","tab":1}')
        self.host.wait(18)
        self.assertEqual(self.host.stdout.read(), b"")


if __name__ == "__main__":
    unittest.main()
