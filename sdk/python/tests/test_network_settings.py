"""Network settings: what the SDK takes from the environment, and what it deliberately does not take.

The SDK builds its own urllib opener (its connections must be known to the fork guard), so an opener
installed process-wide with `urllib.request.install_opener()` does not apply to it. These tests pin both
sides of that: the supported settings (`HTTPS_PROXY` with credentials, `NO_PROXY`, `SSL_CERT_FILE`) work,
and a global opener set by other code can neither turn off certificate verification for the SDK nor
print its key.
"""
from __future__ import annotations

import base64
import select
import socket
import ssl
import threading
import urllib.request

import pytest

import solace_sdk

from conftest import KEY


class ConnectProxy:
    """A minimal HTTPS (CONNECT) proxy. With `auth` ("user:password") it requires Basic proxy credentials."""

    def __init__(self, auth: str = "") -> None:
        self.auth, self.tunnels, self.refused = auth, 0, 0
        self.sock = socket.create_server(("127.0.0.1", 0))
        self.url = "http://127.0.0.1:%d" % self.sock.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self) -> None:
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c: socket.socket) -> None:
        with c:
            head = b""
            while b"\r\n\r\n" not in head:
                data = c.recv(4096)
                if not data:
                    return
                head += data
            lines = head.decode("latin-1").split("\r\n")
            if self.auth:
                expected = "proxy-authorization: basic " + base64.b64encode(self.auth.encode()).decode().lower()
                if expected not in (line.lower() for line in lines[1:]):
                    self.refused += 1
                    c.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n")
                    return
            host, port = lines[0].split()[1].rsplit(":", 1)
            with socket.create_connection((host, int(port))) as upstream:
                self.tunnels += 1
                c.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
                while True:
                    ready, _, _ = select.select([c, upstream], [], [], 10)
                    if not ready:
                        return
                    for s in ready:
                        data = s.recv(65536)
                        if not data:
                            return
                        (upstream if s is c else c).sendall(data)

    def close(self) -> None:
        self.sock.close()


@pytest.fixture
def no_global_opener(monkeypatch):
    """Whatever a test installs with install_opener() is undone afterwards."""
    monkeypatch.setattr(urllib.request, "_opener", None)


def deliver(url: str, **opts):
    c = solace_sdk.Client(KEY, url, flush_interval=0.05, **opts)
    try:
        with c.run("network"):
            pass
        return c.flush(5), c.stats()
    finally:
        c.transport.close(1)


def test_https_proxy_with_credentials_in_the_url_is_used(tls_server, monkeypatch):
    for v in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(v, raising=False)
    proxy = ConnectProxy(auth="user:secret")
    try:
        monkeypatch.setenv("HTTPS_PROXY", proxy.url.replace("http://", "http://user:secret@"))
        res, _ = deliver(tls_server.url)
        assert res["delivered"] == 2
        assert proxy.tunnels == 1 and proxy.refused == 0

        # NO_PROXY is honoured the same way.
        monkeypatch.setenv("NO_PROXY", "127.0.0.1")
        res, _ = deliver(tls_server.url)
        assert res["delivered"] == 2 and proxy.tunnels == 1
    finally:
        proxy.close()


def test_an_installed_opener_cannot_turn_off_certificate_verification(tls_server, monkeypatch, no_global_opener):
    monkeypatch.delenv("SSL_CERT_FILE")  # the server's certificate is no longer trusted
    unverified = urllib.request.HTTPSHandler(context=ssl._create_unverified_context())
    urllib.request.install_opener(urllib.request.build_opener(unverified))  # e.g. by another library
    res, stats = deliver(tls_server.url, max_retries=0)
    assert res["delivered"] == 0
    assert "CERTIFICATE_VERIFY_FAILED" in (stats["last_error"] or "")
    assert tls_server.events == []


def test_an_installed_debug_opener_does_not_print_the_key(tls_server, capfd, no_global_opener):
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.HTTPSHandler(debuglevel=1)))
    res, _ = deliver(tls_server.url)
    assert res["delivered"] == 2
    out, err = capfd.readouterr()
    assert KEY not in out and KEY not in err
    # The opener itself still works for the application's own requests.
    assert urllib.request._opener is not None
