#!/usr/bin/env python3
"""Deterministic question generator for e1-01 (10までのかず)."""

from collections import Counter
import json
from pathlib import Path
import random
import re

SEED = 10101
UNIT = "e1-01"

ALLOWED_TEXT_RE = re.compile(r"^[0-9 \n\u3041-\u3096。、？・「」□●★▲■♥]+$")
FORBIDDEN_WORDS = (
    "なんばんめ",
    "ばんめ",
    "たす",
    "ひく",
    "たしざん",
    "ひきざん",
    "あわせて",
    "ふえると",
    "へると",
    "のこりは",
    "ちがいは",
    "すうちょくせん",
)

OBJECT_META = {
    "circle": {"label": "まる", "counter": "こ"},
    "star": {"label": "ほし", "counter": "こ"},
    "triangle": {"label": "さんかく", "counter": "こ"},
    "square": {"label": "しかく", "counter": "こ"},
    "heart": {"label": "はあと", "counter": "こ"},
    "apple": {"label": "りんご", "counter": "こ"},
    "flower": {"label": "はな", "counter": "ほん"},
    "fish": {"label": "さかな", "counter": "ひき"},
    "candy": {"label": "あめ", "counter": "こ"},
    "pencil": {"label": "えんぴつ", "counter": "ほん"},
    "bird": {"label": "とり", "counter": "わ"},
    "book": {"label": "ほん", "counter": "さつ"},
    "acorn": {"label": "どんぐり", "counter": "こ"},
    "plate": {"label": "おさら", "counter": "まい"},
    "box": {"label": "はこ", "counter": "こ"},
    "cup": {"label": "こっぷ", "counter": "こ"},
    "basket": {"label": "かご", "counter": "こ"},
}


def counter_question_word(counter: str) -> str:
    if counter == "ほん":
        return "なんほん"
    if counter == "ひき":
        return "なんびき"
    if counter == "わ":
        return "なんわ"
    if counter == "さつ":
        return "なんさつ"
    if counter == "まい":
        return "なんまい"
    return "なんこ"


def count_phrase(n: int, counter: str) -> str:
    if counter == "ほん":
        table = {
            1: "1ぽん",
            2: "2ほん",
            3: "3ぼん",
            4: "4ほん",
            5: "5ほん",
            6: "6ぽん",
            7: "7ほん",
            8: "8ぽん",
            9: "9ほん",
            10: "10ぽん",
        }
        return table.get(n, f"{n}ほん")
    if counter == "ひき":
        table = {
            1: "1ぴき",
            2: "2ひき",
            3: "3びき",
            4: "4ひき",
            5: "5ひき",
            6: "6ぴき",
            7: "7ひき",
            8: "8ぴき",
            9: "9ひき",
            10: "10ぴき",
        }
        return table.get(n, f"{n}ひき")
    if counter == "さつ":
        if n in (1, 8, 10):
            return f"{n}さつ"
        return f"{n}さつ"
    return f"{n}{counter}"


