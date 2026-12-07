from __future__ import annotations

import html
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote_plus, urlencode

import requests
from dotenv import load_dotenv
from playwright.sync_api import Page, sync_playwright

load_dotenv()

CONFIG_DIR = Path(__file__).resolve().parent
LIBRARIES_CONFIG_PATH = CONFIG_DIR / "libraries.json"
LIBRARIES_EXAMPLE_PATH = CONFIG_DIR / "libraries.example.json"


def load_library_config() -> tuple[dict[str, dict], dict[str, str]]:
    config_path = LIBRARIES_CONFIG_PATH if LIBRARIES_CONFIG_PATH.exists() else LIBRARIES_EXAMPLE_PATH
    if not config_path.exists():
        raise RuntimeError(
            "Missing libraries.json. Copy libraries.example.json to libraries.json and add your library URLs."
        )

    with open(config_path, "r", encoding="utf-8") as file:
        data = json.load(file)

    libraries = data.get("libraries", {})
    libby = data.get("libby", {})
    return libraries, libby


PHYSICAL_LIBRARIES, LIBBY_LIBRARY_URLS = load_library_config()

SITE_BASE_URLS: dict[str, dict] = {
    **PHYSICAL_LIBRARIES,
    "libby": {
        "label": "Libby",
        "base_url": "https://libbyapp.com/",
        "search_url": next(iter(LIBBY_LIBRARY_URLS.values()), "https://libbyapp.com/"),
    },
}
SEARCH_FORMAT_FILTER = "BK"
OPENROUTER_URL = "https://openrouter.ai/api/alpha/decisions"
DEFAULT_MODEL = "typesafe/jev-1.13"
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY")


def get_site_labels() -> dict[str, str]:
    labels = {
        site_id: cfg.get("label") or site_id.replace("_", " ").title()
        for site_id, cfg in PHYSICAL_LIBRARIES.items()
    }
    if LIBBY_LIBRARY_URLS:
        labels["libby"] = "Libby"
    return labels


def get_brave_profile_dir() -> Path:
    configured = os.getenv("BRAVE_USER_DATA_DIR")
    if configured:
        return Path(configured)

    return Path.home() / ".config" / "BraveSoftware" / "Brave-Browser-BookChecker"


def build_search_url(title: str, site: str | None = None, *, is_libby: bool = False) -> str:
    if is_libby:
        if site not in LIBBY_LIBRARY_URLS:
            raise ValueError(f"Unsupported Libby site: {site}")
        return f"{LIBBY_LIBRARY_URLS[site]}/query-{quote_plus(title)}/page-1"

    if site is None:
        site = next(iter(PHYSICAL_LIBRARIES), "libby")

    if site == "libby":
        first_libby = next(iter(LIBBY_LIBRARY_URLS.values()), "https://libbyapp.com/")
        return f"{first_libby}/query-{quote_plus(title)}/page-1"

    if site not in PHYSICAL_LIBRARIES and site in LIBBY_LIBRARY_URLS:
        return f"{LIBBY_LIBRARY_URLS[site]}/query-{quote_plus(title)}/page-1"

    config = PHYSICAL_LIBRARIES[site]
    params = {"query": title, "searchType": "keyword", "f_FORMAT": SEARCH_FORMAT_FILTER}
    extra_params = config.get("extra_params") or {}
    params.update(extra_params)

    return f"{config['search_url']}?{urlencode(params)}"


def get_sites_to_check(site: str | None) -> list[str]:
    all_sites = list(PHYSICAL_LIBRARIES.keys())
    if LIBBY_LIBRARY_URLS:
        all_sites.append("libby")

    if site is None or site == "all":
        return all_sites
    if site in SITE_BASE_URLS or site == "libby":
        return [site]
    raise ValueError(f"Unsupported site: {site}")


def page_text(page: Page) -> str:
    try:
        return page.locator("body").inner_text(timeout=30000)
    except Exception:
        return page.content()


