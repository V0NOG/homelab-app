from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_home_search_exposes_responsive_workout_application_link():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert 'href="https://pimedia.local:8444/"' in html
    assert 'aria-label="Open Workout application"' in html
    assert "homeSearchActions" in html
    assert "homeWorkoutShortcut" in html
    assert ".homeWorkoutShortcut" in css
    assert ".homeSearchActions .btn" in css