def generate_basic_count(rng: random.Random) -> list[dict]:
    objects = ["circle", "star", "triangle", "square", "heart", "apple"]
    layouts = ["row", "two-rows", "scatter", "grouped"]
    counts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] * 2 + [3, 5, 7, 9]
    rng.shuffle(counts)

    used_keys = set()
    items = []
    for idx, cnt in enumerate(counts):
        obj = objects[idx % len(objects)]
        layout = layouts[(idx + idx // len(objects)) % len(layouts)]
        while (obj, cnt, layout) in used_keys:
            obj = rng.choice(objects)
            layout = rng.choice(layouts)
        used_keys.add((obj, cnt, layout))

        meta = OBJECT_META[obj]
        label = meta["label"]
        q_word = counter_question_word(meta["counter"])
        if idx % 2 == 0:
            question = f"{label}は {q_word} あるかな？"
        else:
            question = f"えの なかの {label}を かぞえよう。 いくつ あるかな？"

        if cnt == 1:
            explanation = f"{label}を かぞえると、 1つ あるよ。 こたえは 1だね。"
        else:
            explanation = f"1つずつ ゆびで さしながら かぞえると、 {count_phrase(cnt, meta['counter'])} あるよ。"

        items.append(
            {
                "level": "basic",
                "pattern": "count",
                "type": "number",
                "question": question,
                "answer": str(cnt),
                "explanation": explanation,
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": cnt,
                    "layout": layout,
                },
            }
        )
    return items


def generate_basic_sequence(rng: random.Random) -> list[dict]:
    candidates = []
    # Ascending sequences of length 5 (0..10)
    for start in range(0, 7):
        for blank_pos in range(1, 4):
            nums = [start + i for i in range(5)]
            candidates.append((nums, blank_pos, True))
    # Descending sequences of length 5 (10..0)
    for start in range(10, 4, -1):
        for blank_pos in range(1, 4):
            nums = [start - i for i in range(5)]
            candidates.append((nums, blank_pos, False))

    rng.shuffle(candidates)
    selected = candidates[:18]

    items = []
    for idx, (nums, blank_pos, is_asc) in enumerate(selected):
        ans = nums[blank_pos]
        seq_str = "・".join("□" if i == blank_pos else str(v) for i, v in enumerate(nums))
        if idx % 2 == 0:
            question = f"□に はいる かずは いくつ かな？\n{seq_str}"
        else:
            question = f"{seq_str}\n□に はいる かずを かこう。"

        prev_val = nums[blank_pos - 1]
        if is_asc:
            explanation = f"1ずつ おおきく なる ならびだよ。 {prev_val}の つぎは {ans}だね。"
        else:
            explanation = f"1ずつ ちいさく なる ならびだよ。 {prev_val}の つぎは {ans}だね。"

        items.append(
            {
                "level": "basic",
                "pattern": "sequence",
                "type": "number",
                "question": question,
                "answer": str(ans),
                "explanation": explanation,
            }
        )
    return items


def generate_basic_compare(rng: random.Random) -> list[dict]:
    all_pairs = [(a, b) for a in range(0, 11) for b in range(0, 11) if a != b]
    rng.shuffle(all_pairs)

    items = []
    used_unordered = set()
    for a, b in all_pairs:
        pair_key = (min(a, b), max(a, b))
        if pair_key in used_unordered:
            continue
        # Avoid too many zeros; keep at most 2 pairs containing 0
        if (a == 0 or b == 0) and sum(1 for x in items if "0" in x["question"]) >= 2:
            continue
        used_unordered.add(pair_key)

        ask_larger = len(items) % 2 == 0
        if ask_larger:
            ans = max(a, b)
            question = f"{a}と {b}では、 おおきい かずは どちら かな？ かずで かこう。"
            explanation = f"{a}と {b}を くらべると、 {ans}の ほうが おおきいよ。"
        else:
            ans = min(a, b)
            question = f"{a}と {b}では、 ちいさい かずは どちら かな？ かずで かこう。"
            explanation = f"{a}と {b}を くらべると、 {ans}の ほうが ちいさいよ。"

        items.append(
            {
                "level": "basic",
                "pattern": "compare",
                "type": "number",
                "question": question,
                "answer": str(ans),
                "explanation": explanation,
            }
        )
        if len(items) == 18:
            break
    return items


def generate_applied_grouping(rng: random.Random) -> list[dict]:
    specs = [
        ("circle", [5, 1]),
        ("star", [5, 2]),
        ("apple", [5, 3]),
        ("heart", [5, 4]),
        ("triangle", [5, 5]),
        ("square", [5, 2]),
        ("acorn", [5, 3]),
        ("candy", [5, 4]),
        ("circle", [10]),
        ("star", [5, 1]),
    ]
    rng.shuffle(specs)

    items = []
    for obj, groups in specs:
        total = sum(groups)
        meta = OBJECT_META[obj]
        label = meta["label"]
        q_word = counter_question_word(meta["counter"])

        if groups == [10]:
            question = f"10の まとまりが 1つ あるよ。 {label}は ぜんぶで {q_word} あるかな？"
            explanation = f"10の まとまりが 1つ あるから、 {total}こに なるよ。"
        elif groups == [5, 5]:
            question = f"5の まとまりが 2つ あるよ。 {label}は ぜんぶで {q_word} あるかな？"
            explanation = "5の まとまりが 2つで、 10に なるよ。"
        else:
            rest = groups[1]
            question = f"5の まとまりを つかって かぞえよう。 {label}は ぜんぶで {q_word} あるかな？"
            explanation = f"5の まとまりと あと {rest}{meta['counter']}で、 ぜんぶで {total}{meta['counter']}に なるよ。"

        items.append(
            {
                "level": "applied",
                "pattern": "grouping",
                "type": "number",
                "question": question,
                "answer": str(total),
                "explanation": explanation,
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": total,
                    "layout": "grouped",
                    "groups": groups,
                },
            }
        )
    return items


