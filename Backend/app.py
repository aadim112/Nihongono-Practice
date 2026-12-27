from flask import Flask, request, jsonify
import flask
from flask_cors import CORS
import os
import requests
from dotenv import load_dotenv
import weaviate
from weaviate.classes.init import Auth
from weaviate.classes.query import MetadataQuery, Filter
import random
import traceback

load_dotenv()

app = flask.Flask(__name__) 
CORS(app)

# Initialize Weaviate client
WEAVIATE_URL = os.getenv("WEAVIATE_URL")
WEAVIATE_API_KEY = os.getenv("WEAVIATE_API_KEY")

headers = {"X-Cohere-Api-Key": os.getenv("COHERE_APIKEY")}

def get_weaviate_client():
    client = weaviate.connect_to_weaviate_cloud(
        cluster_url=WEAVIATE_URL,
        auth_credentials=Auth.api_key(WEAVIATE_API_KEY),
        headers=headers
    )

    return client

@app.route("/", methods=["GET"])
def index():
    return jsonify({
        "status": "running",
        "message": "Server is Running",
    })

@app.route("/api/generate-vocab-question", methods=["POST"])
def generate_vocab_question():
    data = request.get_json()
    if not data or not data.get("meaning"):
        return jsonify({"error": "Missing 'meaning' in request body"}), 400
    correct_meaning = data["meaning"]
    word = data.get("word", "")
    kanji = data.get("kanji", "")
    mode = data.get("mode", "jp_to_en")
    try:
        client = get_weaviate_client()
        collection = client.collections.get("JapaneseVocab")

        result = collection.query.near_text(
            query=correct_meaning,
            limit=8,
            return_properties=["meaning", "word", "kanji"],
            return_metadata=MetadataQuery(distance=True)
        )
        client.close()
        
        distractors = []
        if mode == 'en_to_jp':
            correct_ans = f"{word} | {kanji}" if kanji else word
            for obj in result.objects:
                w = obj.properties.get("word", "")
                k = obj.properties.get("kanji", "")
                m = obj.properties.get("meaning", "")
                if m and m.lower() != correct_meaning.lower():
                    ans = f"{w} | {k}" if k else w
                    if ans and ans not in distractors and ans != correct_ans:
                        distractors.append(ans)
                if len(distractors) >= 3:
                    break
            while len(distractors) < 3:
                distractors.append("(no similar word found)")
            options = distractors[:3] + [correct_ans]
            random.shuffle(options)
            return jsonify({
                "word": word,
                "kanji": kanji,
                "meaning": correct_meaning,
                "correctAnswer": correct_ans,
                "options": options
            })
        else:
            correct_ans = correct_meaning
            for obj in result.objects:
                m = obj.properties.get("meaning", "")
                if m and m.lower() != correct_meaning.lower() and m not in distractors:
                    distractors.append(m)
                if len(distractors) >= 3:
                    break
            while len(distractors) < 3:
                distractors.append("(no similar word found)")
            options = distractors[:3] + [correct_ans]
            random.shuffle(options)
            return jsonify({
                "word": word,
                "kanji": kanji,
                "meaning": correct_meaning,
                "correctAnswer": correct_ans,
                "options": options
            })
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route("/api/add-vocab", methods=["POST"])
def add_vocab():
    data = request.get_json()
    if not data:
        return jsonify({"error": "No JSON payload provided"}), 400
    words_list = data.get("words", [])
    if not isinstance(words_list, list) or len(words_list) == 0:
        return jsonify({"error": "No words provided in payload"}), 400

    added_count = 0
    updated_count = 0
    try:
        client = get_weaviate_client()
        collection = client.collections.get("JapaneseVocab")

        for w in words_list:
            word = w.get("word", "")
            kanji = w.get("kanji", "")
            meaning = w.get("meaning", "")
            level = w.get("level", "N5")
            confidence = int(w.get("confidence", 0))

            if not meaning:
                continue

            existing = collection.query.fetch_objects(
                filters=Filter.by_property("meaning").equal(meaning),
                limit=1
            )

            if existing.objects:
                for obj in existing.objects:
                    collection.data.update(
                        uuid=obj.uuid,
                        properties={
                            "word": word,
                            "kanji": kanji,
                            "meaning": meaning,
                            "level": level,
                            "confidence": confidence
                        }
                    )
                    updated_count += 1
            else:
                collection.data.insert(
                    properties={
                        "word": word,
                        "kanji": kanji,
                        "meaning": meaning,
                        "level": level,
                        "confidence": confidence
                    }
                )
                added_count += 1

        client.close()
        return jsonify({
            "status": "success",
            "added": added_count,
            "updated": updated_count
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route("/api/update-vocab-confidence", methods=["POST"])
def update_vocab_confidence():
    data = request.get_json()
    if not data or not data.get("meaning"):
        return jsonify({"error": "Missing 'meaning' or data in request"}), 400

    word = data.get("word", "")
    kanji = data.get("kanji", "")
    meaning = data.get("meaning", "")
    level = data.get("level", "N5")
    confidence = int(data.get("confidence", 0))

    try:
        client = get_weaviate_client()
        collection = client.collections.get("JapaneseVocab")

        objs = collection.query.fetch_objects(
            filters=Filter.by_property("meaning").equal(meaning),
            limit=5
        )
        if not objs.objects and word:
            objs = collection.query.fetch_objects(
                filters=Filter.by_property("word").equal(word),
                limit=5
            )

        if objs.objects:
            for obj in objs.objects:
                collection.data.update(
                    uuid=obj.uuid,
                    properties={
                        "confidence": confidence
                    }
                )
        else:
            collection.data.insert(
                properties={
                    "word": word,
                    "kanji": kanji,
                    "meaning": meaning,
                    "level": level,
                    "confidence": confidence
                }
            )

        client.close()
        return jsonify({
            "status": "success",
            "word": word,
            "meaning": meaning,
            "confidence": confidence
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

import json
import base64
import io

GEMINI_MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
]

_CACHED_DISCOVERED_MODELS = None
_LAST_WORKING_MODEL = None
_UNAVAILABLE_MODELS = set()


def _is_text_generation_model(name):
    lower = name.lower()
    excluded = ("embedding", "imagen", "veo", "-image", "-tts", "audio", "robotics", "computer-use")
    return not any(tok in lower for tok in excluded)


def _get_available_gemini_models(api_key):
    global _CACHED_DISCOVERED_MODELS
    if _CACHED_DISCOVERED_MODELS is not None:
        return _CACHED_DISCOVERED_MODELS
    try:
        r = requests.get(
            f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}",
            timeout=10
        )
        if r.status_code == 200:
            models = r.json().get("models", [])
            usable = []
            for m in models:
                methods = m.get("supportedGenerationMethods") or []
                name = (m.get("name") or "").replace("models/", "")
                if "generateContent" in methods and name and _is_text_generation_model(name):
                    usable.append(name)
            # Prioritize newest flash models first
            usable.sort(key=lambda n: (
                0 if "flash" in n else 1,
                0 if "3.8" in n else (1 if "3.5" in n else (2 if "3-" in n else (3 if "latest" in n else 4))),
                n
            ))
            if usable:
                _CACHED_DISCOVERED_MODELS = usable
                print(f"[Gemini] Discovered {len(usable)} usable text models: {usable[:8]}")
                return usable
    except Exception as e:
        print(f"[Gemini] Model discovery failed: {e}")
    return GEMINI_MODELS


def _extract_json_object(raw_text):
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Empty response text from Gemini")
    if text.startswith("```"):
        text = text.replace("```json", "").replace("```", "").strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            return json.loads(text[start:end + 1])
        raise


def call_gemini(prompt, max_tokens=1200, error_out=None):
    global _LAST_WORKING_MODEL
    api_key = os.getenv("GOOGLE_GENERATIVE_AI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if not api_key:
        if isinstance(error_out, list):
            error_out.append("GOOGLE_GENERATIVE_AI_API_KEY is not set.")
        return None
    parts = [{"text": prompt}]

    # Try last working model FIRST so subsequent requests have zero wasted latency
    discovered = _get_available_gemini_models(api_key)
    ordered = []
    if _LAST_WORKING_MODEL and _LAST_WORKING_MODEL not in _UNAVAILABLE_MODELS:
        ordered.append(_LAST_WORKING_MODEL)
    for m in GEMINI_MODELS + discovered:
        if m not in _UNAVAILABLE_MODELS and _is_text_generation_model(m) and m not in ordered:
            ordered.append(m)

    errors = []
    for m_name in ordered[:8]:
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{m_name}:generateContent?key={api_key}"
            payload = {
                "contents": [{"parts": parts}],
                "generationConfig": {
                    "temperature": 0.75,
                    "maxOutputTokens": max_tokens,
                    "response_mime_type": "application/json"
                }
            }
            resp = requests.post(url, json=payload, timeout=20)
            if resp.status_code == 200:
                body = resp.json()
                candidates = body.get("candidates") or []
                if not candidates:
                    err = f"{m_name}: no candidates ({body.get('promptFeedback', 'blocked')})"
                    errors.append(err)
                    print(f"[Gemini] {err}")
                    continue
                content_parts = candidates[0].get("content", {}).get("parts") or []
                raw = "".join(p.get("text", "") for p in content_parts if isinstance(p, dict)).strip()
                parsed = _extract_json_object(raw)
                if _LAST_WORKING_MODEL != m_name:
                    _LAST_WORKING_MODEL = m_name
                    print(f"[Gemini] Pinned fast working model: {m_name}")
                return parsed
            elif resp.status_code == 404:
                _UNAVAILABLE_MODELS.add(m_name)
                err = f"{m_name}: HTTP 404 (skipped for future requests)"
                errors.append(err)
                print(f"[Gemini] {err}")
            else:
                snippet = resp.text[:160].replace("\n", " ")
                err = f"{m_name}: HTTP {resp.status_code} ({snippet})"
                errors.append(err)
                print(f"[Gemini] {err}")
        except Exception as e:
            err = f"{m_name}: {type(e).__name__}: {e}"
            errors.append(err)
            print(f"[Gemini] {err}")
    if isinstance(error_out, list) and errors:
        error_out.append(" | ".join(errors[:3]))
    return None


# ── Nihongo Naka Ni — daily English→Japanese translation passage ───────────
@app.route("/api/nihongo-naka-ni/generate", methods=["POST"])
def nihongo_naka_ni_generate():
    from datetime import datetime, timezone, timedelta
    import random as _rnd
    data         = request.get_json() or {}
    user_id      = str(data.get("user_id", 0))
    level        = data.get("level", "N5")
    force_regen  = bool(data.get("force", False))
    firebase_url = os.getenv("FIREBASE_DB_URL", "https://japanese-practice-bdcce-default-rtdb.firebaseio.com")
    api_key      = os.getenv("GOOGLE_GENERATIVE_AI_API_KEY") or os.getenv("GOOGLE_API_KEY")

    # IST date key — same day for the user regardless of UTC offset
    IST   = timezone(timedelta(hours=5, minutes=30))
    today = datetime.now(IST).strftime("%Y-%m-%d")

    # ── 1. Return cached passage for today if it is sufficiently long ─────
    if not force_regen:
        try:
            c_resp = requests.get(
                f"{firebase_url}/{user_id}/nihongoNakaNi/passages/{today}.json", timeout=5)
            if c_resp.status_code == 200 and c_resp.json():
                c_data = c_resp.json()
                # If cached passage has at least 130 words, return it directly
                if len(c_data.get("english", "").split()) >= 130:
                    return jsonify({"status": "success", "cached": True, **c_data})
        except Exception:
            pass

    # ── 2. Load selected grammar & vocab (from request or Firebase selection) ─
    supplied_g = data.get("selected_grammar")
    supplied_v = data.get("selected_vocab")

    grammar_json_path = os.path.join(
        os.path.dirname(__file__), "..", "src", "Components", "Grammar.json")
    all_static_grammar = []
    if os.path.exists(grammar_json_path):
        try:
            with open(grammar_json_path, "r", encoding="utf-8") as gf:
                all_static_grammar = json.load(gf)
        except Exception:
            pass

    learned_grammar = []
    if isinstance(supplied_g, list) and len(supplied_g) > 0:
        for item in supplied_g:
            if isinstance(item, dict) and item.get("pattern"):
                learned_grammar.append({
                    "id": item.get("id", "selected"),
                    "pattern": item.get("pattern", ""),
                    "meaning": item.get("meaning", ""),
                    "level": item.get("level", level),
                })

    learned_vocab = []
    if isinstance(supplied_v, list) and len(supplied_v) > 0:
        for w in supplied_v:
            if isinstance(w, dict) and (w.get("word") or w.get("kanji")):
                learned_vocab.append({
                    "word": w.get("word", ""),
                    "kanji": w.get("kanji") or w.get("word", ""),
                    "meaning": w.get("meaning", ""),
                    "level": w.get("level", level),
                    "confidence": w.get("confidence", 0),
                })

    # If client didn't pass selections directly, check saved Firebase selection
    if not learned_grammar or not learned_vocab:
        try:
            sel_resp = requests.get(f"{firebase_url}/{user_id}/nihongoNakaNi/selection.json", timeout=5)
            if sel_resp.status_code == 200 and sel_resp.json():
                sel_data = sel_resp.json()
                if not learned_grammar:
                    for item in (sel_data.get("grammarItems") or []):
                        if isinstance(item, dict) and item.get("pattern"):
                            learned_grammar.append({
                                "id": item.get("id", "selected"),
                                "pattern": item.get("pattern", ""),
                                "meaning": item.get("meaning", ""),
                                "level": item.get("level", level),
                            })
                if not learned_vocab:
                    for w in (sel_data.get("vocabItems") or []):
                        if isinstance(w, dict) and (w.get("word") or w.get("kanji")):
                            learned_vocab.append({
                                "word": w.get("word", ""),
                                "kanji": w.get("kanji") or w.get("word", ""),
                                "meaning": w.get("meaning", ""),
                                "level": w.get("level", level),
                                "confidence": w.get("confidence", 0),
                            })
        except Exception as se:
            print(f"Error fetching saved selection from Firebase: {se}")

    if not learned_grammar:
        try:
            gr = requests.get(f"{firebase_url}/{user_id}/grammar.json", timeout=5)
            if gr.status_code == 200 and gr.json():
                gd = gr.json()
                learned_ids = set(gd.get("GrammarLearned", []))
                for item in all_static_grammar:
                    if item.get("id") in learned_ids:
                        learned_grammar.append({
                            "id": item.get("id"),
                            "pattern": item.get("pattern"),
                            "meaning": item.get("meaning"),
                            "level": item.get("level", "N5")
                        })
                for c in (gd.get("customPatterns") or []):
                    if isinstance(c, dict) and c.get("pattern"):
                        learned_grammar.append({
                            "id": c.get("id", "custom"),
                            "pattern": c.get("pattern", ""),
                            "meaning": c.get("meaning", ""),
                            "level": c.get("level", level)
                        })
        except Exception as ge:
            print(f"Error fetching grammar from Firebase: {ge}")

    if not learned_grammar:
        for item in all_static_grammar:
            if item.get("level", "N5") == level:
                learned_grammar.append({
                    "id": item.get("id"),
                    "pattern": item.get("pattern"),
                    "meaning": item.get("meaning"),
                    "level": item.get("level", "N5")
                })

    if not learned_vocab:
        try:
            vw_resp = requests.get(f"{firebase_url}/{user_id}/vocab/words.json", timeout=6)
            raw_words = vw_resp.json() if vw_resp.status_code == 200 else None
            if not raw_words:
                w_resp = requests.get(f"{firebase_url}/{user_id}/words.json", timeout=6)
                raw_words = w_resp.json() if w_resp.status_code == 200 else None

            if isinstance(raw_words, dict):
                raw_words = list(raw_words.values())
            if isinstance(raw_words, list):
                for w in raw_words:
                    if isinstance(w, dict) and (w.get("word") or w.get("kanji")):
                        learned_vocab.append({
                            "word": w.get("word", ""),
                            "kanji": w.get("kanji") or w.get("word", ""),
                            "meaning": w.get("meaning", ""),
                            "level": w.get("level", "N5"),
                            "confidence": w.get("confidence", 0)
                        })
        except Exception as ve:
            print(f"Error fetching vocab from Firebase: {ve}")

    using_explicit_selection = bool((isinstance(supplied_g, list) and len(supplied_g) > 0) or (isinstance(supplied_v, list) and len(supplied_v) > 0))

    # ── 4. Sample grammar & vocab for the passage ─────────────────────────
    if using_explicit_selection and learned_grammar:
        sel_g = learned_grammar[:20]
    else:
        filtered_grammar = [g for g in learned_grammar if g.get("level", "N5") <= level] or learned_grammar
        _rnd.shuffle(filtered_grammar)
        sel_g = filtered_grammar[:8]

    if using_explicit_selection and learned_vocab:
        sel_v = learned_vocab[:35]
    else:
        filtered_vocab = [v for v in learned_vocab if not v.get("level") or v.get("level") == level] or learned_vocab
        _rnd.shuffle(filtered_vocab)
        sel_v = filtered_vocab[:22]

    # Safety fallbacks
    if not sel_g:
        sel_g = [
            {"pattern": "〜たいです", "meaning": "want to do"},
            {"pattern": "〜てください", "meaning": "please do"},
            {"pattern": "〜なければなりません", "meaning": "must do"},
            {"pattern": "〜てもいいです", "meaning": "may / okay to do"},
            {"pattern": "〜から", "meaning": "because / since"},
            {"pattern": "〜ている", "meaning": "continuous action / state"},
        ]
    if not sel_v:
        sel_v = [
            {"kanji": "食べる", "word": "たべる", "meaning": "to eat"},
            {"kanji": "学校", "word": "がっこう", "meaning": "school"},
            {"kanji": "友達", "word": "ともだち", "meaning": "friend"},
            {"kanji": "明日", "word": "あした", "meaning": "tomorrow"},
            {"kanji": "勉強", "word": "べんきょう", "meaning": "study"},
            {"kanji": "本", "word": "ほん", "meaning": "book"},
            {"kanji": "図書館", "word": "としょかん", "meaning": "library"},
        ]

    # ── 5. Build prompt for a realistic, cohesive everyday passage ────────
    REALISTIC_SCENARIOS = [
        "planning a weekend day trip by train with a close friend, discussing departure times, snacks, and what to visit",
        "ordering dinner at a small neighborhood restaurant and asking the staff for recommendations and dietary details",
        "visiting a local clinic because of a mild cold, explaining symptoms to the doctor, and picking up medicine",
        "talking with a coworker about an upcoming deadline, sharing a problem, and deciding how to divide the remaining work",
        "preparing to move into a new apartment, comparing rent and distance to the station, and choosing furniture",
        "meeting an old classmate at a café after several months and catching up on jobs, hobbies, and family",
        "getting caught in unexpected rain while shopping for a birthday gift and adjusting plans for the evening",
        "signing up for a weekend hobby class or local gym, asking about schedules, rules, and trial lessons",
        "helping a friend prepare for a job interview by practicing common questions and giving practical advice",
        "visiting a post office or convenience store to send a package overseas and checking the delivery time and cost",
        "cooking a homemade meal with a roommate or family member after forgetting one key ingredient at the store",
        "returning a borrowed item to a neighbor and having a warm conversation about local neighborhood events",
    ]
    day_index = datetime.now(IST).timetuple().tm_yday
    if force_regen:
        scenario = _rnd.choice(REALISTIC_SCENARIOS)
    else:
        scenario = REALISTIC_SCENARIOS[day_index % len(REALISTIC_SCENARIOS)]

    g_str = "; ".join(f"{g['pattern']} ({g['meaning']})" for g in sel_g)
    v_str = ", ".join(f"{v['kanji'] or v['word']} ({v['meaning'][:35]})" for v in sel_v)

    import re as _re

    def _strip_tts_tags(raw_jp):
        cleaned = _re.sub(r'\[(?:pause|rate|baserate|voice):[^\]]+\]', '', str(raw_jp or ''), flags=_re.IGNORECASE)
        cleaned = _re.sub(r'[ \t]+', ' ', cleaned)
        cleaned = _re.sub(r'\n{3,}', '\n\n', cleaned)
        return cleaned.strip()

    prompt = f"""You are a native English writer and expert Japanese language teacher creating a realistic translation and expressive audio story exercise for a JLPT {level} student.

SCENARIO / TOPIC:
{scenario}

TARGET GRAMMAR PATTERNS selected by the student (incorporate these naturally):
{g_str}

TARGET VOCABULARY selected by the student (incorporate these naturally):
{v_str}

TASK:
In a SINGLE response, create:
1. A NATURAL, REALISTIC English short passage (160–220 words, 3 cohesive paragraphs separated by \\n\\n) that reads like a genuine real-life story with natural dialogue quotes where fitting — NOT a generic template.
2. Its natural, accurate Japanese reference translation WITH inline TTS expression control tags (`japanese_tagged`) formatted EXACTLY like this example:
[baserate:0.95][voice:jf_gongitsune]
昔、私は中学生でした。[pause:0.8s]
毎日、学校で授業を受けて、[pause:0.3s]
同級生と一緒に勉強していました。[pause:1.0s]
駅の近くの通りで、[rate:1.1]どろぼうを見つけました！[pause:0.4s]
そのどろぼうは、人のかばんを持って走っていました。[rate:1.0][pause:0.6s]
私はびっくりして、友達に[pause:0.2s][voice:jf_alpha][rate:1.2]「どうしよう！」[rate:1.0][voice:jf_gongitsune]と言いました。[pause:0.5s]
友達は[pause:0.2s][voice:jf_nezumi][rate:1.1]「なぜ警察を呼ばないの？」[rate:1.0][voice:jf_gongitsune]と言いました。[pause:0.7s]

INLINE TTS TAG RULES (for `japanese_tagged`):
- Allowed voices ONLY: `jf_alpha` (female), `jf_gongitsune` (female narrator), `jf_tebukuro` (female), `jf_nezumi` (male).
- Start with `[baserate:0.95][voice:jf_gongitsune]`.
- Use `[pause:0.2s]`–`[pause:1.2s]` for natural clause/sentence/paragraph pauses (always > 0 and <= 5.0s).
- Use `[rate:0.85]`–`[rate:1.2]` for emotional/expressive pacing, returning to `[rate:1.0]` afterward.
- Switch speaker voices inside quoted dialogue using `[voice:jf_alpha]`, `[voice:jf_nezumi]`, or `[voice:jf_tebukuro]`, then switch back to `[voice:jf_gongitsune]`.
- Also include clean `japanese` text (exact same translation WITHOUT any `[...]` control tags).

STRICT QUALITY RULES:
1. Do NOT use the cliché "Yesterday morning I woke up early... At midday... In the evening..." template.
2. Focus on ONE believable real-life situation with concrete details and 1–2 short natural dialogue lines so multi-voice TTS sounds lively.
3. Naturally incorporate as many of the student's selected grammar patterns and vocabulary items as fit smoothly.
4. List only the grammar patterns and vocabulary words that were actually used.

Return ONLY valid JSON (no markdown fences):
{{
  "title": "Short natural title for the passage",
  "scenario": "{scenario}",
  "english": "Paragraph 1...\\n\\nParagraph 2...\\n\\nParagraph 3...",
  "japanese": "段落1...\\n\\n段落2...\\n\\n段落3...",
  "japanese_tagged": "[baserate:0.95][voice:jf_gongitsune]\\n段落1...[pause:0.8s]\\n\\n...",
  "grammar_used": ["pattern1", "pattern2"],
  "vocab_used": ["word1 (meaning)", "word2 (meaning)"]
}}"""

    result = None
    if api_key:
        try:
            result = call_gemini(prompt, max_tokens=3000)
        except Exception as ge:
            print(f"Gemini call error: {ge}")

    # Realistic fallback pool with inline TTS tags if Gemini call failed
    if not result or not result.get("english"):
        fallback_pool = [
            {
                "title": "Changing Weekend Plans",
                "scenario": "planning a weekend day trip by train with a close friend",
                "english": (
                    "On Friday night, my friend Kenji sent me a message asking if we could leave earlier for our trip to Kamakura on Saturday. "
                    "At first I thought about taking the eight o'clock train, but I still had to buy my ticket and return a book to the library near the station. "
                    "\"Let's meet at nine by the south exit,\" he wrote. \"There is a small bakery we both wanted to try.\"\n\n"
                    "The next morning, the weather turned cooler than the forecast had promised, so I packed a light jacket and an umbrella just in case. "
                    "On the train, Kenji showed me a map of a quiet temple that isn't usually crowded. "
                    "\"We arrived right on time!\" I laughed when we saw there was no line at all, and we sat in the garden with warm green tea.\n\n"
                    "By the time we walked back toward the station, the clouds had finally cleared. "
                    "Kenji suggested visiting the beach next month when it gets warmer, and I thought that was a great idea. "
                    "Before heading home, we picked up a box of sweets for our families and promised to plan the next trip soon."
                ),
                "japanese_tagged": (
                    "[baserate:0.95][voice:jf_gongitsune]\n"
                    "金曜日の夜、友達のけんじさんからメッセージが届きました。[pause:0.6s]\n"
                    "最初は八時の電車に乗ろうと思いましたが、[pause:0.3s]切符を買って図書館に本を返さなければなりませんでした。[pause:0.7s]\n"
                    "けんじさんは[pause:0.2s][voice:jf_nezumi][rate:1.05]「九時に南口で会おう。二人で行きたいパン屋さんがあるよ」[rate:1.0][voice:jf_gongitsune]と書いていました。[pause:1.0s]\n\n"
                    "次の日の朝、天気予報より少し涼しくなっていたので、[pause:0.3s]薄い上着と傘を持って出かけました。[pause:0.6s]\n"
                    "電車の中で、けんじさんが静かなお寺の地図を見せてくれました。[pause:0.5s]\n"
                    "私は[pause:0.2s][voice:jf_alpha][rate:1.15]「ちょうどいい時間に着いたね！」[rate:1.0][voice:jf_gongitsune]と笑って、[pause:0.3s]庭で温かい緑茶を飲みました。[pause:1.0s]\n\n"
                    "[rate:0.92]駅に向かって歩き始めた頃には、雲がすっかり晴れていました。[pause:0.7s]\n"
                    "来月暖かくなったら、また海に行く計画を立てようと約束しました。[rate:1.0]"
                ),
            },
        ]
        chosen = _rnd.choice(fallback_pool)
        clean_jp = _strip_tts_tags(chosen["japanese_tagged"])
        result = {
            "title": chosen["title"],
            "scenario": chosen["scenario"],
            "english": chosen["english"],
            "japanese": clean_jp,
            "japanese_tagged": chosen["japanese_tagged"],
            "grammar_used": [g["pattern"] for g in sel_g[:5]],
            "vocab_used": [f"{v['kanji']} ({v['meaning'][:25]})" for v in sel_v[:8]],
        }
    else:
        if result.get("japanese_tagged") and not result.get("japanese"):
            result["japanese"] = _strip_tts_tags(result["japanese_tagged"])
        elif result.get("japanese") and not result.get("japanese_tagged"):
            result["japanese_tagged"] = f"[baserate:0.95][voice:jf_gongitsune]\n{result['japanese']}"
        elif result.get("japanese"):
            result["japanese"] = _strip_tts_tags(result["japanese"])

    # Attach metadata
    result.update({
        "date":          today,
        "level":         level,
        "grammar_hints": [{"pattern": g["pattern"], "meaning": g["meaning"]} for g in sel_g],
        "vocab_hints":   [{"kanji": v["kanji"], "word": v["word"], "meaning": v["meaning"]} for v in sel_v[:15]],
    })

    # ── 6. Cache in Firebase ──────────────────────────────────────────────
    try:
        requests.put(
            f"{firebase_url}/{user_id}/nihongoNakaNi/passages/{today}.json",
            json=result, timeout=6)
    except Exception as pe:
        print(f"Error caching passage to Firebase: {pe}")

    return jsonify({"status": "success", "cached": False, **result})


# ── Kokoro-FastAPI Japanese Text-to-Speech endpoint (no API key required) ──
KOKORO_JAPANESE_VOICES = {
    "jf_alpha",
    "jf_gongitsune",
    "jf_nezumi",
    "jf_tebukuro",
    "jm_kumo",
}

@app.route("/api/tts/kokoro", methods=["POST"])
def kokoro_tts():
    data = request.get_json() or {}
    text = str(data.get("text", "")).strip()
    if not text:
        return jsonify({"status": "error", "error": "Missing 'text' in request body"}), 400

    base_url = os.getenv("KOKORO_API_URL", "http://100.74.128.71:8880").strip().rstrip("/")
    endpoint = base_url if base_url.endswith("/v1/audio/speech") else f"{base_url}/v1/audio/speech"

    default_voice = os.getenv("KOKORO_VOICE", "jf_alpha").strip() or "jf_alpha"
    voice = str(data.get("voice") or default_voice).strip()
    if voice not in KOKORO_JAPANESE_VOICES:
        voice = "jf_alpha"

    response_format = str(data.get("response_format", "mp3")).strip().lower()
    if response_format not in ("mp3", "wav"):
        response_format = "mp3"
    mime_type = "audio/wav" if response_format == "wav" else "audio/mpeg"

    try:
        speed = float(data.get("speed", 1.0))
    except (TypeError, ValueError):
        speed = 1.0
    speed = max(0.5, min(2.0, speed))

    try:
        resp = requests.post(
            endpoint,
            headers={"Content-Type": "application/json"},
            json={
                "model": "kokoro",
                "input": text,
                "voice": voice,
                "lang_code": "j",
                "response_format": response_format,
                "speed": speed,
                "stream": True
            },
            timeout=60
        )
        if resp.status_code == 200 and resp.content:
            audio_b64 = base64.b64encode(resp.content).decode("utf-8")
            return jsonify({
                "status": "success",
                "provider": "kokoro",
                "voice": voice,
                "speed": speed,
                "mime_type": mime_type,
                "audio_data": audio_b64
            })
        return jsonify({
            "status": "error",
            "error": f"Kokoro API returned status {resp.status_code}"
        }), 502
    except Exception as e:
        traceback.print_exc()
        return jsonify({"status": "error", "error": str(e)}), 500


# ── 試験 (Exam) — AI-generated JLPT N4 grammar quiz from Firebase patterns ─
@app.route("/api/exam/generate", methods=["POST"])
def generate_exam_quiz():
    data = request.get_json() or {}
    user_id = str(data.get("user_id", 0))
    level = str(data.get("level", "N4")).upper()
    try:
        num_questions = int(data.get("num_questions", 5))
    except (TypeError, ValueError):
        num_questions = 5
    num_questions = max(3, min(15, num_questions))

    supplied_patterns = data.get("grammar_patterns")
    firebase_url = os.getenv("FIREBASE_DB_URL", "https://japanese-practice-bdcce-default-rtdb.firebaseio.com")
    api_key = os.getenv("GOOGLE_GENERATIVE_AI_API_KEY") or os.getenv("GOOGLE_API_KEY")

    patterns = []
    if isinstance(supplied_patterns, list) and len(supplied_patterns) > 0:
        for p in supplied_patterns:
            if isinstance(p, dict) and p.get("pattern"):
                patterns.append({
                    "id": str(p.get("id", "")),
                    "pattern": str(p.get("pattern", "")),
                    "meaning": str(p.get("meaning", "")),
                    "usage": str(p.get("usage", "")),
                    "level": str(p.get("level", level)),
                })

    # Fallback: read grammar directly from Firebase + Grammar.json
    if not patterns:
        grammar_json_path = os.path.join(os.path.dirname(__file__), "..", "src", "Components", "Grammar.json")
        all_static_grammar = []
        if os.path.exists(grammar_json_path):
            try:
                with open(grammar_json_path, "r", encoding="utf-8") as gf:
                    all_static_grammar = json.load(gf)
            except Exception:
                pass
        try:
            gr = requests.get(f"{firebase_url}/{user_id}/grammar.json", timeout=5)
            if gr.status_code == 200 and gr.json():
                gd = gr.json()
                learned_ids = set(gd.get("GrammarLearned", []) or [])
                custom_list = gd.get("customPatterns", []) or []
                for item in all_static_grammar:
                    if (item.get("id") in learned_ids) and (item.get("level", "N5").upper() == level):
                        patterns.append({
                            "id": item.get("id", ""),
                            "pattern": item.get("pattern", ""),
                            "meaning": item.get("meaning", ""),
                            "usage": item.get("usage", ""),
                            "level": item.get("level", level),
                        })
                for c in custom_list:
                    if isinstance(c, dict) and c.get("pattern") and str(c.get("level", level)).upper() == level:
                        patterns.append({
                            "id": c.get("id", "custom"),
                            "pattern": c.get("pattern", ""),
                            "meaning": c.get("meaning", ""),
                            "usage": c.get("usage", ""),
                            "level": str(c.get("level", level)).upper(),
                        })
        except Exception as e:
            print(f"Error loading grammar for exam: {e}")

        if not patterns:
            patterns = [
                {
                    "id": item.get("id", ""),
                    "pattern": item.get("pattern", ""),
                    "meaning": item.get("meaning", ""),
                    "usage": item.get("usage", ""),
                    "level": item.get("level", level),
                }
                for item in all_static_grammar
                if str(item.get("level", "N5")).upper() == level
            ]

    if not patterns:
        return jsonify({
            "status": "error",
            "error": f"No {level} grammar patterns found in Firebase. Add or mark some {level} grammar patterns first."
        }), 400

    import random as _rnd
    _rnd.shuffle(patterns)
    selected_patterns = patterns[:max(num_questions, 10)]
    fmt_patterns = "\n".join(
        f"- {p['pattern']} : {p['meaning']}" + (f" ({p['usage']})" if p.get("usage") else "")
        for p in selected_patterns
    )

    prompt = f"""You are an expert JLPT {level} exam writer creating a realistic grammar quiz (試験) based strictly on the student's grammar patterns from Firebase.

TARGET GRAMMAR PATTERNS ({level}):
{fmt_patterns}

TASK:
Generate EXACTLY {num_questions} JLPT {level}-level multiple-choice grammar questions testing these patterns in natural, realistic Japanese sentences.

REQUIREMENTS:
1. Each question MUST have a natural Japanese sentence with a blank written as （　　）.
2. Provide exactly 4 plausible Japanese options — only ONE is grammatically and contextually correct; the other 3 should be realistic distractors (similar forms, wrong conjugations, or other grammar patterns).
3. Spread the questions across different patterns from the list above.
4. Provide a hiragana reading (`reading`), a brief English meaning hint (`english_hint`), the exact `grammar_pattern` tested, its `grammar_meaning`, and a clear 1-2 sentence `explanation`.
5. `correct_option` MUST be an integer 0, 1, 2, or 3 matching the correct entry in `options`.
6. Return ONLY valid JSON (no markdown fences).

JSON format:
{{
  "title": "JLPT {level} Grammar Quiz",
  "questions": [
    {{
      "id": "q1",
      "question_jp": "明日、雨が（　　）、旅行は中止にします。",
      "reading": "あした、あめが（　　）、りょこうは ちゅうしに します。",
      "english_hint": "If it rains tomorrow, we will cancel the trip.",
      "grammar_pattern": "〜たら",
      "grammar_meaning": "if / when",
      "options": ["降ったら", "降って", "降りながら", "降るために"],
      "correct_option": 0,
      "explanation": "〜たら is used for conditional 'if' situations. The other options express sequence, simultaneous action, or purpose."
    }}
  ]
}}"""

    quiz = call_gemini(prompt, max_tokens=2800) if api_key else None
    if not quiz or not isinstance(quiz.get("questions"), list) or len(quiz["questions"]) == 0:
        return jsonify({
            "status": "error",
            "error": "Failed to generate exam questions from AI. Please check the backend Gemini API key and try again."
        }), 502

    cleaned_questions = []
    for idx, q in enumerate(quiz["questions"][:num_questions]):
        opts = q.get("options", [])
        if not isinstance(opts, list) or len(opts) < 2:
            continue
        try:
            c_idx = int(q.get("correct_option", 0))
        except (TypeError, ValueError):
            c_idx = 0
        if c_idx < 0 or c_idx >= len(opts):
            c_idx = 0
        cleaned_questions.append({
            "id": q.get("id") or f"q{idx + 1}",
            "question_jp": q.get("question_jp", ""),
            "reading": q.get("reading", ""),
            "english_hint": q.get("english_hint", ""),
            "grammar_pattern": q.get("grammar_pattern", ""),
            "grammar_meaning": q.get("grammar_meaning", ""),
            "options": opts[:4],
            "correct_option": c_idx,
            "explanation": q.get("explanation", ""),
        })

    if not cleaned_questions:
        return jsonify({
            "status": "error",
            "error": "AI returned invalid question data. Please try generating again."
        }), 502

    return jsonify({
        "status": "success",
        "title": quiz.get("title") or f"JLPT {level} Grammar Quiz",
        "level": level,
        "patterns_count": len(patterns),
        "questions": cleaned_questions,
    })


if __name__ == "__main__":
    app.run(debug=True)
