import React, { useState, useEffect, useCallback, useRef } from "react";
import "./NihongoNakaNi.css";
import db from "./firebase";
import { ref, onValue, set, remove } from "firebase/database";
import { recordLearningActivity } from "../utils/activityTracker";

const API = (process.env.REACT_APP_API_URL || "https://nihongono-practice.onrender.com").replace(/\/+$/, "");
const KOKORO_TTS_ENDPOINT =
  process.env.REACT_APP_KOKORO_URL || "http://100.74.128.71:8880/v1/audio/speech";

const KOKORO_VOICES = [
  { id: "jf_alpha", label: "jf_alpha (Default Female)" },
  { id: "jf_gongitsune", label: "jf_gongitsune (Female)" },
  { id: "jf_nezumi", label: "jf_nezumi (Female)" },
  { id: "jf_tebukuro", label: "jf_tebukuro (Female)" },
  { id: "jm_kumo", label: "jm_kumo (Male)" },
];

export default function NihongoNakaNi({ user, selectedLevel }) {
  const [passage, setPassage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState("");
  const [checked, setChecked] = useState(false);
  const [showGrammarHints, setShowGrammarHints] = useState(false);
  const [showVocabHints, setShowVocabHints] = useState(false);
  const [charCount, setCharCount] = useState(0);

  // Saved passage history from Firebase
  const [savedPassages, setSavedPassages] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedHistoryId, setSelectedHistoryId] = useState(null);

  // Kokoro-FastAPI Real-Time Streaming Audio state
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioStreaming, setAudioStreaming] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [audioSrc, setAudioSrc] = useState("");
  const [audioRate, setAudioRate] = useState(0.85);
  const [selectedVoice, setSelectedVoice] = useState("jf_alpha");
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [browserSpeaking, setBrowserSpeaking] = useState(false);
  const audioElRef = useRef(null);
  const objectUrlRef = useRef(null);
  const abortControllerRef = useRef(null);
  const streamTargetIdRef = useRef(null);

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

  const stopAudio = useCallback(() => {
    // Cancel any in-progress streaming fetch immediately
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setAudioLoading(false);
    setAudioStreaming(false);

    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
    }
    setAudioPlaying(false);

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setAudioSrc("");

    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setBrowserSpeaking(false);
  }, []);

  // Clean up streams and object URL on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Sync audio playback rate
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = audioRate;
    }
  }, [audioRate]);

  // Reset audio when active passage changes
  useEffect(() => {
    stopAudio();
    setAudioError("");
    streamTargetIdRef.current = passage?.id || null;
  }, [passage?.id, stopAudio]);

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
      const record = {
        id: passageId,
        date: todayKey,
        createdAt: Date.now(),
        title: data.title || "",
        scenario: data.scenario || "",
        level: data.level || selectedLevel || "N5",
        english: data.english || "",
        japanese: data.japanese || "",
        grammar_used: data.grammar_used || [],
        vocab_used: data.vocab_used || [],
        grammar_hints: data.grammar_hints || [],
        vocab_hints: data.vocab_hints || [],
        audio_url: data.audio_url || "",
      };

      await set(ref(db, `${userId}/nihongoNakaNi/passages/${passageId}`), record);
      return record;
    },
    [userId, selectedLevel]
  );

  // Fetch / generate a realistic passage from backend and save to Firebase
  const loadPassage = useCallback(
    async (force = false) => {
      stopAudio();
      setLoading(true);
      setChecked(false);
      setAnswer("");
      setCharCount(0);
      setSelectedHistoryId(null);
      setAudioError("");

      try {
        const res = await fetch(`${API}/api/nihongo-naka-ni/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            user_id: userId,
            level: selectedLevel || "N5",
            force: Boolean(force),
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
    [userId, selectedLevel, savePassageToFirebase, stopAudio]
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
    stopAudio();
    setPassage({ ...p, cached: true });
    setAnswer("");
    setChecked(false);
    setCharCount(0);
    setShowHistory(false);
    setSelectedHistoryId(null);
    setAudioError("");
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
    }).catch(() => { });
  };

  const handleReset = () => {
    setAnswer("");
    setChecked(false);
    setCharCount(0);
  };

  // Stream Japanese audio directly from self-hosted Kokoro-FastAPI (no API key)
  const handlePlayKokoroAudio = async (targetPassage) => {
    const jpText = (targetPassage?.japanese || "").trim();
    if (!jpText) return;

    // Cancel any existing stream and reset audio state
    stopAudio();
    setAudioError("");
    setAudioLoading(true);
    streamTargetIdRef.current = targetPassage?.id || null;

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch(KOKORO_TTS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "kokoro",
          input: jpText,
          voice: selectedVoice,
          lang_code: "j",
          response_format: "mp3",
          speed: audioRate,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Kokoro server responded with status ${response.status}`);
      }

      const canStreamMSE =
        typeof window !== "undefined" &&
        "MediaSource" in window &&
        window.MediaSource.isTypeSupported("audio/mpeg") &&
        response.body &&
        typeof response.body.getReader === "function";

      if (canStreamMSE) {
        const mediaSource = new window.MediaSource();
        const mseUrl = URL.createObjectURL(mediaSource);
        objectUrlRef.current = mseUrl;
        setAudioSrc(mseUrl);
        setAudioLoading(false);
        setAudioStreaming(true);

        mediaSource.addEventListener(
          "sourceopen",
          async () => {
            let sourceBuffer;
            try {
              sourceBuffer = mediaSource.addSourceBuffer("audio/mpeg");
            } catch (sbErr) {
              if (!controller.signal.aborted) {
                setAudioError("Browser failed to initialize MP3 stream buffer.");
                setAudioStreaming(false);
              }
              return;
            }

            const queue = [];
            let streamEnded = false;
            let playStarted = false;

            const finishStreamIfReady = () => {
              if (
                streamEnded &&
                queue.length === 0 &&
                !sourceBuffer.updating &&
                mediaSource.readyState === "open"
              ) {
                try {
                  mediaSource.endOfStream();
                } catch { }
                setAudioStreaming(false);
              }
            };

            const flushQueue = () => {
              if (controller.signal.aborted) return;
              if (
                !sourceBuffer.updating &&
                queue.length > 0 &&
                mediaSource.readyState === "open"
              ) {
                try {
                  sourceBuffer.appendBuffer(queue.shift());
                } catch { }
              } else {
                finishStreamIfReady();
              }
            };

            sourceBuffer.addEventListener("updateend", () => {
              if (!playStarted && audioElRef.current && !controller.signal.aborted) {
                playStarted = true;
                audioElRef.current.playbackRate = 1.0;
                audioElRef.current.play().catch(() => { });
              }
              flushQueue();
            });

            const reader = response.body.getReader();
            try {
              while (true) {
                if (controller.signal.aborted) {
                  try {
                    await reader.cancel();
                  } catch { }
                  break;
                }
                const { done, value } = await reader.read();
                if (done) {
                  streamEnded = true;
                  finishStreamIfReady();
                  break;
                }
                if (value && value.byteLength > 0) {
                  queue.push(value);
                  flushQueue();
                }
              }
            } catch (readErr) {
              if (readErr?.name !== "AbortError" && !controller.signal.aborted) {
                setAudioError("Audio stream interrupted. Please try again.");
                setAudioStreaming(false);
              }
            }
          },
          { once: true }
        );

        setTimeout(() => {
          if (audioElRef.current && !controller.signal.aborted) {
            audioElRef.current.play().catch(() => { });
          }
        }, 60);
      } else {
        // Fallback for browsers without MP3 MediaSource streaming (e.g. iOS Safari)
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const blobUrl = URL.createObjectURL(blob);
        objectUrlRef.current = blobUrl;
        setAudioSrc(blobUrl);
        setAudioLoading(false);
        setTimeout(() => {
          if (audioElRef.current && !controller.signal.aborted) {
            audioElRef.current.playbackRate = 1.0;
            audioElRef.current.play().catch(() => { });
          }
        }, 80);
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        return;
      }
      setAudioLoading(false);
      setAudioStreaming(false);
      setAudioError(
        `Could not connect to Kokoro server (${KOKORO_TTS_ENDPOINT}). Ensure it is reachable, CORS is enabled, and check HTTP/HTTPS mixed-content settings.`
      );
    }
  };

  // Optional browser speech fallback if LuvVoice key isn't configured yet
  const handleBrowserFallbackSpeak = (text) => {
    if (!window.speechSynthesis || !text) return;
    if (browserSpeaking) {
      window.speechSynthesis.cancel();
      setBrowserSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = "ja-JP";
    utt.rate = audioRate;
    const voices = window.speechSynthesis.getVoices() || [];
    const jpVoice =
      voices.find((v) => v.lang === "ja-JP" && v.localService) ||
      voices.find((v) => v.lang === "ja-JP") ||
      voices.find((v) => v.lang.startsWith("ja"));
    if (jpVoice) utt.voice = jpVoice;
    utt.onend = () => setBrowserSpeaking(false);
    utt.onerror = () => setBrowserSpeaking(false);
    setBrowserSpeaking(true);
    window.speechSynthesis.speak(utt);
  };

  const renderParagraphs = (text, className = "") => {
    if (!text) return null;
    return text.split("\n\n").map((para, idx) => (
      <p key={idx} className={className}>
        {para}
      </p>
    ));
  };

  const renderAudioControls = (targetPassage) => {
    const isCurrentAudioTarget =
      !targetPassage || targetPassage.id === streamTargetIdRef.current;
    const isBusy = audioLoading || audioStreaming || audioPlaying;

    return (
      <div className="nnk-audio-box">
        <div className="nnk-audio-header">
          <span className="nnk-audio-title">🔊 Reference Audio (Kokoro Streaming)</span>
          <div className="nnk-audio-controls-right">
            <select
              className="nnk-voice-select"
              value={selectedVoice}
              onChange={(e) => setSelectedVoice(e.target.value)}
              aria-label="Select Japanese voice"
            >
              {KOKORO_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
            <div className="nnk-audio-speed">
              {[0.85, 1.0].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`nnk-speed-chip ${audioRate === spd ? "active" : ""}`}
                  onClick={() => setAudioRate(spd)}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="nnk-audio-actions">
          <button
            type="button"
            className="nnk-btn nnk-btn--audio"
            onClick={() => handlePlayKokoroAudio(targetPassage)}
            disabled={audioLoading}
          >
            {audioLoading
              ? "Connecting to Kokoro…"
              : audioStreaming && isCurrentAudioTarget
                ? "↻ Restart Stream"
                : "▶ Play Japanese Audio"}
          </button>

          {isBusy && isCurrentAudioTarget && (
            <button
              type="button"
              className="nnk-btn nnk-btn--ghost nnk-btn--sm"
              onClick={stopAudio}
            >
              ⏹ Stop
            </button>
          )}

          <button
            type="button"
            className="nnk-btn nnk-btn--ghost nnk-btn--sm"
            onClick={() => handleBrowserFallbackSpeak(targetPassage?.japanese)}
            title="Fallback using your browser's built-in Japanese voice"
          >
            {browserSpeaking ? "⏹ Stop Voice" : "🔈 Browser Voice"}
          </button>
        </div>

        {audioError && isCurrentAudioTarget && (
          <div className="nnk-audio-error">
            ⚠️ {audioError}
          </div>
        )}

        {audioSrc && isCurrentAudioTarget && (
          <audio
            ref={audioElRef}
            className="nnk-audio-player"
            src={audioSrc}
            controls
            onPlay={() => setAudioPlaying(true)}
            onPause={() => setAudioPlaying(false)}
            onEnded={() => setAudioPlaying(false)}
          />
        )}
        {isCurrentAudioTarget && (audioStreaming || audioPlaying) && (
          <span className="nnk-audio-status">
            {audioStreaming ? "Streaming audio in real time…" : "Playing Japanese audio…"}
          </span>
        )}
      </div>
    );
  };

  const selectedHistoryItem = savedPassages.find((p) => p.id === selectedHistoryId) || null;

  return (
    <div className="nnk-section">
      {/* Banner */}
      <div className="nnk-banner">
        <p className="nnk-banner__jp">日本語で</p>
        <p className="nnk-banner__en">
          Daily Realistic English → Japanese Translation Practice
        </p>
      </div>

      {/* Date & Control chip row */}
      <div className="nnk-date-row">
        <span className="nnk-date-chip">📅 {todayLabel()}</span>
        {passage && !passage.error && (
          <span
            className={`nnk-cache-badge ${passage.cached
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
          title="Generate a fresh realistic passage and save it to Firebase"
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

      {/* Saved Passages History Panel (Firebase-backed) */}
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
                className={`nnk-history-item ${selectedHistoryId === p.id ? "nnk-history-item--active" : ""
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
                {renderParagraphs(selectedHistoryItem.japanese, "nnk-compare-p nnk-ref-p")}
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
            Creating a realistic English passage from your learned grammar and
            vocabulary, then saving it to Firebase…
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
                  💡 Learned Grammar Hints (
                  {(passage.grammar_hints || []).length} patterns)
                </span>
                <span
                  className={`nnk-chevron ${showGrammarHints ? "nnk-chevron--open" : ""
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
                  📚 Learned Vocab Hints (
                  {(passage.vocab_hints || []).length} words)
                </span>
                <span
                  className={`nnk-chevron ${showVocabHints ? "nnk-chevron--open" : ""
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
                {/* User's translation */}
                <div className="nnk-card nnk-compare-card nnk-compare-card--user">
                  <div className="nnk-card__label">
                    <span className="nnk-label-icon">✏️</span>
                    <span>Your Translation</span>
                  </div>
                  <div className="nnk-compare-body">
                    {renderParagraphs(answer, "nnk-compare-p")}
                  </div>
                </div>

                {/* Reference translation + LuvVoice Audio */}
                <div className="nnk-card nnk-compare-card nnk-compare-card--ref">
                  <div className="nnk-card__label">
                    <span className="nnk-label-icon">📖</span>
                    <span>Reference Translation</span>
                  </div>
                  <div className="nnk-compare-body nnk-ref-body">
                    {renderParagraphs(passage.japanese, "nnk-compare-p nnk-ref-p")}
                  </div>
                  {renderAudioControls(passage)}
                </div>
              </div>

              {/* Grammar patterns & vocabulary used */}
              <div className="nnk-card">
                {(passage.grammar_used || []).length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div className="nnk-card__label" style={{ marginBottom: 8 }}>
                      <span className="nnk-label-icon">⛩️</span>
                      <span>Learned Grammar Patterns Used</span>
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
                      <span>Learned Vocabulary Used</span>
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

              {/* Re-try / self-assess actions */}
              <div className="nnk-card nnk-action-card">
                <p className="nnk-self-assess-label">
                  Review how closely your structure matches the reference and listen
                  to the Kokoro Japanese audio to check natural rhythm and phrasing.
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
                    onClick={() => {
                      setChecked(false);
                    }}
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
