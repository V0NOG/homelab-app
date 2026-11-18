"""Detect and remove confirmed trailing padding from staged music downloads."""

import re
import shutil
import subprocess
import tempfile
from pathlib import Path

_SILENCE = re.compile(r"silence_start: ([\d.]+).*?silence_end: ([\d.]+)", re.S)


def trailing_padding(path: Path, duration: float) -> float | None:
    binary = shutil.which("ffmpeg")
    if not binary or duration < 75:
        return None
    try:
        probe = subprocess.run([
            binary, "-hide_banner", "-nostats", "-nostdin", "-i", str(path),
            "-map", "0:a:0", "-af", "silencedetect=noise=-70dB:d=35", "-f", "null", "-",
        ], capture_output=True, text=True, errors="replace", timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    segments = _SILENCE.findall(probe.stderr) if probe.returncode == 0 else []
    if not segments:
        return None
    start, end = map(float, segments[-1])
    if abs(duration - end) > 2 or start < 40 or end - start < max(35, duration * .20):
        return None
    return start


def trim_confirmed(path: Path, silence_start: float, reference: float, measure) -> bool:
    """Only cut if the catalog places the end at the start of the verified silence."""
    binary = shutil.which("ffmpeg")
    if not binary or not reference or abs(silence_start - reference) > 4:
        return False
    cutoff = max(reference, silence_start + .75)
    try:
        with tempfile.TemporaryDirectory(prefix=".atrium-padding-", dir=path.parent) as temporary:
            output = Path(temporary) / path.name
            # A FLAC stream copy can retain the original total-sample count.
            # Re-encoding FLAC preserves the PCM and regenerates that header.
            audio_codec = "flac" if path.suffix.lower() == ".flac" else "copy"
            subprocess.run([
                binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
                "-map", "0", "-map_metadata", "0", "-c", "copy", "-c:a", audio_codec,
                "-t", f"{cutoff:.3f}", str(output),
            ], check=True, capture_output=True, timeout=20)
            if abs(measure(output) - cutoff) > 2:
                return False
            shutil.copymode(path, output)
            output.replace(path)
            return True
    except (OSError, subprocess.SubprocessError):
        return False