def generate_applied_same_number(rng: random.Random) -> list[dict]:
    objects = ["circle", "star", "triangle", "square", "heart", "apple", "acorn", "candy"]
    layouts = ["row", "two-rows", "scatter"]
    counts = [2, 3, 4, 5, 6, 7, 8, 9]
    rng.shuffle(counts)
    rng.shuffle(objects)

    items = []
    for idx, cnt in enumerate(counts):
        obj = objects[idx]
        layout = layouts[idx % len(layouts)]
        meta = OBJECT_META[obj]
        label = meta["label"]

        others = [n for n in range(1, 11) if n != cnt]
        distractors = rng.sample(others, 3)
        choices = sorted([cnt] + distractors)
        choices_str = "・".join(str(n) for n in choices)

        question = f"「{choices_str}」の なかから、 えの {label}と おなじ かずを えらんで かこう。"
        explanation = f"えの {label}を かぞえると {count_phrase(cnt, meta['counter'])} あるから、 おなじ かずは {cnt}だよ。"

        items.append(
            {
                "level": "applied",
                "pattern": "same-number",
                "type": "number",
                "question": question,
                "answer": str(cnt),
                "explanation": explanation,
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": cnt,
                    "layout": layout,
                },
            }
        )
    return items


def generate_applied_zero_one_to_one(rng: random.Random) -> list[dict]:
    zero_specs = [
        ("plate", "おさらの うえに りんごは なんこ あるかな？"),
        ("box", "はこの なかに あめは なんこ はいって いるかな？"),
        ("cup", "こっぷの なかに いちごは なんこ あるかな？"),
        ("basket", "かごの なかに みかんは なんこ あるかな？"),
    ]
    one_to_one_counts = rng.sample([3, 4, 5, 6, 7, 8], 3)
    one_to_one_specs = [
        (
            "apple",
            one_to_one_counts[0],
            f"りんごが {one_to_one_counts[0]}こ あるよ。 おさらに 1こずつ のせるには、 おさらは なんまい いるかな？",
        ),
        (
            "cup",
            one_to_one_counts[1],
            f"こっぷが {one_to_one_counts[1]}こ あるよ。 1つに 1ぽんずつ すぷうんを いれると、 すぷうんは なんほん いるかな？",
        ),
        (
            "flower",
            one_to_one_counts[2],
            f"はなが {one_to_one_counts[2]}ほん あるよ。 かびんに 1ぽんずつ さすには、 かびんは いくつ いるかな？",
        ),
    ]

    items = []
    for obj, question in zero_specs:
        items.append(
            {
                "level": "applied",
                "pattern": "zero-one-to-one",
                "type": "number",
                "question": question,
                "answer": "0",
                "explanation": "なにも ないときは 0と かくよ。 こたえは 0だよ。",
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": 0,
                    "layout": "row",
                },
            }
        )

    for obj, cnt, question in one_to_one_specs:
        items.append(
            {
                "level": "applied",
                "pattern": "zero-one-to-one",
                "type": "number",
                "question": question,
                "answer": str(cnt),
                "explanation": f"1つずつ ぴったり ならべると おなじ かずだけ いるよ。 かぞえると {cnt}だから、 こたえは {cnt}だよ。",
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": cnt,
                    "layout": "row",
                },
            }
        )
    return items


