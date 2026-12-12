import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import compare  # noqa: E402


class CompareTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.base = self.root / "base"
        self.head = self.root / "head"
        self.out = self.root / "out"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def put(self, side: Path, name: str, data: bytes) -> None:
        path = side / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def test_sorts_each_file_into_one_group(self) -> None:
        self.put(self.base, "same.png", b"a")
        self.put(self.head, "same.png", b"a")
        self.put(self.base, "changed.png", b"a")
        self.put(self.head, "changed.png", b"b")
        self.put(self.base, "clock.png", b"a")
        self.put(self.head, "clock.png", b"b")
        self.put(self.head, "sub/added.png", b"a")
        self.put(self.base, "removed.png", b"a")
        self.put(self.head, "notes.txt", b"not a screenshot")
        result = compare.compare(self.base, self.head, {"clock.png"})
        self.assertEqual(
            result,
            {
                "changed": ["changed.png"],
                "unstable": ["clock.png"],
                "added": ["sub/added.png"],
                "removed": ["removed.png"],
                "same": ["same.png"],
            },
        )
        self.assertTrue(compare.has_visible_change(result))

    def test_only_time_noise_is_not_a_visible_change(self) -> None:
        self.put(self.base, "clock.png", b"a")
        self.put(self.head, "clock.png", b"b")
        result = compare.compare(self.base, self.head, {"clock.png"})
        self.assertFalse(compare.has_visible_change(result))
        self.assertIn("沒有算進去", compare.summary(result))

    def test_report_copies_both_sides_and_escapes_names(self) -> None:
        self.put(self.base, "a&b.png", b"old")
        self.put(self.head, "a&b.png", b"new")
        self.put(self.head, "new.png", b"new")
        code = compare.main([str(self.base), str(self.head), "--out", str(self.out)])
        self.assertEqual(code, 0)
        self.assertEqual((self.out / "before" / "a&b.png").read_bytes(), b"old")
        self.assertEqual((self.out / "after" / "a&b.png").read_bytes(), b"new")
        self.assertFalse((self.out / "before" / "new.png").exists())
        page = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertIn("a&amp;b.png", page)
        self.assertNotIn('src="before/a&b.png"', page)
        self.assertEqual((self.out / "changed").read_text(encoding="utf-8"), "true")

    def test_missing_base_folder_means_everything_is_new(self) -> None:
        self.put(self.head, "only.png", b"a")
        result = compare.compare(self.base, self.head, set())
        self.assertEqual(result["added"], ["only.png"])

    def test_unstable_list_ignores_comments_and_blank_lines(self) -> None:
        listing = self.root / "unstable.txt"
        listing.write_text("# 註解\n\n  clock.png  \n", encoding="utf-8")
        self.assertEqual(compare.read_list(listing), {"clock.png"})
        self.assertEqual(compare.read_list(self.root / "nope.txt"), set())

    def test_summary_neutralises_markdown_in_names(self) -> None:
        result = {
            "changed": ["a`b|[x](http://e)<i>.png"],
            "unstable": [],
            "added": [],
            "removed": [],
            "same": [],
        }
        text = compare.summary(result)
        self.assertIn("- `a_b__x_(http://e)_i_.png`", text)

    def test_image_urls_are_percent_encoded(self) -> None:
        self.put(self.base, "畫面#2.png", b"old")
        self.put(self.head, "畫面#2.png", b"new")
        compare.main([str(self.base), str(self.head), "--out", str(self.out)])
        page = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertIn('src="before/%E7%95%AB%E9%9D%A2%232.png"', page)
        self.assertEqual((self.out / "before" / "畫面#2.png").read_bytes(), b"old")

    def test_failed_capture_and_empty_run_are_called_out(self) -> None:
        self.put(self.head, "only.png", b"a")
        code = compare.main(
            [str(self.base), str(self.head), "--out", str(self.out), "--base-failed"]
        )
        self.assertEqual(code, 0)
        text = (self.out / "summary.md").read_text(encoding="utf-8")
        self.assertIn("合併前（main）的截圖測試有失敗", text)
        self.assertIn("可能只是漏拍", text)
        empty = compare.summary(compare.compare(self.root / "x", self.root / "y", set()))
        self.assertIn("兩邊都沒有拍到任何截圖", empty)


if __name__ == "__main__":
    unittest.main()
