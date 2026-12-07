# Book Checker

A local Chrome/Brave extension + FastAPI backend that checks whether a highlighted book title is available at your local libraries (BiblioCommons) and on Libby.

## Demo

<video src="./library_finder_demo.webm" controls width="100%">
  <a href="./library_finder_demo.webm">Watch the demo video (library_finder_demo.webm)</a>
</video>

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