def generate_word_count(rng: random.Random) -> list[dict]:
    scenes = [
        ("apple", "つくえの うえに りんごが ならんで いるよ。 りんごは なんこ あるかな？", "row"),
        ("bird", "きの えだに とりが とまって いるよ。 とりは なんわ いるかな？", "scatter"),
        ("fish", "いけの なかに さかなが およいで いるよ。 さかなは なんびき いるかな？", "scatter"),
        ("flower", "にわに はなが さいて いるよ。 はなは なんほん さいて いるかな？", "two-rows"),
        ("pencil", "ふでばこの なかに えんぴつが はいって いるよ。 えんぴつは なんほん あるかな？", "row"),
        ("book", "ほんだなに ほんが ならんで いるよ。 ほんは なんさつ あるかな？", "row"),
        ("candy", "おさらの うえに あめが のって いるよ。 あめは なんこ あるかな？", "two-rows"),
        ("acorn", "こうえんで どんぐりを ひろったよ。 どんぐりは なんこ あるかな？", "scatter"),
    ]
    counts = rng.sample(range(2, 11), len(scenes))

    items = []
    for (obj, question, layout), cnt in zip(scenes, counts):
        meta = OBJECT_META[obj]
        phrase = count_phrase(cnt, meta["counter"])
        explanation = f"えを みて 1つずつ かぞえると、 {phrase} あるよ。"
        items.append(
            {
                "level": "word",
                "pattern": "word-count",
                "type": "number",
                "question": question,
                "answer": str(cnt),
                "explanation": explanation,
                "figure": {
                    "kind": "count",
                    "object": obj,
                    "count": cnt,
                    "layout": layout,
                },
            }
        )
    return items


def generate_word_compare(rng: random.Random) -> list[dict]:
    scenes = [
        ("apple", "ひだりの おさらと みぎの おさら、 りんごが おおい ほうは なんこ あるかな？"),
        ("candy", "ひだりの ふくろと みぎの ふくろ、 あめが おおい ほうは なんこ あるかな？"),
        ("star", "ひだりの かみと みぎの かみ、 ほしの しいるが おおい ほうは なんこ あるかな？"),
        ("flower", "ひだりの はちと みぎの はち、 はなが おおい ほうは なんほん あるかな？"),
        ("fish", "ひだりの すいそうと みぎの すいそう、 さかなが おおい ほうは なんびき いるかな？"),
        ("acorn", "ひだりの かごと みぎの かご、 どんぐりが おおい ほうは なんこ あるかな？"),
        ("pencil", "ひだりの はこと みぎの はこ、 えんぴつが おおい ほうは なんほん あるかな？"),
    ]
    layouts = ["row", "two-rows", "scatter"]

    items = []
    for idx, (obj, question) in enumerate(scenes):
        a, b = rng.sample(range(2, 11), 2)
        if idx % 2 == 0:
            left_cnt, right_cnt = max(a, b), min(a, b)
        else:
            left_cnt, right_cnt = min(a, b), max(a, b)

        ans = max(left_cnt, right_cnt)
        meta = OBJECT_META[obj]
        left_p = count_phrase(left_cnt, meta["counter"])
        right_p = count_phrase(right_cnt, meta["counter"])
        ans_p = count_phrase(ans, meta["counter"])
        explanation = f"ひだりは {left_p}、 みぎは {right_p} あるよ。 おおい ほうは {ans_p}だね。"

        items.append(
            {
                "level": "word",
                "pattern": "word-compare",
                "type": "number",
                "question": question,
                "answer": str(ans),
                "explanation": explanation,
                "figure": {
                    "kind": "count-two",
                    "object": obj,
                    "left": {"count": left_cnt, "layout": layouts[idx % len(layouts)]},
                    "right": {"count": right_cnt, "layout": layouts[(idx + 1) % len(layouts)]},
                },
            }
        )
    return items


