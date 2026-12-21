"""scripts/release_notes.py: the CHANGELOG section a release publishes, and the version check before it."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts'))
import release_notes as R  # noqa: E402

LOG = """# Changelog

## [Unreleased]

### Added

- Something new.

## [1.2.0] — 2026-12-20

### Fixed

- A bug.

## [1.1.0] — 2026-12-01

- Older.

[Unreleased]: https://example.invalid/compare/v1.2.0...HEAD
[1.2.0]: https://example.invalid/compare/v1.1.0...v1.2.0
"""


class Notes(unittest.TestCase):
    def test_section_body_without_heading_or_links(self):
        self.assertEqual(R.notes('1.2.0', LOG), '### Fixed\n\n- A bug.')
        self.assertEqual(R.notes('1.1.0', LOG), '- Older.')
        self.assertEqual(R.notes('Unreleased', LOG), '### Added\n\n- Something new.')

    def test_unknown_version_is_empty(self):
        self.assertEqual(R.notes('9.9.9', LOG), '')
        self.assertEqual(R.notes('1.2', LOG), '')

    def test_the_real_changelog_has_the_current_release(self):
        self.assertTrue(R.notes('0.3.0'))


class Versions(unittest.TestCase):
    def test_every_version_field_is_read(self):
        v = R.versions()
        self.assertEqual(set(v), {'agent_hub/__init__.py', 'pyproject.toml', 'package.json',
                                  'packages/web/package.json', 'packages/ui/package.json'})
        self.assertTrue(all(v.values()))

    def test_check_version_refuses_a_mismatch(self):
        self.assertEqual(R.main(['check-version', 'v0.0.0-nope']), 1)
        self.assertEqual(R.main(['bogus']), 2)


if __name__ == '__main__':
    unittest.main()
