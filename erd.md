# Book Availability Decision ERD

This ERD models a simplified browser decision workflow for checking whether a physical book title is available at the Sunnyvale library site using:

- a URL built directly from the book title with the physical-book filter `f_FORMAT=BK`
- Playwright to load the page
- JEV-style decision logic to assess whether the target book appears in the filtered search results and whether it is available

This is intentionally not a persisted database design. It is a runtime decision model used to answer one question: yes or no.

## Decision-oriented ERD

```mermaid
erDiagram
    SEARCH_REQUEST ||--o| SEARCH_URL : creates
    SEARCH_URL ||--o| BROWSER_PAGE : loads
    BROWSER_PAGE ||--o{ RESULT_ROW : contains
    RESULT_ROW ||--o| TITLE_MATCH : evaluates
    TITLE_MATCH ||--o{ AVAILABILITY_CHECK : checks
    AVAILABILITY_CHECK ||--|| JEV_DECISION : passes_to
    JEV_DECISION ||--|| FINAL_OUTPUT : produces

    SEARCH_REQUEST {
        string book_title
        string normalized_title
        string search_query
        string site_base_url
        datetime requested_at
    }

    SEARCH_URL {
        string constructed_url
        string query_string
        bool url_is_direct_search
    }

    BROWSER_PAGE {
        bool loaded
        string page_title
        string current_url
        string raw_html
        string visible_text
    }

    RESULT_ROW {
        string title_text
        string author_text
        string format_text
        string availability_text
        string row_html
    }

    TITLE_MATCH {
        bool is_target_book
        bool exact_title_match
        float similarity_score
        string matched_title
    }

    AVAILABILITY_CHECK {
        bool is_physical_book
        bool is_available
        bool is_ebook_or_audio_only
        string availability_label
    }

    JEV_DECISION {
        string rule_name
        string decision_logic
        bool final_boolean_result
        string explanation
    }

    FINAL_OUTPUT {
        bool available
        string answer
    }
```

## Purpose

The system answers this exact question:

- Does the search results page for the requested book title show that the physical book is available?

The expected output is a simple yes/no decision.

## Core workflow

1. SearchRequest
   - user provides a title such as "Thinking Fast and Slow"
   - system normalizes it into a query string
   - constructs a direct search URL, for example:
     https://sunnyvale.bibliocommons.com/v2/search?query=thinking%20fast%20and%20slow&searchType=keyword&f_FORMAT=BK

2. SearchURL
   - direct-search URL is generated from the title
   - no DB is involved
   - this is used to fetch the page immediately

3. BrowserPage
   - Playwright loads the page
   - page HTML and visible text are captured for analysis

4. ResultRow
   - catalog results are parsed into rows
   - each row may contain title, creator, format, and availability text

5. TitleMatch
   - JEV checks whether the requested title appears in the result list
   - exact or near matches are accepted
   - non-book formats such as eAudiobook or audiobook are filtered out

6. AvailabilityCheck
   - the relevant row is checked for physical book status
   - system ignores formats that are not the physical edition we care about
   - the status text is parsed into available / unavailable

7. JEV_Decision
   - JEV evaluates whether the matched row satisfies the rule:
     "book exists in result set and the physical book is available"

8. FinalOutput
   - returns either:
     - Yes
     - No

## Decision rules

```text
IF a result row matches the requested title
AND the row corresponds to a physical book (not eBook, audiobook, etc.)
AND the row status indicates available
THEN JEV_DECISION.final_boolean_result = true
THEN FinalOutput.answer = "Yes"

ELSE IF a result row matches the requested title
AND the row corresponds to a physical book
AND the row status indicates unavailable
THEN FinalOutput.answer = "No"

ELSE
THEN FinalOutput.answer = "No"
```

## JEV-specific reasoning

This is where JEV is useful: instead of hard-coding brittle page-scraping logic, the page can be passed to a model/decision engine with prompts like:

```text
Review this library catalog result page.
Determine whether the requested title appears in the search results.
Ignore audio and ebook-only entries.
Focus on the physical book format.
If the title appears and the physical book is available, return true.
Otherwise return false.
```

The decision engine can then inspect:

- result titles
- format labels
- availability labels
- the presence or absence of the target title

and return a structured boolean answer.

## Example direct-search pattern

```python
query = "thinking fast and slow"
url = (
    "https://sunnyvale.bibliocommons.com/v2/search"
    f"?query={quote_plus(query)}&searchType=smart"
)
```

This matches the pattern you described and is likely the simplest route for a browser-based automation flow.

## Example output model

```python
final_output = {
    "available": True,
    "answer": "Yes"
}
```

## Filter logic for physical copy only

The script should explicitly exclude or ignore rows such as:

- audiobook
- eAudiobook
- eBook
- digital copy
- streaming format

The reason is simple: the requirement is to check the physical book availability, not alternate formats.

## Simplified Python sketch

```python
from urllib.parse import quote_plus


def build_search_url(title: str) -> str:
    return (
        "https://sunnyvale.bibliocommons.com/v2/search"
        f"?query={quote_plus(title)}&searchType=smart"
    )


def is_physical_book(format_text: str) -> bool:
    format_text = (format_text or "").lower()
    excluded = ["audiobook", "eaudiobook", "ebook", "digital", "streaming"]
    return not any(token in format_text for token in excluded)


def final_decision_for_title(title: str, page_text: str) -> dict:
    # In a real implementation, this would be passed to JEV as prompt + page context.
    # For now, it models the resulting boolean decision.
    if title.lower() in page_text.lower():
        if "available" in page_text.lower() and is_physical_book(page_text.lower()):
            return {"available": True, "answer": "Yes", "reason": "Physical book found and available"}
        return {"available": False, "answer": "No", "reason": "Title is present but not available in physical format"}

    return {"available": False, "answer": "No", "reason": "Title not found in results"}
```

## Why this design fits your requirement

This is the right model when the goal is just final yes/no output:

- no persistence needed
- no schema required
- search URL is constructed from title directly
- JEV inspects the rendered page for title presence and availability
- physical copy is selected and all other formats are ignored

## Recommended final mental model

Think of the workflow as:

- Construct URL from title
- Open page
- Extract result rows
- Filter to physical book records
- Ask JEV: does the target book appear and is it available?
- Return Yes or No

This is a minimal, practical design for the stated use case.
