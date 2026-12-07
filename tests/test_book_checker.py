import unittest
from unittest.mock import MagicMock, patch

import main
from pydantic import ValidationError
from backend.app import CheckRequest, clean_title, is_allowed_origin, normalize_result


SAMPLE_PHYSICAL = {
    "sunnyvale": {
        "label": "Sunnyvale",
        "base_url": "https://www.library.sunnyvale.ca.gov/",
        "search_url": "https://sunnyvale.bibliocommons.com/v2/search",
        "extra_params": {},
    },
    "redwood_city": {
        "label": "Redwood City",
        "base_url": "https://rcpl.bibliocommons.com/",
        "search_url": "https://rcpl.bibliocommons.com/v2/search",
        "extra_params": {"locale": "en-US", "f_STATUS": "5R"},
    },
}

SAMPLE_LIBBY = {
    "sunnyvale": "https://libbyapp.com/search/sunnyvale/search/books",
    "nypl": "https://libbyapp.com/search/nypl/search/books",
}


class UrlAndConfigTests(unittest.TestCase):
    def setUp(self):
        self.phys_patch = patch.object(main, "PHYSICAL_LIBRARIES", SAMPLE_PHYSICAL)
        self.libby_patch = patch.object(main, "LIBBY_LIBRARY_URLS", SAMPLE_LIBBY)
        self.site_patch = patch.object(
            main,
            "SITE_BASE_URLS",
            {
                **SAMPLE_PHYSICAL,
                "libby": {
                    "label": "Libby",
                    "base_url": "https://libbyapp.com/",
                    "search_url": SAMPLE_LIBBY["sunnyvale"],
                },
            },
        )
        self.phys_patch.start()
        self.libby_patch.start()
        self.site_patch.start()

    def tearDown(self):
        self.site_patch.stop()
        self.libby_patch.stop()
        self.phys_patch.stop()

    def test_physical_library_url_includes_format_and_extra_params(self):
        url = main.build_search_url("Thinking Fast and Slow", site="redwood_city")
        self.assertIn("rcpl.bibliocommons.com/v2/search", url)
        self.assertIn("f_FORMAT=BK", url)
        self.assertIn("f_STATUS=5R", url)
        self.assertIn("locale=en-US", url)

    def test_physical_and_libby_same_name_do_not_collide(self):
        phys_url = main.build_search_url("Dune", site="sunnyvale", is_libby=False)
        libby_url = main.build_search_url("Dune", site="sunnyvale", is_libby=True)
        self.assertIn("sunnyvale.bibliocommons.com", phys_url)
        self.assertIn("libbyapp.com/search/sunnyvale/search/books/query-Dune/page-1", libby_url)

    def test_get_sites_to_check_and_labels(self):
        self.assertEqual(main.get_sites_to_check(None), ["sunnyvale", "redwood_city", "libby"])
        self.assertEqual(main.get_sites_to_check("all"), ["sunnyvale", "redwood_city", "libby"])
        self.assertEqual(main.get_sites_to_check("libby"), ["libby"])
        self.assertEqual(
            main.get_site_labels(),
            {"sunnyvale": "Sunnyvale", "redwood_city": "Redwood City", "libby": "Libby"},
        )
        with self.assertRaises(ValueError):
            main.get_sites_to_check("unknown_library")


class JevEvaluationTests(unittest.TestCase):
    @patch.object(main, "LIBBY_LIBRARY_URLS", SAMPLE_LIBBY)
    def test_build_jev_payload_uses_libby_instructions_for_libby(self):
        payload = main.build_jev_payload("Dune", "Borrow now", site="nypl", is_libby=True)
        instructions = payload["questions"]["book_available"]["instructions"]
        self.assertIn("Borrow", instructions)
        self.assertIn("Place Hold", instructions)

    @patch.object(main, "LIBBY_LIBRARY_URLS", SAMPLE_LIBBY)
    @patch("main.requests.post")
    def test_evaluate_book_with_jev_threshold(self, mock_post):
        mock_resp = MagicMock()
        mock_resp.json.return_value = {
            "answers": {
                "book_title_appears_in_results": {"noul": 0.9},
                "book_available": {"noul": 0.8},
            }
        }
        mock_post.return_value = mock_resp

        res = main.evaluate_book_with_jev("Dune", "Available on shelf", api_key="test-key", site="nypl", is_libby=True)
        self.assertTrue(res["available"])
        self.assertEqual(res["answer"], "Yes")

        mock_resp.json.return_value = {
            "answers": {
                "book_title_appears_in_results": {"noul": 0.9},
                "book_available": {"noul": 0.2},
            }
        }
        res_unavail = main.evaluate_book_with_jev("Dune", "Checked out", api_key="test-key", site="nypl", is_libby=True)
        self.assertFalse(res_unavail["available"])
        self.assertEqual(res_unavail["answer"], "No")


class BackendAndReportTests(unittest.TestCase):
    def test_clean_title_strips_quotes_brackets_and_spaces(self):
        self.assertEqual(clean_title('  “Thinking,   Fast and Slow”  '), "Thinking, Fast and Slow")
        self.assertEqual(clean_title("[Project Hail Mary]"), "Project Hail Mary")

    def test_origin_and_title_length_validation(self):
        self.assertTrue(is_allowed_origin(None))
        self.assertTrue(is_allowed_origin("chrome-extension://abcdefghijklmnop"))
        self.assertFalse(is_allowed_origin("https://evil.example.com"))
        with self.assertRaises(ValidationError):
            CheckRequest(title="x" * 201)
        with self.assertRaises(ValidationError):
            CheckRequest(title="")

    @patch("backend.app.get_site_labels", return_value={"sunnyvale": "Sunnyvale", "libby": "Libby"})
    def test_normalize_result_returns_dynamic_sources(self, _mock_labels):
        normalized = normalize_result(
            "Dune",
            {"sites": {"sunnyvale": "No", "libby": "Yes"}},
        )
        self.assertEqual(normalized["title"], "Dune")
        self.assertEqual(
            normalized["sources"],
            [
                {"id": "sunnyvale", "label": "Sunnyvale", "available": False, "status": "No"},
                {"id": "libby", "label": "Libby", "available": True, "status": "Yes"},
            ],
        )

    @patch.object(main, "PHYSICAL_LIBRARIES", SAMPLE_PHYSICAL)
    def test_build_html_report_groups_and_escapes_titles(self):
        html_out = main.build_html_report([
            {"title": "Book <A>", "sites": {"sunnyvale": "Yes", "redwood_city": "No", "libby": "No"}},
            {"title": "Book B", "sites": {"sunnyvale": "No", "redwood_city": "No", "libby": "Yes"}},
            {"title": "Book C", "sites": {"sunnyvale": "No", "redwood_city": "No", "libby": "No"}},
        ])
        self.assertIn("Book &lt;A&gt;", html_out)
        self.assertIn("Book B", html_out)
        self.assertIn("Book C", html_out)


if __name__ == "__main__":
    unittest.main()
