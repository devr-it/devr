import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthUser, current_user
from app.db import get_db
from app.models import Note
from app.schemas import Error, NoteCreate, NoteRead, NoteUpdate

# Example resource: list, create, read, update and delete notes. Copy this file
# for each new resource, then include its router in app/main.py.
#
# Every route requires a signed-in user (current_user) and only ever touches that
# user's own notes: each query filters on owner_id == user.id, so another
# person's id answers 404, exactly like a missing one.

router = APIRouter(prefix="/notes", tags=["Notes"])
errors = {
    400: {"model": Error, "description": "The request did not pass validation"},
    401: {"model": Error, "description": "Not signed in"},
}
missing = {404: {"model": Error, "description": "No note with this id"}}


def find(db: Session, user: AuthUser, note_id: uuid.UUID) -> Note:
    note = db.scalars(select(Note).where(Note.id == note_id, Note.owner_id == user.id)).first()
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found")
    return note


@router.get("", response_model=List[NoteRead], responses=errors, summary="List my notes, newest first")
def list_notes(db: Session = Depends(get_db), user: AuthUser = Depends(current_user)) -> List[Note]:
    return list(db.scalars(select(Note).where(Note.owner_id == user.id).order_by(Note.created_at.desc())))


@router.post("", response_model=NoteRead, status_code=201, responses=errors, summary="Create a note")
def create_note(payload: NoteCreate, db: Session = Depends(get_db), user: AuthUser = Depends(current_user)) -> Note:
    # The owner always comes from the session, never from the request body.
    note = Note(**payload.model_dump(), owner_id=user.id)
    db.add(note)
    db.commit()
    db.refresh(note)
    return note


@router.get("/{note_id}", response_model=NoteRead, responses={**errors, **missing}, summary="Get one note")
def get_note(note_id: uuid.UUID, db: Session = Depends(get_db), user: AuthUser = Depends(current_user)) -> Note:
    return find(db, user, note_id)


@router.patch("/{note_id}", response_model=NoteRead, responses={**errors, **missing}, summary="Change a note")
def update_note(
    note_id: uuid.UUID, payload: NoteUpdate, db: Session = Depends(get_db), user: AuthUser = Depends(current_user)
) -> Note:
    note = find(db, user, note_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(note, key, value)
    db.commit()
    db.refresh(note)
    return note


@router.delete("/{note_id}", status_code=204, responses={**errors, **missing}, summary="Delete a note")
def delete_note(note_id: uuid.UUID, db: Session = Depends(get_db), user: AuthUser = Depends(current_user)) -> Response:
    db.delete(find(db, user, note_id))
    db.commit()
    return Response(status_code=204)
