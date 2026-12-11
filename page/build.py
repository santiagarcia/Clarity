"""Build the standalone, offline Clarity A2 (Slice 1) and v0.3.0 files using only the Python standard library.

Writes only inside this folder's dist/ directory:
  dist/clarity.html             demo with the two example workspaces (one self-contained file)
  dist/clarity-library.js       core, MOCK adapter, skin, engine, components, scenes and shell, for embedding
  dist/clarity-library.css      engine layout plus the default theme, for embedding
  dist/unit-tests.html          in-browser unit tests of the state, command and gate logic
  dist/clarity-a2.html          A2 board, MOCK sample projects (Slice 1, "See it")
  dist/a2-unit-tests.html       in-browser unit tests of the A2 board model

Usage:  python -I -B build.py
"""

from __future__ import annotations

import base64
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
EX = ROOT / "examples"
DIST = ROOT / "dist"
LIBRARY = [
    "clarity-core.js",
    "clarity-mock.js",
    "clarity-skin.js",
    "clarity-engine.js",
    "clarity-components.js",
    "clarity-board.js",
    "clarity-scenes.js",
    "clarity-figures.js",
    "clarity-space.js",
    "clarity-phone.js",
    "clarity-shell.js",
    "clarity-a2.js",
]
# The engine stylesheet holds layout and motion rules; the theme holds every colour, font and radius.
# A new visual concept replaces theme-default.css and clarity-skin.js only.
STYLES = ["clarity-engine.css", "theme-default.css", "clarity-space.css", "clarity-phone.css", "clarity-a2.css"]


def read(path: Path) -> str:
    """Read a UTF-8 source file and refuse content that would end an inline script early."""
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".js" and "</script" in text.lower():
        raise SystemExit(f"{path.name} contains a closing script tag")
    return text


def script_hash(text: str) -> str:
    """Return the CSP hash source for one inline script's exact text."""
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii") + "'"


def page(title: str, css: str, body: str, scripts: list[str]) -> str:
    """Return one self-contained HTML document with inline style and scripts.

    script-src lists one sha256 hash per inline script and no 'unsafe-inline', so only these exact
    scripts run. Inline event handlers (onerror=...) and any injected script element are refused.
    """
    texts = [f"\n{s}\n" for s in scripts]
    inline = "".join(f"<script>{t}</script>\n" for t in texts)
    hashes = " ".join(script_hash(t) for t in texts)
    return (
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">"
        "<meta name=\"color-scheme\" content=\"light\">"
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; "
        f"style-src 'unsafe-inline'; script-src {hashes}; img-src data:; base-uri 'none'; form-action 'none'\">"
        f"<title>{title}</title><style>\n{css}\n</style></head>\n<body>\n{body}\n{inline}</body></html>\n"
    )


def main() -> None:
    """Build every output and print its size and SHA-256."""
    DIST.mkdir(exist_ok=True)
    lib_js = "\n".join(read(SRC / name) for name in LIBRARY)
    lib_css = "\n".join(read(SRC / name) for name in STYLES)
    outputs = {
        "clarity-library.js": lib_js,
        "clarity-library.css": lib_css,
        "clarity.html": page(
            "Clarity v0.3, MOCK only",
            lib_css + "\n" + read(EX / "app.css"),
            read(EX / "app-body.html"),
            [lib_js, read(EX / "examples.js"), read(EX / "app.js")],
        ),
        "clarity-a2.html": page(
            "Clarity A2, MOCK sample board",
            read(SRC / "clarity-a2.css"),
            '<div id="a2"></div>',
            [lib_js, read(EX / "a2-fixture.js"), read(EX / "a2-app.js")],
        ),
        "a2-unit-tests.html": page(
            "Clarity A2 unit tests",
            "body{font:14px system-ui;margin:20px} .fail{color:#a04a41} .pass{color:#1f6f6b}",
            "<h1>Clarity A2 unit tests</h1><pre id=\"out\">running</pre>",
            [lib_js, read(EX / "a2-fixture.js"), read(ROOT / "tests" / "a2-unit-tests.js")],
        ),
        "unit-tests.html": page(
            "Clarity v0.3 unit tests",
            "body{font:14px system-ui;margin:20px} .fail{color:#a04a41} .pass{color:#1f6f6b}",
            "<h1>Clarity unit tests</h1><pre id=\"out\">running</pre>",
            [lib_js, read(EX / "examples.js"), read(ROOT / "tests" / "unit-tests.js")],
        ),
    }
    for name, text in outputs.items():
        data = text.encode("utf-8")
        (DIST / name).write_bytes(data)
        print(f"{name:24s} {len(data):8d} bytes  sha256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__":
    main()
