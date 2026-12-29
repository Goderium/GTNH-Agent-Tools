"""Encode looping GIFs from a completed offscreen-preview directory without running Java again."""

import argparse
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile


def options(parser):
    parser.add_argument("--gif-fps", type=int, help="GIF rate, 1..50 and at most source fps (default: source, capped at 50)")
    parser.add_argument("--gif-size", type=int, nargs=2, metavar=("WIDTH", "HEIGHT"),
                        help="GIF canvas, fit and centre each image without stretching (default: native PNG size)")


def validate(parser, a):
    if a.gif_fps is not None and not 1 <= a.gif_fps <= min(50, a.fps):
        parser.error("--gif-fps must be 1..50 and no higher than the source frame rate")
    if a.gif_size and not all(1 <= n <= 4096 for n in a.gif_size):
        parser.error("--gif-size expects width and height in 1..4096")
    if not shutil.which("ffmpeg"):
        parser.error("GIF export requires ffmpeg on PATH")


def timing(frames, fps, rate):
    def nearest(numerator, denominator):
        return (2 * numerator + denominator) // (2 * denominator)

    # GIF delays are whole centiseconds. Avoid 0/1 cs delays that viewers often replace with 100 ms.
    duration = max(2, nearest(100 * frames, fps))
    count = max(1, min(duration // 2, nearest(frames * rate, fps)))
    # Round absolute timestamps, not individual delays. FFmpeg needs the last delay explicitly.
    last = duration - nearest((count - 1) * duration, count)
    return count, duration, last


def encode(source, dest, a, compare):
    rate = a.gif_fps or min(50, a.fps)
    count, duration, last = timing(a.frames, a.fps, rate)
    # Sample the original timeline from frame zero. Limit input even when reusing a longer sequence.
    filters = [f"trim=end_frame={a.frames}"]
    if count != a.frames:
        filters.append(f"select='eq(n,round(selected_n*{a.frames}/{count}))'")
    if a.gif_size:
        w, h = a.gif_size
        factor = f"min({w}/iw,{h}/ih)"
        filters += [f"scale='max(1,round(iw*{factor}))':'max(1,round(ih*{factor}))':flags=lanczos",
                    "setsar=0", f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black"]
    filters += ["settb=1/100", f"setpts=round(N*{duration}/{count})"]
    chain = ",".join(filters)
    files = {}
    pairs = [("frame", "preview.gif")]
    if compare:
        pairs.append(("compare", "compare.gif"))
    for pattern, name in pairs:
        target = dest / name
        palette = dest.parent / (pattern + "-palette.png")
        command = ["ffmpeg", "-v", "error", "-xerror", "-nostdin", "-n", "-f", "image2", "-c:v", "png",
                   "-framerate", str(a.fps), "-start_number", "0", "-start_number_range", "1",
                   "-i", pattern + "-%06d.png"]
        # Separate passes keep the full decoded animation out of memory while the palette is built.
        subprocess.run([*command, "-vf", chain + ",palettegen", "-frames:v", "1", "-update", "1", str(palette)],
                       cwd=source, check=True)
        use = "[0:v]" + chain + "[frames];[frames][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle"
        run = subprocess.run([*command, "-i", str(palette), "-filter_complex", use, "-fps_mode", "passthrough",
                              "-enc_time_base", "1/100", "-loop", "0", "-final_delay", str(last),
                              "-progress", "pipe:1", str(target)], cwd=source, check=True, stdout=subprocess.PIPE)
        progress = dict(line.split(b"=", 1) for line in run.stdout.splitlines() if b"=" in line)
        if int(progress.get(b"frame", 0)) != count:
            raise ValueError(f"incomplete GIF sequence for {name}, expected {count} frames")
        with target.open("rb") as f:
            header = f.read(10)
        if len(header) < 10 or not header.startswith(b"GIF89a"):
            raise ValueError(f"invalid GIF output for {name}")
        width, height = struct.unpack_from("<HH", header, 6)
        files[name] = dict(width=width, height=height, bytes=target.stat().st_size)
    return dict(fps=rate, frames=count, durationCs=duration, loop=0, files=files)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("source", type=Path, help="directory containing manifest.json and original PNG frames")
    parser.add_argument("-o", "--output", type=Path, required=True, help="new or empty destination directory")
    parser.add_argument("--frames", type=int, help="take the first N frames (default: all)")
    options(parser)
    a = parser.parse_args()
    src = a.source.resolve()
    dst = a.output.resolve()
    if dst.exists() and (not dst.is_dir() or any(dst.iterdir())):
        parser.error("output must be a new or empty directory")
    manifest = json.loads((src / "manifest.json").read_text(encoding="utf-8"))
    settings = manifest["settings"]
    a.fps, total, variants = (settings[key] for key in ("fps", "frames", "variants"))
    if (type(a.fps) is not int or not 1 <= a.fps <= 120 or type(total) is not int or not 1 <= total <= 7200
            or type(variants) is not int or not 1 <= variants <= 16):
        parser.error("invalid source settings")
    if a.frames is None:
        a.frames = total
    if not 1 <= a.frames <= total:
        parser.error(f"--frames must be in 1..{total}")
    validate(parser, a)
    available = {p.name for p in src.iterdir()}
    for pattern in (("frame", "compare") if variants > 1 else ("frame",)):
        for index in range(a.frames):
            filename = f"{pattern}-{index:06d}.png"
            if filename not in available:
                parser.error(f"missing source frame: {filename}")
    with tempfile.TemporaryDirectory(prefix="offscreen-gif-") as temp:
        work = Path(temp) / "output"
        work.mkdir()
        receipt = encode(src, work, a, variants > 1)
        dst.mkdir(parents=True, exist_ok=True)
        for name in receipt["files"]:
            with (work / name).open("rb") as f, (dst / name).open("xb") as out:
                shutil.copyfileobj(f, out)
    print(json.dumps(dict(output=dst.name, frames=a.frames, gif=receipt), ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"GIF export failed: {error}")
