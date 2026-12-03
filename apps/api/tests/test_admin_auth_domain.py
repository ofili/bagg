import pytest

from app.core.config import settings
from app.domains.admin_auth.service import AdminAuthError, AdminUserService


def test_control_plane_staff_email_uses_configured_domain(monkeypatch):
    monkeypatch.setattr(settings, "DEFAULT_FROM_EMAIL", "invoices@bagg.app")

    assert (
        AdminUserService.normalize_control_plane_email(" ADMIN@BAGG.APP ")
        == "admin@bagg.app"
    )


def test_control_plane_staff_email_rejects_another_domain(monkeypatch):
    monkeypatch.setattr(settings, "DEFAULT_FROM_EMAIL", "invoices@bagg.app")

    with pytest.raises(AdminAuthError, match="configured Bagg domain") as exc_info:
        AdminUserService.normalize_control_plane_email("admin@example.com")

    assert exc_info.value.status_code == 403


def test_control_plane_staff_email_tracks_configured_sender_domain(monkeypatch):
    monkeypatch.setattr(settings, "DEFAULT_FROM_EMAIL", "billing@new-bagg.example")

    assert (
        AdminUserService.normalize_control_plane_email("lewis@new-bagg.example")
        == "lewis@new-bagg.example"
    )
