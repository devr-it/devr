from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas import Health

router = APIRouter(tags=["System"])


@router.get("/health", response_model=Health, summary="Health check")
def health(db: Session = Depends(get_db)) -> Health:
    db.execute(text("select 1"))
    return Health(ok=True, database=db.get_bind().dialect.name)
