# Extension ERD: Goodreads selection -> 3 library checks -> floating result modal

This is a browser-extension design for the workflow you described:

- You are already on Brave and Goodreads
- You highlight a book title
- The extension opens 3 search tabs in the background
- Those tabs check the three sources
- A small floating modal appears near the selection with the result
- Nothing is persisted; there is no DB or long-lived storage

## Core flow

```mermaid
flowchart TD
    A[User highlights title on Goodreads] --> B[Content script captures selection]
    B --> C[Extension background worker receives title]
    C --> D[Extension calls local FastAPI service]
    D --> E1[Sunnyvale availability check]
    D --> E2[Redwood City availability check]
    D --> E3[Libby availability check]
    E1 --> F[Aggregate 3 site results]
    E2 --> F
    E3 --> F
    F --> G[Show floating modal near selection]
    G --> H[User keeps Goodreads tab in focus]
```

## Component model

```mermaid
erDiagram
    GOODREADS_PAGE ||--o| CONTENT_SCRIPT : contains
    CONTENT_SCRIPT ||--|| EXTENSION_BACKGROUND : sends_selected_title
    EXTENSION_BACKGROUND ||--|| LOCAL_FASTAPI : calls
    LOCAL_FASTAPI ||--|| RESULT_MODEL : returns
    RESULT_MODEL ||--|| MODAL_UI : renders
    MODAL_UI ||--|| GOODREADS_PAGE : anchors_near_selection

    GOODREADS_PAGE {
        string current_url
        string selected_text
        string anchor_range
    }

    CONTENT_SCRIPT {
        string title
        string selection_context
        string message_type
    }

    EXTENSION_BACKGROUND {
        string request_id
        bool keep_original_tab_active
        string search_targets
    }

    LOCAL_FASTAPI {
        string endpoint
        string api_key_source
        bool local_only
        string runtime_env
    }

    RESULT_MODEL {
        object sunnyvale
        object redwood_city
        object libby
        string title
    }

    MODAL_UI {
        string position_x
        string position_y
        string summary_text
        bool visible
    }
```

## Important design constraints

- No database or persistence layer
- No long-lived app state beyond the active extension runtime
- No manual tab switching required
- Current Goodreads tab stays focused
- Results are computed in-memory and displayed immediately
- The modal is anchored near the selection range, not as a separate page
- The extension is local-only and not published to an app store
- The API key stays in a local backend process, not in browser code

## Behavior rules

### User interaction model

- highlight a title on Goodreads
- read just the selected text
- do not require the user to click anything else
- the extension sends the title to a local backend
- the original Goodreads tab stays active

### Search target model

- Sunnyvale availability
- Redwood City availability
- Libby availability

### Result model

The actual result payload should be three explicit values, not one combined boolean.

```json
{
  "title": "Thinking Fast and Slow",
  "sunnyvale": { "available": true, "status": "Yes" },
  "redwood_city": { "available": false, "status": "No" },
  "libby": { "available": true, "status": "Yes" }
}
```

This keeps each source independent and lets the UI render them separately.

### UI model

- show a compact floating card near the selection
- include all three statuses in one view
- optional summary line:
  - Library: Yes
  - Libby: Yes

## Runtime behavior

### Step 1: selection capture
The content script reads the highlighted text and the DOM position of the selection.

### Step 2: request to local backend
The background worker sends the selected title to a local FastAPI service running on `localhost`.

### Step 3: backend orchestration
The backend performs the three checks:

- Sunnyvale
- Redwood City
- Libby

### Step 4: result aggregation
The backend returns a structured payload with three explicit result objects.

### Step 5: modal render
The extension renders a floating panel near the selected text with the final decision.

## Suggested message flow

```text
content_script -> background: { type: 'CHECK_BOOK', title, selectionInfo }
background -> local_fastapi: POST /check { title }
local_fastapi -> background: {
  title,
  sunnyvale: { available, status },
  redwood_city: { available, status },
  libby: { available, status }
}
background -> modal: same payload
modal -> user: show anchored panel near selection
```

## API key handling

The browser extension should not contain the API key.

Use a local FastAPI app that reads secrets from environment variables or a local `.env` file.

Example:

```bash
export OPENROUTER_API_KEY=your_key_here
uv run python app.py
```

Then the extension calls:

```text
http://localhost:8000/check
```

This is the simplest and safest model for a local-only, unlisted extension.

## Why this is a good fit

This is a very natural Brave extension flow because:

- the user stays in the current Goodreads page
- the browser extension remains lightweight
- the secret stays on the local machine
- the backend performs the automation and library checks
- there is no database or persistent app state to manage

## Minimal implementation concept

Use the following runtime pieces:

- content script on Goodreads pages
- background service worker for orchestration and network calls
- local FastAPI app for library checks and JEV calls
- floating modal HTML/CSS injected into the Goodreads page

This keeps the system simple and avoids the complexity of a full app backend.

## Final mental model

Think of it as:

- selection in Goodreads
- background request to local service
- service checks Sunnyvale, Redwood City, and Libby
- response is three explicit source statuses
- one little floating result card near the selection

No storage. No tables. No public deployment. Just a local browser extension and a local backend.
