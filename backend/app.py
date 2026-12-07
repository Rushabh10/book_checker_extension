from __future__ import annotations

import logging
import re
import threading

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from main import decide_availability_via_search, get_site_labels

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("book_checker")

load_dotenv()

app = FastAPI(title="Book Checker API", version="0.1.0")

# Cap concurrent Playwright runs to prevent local CPU/RAM exhaustion
CHECK_SEMAPHORE = threading.BoundedSemaphore(2)


class CheckRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)


def clean_title(title: str) -> str:
    cleaned = (title or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    cleaned = cleaned.strip("\"'“”‘’[](){}<>")
    return cleaned


def is_allowed_origin(origin: str | None) -> bool:
    # Allow CLI/direct local calls (no Origin) and Chrome extensions; block arbitrary websites
    if not origin:
        return True
    return origin.startswith("chrome-extension://")


def normalize_result(title: str, result: dict) -> dict:
    sites = result.get("sites", {})
    labels = get_site_labels()

    sources = []
    normalized: dict = {"title": title}
    for site_id, label in labels.items():
        status = sites.get(site_id, "No")
        available = bool(status == "Yes")
        entry = {
            "id": site_id,
            "label": label,
            "available": available,
            "status": status,
        }
        sources.append(entry)
        normalized[site_id] = {"available": available, "status": status}

    normalized["sources"] = sources
    return normalized


@app.middleware("http")
async def log_requests(request: Request, call_next):
    logger.info("Incoming request: %s %s", request.method, request.url.path)

    if request.method in {"POST", "PUT", "PATCH"}:
        try:
            body = await request.body()
            body_text = body.decode("utf-8", errors="replace")
            logger.info("Request body: %s", body_text[:1000])
        except Exception:
            logger.info("Request body: <unreadable>")

    response = await call_next(request)
    logger.info("Response status: %s", response.status_code)
    return response


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/check")
def check_book(payload: CheckRequest, request: Request) -> dict:
    origin = request.headers.get("origin")
    if not is_allowed_origin(origin):
        raise HTTPException(status_code=403, detail="Origin not allowed")

    cleaned_title = clean_title(payload.title)
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Title must not be empty")

    if not CHECK_SEMAPHORE.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Too many concurrent checks; try again shortly")

    try:
        logger.info("Checking title: %s", cleaned_title)
        result = decide_availability_via_search(cleaned_title, site="all")
        return normalize_result(cleaned_title, result)
    finally:
        CHECK_SEMAPHORE.release()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.app:app", host="127.0.0.1", port=8000, reload=True)
