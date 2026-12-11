"""שרת מקומי למוקאפים. מגיש רק את mockups/ ואת content/ (ולא את שאר הפרויקט, כדי שקבצי המפתחות לא ייחשפו).
הרצה:  python tools/preview_server.py
"""
import posixpath
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        clean = posixpath.normpath(unquote(urlsplit(path).path)).replace("\\", "/")
        parts = [p for p in clean.split("/") if p]
        if any(p.startswith(".") or ":" in p for p in parts):
            return str(ROOT / "mockups" / "__not_found__")
        base = "mockups"
        if parts and parts[0] == "content":
            base, parts = "content", parts[1:]
        return str(ROOT.joinpath(base, *parts))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    print("Mockups: http://localhost:8765/")
    ThreadingHTTPServer(("127.0.0.1", 8765), partial(Handler)).serve_forever()
