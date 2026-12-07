# Book Checker

A local Chrome/Brave extension + FastAPI backend that checks whether a highlighted book title is available at your local libraries (BiblioCommons) and on Libby.

## Demo

![Library Finder Demo](./library_finder_demo.gif)

[Download full 720p video (`library_finder_demo.webm`)](./library_finder_demo.webm)

## How it works

1. **What it looks up:** When you highlight a book title and confirm the search (or submit a title in the sidebar), the extension sends it to the local FastAPI backend (`POST http://127.0.0.1:8000/check`). The backend launches headless Chromium via Playwright and runs searches in parallel across:
   - Each physical library catalog configured in `libraries.json` (BiblioCommons search filtered to physical books with `f_FORMAT=BK`).
   - Each Libby library URL configured in `libraries.json` (`libbyapp.com/search/<library>/search/books/query-<title>/page-1`).
2. **What it's looking for:** From each rendered search results page, the backend extracts the visible page text and checks two things:
   - Whether the requested book title actually appears in the results.
   - Whether a copy is currently available (in stock at the physical library, or showing a **Borrow** action on Libby rather than **Place Hold**).
3. **How JEV is used:** Rather than maintaining fragile per-site DOM/CSS scrapers, the backend sends each page's extracted text and search URL to the **JEV** decision model (`typesafe/jev-1.13` via OpenRouter's `/api/alpha/decisions` endpoint) with two structured binary (`noul`) questions: `book_title_appears_in_results` and `book_available`. A source is marked available only when both scores are at least `0.5`.
4. **Reporting back results:** Libby checks across all configured Libby libraries are aggregated into a single **Yes** / **No** (available if any configured Libby library has it ready to borrow). The backend returns a normalized JSON payload with each source's status to the extension, which renders `Yes` / `No` badges either in the scroll-anchored popup near your selection or inside the resizable side drawer.

## Features

- **Highlight on any site:** Select a book title to get a compact **"Check library availability"** confirmation pill (so accidental highlights don't spend API tokens).
- **Scroll-anchored results:** Results stay anchored directly under the highlighted text as you scroll and remain open until you click `×`, press `Escape`, or click outside.
- **Resizable side drawer:** Click the extension toolbar icon to open a docked, drag-to-resize sidebar where you can highlight or type book titles and view results without page popups.
- **Local-only secrets:** Your API key and personal library URLs stay on your machine.

## Setup

### 1. Configure your API key

Copy `.env.example` to `.env` and add your OpenRouter API key:

```bash
cp .env.example .env
```

```env
OPENROUTER_API_KEY=your_openrouter_api_key_here
```

### 2. Configure your library & Libby URLs

Copy `libraries.example.json` to `libraries.json` and add your own local library catalog URLs and Libby library search URLs:

```bash
cp libraries.example.json libraries.json
```

Example `libraries.json`:

```json
{
  "libraries": {
    "my_library": {
      "label": "My Local Library",
      "base_url": "https://www.library.sunnyvale.ca.gov/",
      "search_url": "https://sunnyvale.bibliocommons.com/v2/search",
      "extra_params": {}
    }
  },
  "libby": {
    "my_libby_library": "https://libbyapp.com/search/sunnyvale/search/books"
  }
}
```

- Both `.env` and `libraries.json` are gitignored so your API key and personal library list won't be committed.
- Any libraries you add under `"libraries"` automatically appear in the extension UI.

### 3. Install dependencies & run the backend

```bash
uv sync
uv run playwright install chromium
uv run uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
```

You can test the API directly with:

```bash
curl -X POST http://127.0.0.1:8000/check \
  -H "Content-Type: application/json" \
  -d '{"title":"Thinking Fast and Slow"}'
```

### 4. Load the extension in Chrome / Brave

1. Open `chrome://extensions` (or `brave://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.
4. Highlight a book title on any webpage (or click the **Library Finder** toolbar icon to open the resizable sidebar).
