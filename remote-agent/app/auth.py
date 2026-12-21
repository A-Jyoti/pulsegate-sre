"""Forge Invocation Token (FIT) JWKS verification and callback header extraction."""

from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

import httpx
import jwt
from fastapi import HTTPException, Request, status
from jwt import PyJWKClient

logger = logging.getLogger("pulsegate.auth")

ATLASSIAN_JWKS_URL = os.getenv(
    "FORGE_JWKS_URL",
    "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json",
)


@dataclass(frozen=True)
class ForgeAuthContext:
    cloud_id: str
    installation_id: Optional[str]
    principal_account_id: Optional[str]
    oauth_user_token: Optional[str]
    oauth_system_token: Optional[str]
    callback_token: Optional[str]
    callback_token_type: Optional[str]
    raw_claims: Dict[str, Any]


class ForgeTokenVerifier:
    """Verifies incoming Forge Invocation Tokens using Atlassian's public JWKS."""

    def __init__(self, jwks_url: str = ATLASSIAN_JWKS_URL) -> None:
        self.jwks_url = jwks_url
        self._jwk_client: Optional[PyJWKClient] = None
        self._client_created_at: float = 0.0
        self._ttl_seconds: int = 3600

    def _get_jwk_client(self, force_refresh: bool = False) -> PyJWKClient:
        now = time.time()
        if (
            force_refresh
            or self._jwk_client is None
            or (now - self._client_created_at) > self._ttl_seconds
        ):
            self._jwk_client = PyJWKClient(self.jwks_url, cache_keys=True, lifespan=3600)
            self._client_created_at = now
        return self._jwk_client

    @staticmethod
    def _allowed_audiences() -> list[str]:
        app_id = os.getenv("FORGE_APP_ID", "").strip()
        if not app_id or "FORGE_REGISTER_ME" in app_id:
            return []
        if app_id.startswith("ari:cloud:ecosystem::app/"):
            uuid_part = app_id.split("ari:cloud:ecosystem::app/", 1)[1]
            return [app_id, uuid_part]
        return [app_id, f"ari:cloud:ecosystem::app/{app_id}"]

    def verify_fit(self, token: str) -> Dict[str, Any]:
        audiences = self._allowed_audiences()
        decode_kwargs: Dict[str, Any] = {
            "algorithms": ["RS256"],
            "options": {
                "verify_exp": True,
                "verify_aud": bool(audiences),
            },
        }
        if audiences:
            decode_kwargs["audience"] = audiences

        last_err: Optional[Exception] = None
        for force_refresh in (False, True):
            try:
                client = self._get_jwk_client(force_refresh=force_refresh)
                signing_key = client.get_signing_key_from_jwt(token)
                return jwt.decode(token, signing_key.key, **decode_kwargs)
            except jwt.PyJWTError as exc:
                last_err = exc
                if not force_refresh:
                    continue
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid Forge Invocation Token: {last_err}",
        )


_verifier = ForgeTokenVerifier()


def _extract_cloud_id(claims: Dict[str, Any], request: Request) -> str:
    ctx = claims.get("context") or {}
    if isinstance(ctx, dict) and ctx.get("cloudId"):
        return str(ctx["cloudId"])
    app_info = claims.get("app") or {}
    installation = app_info.get("installation") if isinstance(app_info, dict) else {}
    if isinstance(installation, dict):
        contexts = installation.get("contexts") or []
        for entry in contexts:
            if isinstance(entry, dict) and entry.get("cloudId"):
                return str(entry["cloudId"])
            if isinstance(entry, str) and ":" in entry:
                return entry.rsplit("/", 1)[-1]
    hdr_cloud = request.headers.get("x-cloudid") or request.headers.get("x-dev-cloud-id")
    if hdr_cloud:
        return hdr_cloud.strip()
    return "default-cloud"


def is_dev_bypass_allowed() -> bool:
    env = os.getenv("ENV", "development").strip().lower()
    bypass = os.getenv("DEV_BYPASS_AUTH", "false").strip().lower()
    return env != "production" and bypass in ("1", "true", "yes")


async def authenticate_forge_request(request: Request) -> ForgeAuthContext:
    """Validates FIT Bearer token and extracts Forge OAuth tokens for A2A callbacks.

    CRITICAL GUARDRAIL:
    - Incoming FIT is verified via Atlassian JWKS.
    - Outgoing A2A pushNotification callbacks MUST NEVER reuse the incoming FIT.
    - Instead, explicitly pick `x-forge-oauth-user` (preferred when present) or
      `x-forge-oauth-system` and send that as `Authorization: Bearer <token>`.
    """
    auth_header = request.headers.get("authorization", "")
    oauth_user = request.headers.get("x-forge-oauth-user")
    oauth_system = request.headers.get("x-forge-oauth-system")

    if oauth_user:
        cb_token = oauth_user.strip()
        cb_type = "app_user"
    elif oauth_system:
        cb_token = oauth_system.strip()
        cb_type = "app_system"
    else:
        cb_token = None
        cb_type = None

    if not auth_header.lower().startswith("bearer "):
        if is_dev_bypass_allowed():
            cloud_id = (
                request.headers.get("x-dev-cloud-id")
                or request.headers.get("x-cloudid")
                or "dev-cloud-local"
            )
            return ForgeAuthContext(
                cloud_id=cloud_id,
                installation_id="dev-installation",
                principal_account_id="dev-account",
                oauth_user_token=oauth_user,
                oauth_system_token=oauth_system,
                callback_token=cb_token,
                callback_token_type=cb_type,
                raw_claims={"devBypass": True, "context": {"cloudId": cloud_id}},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization Bearer Forge Invocation Token",
        )

    fit_token = auth_header.split(" ", 1)[1].strip()
    if is_dev_bypass_allowed() and fit_token == "dev-fit-token":
        cloud_id = (
            request.headers.get("x-dev-cloud-id")
            or request.headers.get("x-cloudid")
            or "dev-cloud-local"
        )
        return ForgeAuthContext(
            cloud_id=cloud_id,
            installation_id="dev-installation",
            principal_account_id="dev-account",
            oauth_user_token=oauth_user,
            oauth_system_token=oauth_system,
            callback_token=cb_token,
            callback_token_type=cb_type,
            raw_claims={"devBypass": True, "context": {"cloudId": cloud_id}},
        )

    claims = _verifier.verify_fit(fit_token)
    cloud_id = _extract_cloud_id(claims, request)
    principal = claims.get("principal") or {}
    account_id = principal.get("accountId") if isinstance(principal, dict) else claims.get("sub")
    installation_id = None
    app_info = claims.get("app") or {}
    if isinstance(app_info, dict):
        inst = app_info.get("installation") or {}
        if isinstance(inst, dict):
            installation_id = inst.get("id")

    return ForgeAuthContext(
        cloud_id=cloud_id,
        installation_id=installation_id,
        principal_account_id=account_id,
        oauth_user_token=oauth_user,
        oauth_system_token=oauth_system,
        callback_token=cb_token,
        callback_token_type=cb_type,
        raw_claims=claims,
    )
