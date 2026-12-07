# Book Checker

A Chrome/Brave extension (with an optional local FastAPI backend) that checks whether a highlighted book title is available at your local libraries (BiblioCommons) and on Libby.

## Demo

![Library Finder Demo](./library_finder_demo.gif)

[Download full 720p video (`library_finder_demo.webm`)](./library_finder_demo.webm)

## How it works

1. **What it looks up:** When you highlight a book title and confirm the search (or submit a title in the sidebar), the extension searches:
   - Each configured physical library catalog (BiblioCommons search filtered to physical books with `f_FORMAT=BK`).
   - Each configured Libby library URL (`libbyapp.com/search/<library>/search/books/query-<title>/page-1`).
   - In **Browser-only mode**, the extension opens these URLs in inactive background tabs and closes them automatically. In **Local FastAPI mode**, the extension calls `POST http://127.0.0.1:8000/check` and the backend runs headless Chromium via Playwright in parallel.
2. **What it's looking for:** From each rendered search results page, it extracts the visible page text and checks two things:
   - Whether the requested book title actually appears in the results.
   - Whether a copy is currently available (in stock at the physical library, or showing a **Borrow** action on Libby rather than **Place Hold**).
3. **How JEV is used:** Rather than maintaining fragile per-site DOM/CSS scrapers, each page's extracted text and search URL are sent to the **JEV** decision model (`typesafe/jev-1.13` via OpenRouter's `/api/alpha/decisions` endpoint) with two structured binary (`noul`) questions: `book_title_appears_in_results` and `book_available`. A source is marked available only when both scores are at least `0.5`.
4. **Reporting back results:** Libby checks across all configured Libby libraries are aggregated into a single **Yes** / **No** (available if any configured Libby library has it ready to borrow; in browser-only mode it stops early as soon as one Libby library matches). The results are rendered as `Yes` / `No` badges either in the scroll-anchored popup near your selection or inside the resizable side drawer.

## Features

- **Two modes in one extension:** Switch between **Browser-only (no backend)** and **Local FastAPI backend** anytime from the drawer's `⚙ Settings` panel.
- **Highlight on any site:** Select a book title to get a compact **"Check library availability"** confirmation pill (so accidental highlights don't spend API tokens).
- **Scroll-anchored results:** Results stay anchored directly under the highlighted text as you scroll and remain open until you click `×`, press `Escape`, or click outside.
- **Resizable side drawer:** Click the extension toolbar icon to open a docked, drag-to-resize sidebar where you can highlight or type book titles and view results without page popups.

---

## Setup

First, load the unpacked extension in Chrome or Brave:

1. Open `chrome://extensions` (or `brave://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.

Then choose **Option A (Browser-only)** or **Option B (Local FastAPI Backend)** below.

### Option A: Browser-only (Recommended — No backend needed)

Best if you want zero Python/server setup. Your library URLs sync across your Chrome devices, while your OpenRouter API key is stored locally on each device (`chrome.storage.local`) inside the extension's isolated Options page (`chrome-extension://`) so webpages can never access it.

1. Click the **Library Finder** toolbar icon on any webpage to open the side drawer, then click **⚙** (or right-click the extension icon → **Options**).
2. Keep **Search Mode** set to **Browser-only (no backend)**.
3. Enter your:
   - **OpenRouter API Key** (`sk-or-v1-...`) — *tip: create a dedicated key with a low monthly spending cap.*
   - **Local Libraries** — one per line in `Label | BiblioCommons Search URL` format (any query params like `?locale=en-US&f_STATUS=5R` are preserved automatically):
     ```text
     Sunnyvale | https://sunnyvale.bibliocommons.com/v2/search
     ```
   - **Libby Search URLs** — one per line:
     ```text
     https://libbyapp.com/search/sunnyvale/search/books
     ```
4. Click **Save settings**.

### Option B: Local FastAPI Backend (Keeps your API key out of Chrome)

Best if you prefer keeping your OpenRouter API key strictly in a local `.env` file, want zero background tabs flashing in Chrome, or also want to use the Python batch CLI (`book_list.txt` → `book_report.html`).

1. **Configure your API key:**
   ```bash
   cp .env.example .env
   ```
   Add your OpenRouter key to `.env`:
   ```env
   OPENROUTER_API_KEY=your_openrouter_api_key_here
   ```
2. **Configure your library & Libby URLs:**
   ```bash
   cp libraries.example.json libraries.json
   ```
   Edit `libraries.json` with your own local library catalog URLs and Libby search URLs. *(Both `.env` and `libraries.json` are gitignored.)*
3. **Install dependencies & start the backend:**
   ```bash
   uv sync
   uv run playwright install chromium
   uv run uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
   ```
   Optional API smoke test:
   ```bash
   curl -X POST http://127.0.0.1:8000/check \
     -H "Content-Type: application/json" \
     -d '{"title":"Thinking Fast and Slow"}'
   ```
4. **Point the extension to your backend:**
   - Click the **Library Finder** toolbar icon → **⚙ Settings**.
   - Change **Search Mode** to **Local FastAPI backend** (defaults to `http://127.0.0.1:8000`) and click **Save settings**.
