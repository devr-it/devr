"""Route guards. Every route that reads or changes app data depends on
current_user (or require_role), and then checks that the record belongs to
that user (see app/routers/notes.py).
"""

from typing import Awaitable, Callable

from fastapi import Depends, Request, Response
from sqlalchemy.orm import Session

from app.auth.sessions import AuthUser, session_user
from app.db import get_db
from app.errors import ApiError, error


def current_user(request: Request, db: Session = Depends(get_db)) -> AuthUser:
    """401 unless signed in."""
    user = session_user(db, request)
    if user is None:
        raise ApiError(401, "unauthenticated", "Sign in to continue")
    return user


def require_role(*roles: str) -> Callable[..., AuthUser]:
    """401 unless signed in, 403 unless the user has one of the roles: Depends(require_role("admin"))."""

    def check(user: AuthUser = Depends(current_user)) -> AuthUser:
        if user.role not in roles:
            raise ApiError(403, "forbidden", "You do not have permission to do that")
        return user

    return check


SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


async def csrf_guard(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    """Cross-site request protection for every /api route: a request that changes
    something must carry X-Requested-With (src/lib/api.ts sends it). Browsers only
    let this site's own scripts add that header, so a form or script on another
    site cannot act as the signed-in user."""
    path = request.url.path
    if (
        (path == "/api" or path.startswith("/api/"))
        and request.method not in SAFE_METHODS
        and not request.headers.get("x-requested-with")
    ):
        return error(403, "Missing X-Requested-With header", code="forbidden")
    return await call_next(request)
