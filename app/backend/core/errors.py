"""Typed write errors → JSON {detail, code} with the documented status codes."""
from __future__ import annotations


class AppError(Exception):
    status = 400
    code = "bad_request"

    def __init__(self, detail: str, code: str | None = None, status: int | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        if code:
            self.code = code
        if status:
            self.status = status

    def body(self) -> dict:
        return {"detail": self.detail, "code": self.code}


class BadRequest(AppError):
    status, code = 400, "validation"


class Forbidden(AppError):
    status, code = 403, "forbidden"


class NotFound(AppError):
    status, code = 404, "not_found"


class Conflict(AppError):
    status, code = 409, "conflict"


class StoreUnavailable(AppError):
    status, code = 503, "store_unavailable"