def build_jev_payload(title: str, page_text: str, site: str = "libby", *, is_libby: bool = False) -> dict:
    """Construct the JEV state and questions payload for one title search."""
    search_url = build_search_url(title, site=site, is_libby=is_libby)
    default_base = next(iter(SITE_BASE_URLS.values()))["base_url"]
    site_base_url = "https://libbyapp.com/" if is_libby else SITE_BASE_URLS.get(site, {}).get("base_url", default_base)

    state = {
        "book": {
            "title": title,
            "site": site_base_url,
            "search_url": search_url,
            "page_text": page_text[:25000],
        },
        "book_text": (
            f"Title: {title}\n"
            f"Search URL: {search_url}\n\n"
            f"Page text:\n{page_text[:25000]}"
        ),
    }

    availability_instructions = (
        "If the title appears in the results, is the book available according to the page text?"
    )
    if is_libby or site == "libby":
        availability_instructions = (
            "If the title appears in the results, is the book available to borrow from Libby according to the page text? "
            "Look for the Borrow action and treat Place Hold as not available. Do not click anything."
        )

    questions = {
        "book_title_appears_in_results": {
            "type": "noul",
            "instructions": (
                "Does the provided library results page show the target book title in the results? "
                "The page has already been filtered to physical books using the BK format filter. "
                "Use the exact requested title, even if minor punctuation differs."
            ),
            "criteria": {
                "true": (
                    "The exact or clearly matching title appears in the search results page."
                ),
                "false": (
                    "The title does not appear in the results."
                ),
            },
        },
        "book_available": {
            "type": "noul",
            "instructions": availability_instructions,
            "criteria": {
                "true": (
                    "The page clearly shows the item as available or in stock."
                ),
                "false": (
                    "The page does not show it as available, or it appears unavailable/checked out."
                ),
            },
        },
    }

    return {
        "model": DEFAULT_MODEL,
        "state": state,
        "questions": questions,
    }


def evaluate_book_with_jev(
    title: str,
    page_text: str,
    api_key: str | None = None,
    site: str = "libby",
    *,
    is_libby: bool = False,
) -> dict:
    """Send one title search page to JEV and return the final yes/no answer."""
    api_key = api_key or OPENROUTER_API_KEY
    if not api_key:
        raise RuntimeError("OPENROUTER_API_KEY is missing. Add it to the .env file.")

    payload = build_jev_payload(title, page_text, site=site, is_libby=is_libby)
    response = requests.post(
        OPENROUTER_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost",
            "X-Title": "book-checker",
        },
        json=payload,
        timeout=120,
    )
    response.raise_for_status()

    data = response.json()
    answers = data.get("answers", {})
    title_present = answers.get("book_title_appears_in_results", {}).get("noul", 0.0)
    available = answers.get("book_available", {}).get("noul", 0.0)

    final_available = bool(title_present >= 0.5 and available >= 0.5)

    return {
        "available": final_available,
        "answer": "Yes" if final_available else "No",
        "raw_answers": answers,
    }


def decide_availability_via_search(title: str, site: str = "all") -> dict:
    sites_to_check = get_sites_to_check(site)

    def check_single_site(current_site: str) -> tuple[str, dict]:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(headless=True)
            except Exception as exc:
                raise RuntimeError(
                    "Playwright browser could not be started. Check your Chromium/Brave install."
                ) from exc

            try:
                if current_site == "libby":
                    libby_results = {}
                    for libby_site in LIBBY_LIBRARY_URLS:
                        url = build_search_url(title, site=libby_site, is_libby=True)
                        page = browser.new_page()
                        page.goto(url, wait_until="domcontentloaded", timeout=60000)
                        page.wait_for_timeout(2000)
                        text = page_text(page)
                        libby_results[libby_site] = evaluate_book_with_jev(
                            title, text, site=libby_site, is_libby=True
                        )
                        page.close()

                    libby_available = any(item["available"] for item in libby_results.values())
                    return current_site, {
                        "available": libby_available,
                        "answer": "Yes" if libby_available else "No",
                        "raw_answers": libby_results,
                    }

                url = build_search_url(title, site=current_site)
                page = browser.new_page()
                page.goto(url, wait_until="domcontentloaded", timeout=60000)
                page.wait_for_timeout(2000)
                text = page_text(page)
                return current_site, evaluate_book_with_jev(title, text, site=current_site)
            finally:
                browser.close()

    results: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, len(sites_to_check))) as executor:
        futures = [executor.submit(check_single_site, current_site) for current_site in sites_to_check]
        for future in as_completed(futures):
            site_name, result = future.result()
            results[site_name] = result

    if len(results) == 1:
        return next(iter(results.values()))

    site_status = {site: item["answer"] for site, item in results.items()}
    return {
        "title": title,
        "sites": site_status,
        "available": any(item["available"] for item in results.values()),
        "answer": "Yes" if any(item["available"] for item in results.values()) else "No",
    }


def load_titles_from_file(path: str) -> list[str]:
    with open(path, "r", encoding="utf-8") as file:
        titles = [line.strip() for line in file if line.strip()]
    return titles


def check_title_availability(title: str) -> dict:
    try:
        return decide_availability_via_search(title, site="all")
    except Exception as exc:
        return {
            "title": title,
            "sites": {site_id: "No" for site_id in get_sites_to_check("all")},
            "available": False,
            "answer": "No",
            "error": str(exc),
        }


