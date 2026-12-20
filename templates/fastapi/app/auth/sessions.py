"""Sessions: a random token in an HttpOnly cookie; the database keeps only its
SHA-256, so a leaked database cannot be used to sign in.

Cookie attributes:
- production (the deployed app on its own site): HttpOnly; Secure; SameSite=Lax
- everywhere else (the preview runs inside Devr in a cross-site frame):
  HttpOnly; Secure; SameSite=None; Partitioned, so the browser keeps the cookie
  for this frame only. Unsafe requests also need the X-Requested-With header
  (see csrf_guard in app/auth/dependencies.py), since SameSite=None alone does
  not stop other sites.
"""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import User, UserSession

SESSION_COOKIE = "__Host-session"
SESSION_DAYS = 30


@dataclass(frozen=True)
class AuthUser:
    """The signed-in user, without the password hash. Routes get this from current_user."""

    id: uuid.UUID
    email: str
    name: str
    role: str


def public_user(user: "User | AuthUser") -> AuthUser:
    return AuthUser(id=user.id, email=user.email, name=user.name, role=user.role)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_cookie(token: str, max_age_seconds: int, production: Optional[bool] = None) -> str:
    if production is None:
        production = get_settings().production
    site = "SameSite=Lax" if production else "SameSite=None; Partitioned"
    return f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; Secure; {site}; Max-Age={max_age_seconds}"


def clear_session_cookie(production: Optional[bool] = None) -> str:
    return session_cookie("", 0, production)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def start_session(db: Session, response: Response, user_id: uuid.UUID) -> None:
    """Creates a session for the user and sets the cookie on the response."""
    token = secrets.token_urlsafe(32)
    now = _now()
    db.add(UserSession(id=hash_token(token), user_id=user_id, expires_at=now + timedelta(days=SESSION_DAYS)))
    # Expired sessions are cleaned up as new ones start.
    db.execute(delete(UserSession).where(UserSession.expires_at < now))
    db.commit()
    response.headers.append("set-cookie", session_cookie(token, SESSION_DAYS * 86_400))


def end_session(db: Session, request: Request, response: Response) -> None:
    """Deletes the current session (if any) and clears the cookie."""
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        db.execute(delete(UserSession).where(UserSession.id == hash_token(token)))
        db.commit()
    response.headers.append("set-cookie", clear_session_cookie())


def session_user(db: Session, request: Request) -> Optional[AuthUser]:
    """The signed-in user for this request, or None."""
    token = request.cookies.get(SESSION_COOKIE)
    if not token or len(token) > 100:
        return None
    user = db.scalars(
        select(User)
        .join(UserSession, UserSession.user_id == User.id)
        .where(UserSession.id == hash_token(token), UserSession.expires_at > _now())
    ).first()
    return public_user(user) if user else None
