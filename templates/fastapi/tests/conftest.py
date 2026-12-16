import os
import tempfile
from collections.abc import Callable, Iterator

import pytest

# A throwaway SQLite database for the tests; set before the app is imported.
# TEST_DATABASE_URL runs them on another database instead (a scratch one: every table is emptied).
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{tempfile.mkdtemp()}/test.db"

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import delete  # noqa: E402

from app.auth.throttle import login_throttle  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Note, User, UserSession  # noqa: E402

# What src/lib/api.ts sends with every request. https, because the session cookie is Secure.
HEADERS = {"X-Requested-With": "fetch"}
BASE_URL = "https://testserver"


@pytest.fixture(autouse=True)
def empty_database() -> Iterator[None]:
    """Every test starts with no accounts, so the first sign-up is the admin."""
    with TestClient(app, base_url=BASE_URL):  # runs the migrations
        pass
    with SessionLocal() as db:
        for table in (Note, UserSession, User):
            db.execute(delete(table))
        db.commit()
    login_throttle.reset()
    yield


@pytest.fixture
def new_client() -> Iterator[Callable[[], TestClient]]:
    """Each client is one browser with its own cookies."""
    clients = []

    def make() -> TestClient:
        client = TestClient(app, base_url=BASE_URL, headers=HEADERS)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def client(new_client: Callable[[], TestClient]) -> TestClient:
    return new_client()


def sign_up(client: TestClient, email: str = "ada@example.com", password: str = "correct horse", name: str = "Ada"):
    return client.post("/api/auth/signup", json={"email": email, "password": password, "name": name})
