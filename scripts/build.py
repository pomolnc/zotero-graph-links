from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "build"
OUT = OUT_DIR / "zotero-graph-0.1.0.xpi"

INCLUDE = [
    "manifest.json",
    "bootstrap.js",
    "prefs.js",
    "main.js",
    "content",
    "modules",
    "locale",
]


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with ZipFile(OUT, "w", ZIP_DEFLATED) as zf:
        for name in INCLUDE:
            path = ROOT / name
            if path.is_file():
                zf.write(path, path.relative_to(ROOT).as_posix())
            elif path.is_dir():
                for child in sorted(path.rglob("*")):
                    if child.is_file() and not child.name.endswith(".bak"):
                        zf.write(child, child.relative_to(ROOT).as_posix())
    print(OUT)


if __name__ == "__main__":
    main()
