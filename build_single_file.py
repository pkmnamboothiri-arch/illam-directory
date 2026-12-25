"""Build the fixed-DB mobile release (PWA folder + single-file HTML) from desktop DB."""

from __future__ import annotations

import argparse
import base64
import re
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path

MOBILE_DIR = Path(__file__).resolve().parent
APP_ROOT = MOBILE_DIR.parent

FINANCE_TABLES = (
    "collection_event_entries",
    "collection_events",
    "financial_transactions",
    "household_subscriptions",
    "subscription_years",
    "banks",
    "finance_settings",
)


def _find_desktop_db(explicit_path: str | None = None) -> Path:
    if explicit_path:
        p = Path(explicit_path).resolve()
        if not p.is_file():
            raise FileNotFoundError(f"Database not found: {p}")
        return p

    candidates = [APP_ROOT / "dist" / "illam_directory.db", APP_ROOT / "illam_directory.db"]
    best: Path | None = None
    best_count = -1
    for cand in candidates:
        if not cand.is_file():
            continue
        try:
            with sqlite3.connect(cand) as conn:
                cnt = conn.execute("SELECT COUNT(*) FROM households").fetchone()[0]
            if cnt > best_count:
                best = cand
                best_count = cnt
        except Exception:
            if best is None:
                best = cand
    if best is None:
        raise FileNotFoundError("Could not find illam_directory.db in dist/ or project root.")
    return best


def _prepare_mobile_db(src_db: Path, dest_db: Path) -> tuple[int, int]:
    """Copy desktop DB preserving exact schema while stripping financial rows."""
    shutil.copy2(src_db, dest_db)
    with sqlite3.connect(dest_db) as conn:
        existing = {
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        for tbl in FINANCE_TABLES:
            if tbl in existing:
                conn.execute(f'DELETE FROM "{tbl}"')
        conn.commit()
        conn.execute("VACUUM")
        households = conn.execute("SELECT COUNT(*) FROM households").fetchone()[0]
        members = conn.execute("SELECT COUNT(*) FROM family_members").fetchone()[0]
    return households, members


def _b64_uri(path: Path, mime: str) -> str:
    data = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{data}"


def _escape_inline_script(js: str) -> str:
    return js.replace("</script>", "<\\/script>")


def build(db_path: str | None = None) -> None:
    src_db = _find_desktop_db(db_path)
    mobile_db = MOBILE_DIR / "illam_directory.db"
    households, members = _prepare_mobile_db(src_db, mobile_db)

    now = datetime.now()
    build_id = now.strftime("%Y%m%d_%H%M%S")
    build_date = now.strftime("%d-%m-%Y %I:%M %p")

    # 1. Write build_info.js for PWA mode
    build_info_js = (
        f'window.ILLAM_BUILD_ID = "{build_id}";\n'
        f'window.ILLAM_BUILD_DATE = "{build_date}";\n'
    )
    (MOBILE_DIR / "build_info.js").write_text(build_info_js, encoding="utf-8")

    # 2. Bump Service Worker cache version so existing installed PWAs update automatically
    sw_path = MOBILE_DIR / "sw.js"
    sw_text = sw_path.read_text(encoding="utf-8")
    sw_text = re.sub(
        r'const CACHE_NAME = "[^"]+";',
        f'const CACHE_NAME = "illam-mobile-{build_id}";',
        sw_text,
        count=1,
    )
    sw_path.write_text(sw_text, encoding="utf-8")

    # 3. Build standalone single-file HTML with fixed DB embedded inside
    db_b64 = base64.b64encode(mobile_db.read_bytes()).decode("ascii")
    html = (MOBILE_DIR / "index.html").read_text(encoding="utf-8")
    css = (MOBILE_DIR / "styles.css").read_text(encoding="utf-8")
    sql_js = _escape_inline_script((MOBILE_DIR / "vendor" / "sql-asm.js").read_text(encoding="utf-8"))
    jspdf_js = _escape_inline_script((MOBILE_DIR / "vendor" / "jspdf.umd.min.js").read_text(encoding="utf-8"))
    app_js = _escape_inline_script((MOBILE_DIR / "app.js").read_text(encoding="utf-8"))

    emblem_uri = _b64_uri(MOBILE_DIR / "emblem.jpg", "image/jpeg")
    favicon_uri = _b64_uri(MOBILE_DIR / "om_favicon.png", "image/png")

    fixed_info_script = (
        f"<script>\n"
        f"{build_info_js}"
        f'window.ILLAM_FIXED_DB_B64 = "{db_b64}";\n'
        f"</script>"
    )

    html = html.replace('<link rel="manifest" href="./manifest.webmanifest" />\n', "")
    html = html.replace('href="./om_favicon.png"', f'href="{favicon_uri}"')
    html = html.replace('src="./emblem.jpg"', f'src="{emblem_uri}"')
    html = html.replace('<link rel="stylesheet" href="./styles.css" />', f"<style>\n{css}\n</style>")
    html = html.replace('<script src="./build_info.js"></script>', fixed_info_script)
    html = html.replace('<script src="./vendor/sql-asm.js"></script>', f"<script>\n{sql_js}\n</script>")
    html = html.replace('<script src="./vendor/jspdf.umd.min.js"></script>', f"<script>\n{jspdf_js}\n</script>")
    html = html.replace('<script src="./app.js"></script>', f"<script>\n{app_js}\n</script>")

    out_html = MOBILE_DIR / "IllamDirectoryMobile.html"
    out_html.write_text(html, encoding="utf-8")

    print(f"Source DB   : {src_db}")
    print(f"Mobile DB   : {mobile_db} ({households} households, {members} members)")
    print(f"Build ID    : {build_id} ({build_date})")
    print(f"Single HTML : {out_html} ({out_html.stat().st_size:,} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Bundle desktop DB into fixed mobile release.")
    parser.add_argument("--db", help="Optional path to illam_directory.db")
    args = parser.parse_args()
    build(args.db)
