import pytest
from fastapi import HTTPException

from open_webui.routers import modelsplit


def test_modelsplit_coordinator_defaults_to_localhost(monkeypatch):
    monkeypatch.delenv('MODELSPLIT_COORDINATOR_BASE_URL', raising=False)
    assert modelsplit._coordinator_base_url() == 'http://127.0.0.1:9000'


def test_modelsplit_coordinator_rejects_non_http_address(monkeypatch):
    monkeypatch.setenv('MODELSPLIT_COORDINATOR_BASE_URL', 'file:///tmp/socket')
    with pytest.raises(HTTPException) as exc_info:
        modelsplit._coordinator_base_url()
    assert exc_info.value.status_code == 503


def test_modelsplit_timeout_is_bounded(monkeypatch):
    monkeypatch.setenv('MODELSPLIT_REQUEST_TIMEOUT_SECONDS', '9999')
    assert modelsplit._request_timeout_seconds() == 600.0
