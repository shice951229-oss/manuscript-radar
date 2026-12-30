"""Build the three release ZIPs from fresh, allowlisted extension directories."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
TARGETS = {"Windows": "windows", "ego-lite": "ego-lite", "Safari": "safari"}


def build_archives(output):
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    output.mkdir(parents=True, exist_ok=True)
    digests = {}
    with TemporaryDirectory(prefix="manuscript-radar-") as tmp:
        for platform, target in TARGETS.items():
            source = Path(tmp) / target
            subprocess.run(["node", str(ROOT / "tools/build.mjs"), target, str(source)], check=True)
            name = f"Manuscript-Radar-{platform}-v{version}.zip"
            archive = Path(tmp) / name
            with ZipFile(archive, "w") as bundle:
                for path in sorted(p for p in source.rglob("*") if p.is_file()):
                    rel = path.relative_to(source).as_posix()
                    # Stable metadata and forward slashes on both Windows and macOS.
                    entry = ZipInfo(rel)
                    entry.create_system = 3
                    entry.external_attr = 0o100644 << 16
                    bundle.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
            with ZipFile(archive) as bundle:
                manifest = json.loads(bundle.read("manifest.json"))
                if manifest["version"] != version or bundle.testzip() is not None:
                    raise ValueError(f"Invalid package {name}")
            digests[name] = hashlib.sha256(archive.read_bytes()).hexdigest()
        if digests[f"Manuscript-Radar-Windows-v{version}.zip"] != digests[f"Manuscript-Radar-ego-lite-v{version}.zip"]:
            raise ValueError("Windows and ego-lite Chromium packages differ")
        for name in digests:
            (output / name).write_bytes((Path(tmp) / name).read_bytes())
    lines = "".join(f"{digest}  {name}\n" for name, digest in digests.items())
    (output / "SHA256SUMS.txt").write_bytes(lines.encode("ascii"))
    print(lines, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="directory for the release files")
    build_archives(parser.parse_args().output)
