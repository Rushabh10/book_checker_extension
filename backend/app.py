from __future__ import annotations

import logging
import re

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from pydantic import BaseModel

from main import decide_availability_via_search, get_site_labels

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("book_checker")

load_dotenv()

app = FastAPI(title="Book Checker API", version="0.1.0")


class CheckRequest(BaseModel):
    title: str


def clean_title(title: str) -> str:
    cleaned = (title or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    cleaned = cleaned.strip("\"'“”‘’[](){}<>")
    return cleaned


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
def check_book(payload: CheckRequest) -> dict:
    logger.info("Checking title: %s", payload.title)
    cleaned_title = clean_title(payload.title)
    result = decide_availability_via_search(cleaned_title, site="all")
    return normalize_result(cleaned_title, result)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.app:app", host="127.0.0.1", port=8000, reload=True)
