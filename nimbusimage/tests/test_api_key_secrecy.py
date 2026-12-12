"""The API key never goes into a request URL.

girder_client's authenticate(apiKey=...) sends POST api_key/token?key=...,
and a URL ends up in places a credential must not: requests'
ConnectionError messages, urllib3's retry warnings, proxy and server
access logs. A user's key was recorded in an agent transcript this way
when the agent's sandbox could not resolve the server's host name.
"""

import json
import logging
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs

import pytest
import requests

import nimbusimage._girder as girder_module
from nimbusimage._girder import create_client

SECRET_KEY = "SyntheticApiKey0123456789abcdefghijklmnopqrstuvw"


@pytest.fixture
def recording_server():
    """HTTP server that records each request's (method, path, body)."""

    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            seen.append((self.command, self.path, self.rfile.read(length)))
            body = json.dumps(
                {"authToken": {"token": "t" * 64}, "user": {"_id": "u"}}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield seen, f"http://127.0.0.1:{server.server_address[1]}/api/v1"
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("from_env", [False, True])
def test_api_key_is_sent_in_body_not_url(
    recording_server, monkeypatch, from_env
):
    seen, url = recording_server
    monkeypatch.delenv("NI_TOKEN", raising=False)
    if from_env:
        monkeypatch.setenv("NI_API_KEY", SECRET_KEY)
        gc = create_client(api_url=url)
    else:
        monkeypatch.delenv("NI_API_KEY", raising=False)
        gc = create_client(api_url=url, api_key=SECRET_KEY)
    assert gc.token == "t" * 64
    assert len(seen) == 1
    method, path, body = seen[0]
    assert (method, path) == ("POST", "/api/v1/api_key/token")
    assert parse_qs(body.decode()) == {"key": [SECRET_KEY]}


def test_unreachable_server_error_does_not_contain_api_key(
    monkeypatch, caplog
):
    # One retry is enough to produce urllib3's retry warning without
    # waiting through the full backoff.
    monkeypatch.setattr(girder_module, "_RETRY_TOTAL", 1)
    caplog.set_level(logging.DEBUG)
    # Bound but not listening: connections are refused, and no other
    # process can take the port while the test runs.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        with pytest.raises(
            requests.exceptions.ConnectionError
        ) as excinfo:
            create_client(
                api_url=f"http://127.0.0.1:{port}/api/v1",
                api_key=SECRET_KEY,
            )
    assert SECRET_KEY not in str(excinfo.value)
    assert SECRET_KEY not in repr(excinfo.value)
    # urllib3's retry warning, which used to carry the key in its URL.
    retry_warnings = [
        record for record in caplog.records
        if record.name == "urllib3.connectionpool"
        and record.levelno == logging.WARNING
    ]
    assert retry_warnings
    assert SECRET_KEY not in caplog.text


@pytest.mark.parametrize("from_env", [False, True])
@pytest.mark.parametrize("empty_key", ["", "  "])
def test_empty_api_key_fails_locally(
    recording_server, monkeypatch, from_env, empty_key
):
    seen, url = recording_server
    monkeypatch.delenv("NI_TOKEN", raising=False)
    if from_env:
        monkeypatch.setenv("NI_API_KEY", empty_key)
        kwargs = {}
    else:
        monkeypatch.delenv("NI_API_KEY", raising=False)
        kwargs = {"api_key": empty_key}
    with pytest.raises(ValueError, match="API key is empty"):
        create_client(api_url=url, **kwargs)
    assert seen == []
