"""שרת מקומי למוקאפים. מגיש רק את mockups/ ואת content/ (ולא את שאר הפרויקט, כדי שקבצי המפתחות לא ייחשפו).
הרצה:  python tools/preview_server.py          (מוקאפים, פורט 8765)
       python tools/preview_server.py --site   (האתר עצמו, פורט 8766)
"""
import os
import posixpath
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent


SITE_FILES = {"": "index.html", "index.html": "index.html", "admin.html": "admin.html", "privacy.html": "privacy.html"}


class Handler(SimpleHTTPRequestHandler):
    site = False  # --site: serve the real site (index.html) instead of the mockups

    def translate_path(self, path):
        clean = posixpath.normpath(unquote(urlsplit(path).path)).replace("\\", "/")
        parts = [p for p in clean.split("/") if p]
        if any(p.startswith(".") or ":" in p for p in parts):
            return str(ROOT / "mockups" / "__not_found__")
        base = "mockups"
        if self.site and (not parts or parts[0] != "content"):
            name = SITE_FILES.get("/".join(parts))
            return str(ROOT / name) if name else str(ROOT / "mockups" / "__not_found__")
        if parts and parts[0] == "content":
            base, parts = "content", parts[1:]
        return str(ROOT.joinpath(base, *parts))

    def do_GET(self):
        # --site only: say "there is a server" so the sign-in screen shows; no accounts exist locally
        if self.site and urlsplit(self.path).path == "/api/health":
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    Handler.site = "--site" in sys.argv
    port = int(os.environ.get("PORT") or (8766 if Handler.site else 8765))
    print(f"{'Site' if Handler.site else 'Mockups'}: http://localhost:{port}/")
    ThreadingHTTPServer(("127.0.0.1", port), partial(Handler)).serve_forever()
