"""Aggregate trusted local media formats without logging filenames or reading titles."""
import argparse
from collections import Counter
import json
from pathlib import Path
import shutil
import subprocess


def summarize(path):
    raw = subprocess.run([
        'ffprobe', '-v', 'error', '-protocol_whitelist', 'file',
        '-show_entries', 'stream=codec_type,codec_name,width,height,profile,pix_fmt,channels,color_transfer:stream_disposition=attached_pic:format=bit_rate',
        '-of', 'json', str(path.resolve())
    ], capture_output=True, timeout=20, check=True)
    data = json.loads(raw.stdout)
    streams = data['streams']
    video = next(s for s in streams if s['codec_type'] == 'video'
                 and not s.get('disposition', {}).get('attached_pic'))
    def tracks(kind):
        return ','.join(s.get('codec_name','?') + ('/'+str(s.get('channels','?')) if kind == 'audio' else '')
                        for s in streams if s['codec_type'] == kind) or 'none'
    return (path.suffix.lower(), video.get('codec_name'), video.get('profile'),
            video.get('pix_fmt'), video.get('height'), video.get('color_transfer'),
            tracks('audio'), tracks('subtitle')), int(data['format'].get('bit_rate',0))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--limit', type=int, default=30)
    args = parser.parse_args()
    if not shutil.which('ffprobe') or not args.folder.is_dir() or args.limit < 1:
        parser.error('Need ffprobe, an existing local directory and a positive limit')
    groups = Counter()
    failures = peak = 0
    for p in args.folder.rglob('*'):
        if p.suffix.lower() not in {'.mp4','.m4v','.mkv','.avi','.webm','.mov','.ts'} or p.is_symlink() or not p.is_file():
            continue
        try:
            group, rate = summarize(p)
            groups[group] += 1
            peak = max(peak, rate)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, StopIteration):
            failures += 1
        if sum(groups.values()) + failures >= args.limit:
            break
    print('count | extension | video | profile | pixels | height | transfer | audio/channels | subtitles')
    for group, n in groups.most_common():
        print(n, *group, sep=' | ')
    print('Failed probes:', failures, 'Highest reported file average Mbps (0 = unknown):', round(peak/1e6,2))


if __name__ == '__main__':
    main()
