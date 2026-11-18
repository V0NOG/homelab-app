#!/usr/bin/env python3
"""Remove reviewed, unreachable legacy UI selectors without changing live rules.

The inventory names containers/components replaced by the current library,
player and reader UI. A runtime-source check fails closed if one returns.
Selectors inside :not(), :is(), attribute values, etc. are never used as proof
that a rule is unreachable. Mixed selector lists retain their live branches.
Run from any directory; then regenerate glass-sweep.css.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
RETIRED = frozenset('''
homeCinemaSearchField
homeSubpageHeroCover homeSubpageMetric homeSubpageMetrics activityLayout activityPanel
activityPanel--live activityPanel--recent activityPanel--requests activityPanel--services
activityServiceDot activityServiceGrid activityWorkList activityWorkMain activityWorkProgress
activityWorkRow activityWorkStatus glassPanel homeCinemaCoverArt homeCinemaCoverCard
homeCinemaGrid homeCinemaHero homeCinemaHeroActions homeCinemaHeroCopy homeCinemaMain
homeCinemaRow homeCinemaRowIcon homeCinemaRows homeCinemaSearchMark homeCinemaSectionHead
homeCinemaShell homeCinemaSide homeCinemaSidePanel homeCinemaTypeChips homeHeroControls
homeHeroDots homeInlineResultBody homeInlineResultCard homeInlineResultCover
homeInlineResultGrid homeInlineResultsPanel homePrototypeActionGrid homePrototypeMetric
homePrototypeMetricGrid homeRow homeRowIcon homeRows homeSearchActions homeSearchDropdownCover
homeSearchDropdownDesc homeSearchDropdownLoading homeSearchDropdownRow homeShortcutCard
homeShortcutRail homeSubpageCoverStack homeSubpageLayout homeSubpageMain homeSubpageMetricGrid
homeSubpageShelf homeSubpageSide homeSubpageTitle homeWorkoutShortcut requestDetailGrid
requestMediaActions requestMediaList requestMediaRow requestNotes requestStatusTab
requestStatusTabs mangaReaderToolRail mangaReaderChapterPicker mangaReaderShell
mangaReaderSelectWrap mangaReaderControls mangaReaderTopButton mangaReaderMobileMoreMenu
mangaReaderBottomNav mangaContentGrid mangaLibrarySummary mangaScaleStepper mangaDetailPageGrid
mangaLibraryToggle mangaPanel mangaLibraryToolbar booksDesktopV2Transfers
booksDesktopV2AudioResults booksDesktopV2AudioHero booksDesktopV2AudioSearch
booksDesktopV2AudioGrid booksDesktopV2Continue booksDesktopV2Recent booksReaderDockButton
booksReaderTypeSize musicDesktopV2Hero musicDesktopV2Continue musicDesktopV2Transfers
musicRecCard musicRecBody musicSearchResult musicProviderStateChip utilityV3MediaGrid
utilityV3FileRows utilityV3DownloadRows utilityV3MangaDetail utilityV3Cover
utilityV3ChapterLayout utilityV3MangaSearch utilityV3Filters torrentDesktopV3Transfers
torrentDesktopV3History torrentDesktopV3Stats torrentRecRow torrentRecPoster
torrentDetailPoster torrentDetailFacts pimediaExpandedAudioQueue pimediaExpandedAudioControls
csvDropZone glassDropdownTrigger glassDropdownItem kindleSendMenu goodreadsImportBox
'''.split())


def tokens(source):
    """Yield punctuation outside CSS strings/comments, preserving byte offsets."""
    i = 0
    while i < len(source):
        if source.startswith('/*', i):
            end = source.find('*/', i + 2)
            if end < 0:
                raise ValueError('Unclosed CSS comment')
            i = end + 2
        elif source[i] in '\"\'':
            quote = source[i]
            i += 1
            while i < len(source):
                if source[i] == '\\':
                    i += 2
                elif source[i] == quote:
                    i += 1
                    break
                else:
                    i += 1
            else:
                raise ValueError('Unclosed CSS string')
        elif source[i] == '\\':
            i += 2
        else:
            yield i, source[i]
            i += 1


def selectors(head):
    depth = 0
    start = 0
    for i, char in tokens(head):
        if char in '([':
            depth += 1
        elif char in ')]':
            depth -= 1
        elif char == ',' and depth == 0:
            yield head[start:i]
            start = i + 1
    yield head[start:]


def unreachable(selector):
    depth = 0
    for i, char in tokens(selector):
        if char in '([':
            depth += 1
        elif char in ')]':
            depth -= 1
        elif char == '.' and depth == 0:
            match = re.match(r'[A-Za-z_][\w-]*', selector[i + 1:])
            if match and match[0] in RETIRED:
                return True
    return False


def prune(css):
    edits = []
    stack = []
    boundary = 0
    for i, char in tokens(css):
        if char == '{':
            stack.append((boundary, i))
            boundary = i + 1
        elif char == '}':
            start, opening = stack.pop()
            head = css[start:opening]
            # Only leaf style rules; never keyframes/declarations/at-rules.
            clean = re.sub(r'/\*.*?\*/', '', head, flags=re.S).strip()
            if clean and not clean.startswith('@') and '{' not in css[opening + 1:i]:
                branches = list(selectors(head))
                kept = [part for part in branches if not unreachable(part)]
                if len(kept) != len(branches):
                    if kept:
                        edits.append((start, opening, ','.join(kept)))
                    else:
                        # Keep section documentation when removing its first rule.
                        comments = re.findall(r'/\*.*?\*/', head, flags=re.S)
                        edits.append((start, i + 1, '\n' + '\n'.join(comments) + '\n'))
            boundary = i + 1
        elif char == ';' and not stack:
            boundary = i + 1
    if stack:
        raise ValueError('Unclosed CSS block')
    for start, end, replacement in reversed(edits):
        css = css[:start] + replacement + css[end:]
    return css, len(edits)


def main():
    runtime = '\n'.join(path.read_text() for path in (ROOT / 'frontend').rglob('*')
                        if path.suffix in {'.js', '.html'} and 'vendor' not in path.parts)
    referenced = sorted(name for name in RETIRED if name in runtime)
    if referenced:
        raise SystemExit('Refusing to remove referenced UI: ' + ', '.join(referenced))
    for path in sorted((ROOT / 'frontend/css').glob('*.css')):
        if path.name == 'glass-sweep.css':  # generated from app.css afterwards
            continue
        original = path.read_text()
        updated, count = prune(original)
        if count:
            path.write_text(updated)
            print(f'{path.name}: cleaned {count} rules; saved {len(original.encode()) - len(updated.encode()):,} bytes')



if __name__ == '__main__':
    main()
