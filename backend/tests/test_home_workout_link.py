from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_current_switcher_preserves_workout_after_legacy_home_removal():
    html = (ROOT / "frontend/index.html").read_text()
    shell = (ROOT / "frontend/js/glass-shell.js").read_text()
    activity = (ROOT / "frontend/js/views/activity.js").read_text()

    assert "tab: 'workout', label: 'Workout'" in shell
    assert "openWorkoutApp?.()" in shell
    assert "homeMobileVisitApp(app.tab)" in html
    assert "homeDesktopVisitApp(app.tab)" in html
    assert "if (tab === 'workout') return app.openWorkoutApp();" in activity
    assert 'class="homeCinemaShell"' not in html
