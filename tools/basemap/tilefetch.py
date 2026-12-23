"""Polite, resumable HTTPS downloading shared by the basemap tools.

Standard library only.  The tools load this file by its explicit path, so it
works under ``python3 -I`` (where the script directory is not importable).

What it gives the callers:

* one keep-alive connection per worker thread, so a whole tile pyramid costs a
  handful of TLS handshakes instead of one per tile;
* a hard cap of MAX_CONNECTIONS concurrent connections;
* retries with exponential backoff and jitter for network errors and for
  408/425/429/5xx answers (``Retry-After`` is honoured);
* an MD5 check of every body against the S3 ETag;
* HTTPS_PROXY / NO_PROXY and the SSL_CERT_FILE trust settings are honoured, and
  a proxy that refuses the host (403/407) stops the run instead of being retried.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import os
import random
import re
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

MAX_CONNECTIONS = 16
USER_AGENT = "tile-mirror/1.0 (python-http.client)"

_RETRY_STATUS = frozenset({408, 425, 429, 500, 502, 503, 504})
# S3 answers 403 (not 404) for a key that does not exist when the bucket cannot be listed.
_MISSING_STATUS = frozenset({403, 404})
_TUNNEL_RE = re.compile(r"Tunnel connection failed: (\d{3})")
_MD5_ETAG_RE = re.compile(r'^"?([0-9a-f]{32})"?$')


class FetchError(Exception):
    """The request failed for good: retries exhausted, or an answer that is not worth retrying."""


class ProxyDenied(FetchError):
    """The outbound proxy refused the host.  A policy decision, so it is never retried."""


class Reply:
    """A successful (200) response."""

    __slots__ = ("headers", "body")

    def __init__(self, headers, body):
        self.headers = headers
        self.body = body

    @property
    def content_length(self):
        value = self.headers.get("Content-Length")
        return int(value) if value is not None and value.isdigit() else None


def _proxy_for(host):
    """(proxy host, proxy port, CONNECT headers) for `host`, or None for a direct connection."""
    if urllib.request.proxy_bypass(host):
        return None
    url = urllib.request.getproxies().get("https")
    if not url:
        return None
    parts = urllib.parse.urlsplit(url if "//" in url else "//" + url)
    if parts.scheme not in ("", "http"):
        raise FetchError(f"unsupported proxy scheme in HTTPS_PROXY: {parts.scheme!r}")
    if not parts.hostname:
        raise FetchError("HTTPS_PROXY has no host name")
    headers = {}
    if parts.username:
        user = urllib.parse.unquote(parts.username)
        password = urllib.parse.unquote(parts.password or "")
        token = base64.b64encode(f"{user}:{password}".encode()).decode("ascii")
        headers["Proxy-Authorization"] = "Basic " + token
    return parts.hostname, parts.port or 80, headers


class Session:
    """Keep-alive HTTPS requests to one host, one connection per calling thread."""

    def __init__(self, host, *, timeout=30.0, retries=6, backoff=0.5, max_backoff=20.0):
        self.host = host
        self.timeout = timeout
        self.retries = retries
        self.backoff = backoff
        self.max_backoff = max_backoff
        self.requests = 0  # requests sent, retries included
        self.retried = 0  # how many of them were retries
        self.received = 0  # body bytes received
        self._context = ssl.create_default_context()
        self._proxy = _proxy_for(host)
        self._local = threading.local()
        self._lock = threading.Lock()
        self._connections = []

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        self.close()

    def close(self):
        with self._lock:
            connections, self._connections = self._connections, []
        for conn in connections:
            try:
                conn.close()
            except OSError:
                pass

    def _connection(self):
        conn = getattr(self._local, "conn", None)
        if conn is None:
            if self._proxy:
                proxy_host, proxy_port, headers = self._proxy
                conn = http.client.HTTPSConnection(
                    proxy_host, proxy_port, timeout=self.timeout, context=self._context
                )
                conn.set_tunnel(self.host, 443, headers=headers)
            else:
                conn = http.client.HTTPSConnection(
                    self.host, 443, timeout=self.timeout, context=self._context
                )
            self._local.conn = conn
            with self._lock:
                self._connections.append(conn)
        return conn

    def _delay(self, attempt):
        return min(self.max_backoff, self.backoff * 2**attempt) * random.uniform(0.5, 1.5)

    def request(self, method, path):
        """Send `method path`.

        Returns a Reply for 200, None when the object does not exist (403/404 from
        the bucket), and raises FetchError when the request cannot be completed.
        """
        headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
        problem = "not attempted"
        delay = 0.0
        for attempt in range(self.retries + 1):
            if attempt:
                with self._lock:
                    self.retried += 1
                time.sleep(delay)
            conn = self._connection()
            reused = conn.sock is not None
            with self._lock:
                self.requests += 1
            try:
                conn.request(method, path, headers=headers)
                response = conn.getresponse()
                body = response.read()
            except (OSError, http.client.HTTPException) as exc:
                conn.close()  # the object reconnects (tunnel included) on its next request
                tunnel = _TUNNEL_RE.search(str(exc))
                if tunnel and tunnel.group(1) in ("403", "407"):
                    raise ProxyDenied(f"the proxy refused {self.host}: {exc}") from None
                problem = f"{type(exc).__name__}: {exc}"
                # A keep-alive connection that the server closed while it sat idle fails
                # on its first reuse: reconnect at once.  Everything else backs off.
                delay = 0.0 if (reused and attempt == 0) else self._delay(attempt)
                continue

            status = response.status
            with self._lock:
                self.received += len(body)
            if status == 200:
                etag = _MD5_ETAG_RE.match(response.headers.get("ETag", ""))
                if method == "GET" and etag:
                    digest = hashlib.md5(body, usedforsecurity=False).hexdigest()
                    if digest != etag.group(1):
                        problem = f"MD5 {digest} does not match ETag {etag.group(1)}"
                        delay = self._delay(attempt)
                        continue
                return Reply(response.headers, body)
            if status in _MISSING_STATUS:
                return None
            if status in _RETRY_STATUS:
                problem = f"HTTP {status} {response.reason}"
                delay = self._delay(attempt)
                retry_after = response.headers.get("Retry-After", "")
                if retry_after.isdigit():
                    delay = max(delay, min(float(retry_after), 60.0))
                continue
            raise FetchError(f"{method} https://{self.host}{path}: HTTP {status} {response.reason}")
        raise FetchError(
            f"{method} https://{self.host}{path}: gave up after {self.retries + 1} attempts ({problem})"
        )


def run_parallel(func, items, jobs, on_result):
    """Call func(item) for every item on at most `jobs` (never more than MAX_CONNECTIONS) threads.

    on_result(item, result) runs in the calling thread as results arrive; returning
    True stops early and cancels the work that has not started.  The first exception
    raised by func cancels the rest and propagates.
    """
    jobs = max(1, min(int(jobs), MAX_CONNECTIONS))
    pool = ThreadPoolExecutor(max_workers=jobs, thread_name_prefix="tile")
    try:
        futures = {pool.submit(func, item): item for item in items}
        for future in as_completed(futures):
            if on_result(futures[future], future.result()):
                break
    finally:
        pool.shutdown(wait=True, cancel_futures=True)


def atomic_write(path, data):
    """Write `data` to `path` so that a partial file is never left under the final name."""
    path = os.fspath(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = f"{path}.{os.getpid()}.{threading.get_ident()}.part"
    try:
        with open(temp, "wb") as handle:
            handle.write(data)
        os.replace(temp, path)
    except BaseException:
        try:
            os.unlink(temp)
        except OSError:
            pass
        raise


class Progress:
    """Occasional one-line progress reports on stderr."""

    def __init__(self, label, total, interval=3.0):
        self.label = label
        self.total = total
        self.interval = interval
        self.count = 0
        self.bytes = 0
        self._last = time.monotonic()

    def step(self, nbytes=0):
        self.count += 1
        self.bytes += nbytes
        now = time.monotonic()
        if now - self._last >= self.interval:
            self._last = now
            print(
                f"  {self.label}: {self.count}/{self.total}, {self.bytes / 1e6:.1f} MB",
                file=sys.stderr,
                flush=True,
            )
