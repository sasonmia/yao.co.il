"""בדיקת תקינות לקבצי התוכן. הרצה:  python tools/validate_content.py"""
import json
import re
import sys
from collections import Counter
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent / "content"
HEB = re.compile(r"[֐-׿]")
errors = []


def err(item_id, msg):
    errors.append(f"{item_id}: {msg}")


def load(name, key):
    data = json.loads((ROOT / f"{name}.json").read_text(encoding="utf-8"))
    items = data[key]
    if data["metadata"]["count"] != len(items):
        err(name, "metadata.count does not match the number of items")
    for item_id, n in Counter(i.get("id") for i in items).items():
        if n > 1:
            err(item_id, "duplicate id")
    return items


def need(item, *fields):
    ok = True
    for f in fields:
        if item.get(f) in (None, "", []):
            err(item.get("id", "?"), f"missing {f}")
            ok = False
    if item.get("grade") not in range(1, 7):
        err(item.get("id", "?"), "grade must be 1-6")
    return ok


def options(item_id, answer, others, count):
    all_ = [answer, *others]
    if len(others) != count:
        err(item_id, f"expected {count} distractors, got {len(others)}")
    if len({o.strip().lower() for o in all_}) != len(all_):
        err(item_id, f"repeated option: {all_}")
    if any(not o.strip() for o in all_):
        err(item_id, "empty option")


def hebrew(item_id, field, text):
    if not HEB.search(text):
        err(item_id, f"{field} has no Hebrew text")


def english(item_id, field, text):
    if HEB.search(text):
        err(item_id, f"{field} should be English only")


words = load("words", "words")
for w in words:
    if not need(w, "id", "word", "hebrew", "topic", "sentence", "distractors"):
        continue
    options(w["id"], w["word"], w["distractors"], 3)
    hebrew(w["id"], "hebrew", w["hebrew"])
    english(w["id"], "sentence", w["sentence"])
    if w["grade"] <= 2 and not (w.get("emoji") or w.get("color")):
        err(w["id"], "grades 1-2 need a picture (emoji or color)")
for word, n in Counter(w["word"].lower() for w in words).items():
    if n > 1:
        err(word, "word appears more than once")

stories = load("stories", "stories")
for s in stories:
    if not need(s, "id", "title", "text", "questions"):
        continue
    english(s["id"], "text", s["text"])
    for i, q in enumerate(s["questions"], 1):
        qid = f"{s['id']} q{i}"
        if q["answer"] not in q["options"]:
            err(qid, "answer is not one of the options")
        else:
            options(qid, q["answer"], [o for o in q["options"] if o != q["answer"]], 2)

listening = load("listening", "exercises")
for e in listening:
    if not need(e, "id", "tts_text", "question", "answer", "distractors", "hint_he"):
        continue
    options(e["id"], e["answer"], e["distractors"], 2)
    english(e["id"], "tts_text", e["tts_text"])
    hebrew(e["id"], "hint_he", e["hint_he"])
    if len(e["answer"]) > 5 and e["answer"].lower() in e["hint_he"].lower():
        err(e["id"], "hint gives away the full answer")

grammar = load("grammar", "exercises")
for g in grammar:
    if not need(g, "id", "topic", "sentence_template", "answer", "distractors", "hint_he"):
        continue
    options(g["id"], g["answer"], g["distractors"], 2)
    hebrew(g["id"], "hint_he", g["hint_he"])
    if g["sentence_template"].count("___") != 1:
        err(g["id"], "sentence must have exactly one ___")

print(f"words {len(words)} | stories {len(stories)} ({sum(len(s['questions']) for s in stories)} questions) | "
      f"listening {len(listening)} | grammar {len(grammar)}")
for g in range(1, 7):
    print(f"  grade {g}: " + ", ".join(
        f"{n} {sum(x['grade'] == g for x in lst)}"
        for n, lst in [("words", words), ("stories", stories), ("listening", listening), ("grammar", grammar)]))
if errors:
    print(f"\n{len(errors)} problems:")
    print("\n".join(errors))
    sys.exit(1)
print("\nOK - no problems found")
