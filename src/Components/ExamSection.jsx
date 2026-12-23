import React, { useState, useEffect, useMemo, useCallback } from "react";
import "./ExamSection.css";
import grammarCatalog from "./Grammar.json";
import db from "./firebase";
import { ref, get, set, onValue } from "firebase/database";
import { recordLearningActivity } from "../utils/activityTracker";

const API = (process.env.REACT_APP_API_URL || "https://nihongono-practice.onrender.com").replace(/\/+$/, "");

export default function ExamSection({ user }) {
  const userId = user ?? 0;

  // Grammar loaded from Firebase
  const [learnedIds, setLearnedIds] = useState([]);
  const [customPatterns, setCustomPatterns] = useState([]);
  const [loadingGrammar, setLoadingGrammar] = useState(true);

  // Quiz configuration
  const [patternScope, setPatternScope] = useState("n4_learned"); // 'n4_learned' | 'n4_all' | 'all_learned'
  const [numQuestions, setNumQuestions] = useState(5);

  // Quiz runtime state
  const [quiz, setQuiz] = useState(null); // { title, level, patterns_count, questions: [] }
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState({}); // { [questionIdx]: chosenOptionIdx }
  const [showReading, setShowReading] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [quizFinished, setQuizFinished] = useState(false);

  // Past exam history from Firebase
  const [examHistory, setExamHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);

  // Load user's grammar patterns from Firebase
  useEffect(() => {
    let active = true;
    const loadGrammar = async () => {
      setLoadingGrammar(true);
      try {
        const [learnedSnap, customSnap] = await Promise.all([
          get(ref(db, `${userId}/grammar/GrammarLearned`)),
          get(ref(db, `${userId}/grammar/customPatterns`)),
        ]);
        if (!active) return;
        const lIds = learnedSnap.exists() ? learnedSnap.val() || [] : [];
        const cList = customSnap.exists() ? customSnap.val() || [] : [];
        setLearnedIds(Array.isArray(lIds) ? lIds : Object.values(lIds));
        setCustomPatterns(Array.isArray(cList) ? cList : Object.values(cList));
      } catch (err) {
        console.error("Failed to load grammar from Firebase:", err);
        if (active) {
          setLearnedIds([]);
          setCustomPatterns([]);
        }
      } finally {
        if (active) setLoadingGrammar(false);
      }
    };
    loadGrammar();
    return () => {
      active = false;
    };
  }, [userId]);

  // Subscribe to past exam history in Firebase
  useEffect(() => {
    const historyRef = ref(db, `${userId}/examHistory`);
    const unsub = onValue(
      historyRef,
      (snapshot) => {
        if (snapshot.exists()) {
          const val = snapshot.val() || {};
          const list = Object.entries(val)
            .filter(([, item]) => item && typeof item === "object")
            .map(([id, item]) => ({ ...item, id }))
            .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
          setExamHistory(list);
        } else {
          setExamHistory([]);
        }
      },
      () => setExamHistory([])
    );
    return () => unsub();
  }, [userId]);

  // Merge static Grammar.json with Firebase customPatterns
  const allPatterns = useMemo(() => {
    const learnedSet = new Set(learnedIds);
    const merged = [
      ...grammarCatalog.map((g) => ({
        ...g,
        isLearned: learnedSet.has(g.id),
      })),
      ...customPatterns
        .filter((c) => c && typeof c === "object" && c.pattern)
        .map((c) => ({
          ...c,
          level: String(c.level || "N4").toUpperCase(),
          isLearned: true,
        })),
    ];
    return merged;
  }, [learnedIds, customPatterns]);

  const n4LearnedPatterns = useMemo(
    () => allPatterns.filter((p) => String(p.level || "").toUpperCase() === "N4" && p.isLearned),
    [allPatterns]
  );

  const n4AllPatterns = useMemo(
    () => allPatterns.filter((p) => String(p.level || "").toUpperCase() === "N4"),
    [allPatterns]
  );

  const allLearnedPatterns = useMemo(
    () => allPatterns.filter((p) => p.isLearned),
    [allPatterns]
  );

  // Auto-fallback to n4_all if user has no learned N4 patterns yet
  useEffect(() => {
    if (!loadingGrammar && patternScope === "n4_learned" && n4LearnedPatterns.length === 0 && n4AllPatterns.length > 0) {
      setPatternScope("n4_all");
    }
  }, [loadingGrammar, patternScope, n4LearnedPatterns.length, n4AllPatterns.length]);

  const activePatterns = useMemo(() => {
    if (patternScope === "n4_learned") return n4LearnedPatterns;
    if (patternScope === "n4_all") return n4AllPatterns;
    return allLearnedPatterns;
  }, [patternScope, n4LearnedPatterns, n4AllPatterns, allLearnedPatterns]);

  const handleGenerateQuiz = useCallback(async () => {
    if (activePatterns.length === 0) {
      setError("No grammar patterns found for the selected scope. Add or mark patterns in the Grammar section first.");
      return;
    }

    setGenerating(true);
    setError("");
    setQuiz(null);
    setCurrentIdx(0);
    setAnswers({});
    setQuizFinished(false);
    setShowReading(false);
    setShowHint(false);

    try {
      const res = await fetch(`${API}/api/exam/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: userId,
          level: "N4",
          num_questions: numQuestions,
          grammar_patterns: activePatterns.map((p) => ({
            id: p.id || "",
            pattern: p.pattern || "",
            meaning: p.meaning || "",
            usage: p.usage || "",
            level: p.level || "N4",
          })),
        }),
      });
      const data = await res.json();
      if (res.ok && data.status === "success" && Array.isArray(data.questions) && data.questions.length > 0) {
        setQuiz(data);
      } else {
        setError(data.error || "Could not generate quiz questions. Please try again.");
      }
    } catch (err) {
      setError("Cannot reach the AI backend server. Please verify the backend is running.");
    } finally {
      setGenerating(false);
    }
  }, [activePatterns, numQuestions, userId]);

  const currentQuestion = quiz?.questions?.[currentIdx] || null;
  const currentChoice = answers[currentIdx];
  const isCurrentAnswered = currentChoice !== undefined;

  const score = useMemo(() => {
    if (!quiz?.questions) return 0;
    return quiz.questions.reduce((acc, q, idx) => {
      return acc + (answers[idx] === q.correct_option ? 1 : 0);
    }, 0);
  }, [quiz, answers]);

  const handleSelectOption = (optionIdx) => {
    if (!currentQuestion || isCurrentAnswered) return;
    setAnswers((prev) => ({ ...prev, [currentIdx]: optionIdx }));

    const isCorrect = optionIdx === currentQuestion.correct_option;
    recordLearningActivity(userId, {
      section: "exam",
      action: "n4_exam_answer",
      itemId: currentQuestion.grammar_pattern || currentQuestion.id || `q_${currentIdx}`,
      effort: 2,
      metadata: { level: "N4", isCorrect, pattern: currentQuestion.grammar_pattern },
    }).catch(() => {});
  };

  const handleNextOrFinish = async () => {
    if (!quiz?.questions) return;
    if (currentIdx + 1 < quiz.questions.length) {
      setCurrentIdx((i) => i + 1);
      setShowReading(false);
      setShowHint(false);
    } else {
      setQuizFinished(true);
      const total = quiz.questions.length;
      const finalScore = quiz.questions.reduce(
        (acc, q, idx) => acc + (answers[idx] === q.correct_option ? 1 : 0),
        0
      );
      const resultId = `exam_${Date.now()}`;
      const record = {
        id: resultId,
        createdAt: Date.now(),
        date: new Date().toLocaleDateString("en-IN", {
          year: "numeric",
          month: "short",
          day: "numeric",
        }),
        level: "N4",
        scope: patternScope,
        score: finalScore,
        total,
        percentage: Math.round((finalScore / Math.max(1, total)) * 100),
        patterns: Array.from(
          new Set(quiz.questions.map((q) => q.grammar_pattern).filter(Boolean))
        ),
      };
      try {
        await set(ref(db, `${userId}/examHistory/${resultId}`), record);
      } catch (err) {
        console.error("Failed to save exam result to Firebase:", err);
      }
    }
  };

  const handleRetryQuiz = () => {
    setAnswers({});
    setCurrentIdx(0);
    setQuizFinished(false);
    setShowReading(false);
    setShowHint(false);
  };

  const missedQuestions = useMemo(() => {
    if (!quiz?.questions) return [];
    return quiz.questions
      .map((q, idx) => ({ ...q, idx, chosen: answers[idx] }))
      .filter((q) => q.chosen !== q.correct_option);
  }, [quiz, answers]);

  return (
    <div className="exam-section">
      {/* Hero Banner */}
      <div className="exam-banner">
        <h2 className="exam-banner__jp">試験</h2>
        <p className="exam-banner__sub">
          AI-Generated JLPT N4 Grammar Quiz — Built from Your Firebase Grammar Patterns
        </p>
      </div>

      {/* Config Card */}
      <div className="exam-card">
        <div className="exam-config-top">
          <div className="exam-config-group">
            <span className="exam-label">Grammar Source</span>
            <div className="exam-pill-row">
              <button
                type="button"
                className={`exam-pill ${patternScope === "n4_learned" ? "active" : ""}`}
                onClick={() => setPatternScope("n4_learned")}
              >
                Learned N4 ({n4LearnedPatterns.length})
              </button>
              <button
                type="button"
                className={`exam-pill ${patternScope === "n4_all" ? "active" : ""}`}
                onClick={() => setPatternScope("n4_all")}
              >
                All N4 ({n4AllPatterns.length})
              </button>
              <button
                type="button"
                className={`exam-pill ${patternScope === "all_learned" ? "active" : ""}`}
                onClick={() => setPatternScope("all_learned")}
              >
                All Learned ({allLearnedPatterns.length})
              </button>
            </div>
          </div>

          <div className="exam-config-group">
            <span className="exam-label">Questions</span>
            <div className="exam-pill-row">
              {[5, 10, 15].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  className={`exam-pill ${numQuestions === cnt ? "active" : ""}`}
                  onClick={() => setNumQuestions(cnt)}
                >
                  {cnt} Qs
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="exam-config-actions">
          <button
            type="button"
            className="exam-btn exam-btn--primary"
            onClick={handleGenerateQuiz}
            disabled={generating || loadingGrammar || activePatterns.length === 0}
          >
            {generating ? (
              <>
                <span className="exam-spinner exam-spinner--sm" />
                Generating N4 Quiz…
              </>
            ) : quiz ? (
              "✨ Generate New N4 Quiz"
            ) : (
              "✨ Generate N4 Quiz"
            )}
          </button>

          <button
            type="button"
            className="exam-btn exam-btn--ghost"
            onClick={() => setShowHistory((v) => !v)}
            disabled={examHistory.length === 0}
          >
            📊 Past Scores ({examHistory.length})
          </button>
        </div>

        {loadingGrammar && (
          <p className="exam-meta-note">Loading grammar patterns from Firebase…</p>
        )}
        {!loadingGrammar && activePatterns.length === 0 && (
          <p className="exam-meta-note exam-meta-note--warn">
            No patterns found in this scope yet. Switch to &quot;All N4&quot; or add grammar patterns in the Grammar tab.
          </p>
        )}
      </div>

      {/* Past Exam Results */}
      {showHistory && examHistory.length > 0 && (
        <div className="exam-card">
          <div className="exam-card-header">
            <span className="exam-card-title">📊 Past Exam Scores</span>
            <button
              type="button"
              className="exam-close-btn"
              onClick={() => setShowHistory(false)}
            >
              ✕
            </button>
          </div>
          <div className="exam-history-list">
            {examHistory.slice(0, 12).map((h) => (
              <div key={h.id} className="exam-history-row">
                <div className="exam-history-main">
                  <span className="exam-history-date">{h.date}</span>
                  <span className="exam-history-score">
                    {h.score} / {h.total} ({h.percentage}%)
                  </span>
                </div>
                {Array.isArray(h.patterns) && h.patterns.length > 0 && (
                  <div className="exam-history-patterns">
                    {h.patterns.slice(0, 5).map((p, i) => (
                      <span key={i} className="exam-pattern-chip">{p}</span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="exam-card exam-card--error">
          ⚠️ {error}
        </div>
      )}

      {/* Loading AI generation */}
      {generating && (
        <div className="exam-card exam-loading-card">
          <div className="exam-spinner" />
          <p>
            Asking AI to generate {numQuestions} JLPT N4 grammar questions from{" "}
            <strong>{activePatterns.length}</strong> Firebase grammar patterns…
          </p>
        </div>
      )}

      {/* Active Quiz Question */}
      {!generating && quiz && !quizFinished && currentQuestion && (
        <div className="exam-card exam-question-card">
          <div className="exam-progress-top">
            <span className="exam-progress-label">
              Question <strong>{currentIdx + 1}</strong> of {quiz.questions.length}
            </span>
            <span className="exam-score-badge">
              Score: {score} / {Object.keys(answers).length}
            </span>
          </div>
          <div className="exam-progress-bar">
            <div
              className="exam-progress-fill"
              style={{ width: `${((currentIdx + 1) / quiz.questions.length) * 100}%` }}
            />
          </div>

          <div className="exam-question-prompt">
            <p className="exam-question-jp">{currentQuestion.question_jp}</p>

            <div className="exam-hint-toggles">
              {currentQuestion.reading && (
                <button
                  type="button"
                  className="exam-hint-btn"
                  onClick={() => setShowReading((v) => !v)}
                >
                  {showReading ? "Hide Reading" : "Show Reading"}
                </button>
              )}
              {currentQuestion.english_hint && (
                <button
                  type="button"
                  className="exam-hint-btn"
                  onClick={() => setShowHint((v) => !v)}
                >
                  {showHint ? "Hide Meaning" : "Show Meaning"}
                </button>
              )}
            </div>

            {showReading && currentQuestion.reading && (
              <p className="exam-reading">{currentQuestion.reading}</p>
            )}
            {showHint && currentQuestion.english_hint && (
              <p className="exam-meaning-hint">{currentQuestion.english_hint}</p>
            )}
          </div>

          <div className="exam-options-grid">
            {currentQuestion.options.map((opt, idx) => {
              let cls = "exam-option";
              if (isCurrentAnswered) {
                if (idx === currentQuestion.correct_option) cls += " correct";
                else if (idx === currentChoice) cls += " wrong";
                else cls += " dim";
              }
              return (
                <button
                  key={`${currentIdx}-${idx}`}
                  type="button"
                  className={cls}
                  onClick={() => handleSelectOption(idx)}
                  disabled={isCurrentAnswered}
                >
                  <span className="exam-option-badge">{String.fromCharCode(65 + idx)}</span>
                  <span className="exam-option-text">{opt}</span>
                  {isCurrentAnswered && idx === currentQuestion.correct_option && (
                    <span className="exam-option-mark">✓</span>
                  )}
                  {isCurrentAnswered && idx === currentChoice && idx !== currentQuestion.correct_option && (
                    <span className="exam-option-mark">✗</span>
                  )}
                </button>
              );
            })}
          </div>

          {isCurrentAnswered && (
            <div
              className={`exam-feedback ${
                currentChoice === currentQuestion.correct_option ? "correct" : "wrong"
              }`}
            >
              <div className="exam-feedback-title">
                {currentChoice === currentQuestion.correct_option
                  ? "🎉 Correct!"
                  : "❌ Not quite"}
                {currentQuestion.grammar_pattern && (
                  <span className="exam-grammar-tag">
                    {currentQuestion.grammar_pattern}
                    {currentQuestion.grammar_meaning ? ` — ${currentQuestion.grammar_meaning}` : ""}
                  </span>
                )}
              </div>
              {currentQuestion.explanation && (
                <p className="exam-feedback-text">{currentQuestion.explanation}</p>
              )}
              <button
                type="button"
                className="exam-btn exam-btn--primary"
                onClick={handleNextOrFinish}
              >
                {currentIdx + 1 < quiz.questions.length ? "Next Question →" : "View Results"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Quiz Results Summary */}
      {!generating && quiz && quizFinished && (
        <div className="exam-card exam-summary-card">
          <h3 className="exam-summary-title">試験完了 — Exam Complete!</h3>
          <div className="exam-summary-score">
            {score} / {quiz.questions.length}
            <span className="exam-summary-pct">
              ({Math.round((score / Math.max(1, quiz.questions.length)) * 100)}%)
            </span>
          </div>

          {missedQuestions.length === 0 ? (
            <p className="exam-summary-perfect">
              Perfect score! You answered every N4 grammar question correctly.
            </p>
          ) : (
            <div className="exam-missed-list">
              <div className="exam-card-title">Review Missed Questions ({missedQuestions.length})</div>
              {missedQuestions.map((q) => (
                <div key={q.idx} className="exam-missed-item">
                  <div className="exam-missed-jp">{q.question_jp}</div>
                  <div className="exam-missed-meta">
                    <span className="exam-grammar-tag">{q.grammar_pattern}</span>
                    <span>Correct: <strong>{q.options[q.correct_option]}</strong></span>
                    <span>Your choice: {q.options[q.chosen]}</span>
                  </div>
                  {q.explanation && <p className="exam-missed-exp">{q.explanation}</p>}
                </div>
              ))}
            </div>
          )}

          <div className="exam-config-actions" style={{ marginTop: 12 }}>
            <button type="button" className="exam-btn exam-btn--ghost" onClick={handleRetryQuiz}>
              ↺ Retry This Quiz
            </button>
            <button type="button" className="exam-btn exam-btn--primary" onClick={handleGenerateQuiz}>
              ✨ Generate New N4 Quiz
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