def validate_questions(questions: list[dict]) -> None:
    if len(questions) != 100:
        raise ValueError(f"Expected 100 questions, got {len(questions)}")

    level_counts = Counter(q["level"] for q in questions)
    expected_levels = {"basic": 60, "applied": 25, "word": 15}
    if dict(level_counts) != expected_levels:
        raise ValueError(f"Unexpected level breakdown: {dict(level_counts)}")

    pattern_counts = Counter(q["pattern"] for q in questions)
    expected_patterns = {
        "count": 24,
        "sequence": 18,
        "compare": 18,
        "grouping": 10,
        "same-number": 8,
        "zero-one-to-one": 7,
        "word-count": 8,
        "word-compare": 7,
    }
    if dict(pattern_counts) != expected_patterns:
        raise ValueError(f"Unexpected pattern breakdown: {dict(pattern_counts)}")

    expected_order = ["basic"] * 60 + ["applied"] * 25 + ["word"] * 15
    if [q["level"] for q in questions] != expected_order:
        raise ValueError("Questions are not ordered basic -> applied -> word")

    ids = [q["id"] for q in questions]
    expected_ids = [f"e1-01-{i:03d}" for i in range(1, 101)]
    if ids != expected_ids or len(set(ids)) != 100:
        raise ValueError("Invalid or duplicate IDs")

    seen_qf = set()
    for q in questions:
        if q.get("unit") != UNIT:
            raise ValueError(f"Invalid unit in {q['id']}")
        if q.get("type") != "number":
            raise ValueError(f"Invalid type in {q['id']}")

        ans = q["answer"]
        if not isinstance(ans, str) or not ans.isdigit() or str(int(ans)) != ans:
            raise ValueError(f"Answer is not canonical integer string in {q['id']}: {ans!r}")
        if not (0 <= int(ans) <= 10):
            raise ValueError(f"Answer out of range 0..10 in {q['id']}: {ans}")

        for field in ("question", "explanation"):
            text = q[field]
            if not ALLOWED_TEXT_RE.match(text):
                raise ValueError(f"Non-hiragana or disallowed char in {q['id']} {field}: {text!r}")
            for bad in FORBIDDEN_WORDS:
                if bad in text:
                    raise ValueError(f"Forbidden concept '{bad}' in {q['id']} {field}: {text!r}")

        fig_key = json.dumps(q.get("figure"), sort_keys=True, ensure_ascii=False)
        qf_key = (q["question"], fig_key)
        if qf_key in seen_qf:
            raise ValueError(f"Duplicate (question, figure) at {q['id']}: {qf_key}")
        seen_qf.add(qf_key)


def build_all_questions() -> list[dict]:
    rng = random.Random(SEED)

    raw_questions = []
    raw_questions.extend(generate_basic_count(rng))
    raw_questions.extend(generate_basic_sequence(rng))
    raw_questions.extend(generate_basic_compare(rng))
    raw_questions.extend(generate_applied_grouping(rng))
    raw_questions.extend(generate_applied_same_number(rng))
    raw_questions.extend(generate_applied_zero_one_to_one(rng))
    raw_questions.extend(generate_word_count(rng))
    raw_questions.extend(generate_word_compare(rng))

    questions = []
    for idx, item in enumerate(raw_questions, start=1):
        q = {
            "id": f"{UNIT}-{idx:03d}",
            "unit": UNIT,
            "level": item["level"],
            "pattern": item["pattern"],
            "type": item["type"],
            "question": item["question"],
            "answer": item["answer"],
            "explanation": item["explanation"],
        }
        if "figure" in item:
            q["figure"] = item["figure"]
        questions.append(q)

    validate_questions(questions)
    return questions


def main() -> None:
    project_root = Path(__file__).resolve().parent.parent
    out_path = project_root / "data" / "e1-01.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    questions = build_all_questions()
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(questions, f, ensure_ascii=False, indent=2)
        f.write("\n")

    level_counts = Counter(q["level"] for q in questions)
    pattern_counts = Counter(q["pattern"] for q in questions)
    print(f"Generated {len(questions)} questions -> {out_path}")
    print(f"Levels: {dict(level_counts)}")
    print(f"Patterns: {dict(pattern_counts)}")


if __name__ == "__main__":
    main()
