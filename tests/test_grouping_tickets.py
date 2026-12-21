import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub.grouping import extract_tickets  # noqa: E402

PREFIXES = ['ACME', 'SHOP', 'OPS', 'DATA', 'HUB', 'LT']


class TicketTest(unittest.TestCase):
    def test_false_positives_are_not_tickets(self):
        for text in ('UTF-8 decode error', 'utf-8', 'SHA-256 digest', 'ISO-8601 dates', 'HTTP-2 push', 'TLS-13',
                     'gpt-6.3-astra', 'OKX-1 total assets missing a chain', 'PC-14 second compaction', 'Python-3', 'X-1949'):
            self.assertEqual(extract_tickets(text, PREFIXES), [], text)

    def test_false_positives_even_with_a_permissive_list(self):
        self.assertEqual(extract_tickets('UTF-8 and SHA-256', ['ACME']), [])

    def test_whitelisted(self):
        self.assertEqual(extract_tickets('ACME-1949 welcome page', PREFIXES), ['ACME-1949'])
        self.assertEqual(extract_tickets('fix/acme-1949-welcome', PREFIXES), ['ACME-1949'])   # branches are lower case
        self.assertEqual(extract_tickets('claude/shop-033-currency-config', PREFIXES), ['SHOP-033'])
        self.assertEqual(extract_tickets('LT-07 refund order', PREFIXES), ['LT-07'])
        self.assertEqual(extract_tickets('ACME-1949, ACME-1924 and ACME-1949 again', PREFIXES), ['ACME-1949', 'ACME-1924'])
        self.assertEqual(extract_tickets('(DATA-709) in brackets', PREFIXES), ['DATA-709'])

    def test_word_boundaries(self):
        for text in ('XACME-12', 'ACME-12abc', 'ALT-3', 'BLT-12', 'data-research', 'lt-stress', 'HUB-', 'ACME_12'):
            self.assertEqual(extract_tickets(text, PREFIXES), [], text)

    def test_empty(self):
        self.assertEqual(extract_tickets('ACME-1', []), [])
        self.assertEqual(extract_tickets('', PREFIXES), [])
        self.assertEqual(extract_tickets(None, PREFIXES), [])


if __name__ == '__main__':
    unittest.main()
