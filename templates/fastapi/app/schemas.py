import re
import uuid
from datetime import datetime, timezone
from typing import Annotated, Dict, List, Literal, Optional

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator


def as_utc(value: datetime) -> datetime:
    # SQLite hands back times without a zone (they are UTC); Postgres gives them with one.
    # Either way the API sends ISO 8601 in UTC with its offset ("...Z"), so browsers read the right time.
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


# Use for every date and time the API returns.
UtcDateTime = Annotated[datetime, AfterValidator(as_utc)]


class ErrorBody(BaseModel):
    code: str
    message: str
    fields: Optional[Dict[str, List[str]]] = None


class Error(BaseModel):
    """The one error shape for every endpoint."""

    error: ErrorBody


class Health(BaseModel):
    ok: bool
    database: str


# Accounts (app/routers/auth.py). Never add password_hash to a Read schema.

EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def clean_email(value: str) -> str:
    value = value.strip().lower()
    if len(value) > 254 or not EMAIL.match(value):
        raise ValueError("Enter a valid email address")
    return value


# Trimmed and lower-cased, so one person cannot have two accounts by changing case.
Email = Annotated[str, AfterValidator(clean_email)]


class SignupInput(BaseModel):
    email: Email
    password: str = Field(max_length=256)
    name: str = Field(default="", max_length=80)

    @field_validator("password")
    @classmethod
    def long_enough(cls, value: str) -> str:
        if len(value) < 8:
            raise ValueError("Use at least 8 characters")
        return value

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return value.strip()


class LoginInput(BaseModel):
    email: Email
    password: str = Field(max_length=256)


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    role: Literal["admin", "member"]


class UserEnvelope(BaseModel):
    user: UserRead


# Notes, the example resource.


class NoteCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=10_000)

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Add a title")
        return value


class NoteUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    body: Optional[str] = Field(default=None, max_length=10_000)


class NoteRead(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: uuid.UUID
    title: str
    body: str
    created_at: UtcDateTime = Field(serialization_alias="createdAt")
    updated_at: UtcDateTime = Field(serialization_alias="updatedAt")
