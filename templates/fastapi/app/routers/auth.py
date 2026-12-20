from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.dependencies import current_user
from app.auth.passwords import DUMMY_HASH, hash_password, verify_password
from app.auth.sessions import AuthUser, end_session, public_user, start_session
from app.auth.throttle import login_throttle
from app.config import get_settings
from app.db import get_db
from app.errors import ApiError
from app.models import User
from app.schemas import Error, LoginInput, SignupInput, UserEnvelope, UserRead

# /api/auth/signup, /login, /logout, /me, built on app/auth/. The first account
# becomes "admin", everyone after that "member". Set ALLOW_SIGNUP=false to close
# sign-up once the first account exists (admins then add people another way).

router = APIRouter(prefix="/auth", tags=["Account"])
invalid = {400: {"model": Error, "description": "The request did not pass validation"}}


def envelope(user: "User | AuthUser") -> UserEnvelope:
    return UserEnvelope(user=UserRead.model_validate(public_user(user)))


def client_address(request: Request) -> str:
    # uvicorn --proxy-headers (see Dockerfile) puts the visitor's address here behind Railway's proxy.
    return request.client.host if request.client else "unknown"


@router.post(
    "/signup",
    response_model=UserEnvelope,
    status_code=201,
    responses={
        **invalid,
        403: {"model": Error, "description": "Sign-up is closed"},
        409: {"model": Error, "description": "An account with this email exists"},
    },
    summary="Create an account and sign in (the first account is the admin)",
)
def signup(payload: SignupInput, response: Response, db: Session = Depends(get_db)) -> UserEnvelope:
    password_hash = hash_password(payload.password)

    # On Postgres the lock makes "is this the first account?" and the insert one step,
    # so two first sign-ups cannot both become admin.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("lock table users in share row exclusive mode"))
    total = db.scalar(select(func.count()).select_from(User)) or 0

    if total > 0 and not get_settings().allow_signup:
        db.rollback()
        raise ApiError(403, "signup_closed", "Sign-up is closed. Ask an admin for access.")

    user = User(
        email=payload.email,
        name=payload.name,
        password_hash=password_hash,
        role="admin" if total == 0 else "member",
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ApiError(409, "email_taken", "An account with this email exists. Sign in instead.") from None

    start_session(db, response, user.id)
    return envelope(user)


@router.post(
    "/login",
    response_model=UserEnvelope,
    responses={
        **invalid,
        401: {"model": Error, "description": "Wrong email or password"},
        429: {"model": Error, "description": "Too many attempts; try again later"},
    },
    summary="Sign in",
)
def login(payload: LoginInput, request: Request, response: Response, db: Session = Depends(get_db)) -> UserEnvelope:
    address = client_address(request)
    wait = login_throttle.retry_after(payload.email, address)
    if wait > 0:
        raise ApiError(
            429, "throttled", "Too many attempts. Try again in a few minutes.", headers={"Retry-After": str(wait)}
        )

    user = db.scalars(select(User).where(User.email == payload.email)).first()

    # Unknown emails still cost one hash, so response time does not reveal which emails have accounts.
    ok = verify_password(payload.password, user.password_hash if user else DUMMY_HASH)

    if user is None or not ok:
        login_throttle.fail(payload.email, address)
        raise ApiError(401, "invalid_credentials", "Email or password is wrong.")

    login_throttle.succeed(payload.email, address)
    start_session(db, response, user.id)
    return envelope(user)


@router.post("/logout", status_code=204, summary="Sign out of this device")
def logout(request: Request, db: Session = Depends(get_db)) -> Response:
    response = Response(status_code=204)
    end_session(db, request, response)
    return response


@router.get(
    "/me",
    response_model=UserEnvelope,
    responses={401: {"model": Error, "description": "Not signed in"}},
    summary="The signed-in user",
)
def me(user: AuthUser = Depends(current_user)) -> UserEnvelope:
    return envelope(user)
