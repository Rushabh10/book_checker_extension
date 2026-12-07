import unittest

from main import build_search_url, get_sites_to_check


class RedwoodCityAvailabilityTests(unittest.TestCase):
    def test_build_search_url_for_redwood_city(self):
        url = build_search_url("Thinking Fast and Slow", site="redwood_city")
        self.assertIn("rcpl.bibliocommons.com", url)
        self.assertIn("f_FORMAT=BK", url)
        self.assertIn("f_STATUS=5R", url)

    def test_default_all_sites_includes_both_locations(self):
        self.assertEqual(get_sites_to_check(None), ["sunnyvale", "redwood_city", "libby"])
        self.assertEqual(get_sites_to_check("all"), ["sunnyvale", "redwood_city", "libby"])


if __name__ == "__main__":
    unittest.main()
