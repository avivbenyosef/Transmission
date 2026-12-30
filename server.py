#!/usr/bin/env python3
"""Local server for Vanish Cam.

Serves the page from ./public and ends the active call when the page asks for it.
It listens on 127.0.0.1 only. Standard library only.
"""

import argparse
import hmac
import json
import mimetypes
import secrets
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import calls

PUBLIC = (Path(__file__).parent / "public").resolve()
TOKEN_PLACEHOLDER = b"__TOKEN__"

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".wasm": "application/wasm",
    ".json": "application/json",
    ".task": "application/octet-stream",
    ".tflite": "application/octet-stream",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "VanishCam/1"
    protocol_version = "HTTP/1.1"

    # Set by main().
    token = ""
    allowed_hosts = frozenset()
    dry_run = False
    last_notice = float("-inf")

    def log_message(self, fmt, *args):
        # A malformed request line has no path.
        if getattr(self, "path", "").startswith("/api/hangup"):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    # ---- responses ----

    def send_body(self, status, body, content_type, cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        # The vision library posts usage statistics to a Google host. This keeps every request on this machine.
        self.send_header("Content-Security-Policy", "connect-src 'self'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, payload):
        self.send_body(status, json.dumps(payload).encode(), "application/json")

    # ---- checks ----

    def host_ok(self):
        # Rejects requests that reach this server through another host name (DNS rebinding).
        return self.headers.get("Host", "") in self.allowed_hosts

    def api_ok(self):
        given = self.headers.get("X-Vanish-Token", "")
        if not hmac.compare_digest(given.encode(), self.token.encode()):
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in {"http://" + host for host in self.allowed_hosts}

    def notify_hidden(self):
        # At most one notification a minute.
        now = time.monotonic()
        if now - Handler.last_notice < 60:
            return False
        Handler.last_notice = now
        return calls.notify("The camera window is hidden, so your call sees a frozen picture. Bring the window back.")

    # ---- routes ----

    def do_GET(self):
        if not self.host_ok():
            return self.send_json(403, {"message": "forbidden host"})
        path = self.path.split("?", 1)[0]
        if path == "/api/detect":
            if not self.api_ok():
                return self.send_json(403, {"message": "bad token"})
            return self.send_json(200, calls.detect())
        if path.startswith("/api/"):
            return self.send_json(404, {"message": "not found"})
        return self.send_static(path)

    do_HEAD = do_GET

    def do_POST(self):
        # No POST connection is reused. Bytes left over from a body can then never be read as a second request.
        self.close_connection = True
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= 65536:
            return self.send_json(413, {"message": "bad request size"})
        if length:
            self.rfile.read(length)
        if not self.host_ok():
            return self.send_json(403, {"message": "forbidden host"})
        path = self.path.split("?", 1)[0]
        if path not in ("/api/hangup", "/api/notify"):
            return self.send_json(404, {"message": "not found"})
        if not self.api_ok():
            return self.send_json(403, {"message": "bad token"})
        if path == "/api/notify":
            return self.send_json(200, {"ok": self.notify_hidden()})
        result = calls.hang_up(dry_run=self.dry_run)
        sys.stderr.write("hangup: %s\n" % json.dumps(result))
        return self.send_json(200, result)

    def send_static(self, path):
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (PUBLIC / relative).resolve()
        if not target.is_relative_to(PUBLIC) or not target.is_file():
            return self.send_json(404, {"message": "not found"})
        body = target.read_bytes()
        if target.name == "index.html":
            body = body.replace(TOKEN_PLACEHOLDER, self.token.encode())
        content_type = MIME.get(target.suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        vendor = (PUBLIC / "vendor") in target.parents
        self.send_body(200, body, content_type, "max-age=86400" if vendor else "no-store")


def main():
    parser = argparse.ArgumentParser(description="Vanish Cam local server")
    parser.add_argument("--port", type=int, default=4747)
    parser.add_argument("--dry-run", action="store_true", help="report the call that would end, but do not end it")
    args = parser.parse_args()

    Handler.token = secrets.token_urlsafe(24)
    Handler.allowed_hosts = frozenset({"127.0.0.1:%d" % args.port, "localhost:%d" % args.port})
    Handler.dry_run = args.dry_run

    if not (PUBLIC / "vendor" / "tasks-vision" / "vision_bundle.mjs").is_file():
        sys.exit("Vendor files are missing. Run ./setup.sh first.")

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("Vanish Cam: http://127.0.0.1:%d" % args.port, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
