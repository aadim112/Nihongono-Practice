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

    # ── 2. Load learned grammar from Firebase + Grammar.json ─────────────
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
            for c in gd.get("customPatterns", []):
                learned_grammar.append({
                    "id": c.get("id", "custom"),
                    "pattern": c.get("pattern", ""),
                    "meaning": c.get("meaning", ""),
                    "level": level
                })
    except Exception as ge:
        print(f"Error fetching grammar from Firebase: {ge}")

    # Fallback to static grammar if user has no learned patterns yet
    if not learned_grammar:
        for item in all_static_grammar:
            if item.get("level", "N5") == level:
                learned_grammar.append({
                    "id": item.get("id"),
                    "pattern": item.get("pattern"),
                    "meaning": item.get("meaning"),
                    "level": item.get("level", "N5")
                })

    # ── 3. Load learned vocab from Firebase ───────────────────────────────
    learned_vocab = []
    try:
        # Check {user_id}/vocab/words.json first, then {user_id}/words.json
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

    # Fallback to Weaviate if Firebase vocab was not found
    if not learned_vocab:
        try:
            wc = get_weaviate_client()
            col = wc.collections.get("JapaneseVocab")
            hf = Filter.by_property("confidence").greater_or_equal(100)
            hr = col.query.fetch_objects(filters=hf, limit=30, return_properties=["word", "kanji", "meaning"])
            for obj in hr.objects:
                m = obj.properties.get("meaning", "")
                k = obj.properties.get("kanji", "") or obj.properties.get("word", "")
                if m:
                    learned_vocab.append({"word": obj.properties.get("word", ""), "kanji": k, "meaning": m, "level": level})
            wc.close()
        except Exception:
            pass

    # ── 4. Sample grammar & vocab for the passage ─────────────────────────
    # Filter grammar by level if possible, else take all learned
    filtered_grammar = [g for g in learned_grammar if g.get("level", "N5") <= level] or learned_grammar
    _rnd.shuffle(filtered_grammar)
    sel_g = filtered_grammar[:8]

    # Filter vocab by level or confidence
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

    prompt = f"""You are a native English writer and expert Japanese language teacher creating a realistic translation exercise for a JLPT {level} student.

SCENARIO / TOPIC:
{scenario}

AVAILABLE LEARNED GRAMMAR PATTERNS from student's profile:
{g_str}

AVAILABLE LEARNED VOCABULARY from student's profile:
{v_str}

TASK:
Write a NATURAL, REALISTIC English short passage (160–220 words, 3 cohesive paragraphs separated by \\n\\n) that reads like a genuine real-life story, journal entry, or everyday experience — NOT a textbook exercise or generic template.

STRICT QUALITY RULES:
1. Do NOT use the cliché "Yesterday morning I woke up early... At midday... In the evening..." template.
2. Focus on ONE specific, believable real-life situation with concrete details (names, places, times, prices, feelings, small realistic obstacles or decisions).
3. Only weave in grammar patterns and vocabulary from the lists above when they fit COMPLETELY naturally — do NOT force awkward or unnatural sentences just to fit a word. Aim for 4–6 grammar patterns and 8–14 vocabulary items.
4. Provide a natural, accurate Japanese reference translation matching paragraph by paragraph (separated by \\n\\n) using natural, idiomatic {level}-appropriate Japanese.
5. List only the grammar patterns and vocabulary words that were actually used.

Return ONLY valid JSON (no markdown fences):
{{
  "title": "Short natural title for the passage",
  "scenario": "{scenario}",
  "english": "Paragraph 1...\\n\\nParagraph 2...\\n\\nParagraph 3...",
  "japanese": "段落1...\\n\\n段落2...\\n\\n段落3...",
  "grammar_used": ["pattern1", "pattern2", "pattern3"],
  "vocab_used": ["word1 (meaning)", "word2 (meaning)"]
}}"""

    result = None
    if api_key:
        try:
            result = call_gemini(prompt, max_tokens=2200)
        except Exception as ge:
            print(f"Gemini call error: {ge}")

    # Realistic fallback pool if Gemini call failed
    if not result or not result.get("english"):
        fallback_pool = [
            {
                "title": "Changing Weekend Plans",
                "scenario": "planning a weekend day trip by train with a close friend",
                "english": (
                    "On Friday night, my friend Kenji sent me a message asking if we could leave earlier for our trip to Kamakura on Saturday. "
                    "At first I thought about taking the eight o'clock train, but I still had to buy my ticket and return a book to the library near the station. "
                    "We agreed to meet by the south exit at nine instead, where there is a small bakery we both wanted to try.\n\n"
                    "The next morning, the weather turned cooler than the forecast had promised, so I packed a light jacket and an umbrella just in case. "
                    "On the train, Kenji showed me a map of a quiet temple that isn't usually crowded. "
                    "Because we arrived before noon, we didn't have to wait in line at all and even had time to sit in the garden with warm green tea.\n\n"
                    "By the time we walked back toward the station, the clouds had finally cleared. "
                    "Kenji suggested visiting the beach next month when it gets warmer, and I thought that was a great idea. "
                    "Before heading home, we picked up a box of sweets for our families and promised to plan the next trip soon."
                ),
                "japanese": (
                    "金曜日の夜、友達のけんじさんから、土曜日の鎌倉旅行にもう少し早く出発できないかというメッセージが届きました。"
                    "最初は八時の電車に乗ろうと思いましたが、まだ切符を買っていなかったし、駅の近くの図書館に本を返さなければなりませんでした。"
                    "それで、二人とも行ってみたかった小さなパン屋さんのある南口で、九時に会うことにしました。\n\n"
                    "次の日の朝、天気予報より少し涼しくなっていたので、念のため薄い上着と傘を持って出かけました。"
                    "電車の中で、けんじさんが普段あまり混んでいない静かなお寺の地図を見せてくれました。"
                    "昼前に着いたおかげで、全く並ばずに済み、庭で温かい緑茶を飲みながらゆっくりする時間もありました。\n\n"
                    "駅に向かって歩き始めた頃には、雲がすっかり晴れていました。"
                    "けんじさんが、もっと暖かくなったら来月海に行こうと提案してくれて、とてもいいアイデアだと思いました。"
                    "家に帰る前に家族へのお菓子を買って、また近いうちに次の旅行の計画を立てようと約束しました。"
                ),
            },
            {
                "title": "A Quiet Dinner at the Corner Café",
                "scenario": "ordering dinner at a small neighborhood restaurant",
                "english": (
                    "After finishing work late on Tuesday, I was too tired to cook, so I stopped by a small café near my apartment that I had never visited before. "
                    "Inside, there were only six tables, and jazz music was playing softly in the background. "
                    "The owner handed me a handwritten menu and explained that the vegetable curry was the most popular dish in the evening.\n\n"
                    "I asked if the curry was very spicy, and he smiled and said he could make it mild if I preferred. "
                    "While waiting for my food, I noticed a shelf full of travel magazines and read an article about small towns in Hokkaido. "
                    "When the meal arrived, it smelled wonderful and tasted just like something made at home.\n\n"
                    "Before paying at the counter, I thanked the owner for the meal and asked what time the café opens on weekends. "
                    "He told me they start serving coffee at ten in the morning, and that fresh cakes usually sell out by three. "
                    "I left feeling much better than when I walked in, and I already plan to go back this Sunday."
                ),
                "japanese": (
                    "火曜日の夜、仕事が遅く終わって料理をする元気がなかったので、アパートの近くにある行ったことのない小さなカフェに寄ってみました。"
                    "店内にはテーブルが六つしかなく、静かなジャズが流れていました。"
                    "店主さんが手書きのメニューを渡してくれて、夜は野菜カレーが一番人気だと説明してくれました。\n\n"
                    "カレーがとても辛いか聞いてみると、店主さんは笑って、もしよければ甘口にできますよと言ってくれました。"
                    "料理を待っている間、棚に旅行雑誌がたくさん並んでいるのに気づき、北海道の小さな町についての記事を読みました。"
                    "カレーが運ばれてくると、とてもいい香りがして、まるで家で作ったような優しい味でした。\n\n"
                    "レジでお金を払う前に、美味しかったとお礼を言って、週末は何時に開くのか聞いてみました。"
                    "朝十時からコーヒーを出していて、手作りのケーキはたいてい三時頃に売り切れるそうです。"
                    "店に入ったときよりずっと元気になって帰ることができ、今度の日曜日にもまた行こうと思っています。"
                ),
            },
        ]
        chosen = _rnd.choice(fallback_pool)
        result = {
            **chosen,
            "grammar_used": [g["pattern"] for g in sel_g[:5]],
            "vocab_used": [f"{v['kanji']} ({v['meaning'][:25]})" for v in sel_v[:8]],
        }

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
