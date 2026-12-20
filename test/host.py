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
        self.assertEqual(self.message(), {"ready": 3})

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
        payload = json.dumps([request["id"], result], ensure_ascii=False).encode()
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

    def call(self, **args):
        client = self.connect(json.dumps(args, ensure_ascii=False).encode())
        return client, self.message()

    def result(self, client):
        with client.makefile("rb") as stream:
            return json.loads(stream.readline())

    def test_same_tab_can_resume_before_evaluation_returns(self):
        first, a = self.call(method="Runtime.evaluate", tabId=1, params={"expression": "42"})
        second, b = self.call(method="Debugger.resume", tabId=1)
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(b["request"], {"method": "Debugger.resume", "tabId": 1})
        self.reply(b, {"data": {}})
        self.assertEqual(self.result(second), {"data": {}})
        self.reply(b, {"error": "duplicate"})
        self.reply(a, {"error": "Evaluation failed"})
        self.assertEqual(self.result(first), {"error": "Evaluation failed"})

    def test_transport_fields_are_separate(self):
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o700)
        args = {
            "method": "tabs.update",
            "params": [7, {"active": True}],
            "ready": True,
            "id": 0,
            "deadline": 1,
            "request": {"method": "ping"},
        }
        start = int(time.time() * 1000)
        client, frame = self.call(**args, timeoutMs=7500)
        self.assertEqual(set(frame), {"id", "request", "deadline"})
        self.assertEqual(frame["request"], args)
        self.assertGreater(frame["id"], 0)
        self.assertGreaterEqual(frame["deadline"], start + 7500)
        self.assertLessEqual(frame["deadline"], int(time.time() * 1000) + 7500)
        self.reply(frame, {"data": {"id": 7}})
        self.assertEqual(self.result(client), {"data": {"id": 7}})

    def test_large_nested_unicode_values(self):
        text = '雪🌐,[]"\n' * 40000
        args = {
            "method": "Runtime.callFunctionOn",
            "targetId": "target",
            "sessionId": "child",
            "params": {
                "functionDeclaration": "function (x) { return x; }",
                "arguments": [{"value": {"items": [None, False, text]}}],
                "returnByValue": True,
            },
        }
        client, frame = self.call(**args)
        self.assertEqual(frame["request"], args)
        result = {"data": {"result": {"value": [text, text, text]}}}
        self.reply(frame, result)
        self.assertEqual(self.result(client), result)

    def test_invalid_requests_never_reach_native_pipe(self):
        for bad in (b"{", b"null", b'{"ready":true}', b'{"method":7}'):
            self.assertTrue(self.result(self.connect(bad))["error"])
        for timeout in (True, 0, -1, 1.5, "30", None, 2147483648):
            payload = json.dumps({"method": "ping", "timeoutMs": timeout}).encode()
            self.assertIn("timeoutMs", self.result(self.connect(payload))["error"])
        large = b'{"method":"ping","params":"' + b"x" * (1024 * 1024 - 40) + b'"}'
        self.assertIn("1 MiB", self.result(self.connect(large))["error"])
        client, frame = self.call(method="debugger.getTargets")
        self.assertEqual(frame["request"], {"method": "debugger.getTargets"})
        self.reply(frame, {"data": []})
        self.assertEqual(self.result(client), {"data": []})

    def test_large_batch_does_not_block_control_commands(self):
        flights = [self.call(method="Runtime.evaluate", tabId=1) for _ in range(64)]
        for client, _ in flights[:32]:
            client.close()
        client, frame = self.call(method="Debugger.resume", tabId=1)
        self.reply(frame, {"data": {}})
        self.assertEqual(self.result(client), {"data": {}})
        for _, frame in reversed(flights):
            self.reply(frame, {"data": frame["id"]})
        for client, frame in flights[32:]:
            self.assertEqual(self.result(client), {"data": frame["id"]})

    def test_timeout_and_late_reply_are_local_to_one_request(self):
        expired, old = self.call(method="Runtime.evaluate", tabId=1, timeoutMs=10)
        client, frame = self.call(method="Debugger.resume", tabId=1)
        expired.settimeout(5)
        self.assertEqual(expired.recv(1), b"")
        self.reply(old, {"data": "late"})
        self.reply(frame, {"data": {}})
        self.assertEqual(self.result(client), {"data": {}})

    def test_blocked_reader_does_not_hold_the_tab(self):
        stalled, frame = self.call(method="Page.captureScreenshot", tabId=1)
        self.reply(frame, {"data": {"data": "a" * 1800000}})
        other, frame = self.call(method="Page.getFrameTree", tabId=1)
        self.reply(frame, {"data": {}})
        self.assertEqual(self.result(other), {"data": {}})
        stalled.close()

    def test_native_eof_closes_pending_client(self):
        client, _ = self.call(method="tabs.query", params=[{}])
        self.host.stdin.close()
        self.assertEqual(client.recv(1), b"")


if __name__ == "__main__":
    unittest.main()
