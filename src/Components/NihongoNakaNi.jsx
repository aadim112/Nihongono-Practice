import React, { useState, useEffect, useCallback, useRef } from "react";
import "./NihongoNakaNi.css";
import db from "./firebase";
import { ref, onValue, set, remove } from "firebase/database";
import { recordLearningActivity } from "../utils/activityTracker";
import useJapaneseTTS, { stripTTSTags } from "../hooks/useJapaneseTTS";

const API = (
  process.env.REACT_APP_API_URL || "https://nihongono-practice-1i0b.onrender.com"
).replace(/\/+$/, "");

export default function NihongoNakaNi({ user, selectedLevel, onOpenSelector }) {
  const [passage, setPassage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState("");
  const [checked, setChecked] = useState(false);
  const [showGrammarHints, setShowGrammarHints] = useState(false);
  const [showVocabHints, setShowVocabHints] = useState(false);
  const [showTaggedScript, setShowTaggedScript] = useState(false);
  const [charCount, setCharCount] = useState(0);

  // User's selected vocab & grammar from StudySelector (Firebase)
  const [studySelection, setStudySelection] = useState({
    vocabItems: [],
    grammarItems: [],
  });

  // Saved passage history from Firebase
  const [savedPassages, setSavedPassages] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedHistoryId, setSelectedHistoryId] = useState(null);

  // Track which passage is currently playing on TTS
  const [audioTargetId, setAudioTargetId] = useState(null);

  const tts = useJapaneseTTS();

  const userId = user ?? 0;
  const initialAutoLoadRef = useRef(false);

  const getTodayKey = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  const todayLabel = () => {
    const now = new Date();
    return now.toLocaleDateString("en-IN", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  // Subscribe to Study Selection from Firebase
  useEffect(() => {
    const selRef = ref(db, `${userId}/nihongoNakaNi/selection`);
    const unsub = onValue(selRef, (snap) => {
      if (snap.exists()) {
        const d = snap.val() || {};
        setStudySelection({
          vocabItems: Array.isArray(d.vocabItems)
            ? d.vocabItems
            : Object.values(d.vocabItems || {}),
          grammarItems: Array.isArray(d.grammarItems)
            ? d.grammarItems
            : Object.values(d.grammarItems || {}),
        });
      } else {
        setStudySelection({ vocabItems: [], grammarItems: [] });
      }
    });
    return () => unsub();
  }, [userId]);

  // Subscribe to all saved passages in Firebase
  useEffect(() => {
    initialAutoLoadRef.current = false;
    setHistoryLoaded(false);
    setPassage(null);
    setSelectedHistoryId(null);

    const passagesRef = ref(db, `${userId}/nihongoNakaNi/passages`);
    const unsubscribe = onValue(
      passagesRef,
      (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.val() || {};
          const list = Object.entries(data)
            .filter(([, val]) => val && typeof val === "object" && val.english)
            .map(([key, val]) => ({
              ...val,
              id: val.id || key,
              date: val.date || key.slice(0, 10),
              createdAt: Number(val.createdAt || 0),
            }))
            .sort((a, b) => {
              if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
              return String(b.id).localeCompare(String(a.id));
            });
          setSavedPassages(list);
        } else {
          setSavedPassages([]);
        }
        setHistoryLoaded(true);
      },
      (err) => {
        console.error("Failed to load saved passages from Firebase:", err);
        setSavedPassages([]);
        setHistoryLoaded(true);
      }
    );

    return () => unsubscribe();
  }, [userId]);

  // Save a generated passage permanently to Firebase
  const savePassageToFirebase = useCallback(
    async (data) => {
      const todayKey = data.date || getTodayKey();
      const passageId = `${todayKey}_${Date.now()}`;
      const taggedJp = data.japanese_tagged || "";
      const cleanJp = data.japanese || stripTTSTags(taggedJp);
      const record = {
        id: passageId,
        date: todayKey,
        createdAt: Date.now(),
        title: data.title || "",
        scenario: data.scenario || "",
        level: data.level || selectedLevel || "N5",
        english: data.english || "",
        japanese: cleanJp,
        japanese_tagged: taggedJp || `[baserate:0.95][voice:jf_gongitsune]\n${cleanJp}`,
        grammar_used: data.grammar_used || [],
        vocab_used: data.vocab_used || [],
        grammar_hints: data.grammar_hints || [],
        vocab_hints: data.vocab_hints || [],
      };

      await set(ref(db, `${userId}/nihongoNakaNi/passages/${passageId}`), record);
      return record;
    },
    [userId, selectedLevel]
  );

  // Single backend call generates BOTH English passage and tagged Japanese translation
  const loadPassage = useCallback(
    async (force = false) => {
      tts.stop();
      setAudioTargetId(null);
      setLoading(true);
      setChecked(false);
      setAnswer("");
      setCharCount(0);
      setSelectedHistoryId(null);

      try {
        const res = await fetch(`${API}/api/nihongo-naka-ni/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            user_id: userId,
            level: selectedLevel || "N5",
            force: Boolean(force),
            selected_vocab: studySelection.vocabItems,
            selected_grammar: studySelection.grammarItems,
          }),
        });
        const data = await res.json();
        if (data.status === "success" && data.english) {
          let savedRecord = {
            ...data,
            id: data.id || `${data.date || getTodayKey()}_${Date.now()}`,
            date: data.date || getTodayKey(),
            createdAt: Date.now(),
          };
          try {
            savedRecord = await savePassageToFirebase(data);
          } catch (fbErr) {
            console.error("Could not persist passage to Firebase:", fbErr);
          }
          setPassage({ ...savedRecord, cached: false });
        } else {
          setPassage({ error: data.error || "Generation failed." });
        }
      } catch (e) {
        setPassage({
          error: "Cannot reach backend server. Please verify the API URL or try again.",
        });
      } finally {
        setLoading(false);
      }
    },
    [userId, selectedLevel, studySelection, savePassageToFirebase, tts]
  );

  // On initial load after Firebase history arrives: reuse today's latest saved passage if present
  useEffect(() => {
    if (!historyLoaded || initialAutoLoadRef.current) return;
    initialAutoLoadRef.current = true;

    const todayKey = getTodayKey();
    const todaySaved = savedPassages.find(
      (p) => p.date === todayKey && (!selectedLevel || (p.level || "N5") === selectedLevel)
    );
    if (todaySaved) {
      setPassage({ ...todaySaved, cached: true });
    } else {
      loadPassage(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyLoaded, savedPassages, selectedLevel]);

  const handleLoadSavedPassage = (p) => {
    tts.stop();
    setAudioTargetId(null);
    setPassage({ ...p, cached: true });
    setAnswer("");
    setChecked(false);
    setCharCount(0);
    setShowHistory(false);
    setSelectedHistoryId(null);
  };

  const handleDeleteSavedPassage = async (e, p) => {
    e.stopPropagation();
    if (!p?.id) return;
    if (!window.confirm(`Delete saved passage from ${p.date}?`)) return;
    try {
      await remove(ref(db, `${userId}/nihongoNakaNi/passages/${p.id}`));
      if (selectedHistoryId === p.id) setSelectedHistoryId(null);
      if (passage?.id === p.id) setPassage(null);
    } catch (err) {
      console.error("Failed to delete passage:", err);
    }
  };

  const handleAnswerChange = (e) => {
    setAnswer(e.target.value);
    setCharCount(e.target.value.length);
  };

  const handleCheck = () => {
    if (!answer.trim()) return;
    setChecked(true);
    recordLearningActivity(userId, {
      section: "translate",
      action: "translation_checked",
      itemId: passage?.id || passage?.level || "daily_passage",
      effort: 5,
      metadata: { level: selectedLevel, charCount: answer.trim().length },
    }).catch(() => {});
  };

  const handleReset = () => {
    setAnswer("");
    setChecked(false);
    setCharCount(0);
  };

  const handleStartTTS = (targetPassage) => {
    if (!targetPassage) return;
    const payloadText = (
      targetPassage.japanese_tagged ||
      targetPassage.japanese ||
      ""
    ).trim();
    if (!payloadText) return;
    setAudioTargetId(targetPassage.id);
    tts.play(payloadText, {
      voice: tts.selectedVoice,
      speed: tts.speed,
      sessionId: `${targetPassage.id}_${Date.now()}`,
      cacheKey: targetPassage.id,
    });
  };

  const handleStopTTS = () => {
    tts.stop();
    setAudioTargetId(null);
  };

  // Helper to split multi-paragraph English text
  const renderParagraphs = (text, className = "") => {
    if (!text) return null;
    return text.split("\n\n").map((para, idx) => (
      <p key={idx} className={className}>
        {para}
      </p>
    ));
  };

  // Clean Japanese reference translation (no text highlighting)
  const renderHighlightedJapanese = (targetPassage) => {
    const cleanText = targetPassage?.japanese || stripTTSTags(targetPassage?.japanese_tagged);
    if (!cleanText) return null;
    return renderParagraphs(cleanText, "nnk-compare-p nnk-ref-p");
  };

  const renderAudioControls = (targetPassage) => {
    const isTarget = audioTargetId === targetPassage?.id;
    const isBusy = isTarget && tts.isActive;
    const cachedUrl = targetPassage?.id ? tts.getCachedAudioUrl(targetPassage.id) : "";
    const progressPct =
      tts.totalSentences > 0
        ? Math.min(100, Math.round((tts.completedSentences / tts.totalSentences) * 100))
        : 0;

    return (
      <div className="nnk-audio-box">
        <div className="nnk-audio-header">
          <span className="nnk-audio-title">
            🔊 Streaming Audio (TTS Port 8001)
            <span className={`nnk-tts-dot ${tts.serverStatus}`} title={`Server: ${tts.serverStatus}`} />
          </span>

          <div className="nnk-audio-controls-right">
            <select
              className="nnk-voice-select"
              value={tts.selectedVoice}
              onChange={(e) => tts.setSelectedVoice(e.target.value)}
              aria-label="Select Japanese voice"
            >
              {tts.voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label || v.id}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="nnk-speed-slider-row">
          <span className="nnk-speed-label">
            Speed: <strong>{Number(tts.speed).toFixed(2)}x</strong>
          </span>
          <input
            type="range"
            className="nnk-speed-slider"
            min={0.6}
            max={1.5}
            step={0.05}
            value={tts.speed}
            onChange={(e) => tts.setSpeed(parseFloat(e.target.value))}
          />
        </div>

        <div className="nnk-audio-actions">
          {!isBusy ? (
            <>
              <button
                type="button"
                className="nnk-btn nnk-btn--audio"
                onClick={() => handleStartTTS(targetPassage)}
              >
                {cachedUrl ? "↻ Regenerate Audio" : "▶ Generate & Stream Audio"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="nnk-btn nnk-btn--audio"
                onClick={tts.isPaused ? tts.resume : tts.pause}
              >
                {tts.isPaused ? "▶ Resume" : "⏸ Pause"}
              </button>
              <button
                type="button"
                className="nnk-btn nnk-btn--ghost nnk-btn--sm"
                onClick={handleStopTTS}
              >
                ⏹ Stop
              </button>
            </>
          )}

          {targetPassage?.japanese_tagged && (
            <button
              type="button"
              className="nnk-btn nnk-btn--ghost nnk-btn--sm"
              onClick={() => setShowTaggedScript((v) => !v)}
            >
              {showTaggedScript ? "Hide Tags" : "View TTS Tags"}
            </button>
          )}
        </div>

        {isTarget && (tts.totalSentences > 0 || tts.isConnecting) && !cachedUrl && (
          <div className="nnk-tts-progress-wrap">
            <div className="nnk-tts-progress-meta">
              <span>
                {tts.status === "connecting"
                  ? "Connecting to TTS server…"
                  : tts.status === "paused"
                    ? "Paused"
                    : tts.status === "complete"
                      ? "Completed"
                      : tts.status === "playing"
                        ? "Finishing playback…"
                        : "Streaming PCM audio…"}
              </span>
              {tts.totalSentences > 0 && (
                <span>
                  {tts.completedSentences} / {tts.totalSentences} sentences
                </span>
              )}
            </div>
            {tts.totalSentences > 0 && (
              <div className="nnk-tts-progress-bar">
                <div
                  className="nnk-tts-progress-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>
        )}

        {cachedUrl && !isBusy && (
          <div className="nnk-tts-progress-wrap">
            <span className="nnk-audio-status">
              ✓ Audio saved — replay anytime without regenerating
            </span>
            <audio
              className="nnk-audio-player"
              src={cachedUrl}
              controls
            />
          </div>
        )}

        {isTarget && tts.error && (
          <div className="nnk-audio-error">⚠️ {tts.error}</div>
        )}

        {showTaggedScript && targetPassage?.japanese_tagged && (
          <pre className="nnk-tagged-pre">{targetPassage.japanese_tagged}</pre>
        )}
      </div>
    );
  };

  const selectedHistoryItem = savedPassages.find((p) => p.id === selectedHistoryId) || null;
  const hasSelection =
    studySelection.vocabItems.length > 0 || studySelection.grammarItems.length > 0;

  return (
    <div className="nnk-section">
      {/* Banner */}
      <div className="nnk-banner">
        <p className="nnk-banner__jp">日本語で</p>
        <p className="nnk-banner__en">
          Daily Realistic English → Japanese Translation with Streaming TTS Audio
        </p>
      </div>

      {/* Selected Vocab & Grammar Summary Bar */}
      <div className="nnk-selection-bar">
        <div className="nnk-selection-info">
          <span className="nnk-selection-label">
            {hasSelection
              ? `Using ${studySelection.vocabItems.length} selected vocab & ${studySelection.grammarItems.length} grammar patterns`
              : "Using all learned vocab & grammar (no custom selection saved yet)"}
          </span>
        </div>
        {typeof onOpenSelector === "function" && (
          <button
            type="button"
            className="nnk-btn nnk-btn--ghost nnk-btn--sm"
            onClick={onOpenSelector}
          >
            ✎ Select Vocab &amp; Grammar
          </button>
        )}
      </div>

      {/* Date & Control chip row */}
      <div className="nnk-date-row">
        <span className="nnk-date-chip">📅 {todayLabel()}</span>
        {passage && !passage.error && (
          <span
            className={`nnk-cache-badge ${
              passage.cached
                ? "nnk-cache-badge--cached"
                : "nnk-cache-badge--new"
            }`}
          >
            {passage.cached ? "✓ Saved in Firebase" : "✨ Saved New Passage"}
          </span>
        )}
        <button
          className="nnk-refresh-btn"
          onClick={() => loadPassage(true)}
          disabled={loading}
          title="Generate a new English + tagged Japanese passage in one call and save it to Firebase"
        >
          ↻ New Passage
        </button>
        <button
          className="nnk-btn nnk-btn--ghost nnk-history-toggle-btn"
          onClick={() => setShowHistory((v) => !v)}
          disabled={savedPassages.length === 0}
          title="Retrieve any saved daily passage from Firebase"
        >
          📜 Saved Passages ({savedPassages.length})
        </button>
      </div>

      {/* Saved Passages History Panel */}
      {showHistory && savedPassages.length > 0 && (
        <div className="nnk-card nnk-history-panel">
          <div className="nnk-card__label">
            <span className="nnk-label-icon">📜</span>
            <span>Saved Passages from Firebase ({savedPassages.length})</span>
            <button
              className="nnk-history-close-btn"
              onClick={() => {
                setShowHistory(false);
                setSelectedHistoryId(null);
              }}
              title="Close history"
            >
              ✕
            </button>
          </div>

          <div className="nnk-history-list">
            {savedPassages.map((p) => (
              <div
                key={p.id}
                className={`nnk-history-item ${
                  selectedHistoryId === p.id ? "nnk-history-item--active" : ""
                }`}
                onClick={() =>
                  setSelectedHistoryId(selectedHistoryId === p.id ? null : p.id)
                }
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    setSelectedHistoryId(selectedHistoryId === p.id ? null : p.id);
                  }
                }}
              >
                <span className="nnk-history-date">{p.date}</span>
                <span className="nnk-history-level">{p.level || "N5"}</span>
                <span className="nnk-history-preview">
                  {p.title ? `${p.title} — ` : ""}
                  {p.english
                    ? p.english.slice(0, 65) + (p.english.length > 65 ? "…" : "")
                    : "—"}
                </span>
                <button
                  type="button"
                  className="nnk-history-load-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleLoadSavedPassage(p);
                  }}
                >
                  Open
                </button>
                <button
                  type="button"
                  className="nnk-history-del-btn"
                  onClick={(e) => handleDeleteSavedPassage(e, p)}
                  title="Delete saved passage"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>

          {selectedHistoryItem && (
            <div className="nnk-history-detail">
              <div className="nnk-history-detail__label">
                <span className="nnk-label-icon">🇬🇧</span>
                <span>
                  {selectedHistoryItem.title || "English Passage"} ({selectedHistoryItem.date})
                </span>
                <span className="nnk-level-tag">{selectedHistoryItem.level || "N5"}</span>
              </div>
              <div className="nnk-passage-body">
                {renderParagraphs(selectedHistoryItem.english, "nnk-passage-p")}
              </div>
              <div className="nnk-history-detail__label" style={{ marginTop: 12 }}>
                <span className="nnk-label-icon">🇯🇵</span>
                <span>Reference Japanese Translation</span>
              </div>
              <div className="nnk-compare-body nnk-ref-body">
                {renderHighlightedJapanese(selectedHistoryItem)}
              </div>
              {renderAudioControls(selectedHistoryItem)}
            </div>
          )}
        </div>
      )}

      {/* Loading state */}
      {loading && (
        <div className="nnk-card nnk-loading-card">
          <div className="nnk-spinner" />
          <p>
            Generating your English passage and expressive tagged Japanese
            translation from your selected vocab &amp; grammar…
          </p>
        </div>
      )}

      {/* Error */}
      {!loading && passage?.error && (
        <div className="nnk-card nnk-card--error">
          ⚠️ {passage.error}
          <button
            className="nnk-btn nnk-btn--ghost"
            onClick={() => loadPassage(false)}
            style={{ marginTop: 10 }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Main content */}
      {!loading && passage && !passage.error && (
        <>
          {/* English passage */}
          <div className="nnk-card">
            <div className="nnk-card__label">
              <span className="nnk-label-icon">🇬🇧</span>
              <span>
                {passage.title
                  ? passage.title
                  : "English Passage — Read carefully, then translate into Japanese"}
              </span>
              <span className="nnk-level-tag">{passage.level}</span>
            </div>
            {passage.scenario && (
              <div className="nnk-scenario-tag">Scenario: {passage.scenario}</div>
            )}
            <div className="nnk-passage-body">
              {renderParagraphs(passage.english, "nnk-passage-p")}
            </div>
          </div>

          {/* Grammar & Vocab Hints */}
          <div className="nnk-card">
            <div className="nnk-hints-header-row">
              <button
                className="nnk-hints-toggle"
                onClick={() => setShowGrammarHints((v) => !v)}
              >
                <span>
                  💡 Target Grammar Hints (
                  {(passage.grammar_hints || []).length} patterns)
                </span>
                <span
                  className={`nnk-chevron ${
                    showGrammarHints ? "nnk-chevron--open" : ""
                  }`}
                >
                  ▾
                </span>
              </button>

              <button
                className="nnk-hints-toggle"
                onClick={() => setShowVocabHints((v) => !v)}
              >
                <span>
                  📚 Target Vocab Hints (
                  {(passage.vocab_hints || []).length} words)
                </span>
                <span
                  className={`nnk-chevron ${
                    showVocabHints ? "nnk-chevron--open" : ""
                  }`}
                >
                  ▾
                </span>
              </button>
            </div>

            {showGrammarHints && (
              <div className="nnk-hints-grid">
                {(passage.grammar_hints || []).map((h, i) => (
                  <div key={i} className="nnk-hint-chip">
                    <span className="nnk-hint-pattern">{h.pattern}</span>
                    <span className="nnk-hint-meaning">{h.meaning}</span>
                  </div>
                ))}
              </div>
            )}

            {showVocabHints && (
              <div className="nnk-hints-grid">
                {(passage.vocab_hints || []).map((v, i) => (
                  <div key={i} className="nnk-hint-chip nnk-hint-chip--vocab">
                    <span className="nnk-hint-pattern">
                      {v.kanji || v.word}
                      {v.kanji && v.word && v.kanji !== v.word && (
                        <span className="nnk-hint-reading"> ({v.word})</span>
                      )}
                    </span>
                    <span className="nnk-hint-meaning">{v.meaning}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Answer textarea */}
          {!checked && (
            <div className="nnk-card">
              <div className="nnk-card__label">
                <span className="nnk-label-icon">🇯🇵</span>
                <span>Your Japanese Translation</span>
                <span className="nnk-char-count">{charCount} characters</span>
              </div>
              <textarea
                className="nnk-textarea"
                placeholder="ここに日本語の翻訳を書いてください（段落ごとに改行してください）…"
                value={answer}
                onChange={handleAnswerChange}
                rows={9}
                spellCheck={false}
              />
              <div className="nnk-action-row">
                <button
                  className="nnk-btn nnk-btn--primary"
                  onClick={handleCheck}
                  disabled={!answer.trim()}
                >
                  ✓ Check My Translation
                </button>
                <button
                  className="nnk-btn nnk-btn--ghost"
                  onClick={handleReset}
                  disabled={!answer}
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Side-by-side comparison after checking */}
          {checked && (
            <>
              <div className="nnk-compare-grid">
                <div className="nnk-card nnk-compare-card nnk-compare-card--user">
                  <div className="nnk-card__label">
                    <span className="nnk-label-icon">✏️</span>
                    <span>Your Translation</span>
                  </div>
                  <div className="nnk-compare-body">
                    {renderParagraphs(answer, "nnk-compare-p")}
                  </div>
                </div>

                <div className="nnk-card nnk-compare-card nnk-compare-card--ref">
                  <div className="nnk-card__label">
                    <span className="nnk-label-icon">📖</span>
                    <span>Reference Translation</span>
                  </div>
                  <div className="nnk-compare-body nnk-ref-body">
                    {renderHighlightedJapanese(passage)}
                  </div>
                  {renderAudioControls(passage)}
                </div>
              </div>

              <div className="nnk-card">
                {(passage.grammar_used || []).length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div className="nnk-card__label" style={{ marginBottom: 8 }}>
                      <span className="nnk-label-icon">⛩️</span>
                      <span>Grammar Patterns Used</span>
                    </div>
                    <div className="nnk-used-list">
                      {passage.grammar_used.map((p, i) => (
                        <span key={i} className="nnk-used-chip">
                          {p}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {(passage.vocab_used || []).length > 0 && (
                  <div>
                    <div className="nnk-card__label" style={{ marginBottom: 8 }}>
                      <span className="nnk-label-icon">📚</span>
                      <span>Vocabulary Used</span>
                    </div>
                    <div className="nnk-used-list">
                      {passage.vocab_used.map((v, i) => (
                        <span
                          key={i}
                          className="nnk-used-chip nnk-used-chip--vocab"
                        >
                          {v}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="nnk-card nnk-action-card">
                <p className="nnk-self-assess-label">
                  Compare your translation with the reference and click{" "}
                  <strong>Generate &amp; Stream Audio</strong> to hear continuous
                  multi-voice Japanese playback with real-time sentence highlighting.
                </p>
                <div className="nnk-action-row">
                  <button
                    className="nnk-btn nnk-btn--primary"
                    onClick={handleReset}
                  >
                    ↺ Try Again
                  </button>
                  <button
                    className="nnk-btn nnk-btn--ghost"
                    onClick={() => setChecked(false)}
                  >
                    Edit My Answer
                  </button>
                  <button
                    className="nnk-btn nnk-btn--ghost"
                    onClick={() => loadPassage(true)}
                  >
                    ↻ Try a New Passage
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
