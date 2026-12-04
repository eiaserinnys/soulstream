import os
import re
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
VIDEO = (ROOT / "orch-server-ts/tests/fixtures/attachments/sample-clip.mp4").read_bytes()
MISSING_NAME = "missing-preview.md"


def file_data(path, document):
    if path.endswith(".mp4"):
        return VIDEO, "application/octet-stream"
    if path.endswith(".pdf"):
        return b"%PDF-1.4\n\0\xff", "application/pdf"
    return document, "text/markdown; charset=utf-8"


def start_download_server(document):
    requests = Queue()

    class DownloadHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_GET(self):
            url = urlsplit(self.path)
            query = parse_qs(url.query)
            if query.get("download") != ["true"] or not query.get("path"):
                return self.send_error(404)
            requests.put((url.path, query))
            path = query["path"][0]
            if path.endswith(f"/{MISSING_NAME}"):
                return self.send_error(404)
            data, content_type = file_data(path, document)
            filename = quote(path.rsplit("/", 1)[-1])
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{filename}")
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), DownloadHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, requests


def stop_vite(process):
    process.terminate()
    process.wait(timeout=20)


def start_vite(api_base):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    process = subprocess.Popen(
        ["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
        cwd=ROOT / "unified-dashboard", env=dict(os.environ, VITE_API_BASE=api_base),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        if process.poll() is not None:
            raise RuntimeError(f"Vite exited: {process.returncode}")
        try:
            with urlopen(base, timeout=1):
                return process, base
        except OSError:
            time.sleep(0.2)
    stop_vite(process)
    raise RuntimeError("Vite did not start")


class Files:
    def __init__(self, *failures, hold=False, missing=None):
        self.failures = list(failures)
        self.hold = hold
        self.missing = missing
        self.held = []
        self.requests = []
        self.ranges = []
        self.document = b""

    def handle(self, route):
        if self.hold:
            self.held.append(route)
            return
        url = urlsplit(route.request.url)
        query = parse_qs(url.query)
        path = query["path"][0]
        self.requests.append((url.path, query))
        self.respond(route, path)

    def respond(self, route, path):
        if path == self.missing or self.failures:
            return route.fulfill(status=404 if path == self.missing else self.failures.pop(0), json={"detail": "refused"})
        data, content_type = file_data(path, self.document)

        headers = {"Content-Type": content_type, "Accept-Ranges": "bytes"}
        byte_range = route.request.headers.get("range")
        if byte_range:
            start, end = map(int, re.fullmatch(r"bytes=(\d+)-(\d+)?", byte_range).groups(default=str(len(data) - 1)))
            if start >= len(data):
                return route.fulfill(status=416, headers={"Content-Range": f"bytes */{len(data)}"})
            data, size = data[start:end + 1], len(data)
            headers["Content-Range"] = f"bytes {start}-{start + len(data) - 1}/{size}"
            self.ranges.append((path, byte_range, headers["Content-Range"]))
        headers["Content-Length"] = str(len(data))
        return route.fulfill(status=206 if byte_range else 200, headers=headers, body=data)

    def release(self):
        routes, self.held = self.held, []
        self.hold = False
        for route in routes:
            self.handle(route)
