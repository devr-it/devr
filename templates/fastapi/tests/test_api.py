from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from tests.conftest import sign_up


def test_health_is_open(client: TestClient) -> None:
    assert client.get("/api/health").json()["ok"] is True


def test_notes_flow(client: TestClient) -> None:
    assert sign_up(client).status_code == 201

    created = client.post("/api/notes", json={"title": "First"})
    assert created.status_code == 201
    note = created.json()
    assert note["title"] == "First"
    assert "ownerId" not in note and "owner_id" not in note

    # Dates carry their UTC offset, so browsers read the right time (SQLite stores them without one).
    created_at = datetime.fromisoformat(note["createdAt"].replace("Z", "+00:00"))
    assert created_at.utcoffset() == timedelta(0)
    assert abs(datetime.now(timezone.utc) - created_at) < timedelta(minutes=1)

    assert client.post("/api/notes", json={"title": "  "}).json()["error"]["fields"]["title"]
    assert client.patch(f"/api/notes/{note['id']}", json={"body": "More"}).json()["body"] == "More"
    assert [item["id"] for item in client.get("/api/notes").json()] == [note["id"]]
    assert client.delete(f"/api/notes/{note['id']}").status_code == 204
    assert client.get(f"/api/notes/{note['id']}").json()["error"]["code"] == "not_found"
    assert client.get("/api/openapi.json").json()["paths"]["/api/notes"]


def test_notes_need_sign_in(client: TestClient) -> None:
    response = client.get("/api/notes")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"
    assert client.post("/api/notes", json={"title": "x"}).status_code == 401


def test_notes_of_another_person_answer_404(new_client) -> None:
    ada, grace = new_client(), new_client()
    sign_up(ada, "ada@example.com")
    sign_up(grace, "grace@example.com")
    note = ada.post("/api/notes", json={"title": "Private"}).json()

    assert grace.get("/api/notes").json() == []
    assert grace.get(f"/api/notes/{note['id']}").status_code == 404
    assert grace.patch(f"/api/notes/{note['id']}", json={"title": "Mine"}).status_code == 404
    assert grace.delete(f"/api/notes/{note['id']}").status_code == 404
    # Grace cannot claim it through the body either.
    mine = grace.post("/api/notes", json={"title": "Grace's", "owner_id": note["id"]}).json()
    assert [item["id"] for item in grace.get("/api/notes").json()] == [mine["id"]]

    assert ada.get(f"/api/notes/{note['id']}").json()["title"] == "Private"
