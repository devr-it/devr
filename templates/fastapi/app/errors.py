import logging
from typing import Dict, List, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

logger = logging.getLogger("app")

CODES = {
    400: "invalid_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    429: "throttled",
}


class ApiError(HTTPException):
    """An error with its own code: raise ApiError(409, "email_taken", "An account with this email exists")."""

    def __init__(self, status_code: int, code: str, message: str, headers: Optional[Dict[str, str]] = None) -> None:
        super().__init__(status_code=status_code, detail=message, headers=headers)
        self.code = code


def error(
    status: int,
    message: str,
    fields: Optional[Dict[str, List[str]]] = None,
    code: Optional[str] = None,
    headers: Optional[Dict[str, str]] = None,
) -> JSONResponse:
    body = {"code": code or CODES.get(status, "http_error"), "message": message}
    if fields:
        body["fields"] = fields
    return JSONResponse({"error": body}, status_code=status, headers=headers)


def install_error_handlers(app: FastAPI) -> None:
    """Every error leaves the API as { error: { code, message, fields? } }."""

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
        fields: Dict[str, List[str]] = {}
        for item in exc.errors():
            name = str(item["loc"][-1]) if item.get("loc") else "body"
            fields.setdefault(name, []).append(str(item.get("msg", "Invalid value")).removeprefix("Value error, "))
        return error(400, "Check the highlighted fields", fields)

    @app.exception_handler(HTTPException)
    async def http(_: Request, exc: HTTPException) -> JSONResponse:
        return error(exc.status_code, str(exc.detail), code=getattr(exc, "code", None), headers=exc.headers)

    @app.exception_handler(Exception)
    async def crash(_: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error", exc_info=exc)
        # Never send stack traces or SQL to clients.
        return JSONResponse({"error": {"code": "server_error", "message": "Something went wrong"}}, status_code=500)
