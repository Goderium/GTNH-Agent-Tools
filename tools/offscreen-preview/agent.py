"""Render a demo or structure-preview scene in an LWJGL 2 Pbuffer."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

import gif_export
from compare import cases
from exchange import prepare, sha
from report import finish

ROOT = Path(__file__).resolve().parent
VERSION = "2.9.4-nightly-20150209"
PYTHON = ("agent.py", "exchange.py", "structure.py", "glass.py", "compare.py", "report.py", "gif_export.py")


def arguments():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("scene", choices=["demo", "structure"])
    parser.add_argument("-o", "--output", type=Path, help="new or empty directory (default: out/scene-timestamp)")
    parser.add_argument("--structure", type=Path, help="structure-preview scene or gtnh-preview-project")
    parser.add_argument("--view", type=Path, help="gtnh-preview-view or voxel-section")
    parser.add_argument("--section", type=Path, help="voxel-section JSON")
    parser.add_argument("--slice", action="store_true", help="render the view's flat slice instead of its 3D camera")
    parser.add_argument("--cut", action="append", help="half space in assembled coordinates, e.g. Y=6")
    parser.add_argument("--hide", action="append", help="hide a part by ID, unique name or local index")
    parser.add_argument("--show", action="append", help="override a hidden part in the view")
    parser.add_argument("--tier", type=int)
    parser.add_argument("--track", action="append", nargs=3, type=int, metavar=("X", "Y", "Z"),
                        help="project the centre of an assembled cell into the PNG")
    cam = parser.add_argument_group("camera (command line overrides view)")
    cam.add_argument("--camera-name", help="use a named camera from the scene")
    cam.add_argument("--size", type=int, nargs=2, metavar=("WIDTH", "HEIGHT"))
    cam.add_argument("--projection", choices=("orthographic", "perspective"))
    cam.add_argument("--yaw", type=float, help="radians from -Z towards +X")
    cam.add_argument("--pitch", type=float, help="radians above the horizontal")
    cam.add_argument("--target", type=float, nargs=3, metavar=("X", "Y", "Z"))
    cam.add_argument("--distance", type=float)
    cam.add_argument("--span", type=float, help="short side at the target, in blocks")
    parser.add_argument("--background", default="040b17", help="six hexadecimal RGB digits")
    parser.add_argument("--start", type=float, help="mechanical time in seconds")
    parser.add_argument("--phase", type=float, help="initial pulse time, independent of mechanical time")
    parser.add_argument("--drive", choices=["running", "idle", "off", "restored", "assembled", "once"])
    parser.add_argument("--lock-pose", action="store_true", help="hold the starting angles while the pulse advances")
    parser.add_argument("--fps", type=int, default=20)
    parser.add_argument("--frames", type=int, default=1)
    parser.add_argument("--layers", help="all, none or comma-separated visible names")
    parser.add_argument("--compare", action="append", choices=["lighting", "layers"])
    parser.add_argument("--batch", type=Path, help="JSON array of named appearance overrides")
    parser.add_argument("--video", action="store_true", help="encode preview.mp4 with ffmpeg")
    parser.add_argument("--gif", action="store_true", help="encode a looping preview.gif with ffmpeg")
    gif_export.options(parser)
    parser.add_argument("--check", action="store_true", help="run fixed regression tests before export")
    parser.add_argument("--lwjgl", type=Path, help="LWJGL 2 jar (use with --natives)")
    parser.add_argument("--natives", type=Path, help="matching Windows natives jar")
    a = parser.parse_args()
    if a.scene == "demo" and (a.structure or a.section or a.tier is not None or a.drive):
        parser.error("demo has no structure, tiers or drive")
    if not 1 <= a.frames <= 7200 or not 1 <= a.fps <= 120:
        parser.error("expected 1..7200 frames and 1..120 fps")
    if a.video and not shutil.which("ffmpeg"):
        parser.error("video requires ffmpeg on PATH")
    if a.gif:
        gif_export.validate(parser, a)
    elif a.gif_fps is not None or a.gif_size:
        parser.error("--gif-fps and --gif-size require --gif")
    if bool(a.lwjgl) != bool(a.natives):
        parser.error("supply --lwjgl and --natives together")
    a.output = (a.output or ROOT / "out" / f"{a.scene}-{time.time_ns()}").resolve()
    if a.output.exists() and (not a.output.is_dir() or any(a.output.iterdir())):
        parser.error("output must be a new or empty directory")
    return a


def libraries(a):
    if a.lwjgl:
        return a.lwjgl.resolve(strict=True), a.natives.resolve(strict=True)
    gradle = Path(os.getenv("GRADLE_USER_HOME", Path.home() / ".gradle"))
    cache = gradle / "caches/modules-2/files-2.1/org.lwjgl.lwjgl"

    def find(module, classifier=""):
        matches = sorted((cache / module / VERSION).glob(f"*/{module}-{VERSION}{classifier}.jar"))
        if len(matches) != 1:
            raise ValueError(f"Expected one cached {module} {VERSION} in the Gradle cache, use --lwjgl and --natives")
        return matches[0].resolve()

    return find("lwjgl"), find("lwjgl-platform", "-natives-windows")


def sources():
    return {p.relative_to(ROOT).as_posix(): p for p in sorted((ROOT / "java").glob("*.java"))}


def run(a, work):
    tool_hashes = {name: sha((ROOT / name).read_bytes()) for name in PYTHON}
    config, report = prepare(a, work)
    variants = cases(a, config, report)
    jar, natives = libraries(a)
    with zipfile.ZipFile(natives) as archive:
        dll = archive.read("lwjgl64.dll")
        (work / "lwjgl64.dll").write_bytes(dll)
    files = sources()
    hashes = {}
    for name, path in files.items():
        data = path.read_bytes()
        hashes[name] = sha(data)
        dest = work / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    # Only validated numbers, booleans and restricted tokens cross this boundary.
    (work / "preview.properties").write_text("".join(f"{k}={v}\n" for k, v in config.items()), encoding="ascii")
    output = work / "output"
    output.mkdir()
    subprocess.run(["javac", "-J-Dfile.encoding=UTF-8", "-proc:none", "-encoding", "UTF-8", "--release", "17",
                    "-Xlint:all", "-cp", str(jar), "-d", "classes", *files], cwd=work, check=True)
    main = {"demo": "Demo", "structure": "StructureScene"}[a.scene]
    subprocess.run(["java", "-Dfile.encoding=UTF-8", "-Djava.awt.headless=true", "-Djava.library.path=.", "-cp",
                    "classes" + os.pathsep + str(jar), main], cwd=work, check=True, stdout=sys.stderr)
    if a.video:
        for pattern, name in [("frame", "preview"), ("compare", "compare")][:min(2, len(variants))]:
            subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-framerate", str(a.fps),
                            "-i", pattern+"-%06d.png", "-frames:v", str(a.frames), "-c:v", "libx264",
                            "-crf", "15", "-pix_fmt", "yuv420p", "-movflags", "+faststart", name+".mp4"],
                           cwd=output, check=True)
    if a.gif:
        report["gif"] = gif_export.encode(output, output, a, len(variants) > 1)
    changed = [name for name, path in files.items() if not path.exists() or sha(path.read_bytes()) != hashes[name]]
    changed.extend(name for name, digest in tool_hashes.items() if sha((ROOT / name).read_bytes()) != digest)
    if changed:
        raise ValueError(f"Source changed while rendering. Run again: {changed}")
    report.update(scene=a.scene, video=a.video, sourceSha256=hashes, launcherSha256=tool_hashes["agent.py"],
                  toolSha256=tool_hashes,
                  lwjglSha256=sha(jar.read_bytes()), dllSha256=sha(dll))
    summary = finish(work, config, report)
    if a.gif:
        summary["gif"] = report["gif"]
    a.output.mkdir(parents=True, exist_ok=True)
    if any(a.output.iterdir()):
        raise ValueError("Output no longer empty")
    for item in sorted(output.iterdir(), key=lambda f: f.name == "manifest.json"):
        with item.open("rb") as src, (a.output / item.name).open("xb") as dst:
            shutil.copyfileobj(src, dst)
    print(json.dumps(dict(output=a.output.name, frames=a.frames, video=a.video, **summary), ensure_ascii=False))


if __name__ == "__main__":
    args = arguments()
    try:
        with tempfile.TemporaryDirectory(prefix="offscreen-preview-") as tmp:
            run(args, Path(tmp))
    except subprocess.CalledProcessError as error:
        sys.exit(f"Preview failed: {error.cmd[0]} exited with status {error.returncode}")
    except OSError as error:
        sys.exit(f"Preview failed: {error.strerror or type(error).__name__}")
    except (ValueError, KeyError, TypeError, OverflowError, zipfile.BadZipFile) as error:
        sys.exit(f"Preview failed: {error}")
