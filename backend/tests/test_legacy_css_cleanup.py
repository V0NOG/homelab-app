"""The cleanup must not delete live branches or negated selector conditions."""
import importlib.util
from pathlib import Path

path = Path(__file__).resolve().parents[2] / 'tools/prune_legacy_css.py'
spec = importlib.util.spec_from_file_location('prune_legacy_css', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_css_cleanup_preserves_live_selectors_and_nested_negation():
    source = '''/* Reader docs */
@media (min-width: 761px) {
  .mangaReaderShell, .live:is(.one, .two) { color: red; }
  .live:not(.mangaReaderShell) { content: "{literal}"; }
  .live[data-note=".mangaReaderShell"] { color: blue; }
  .mangaReaderShell .child { color: green; }
}
@keyframes spin { from { opacity: 0; } to { opacity: 1; } }
'''
    cleaned, count = module.prune(source)
    assert count == 2
    assert '.live:is(.one, .two) { color: red; }' in cleaned
    assert '.live:not(.mangaReaderShell)' in cleaned
    assert '.live[data-note=".mangaReaderShell"]' in cleaned
    assert '.mangaReaderShell .child' not in cleaned
    assert '@keyframes spin' in cleaned
    assert module.prune(cleaned) == (cleaned, 0)
