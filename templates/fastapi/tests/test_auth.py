from fastapi.testclient import TestClient

from app.auth.passwords import hash_password, verify_password
from app.auth.sessions import SESSION_COOKIE, hash_token, session_cookie
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import User, UserSession
from tests.conftest import BASE_URL, sign_up


def test_signup_me_logout(client: TestClient) -> None:
    response = sign_up(client, " Ada@Example.com ")
    assert response.status_code == 201
    user = response.json()["user"]
    assert user["email"] == "ada@example.com" and user["name"] == "Ada"
    assert set(user) == {"id", "email", "name", "role"}

    me = client.get("/api/auth/me")
    assert me.status_code == 200 and me.json()["user"] == user

    assert client.post("/api/auth/logout").status_code == 204
    assert client.get("/api/auth/me").status_code == 401


def test_login_after_logout(client: TestClient) -> None:
    sign_up(client)
    client.post("/api/auth/logout")
    response = client.post("/api/auth/login", json={"email": "ADA@example.com", "password": "correct horse"})
    assert response.status_code == 200
    assert client.get("/api/auth/me").json()["user"]["email"] == "ada@example.com"


def test_first_account_is_admin(new_client) -> None:
    assert sign_up(new_client(), "first@example.com").json()["user"]["role"] == "admin"
    assert sign_up(new_client(), "second@example.com").json()["user"]["role"] == "member"


def test_duplicate_email_409(new_client) -> None:
    sign_up(new_client())
    response = sign_up(new_client(), "ADA@example.com")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "email_taken"


def test_signup_validation(client: TestClient) -> None:
    response = client.post("/api/auth/signup", json={"email": "nope", "password": "short"})
    assert response.status_code == 400
    assert set(response.json()["error"]["fields"]) == {"email", "password"}


def test_signup_closed(new_client) -> None:
    settings = get_settings()
    sign_up(new_client())
    settings.allow_signup = False
    try:
        response = sign_up(new_client(), "late@example.com")
        assert response.status_code == 403 and response.json()["error"]["code"] == "signup_closed"
    finally:
        settings.allow_signup = True


def test_wrong_password_401(client: TestClient) -> None:
    sign_up(client)
    client.post("/api/auth/logout")
    for email in ("ada@example.com", "nobody@example.com"):
        response = client.post("/api/auth/login", json={"email": email, "password": "wrong password"})
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "invalid_credentials"
    assert client.get("/api/auth/me").status_code == 401


def test_login_throttled_429(client: TestClient) -> None:
    sign_up(client)
    for _ in range(5):
        assert client.post("/api/auth/login", json={"email": "ada@example.com", "password": "nope"}).status_code == 401
    # Blocked now, even with the right password.
    response = client.post("/api/auth/login", json={"email": "ada@example.com", "password": "correct horse"})
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "throttled"
    assert int(response.headers["retry-after"]) > 0


def test_changes_need_x_requested_with(client: TestClient) -> None:
    sign_up(client)
    bare = TestClient(app, base_url=BASE_URL, cookies=client.cookies)
    for method, path in (("post", "/api/notes"), ("post", "/api/auth/logout"), ("post", "/api/auth/signup")):
        response = bare.request(method, path, json={"title": "x"})
        assert response.status_code == 403
        assert response.json()["error"]["message"] == "Missing X-Requested-With header"
    # Reads do not need it.
    assert bare.get("/api/auth/me").status_code == 200


def test_session_token_stored_hashed(client: TestClient) -> None:
    sign_up(client)
    token = client.cookies.get(SESSION_COOKIE)
    assert token
    with SessionLocal() as db:
        ids = [row.id for row in db.query(UserSession).all()]
        stored = db.query(User).one().password_hash
    assert ids == [hash_token(token)] and token not in ids
    assert stored.startswith("pbkdf2-sha256$600000$") and "correct horse" not in stored


def test_cookie_flags_dev_and_production(client: TestClient) -> None:
    dev = session_cookie("t", 60, production=False)
    assert dev == "__Host-session=t; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=60"
    prod = session_cookie("t", 60, production=True)
    assert prod == "__Host-session=t; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=60"

    settings = get_settings()
    settings.devr_env, settings.node_env = "dev", "production"
    try:
        header = sign_up(client).headers["set-cookie"]
        assert "HttpOnly" in header and "Secure" in header and "SameSite=None" in header and "Partitioned" in header
        settings.devr_env = "production"
        header = client.post("/api/auth/logout").headers["set-cookie"]
        assert "SameSite=Lax" in header and "Partitioned" not in header and "Max-Age=0" in header
    finally:
        settings.devr_env, settings.node_env = "", ""


def test_password_format_matches_node() -> None:
    stored = hash_password("correct horse")
    scheme, iterations, salt, digest = stored.split("$")
    assert (scheme, iterations) == ("pbkdf2-sha256", "600000")
    assert verify_password("correct horse", stored) and not verify_password("correct horsf", stored)

    # Written by the Node starter (server/auth/password.ts); the password is NFKC-normalised there too.
    from_node = "pbkdf2-sha256$600000$yx56B7NaF6TYxu3VYaCk9Q==$MWevGjBpY+NKYQh9fKitjRkCYgakq85n7Mgc5AqgDhQ="
    assert verify_password("correct horse ﬁ", from_node)
    assert verify_password("correct horse fi", from_node)
    assert not verify_password("correct horse", from_node)

    for broken in ("", "bcrypt$1$a$b", "pbkdf2-sha256$10$a$b", "pbkdf2-sha256$600000$!!$??", "pbkdf2-sha256$9999999$a$b"):
        assert not verify_password("x", broken)
