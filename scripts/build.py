import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "build"


def read_version():
    """版本号只有 manifest.json 一处来源；文件名跟着它走，升版本不用改脚本。"""
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest.get("version")
    if not version:
        raise SystemExit("manifest.json 里没有 version，无法命名产物")
    return version


INCLUDE = [
    "manifest.json",
    "LICENSE",
    "bootstrap.js",
    "prefs.js",
    "main.js",
    "content",
    "modules",
    "locale",
]


def main():
    OUT = OUT_DIR / ("zotero-graph-%s.xpi" % read_version())
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # 旧版本的产物留着只会让人装错包，打包前清掉
    for stale in OUT_DIR.glob("zotero-graph-*.xpi"):
        if stale != OUT:
            stale.unlink()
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