def build_html_report(results_by_title: list[dict]) -> str:
    sections = {
        "library": [],
        "libby": [],
        "not_available": [],
    }

    for result in results_by_title:
        title = result["title"]
        sites = result.get("sites", {})
        library_available = any(
            sites.get(site_id) == "Yes" for site_id in PHYSICAL_LIBRARIES
        )
        libby_available = sites.get("libby") == "Yes"

        if library_available:
            sections["library"].append(title)
        if libby_available:
            sections["libby"].append(title)
        if not library_available and not libby_available:
            sections["not_available"].append(title)

    def render_list(items: list[str]) -> str:
        if not items:
            return "<li class=\"empty\">No books in this section.</li>"
        return "".join(f"<li>{html.escape(item)}</li>" for item in items)

    library_html = render_list(sections["library"])
    libby_html = render_list(sections["libby"])
    unavailable_html = render_list(sections["not_available"])

    return f"""<!doctype html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\" />
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />
  <title>Library Availability Report</title>
  <style>
    :root {{
      --bg: #f4f7fb;
      --card: #ffffff;
      --border: #dfe7f3;
      --text: #1d2a36;
      --muted: #5f6f81;
      --green: #1a7f5a;
      --blue: #2c5aa0;
      --red: #9b2c2c;
      --shadow: 0 10px 25px rgba(15, 23, 42, 0.06);
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: Arial, Helvetica, sans-serif;
      background: var(--bg);
      color: var(--text);
    }}
    .container {{
      max-width: 1100px;
      margin: 40px auto;
      padding: 0 20px;
    }}
    h1 {{
      margin-bottom: 24px;
      font-size: 2rem;
    }}
    .report-grid {{
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 20px;
    }}
    .section {{
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: var(--shadow);
      overflow: hidden;
    }}
    .section-header {{
      padding: 16px 18px;
      font-size: 1.2rem;
      font-weight: 700;
      border-bottom: 1px solid var(--border);
    }}
    .library .section-header {{ background: rgba(26, 127, 90, 0.08); color: var(--green); }}
    .libby .section-header {{ background: rgba(44, 90, 160, 0.08); color: var(--blue); }}
    .not-available .section-header {{ background: rgba(155, 44, 44, 0.08); color: var(--red); }}
    ul {{
      margin: 0;
      padding: 18px 22px 18px 38px;
      line-height: 1.8;
    }}
    li {{
      list-style: disc;
      color: var(--text);
    }}
    .empty {{
      list-style: none;
      color: var(--muted);
      margin-left: -18px;
    }}
  </style>
</head>
<body>
  <div class=\"container\">
    <h1>Library Availability Report</h1>
    <div class=\"report-grid\">
      <section class=\"section library\">
        <div class=\"section-header\">Section 1: Available in a library (Sunnyvale / Redwood City)</div>
        <ul>{library_html}</ul>
      </section>
      <section class=\"section libby\">
        <div class=\"section-header\">Section 2: Available on Libby</div>
        <ul>{libby_html}</ul>
      </section>
      <section class=\"section not-available\">
        <div class=\"section-header\">Section 3: Not available right now</div>
        <ul>{unavailable_html}</ul>
      </section>
    </div>
  </div>
</body>
</html>
"""


def main() -> None:
    if len(sys.argv) < 2:
        default_path = "book_list.txt"
        if not os.path.exists(default_path):
            print("Usage: uv run python main.py \"<book title>\" [sunnyvale|redwood_city|all]")
            print(f"Or: uv run python main.py {default_path}")
            raise SystemExit(1)
        book_list_path = default_path
    elif os.path.isfile(sys.argv[1]):
        book_list_path = sys.argv[1]
    else:
        title = sys.argv[1]
        site = sys.argv[2] if len(sys.argv) >= 3 else "all"
        try:
            result = decide_availability_via_search(title, site=site)
        except Exception as exc:
            print(json.dumps({"available": False, "answer": "No", "error": str(exc)}))
            raise SystemExit(1)

        print(json.dumps(result))
        return

    try:
        titles = load_titles_from_file(book_list_path)
        if not titles:
            raise ValueError(f"No titles found in {book_list_path}")

        results: list[dict | None] = [None] * len(titles)
        max_workers = min(4, max(1, len(titles)))

        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_index = {executor.submit(check_title_availability, title): idx for idx, title in enumerate(titles)}
            for future in as_completed(future_to_index):
                idx = future_to_index[future]
                results[idx] = future.result()

        completed_results = [item for item in results if item is not None]
        report_path = os.path.join(os.getcwd(), "book_report.html")
        html_report = build_html_report(completed_results)
        with open(report_path, "w", encoding="utf-8") as file:
            file.write(html_report)

        print(json.dumps({"report": report_path, "books_processed": len(titles), "workers": max_workers}))
    except Exception as exc:
        print(json.dumps({"available": False, "answer": "No", "error": str(exc)}))
        raise SystemExit(1)


if __name__ == "__main__":
    main()
