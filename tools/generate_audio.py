"""יוצר קבצי שמע בקול Ivy (Amazon Polly) לכל התוכן, אל content/audio/.

הרצה:   python tools/generate_audio.py            (מייצר רק מה שחסר)
        python tools/generate_audio.py --dry-run  (רק מציג כמה תווים ומה העלות)
דורש AWS CLI מחובר לפרופיל yuli.
"""
import hashlib
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from xml.sax.saxutils import escape

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "content" / "audio"
VOICE, ENGINE, REGION, PROFILE = "Ivy", "neural", "eu-central-1", "yuli"

# תיקוני הגייה: טקסט -> SSML. כשמוסיפים תיקון, הקובץ של אותו טקסט נוצר מחדש.
PRONOUNCE = {
    # בלי זה "I read" נהגה בזמן עבר ("red") בכרטיס של המילה read (לקרוא)
    "read. I read a book at night.": 'read. I <w role="amazon:VB">read</w> a book at night.',
    "I read a book.": 'I <w role="amazon:VB">read</w> a book.',
}

# טקסטים לדוגמה שמופיעים בעמוד המוקאפ (mockups/index.html)
MOCKUP = [
    ("dog", False), ("apple", False), ("hungry", False), ("Where is the cat?", False), ("She is my sister.", False),
    ("Dan is hungry. He wants pizza.", False), ("Dan is hungry. He wants pizza.", True),
    ("Dan is hungry. He goes to a restaurant with his mom. He wants pizza and water.", False),
]

# הטקסטים מהתוכן שכתוב בתוך האתר עצמו (index.html), כולל תיקוני הגייה לשמות האותיות.
# נוצר בעזרת tools/site_texts.js
SITE = json.loads((ROOT / "content" / "site_texts.json").read_text(encoding="utf-8"))
PRONOUNCE.update(SITE["ssml"])


def load(name, key):
    return json.loads((ROOT / "content" / f"{name}.json").read_text(encoding="utf-8"))[key]


def texts():
    """(טקסט, לאט?) לכל מה שאפשר להשמיע. הטקסט חייב להיות זהה למה שהדף מבקש להשמיע."""
    yield from MOCKUP
    for t in SITE["texts"]:
        yield t, False
    for w in load("words", "words"):
        yield w["word"], False
        yield f"{w['word']}. {w['sentence']}", False
    for s in load("stories", "stories"):
        yield s["text"], False
        for q in s["questions"]:
            yield q["q"], False
    for e in load("listening", "exercises"):
        yield e["tts_text"], False
        yield e["tts_text"], True
        yield e["question"], False
    for g in load("grammar", "exercises"):
        yield g["sentence_template"].replace("___", g["answer"]), False


def file_name(text, slow):
    fix = f"|{PRONOUNCE[text]}" if text in PRONOUNCE else ""
    return hashlib.sha1(f"{VOICE}|{int(slow)}|{text}{fix}".encode("utf-8")).hexdigest()[:16] + ".mp3"


def synthesize(text, slow, path):
    body = PRONOUNCE.get(text) or escape(text)
    if slow:
        body = f'<prosody rate="75%">{body}</prosody>'
    tmp = path.with_suffix(".part")
    cmd = ["aws", "polly", "synthesize-speech", "--profile", PROFILE, "--region", REGION,
           "--engine", ENGINE, "--voice-id", VOICE, "--output-format", "mp3",
           "--text-type", "ssml", "--text", f"<speak>{body}</speak>", str(tmp)]
    for attempt in range(3):
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 0 and tmp.exists() and tmp.stat().st_size > 500:
            tmp.replace(path)
            return
    raise RuntimeError(r.stderr.strip()[-300:] or "empty audio file")


def main():
    items = list(dict.fromkeys(texts()))
    todo = [(t, s) for t, s in items if not (OUT / file_name(t, s)).exists()]
    chars = sum(len(t) for t, _ in todo)
    print(f"{len(items)} clips, {len(todo)} to generate, {chars} characters, about ${chars * 16 / 1e6:.2f}")
    if "--dry-run" in sys.argv:
        return
    OUT.mkdir(parents=True, exist_ok=True)
    failed = []
    with ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {pool.submit(synthesize, t, s, OUT / file_name(t, s)): t for t, s in todo}
        for n, job in enumerate(as_completed(jobs), 1):
            if job.exception():
                failed.append((jobs[job][:50], str(job.exception())))
            if n % 100 == 0:
                print(f"  {n}/{len(todo)}", flush=True)

    manifest = {"voice": VOICE, "normal": {}, "slow": {}}
    for t, s in items:
        name = file_name(t, s)
        if (OUT / name).exists():
            manifest["slow" if s else "normal"][t] = name
    (OUT / "index.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=0), encoding="utf-8", newline="\n")

    used = set(manifest["normal"].values()) | set(manifest["slow"].values())
    for old in OUT.glob("*.mp3"):
        if old.name not in used and not failed:
            old.unlink()

    size = sum(p.stat().st_size for p in OUT.glob("*.mp3")) / 1e6
    print(f"done: {len(manifest['normal']) + len(manifest['slow'])}/{len(items)} clips, {size:.1f} MB")
    if failed:
        print(f"{len(failed)} failed:", *failed[:10], sep="\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
