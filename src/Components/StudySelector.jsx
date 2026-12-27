import React, { useState, useEffect, useMemo } from "react";
import "./StudySelector.css";
import grammarCatalog from "./Grammar.json";
import db from "./firebase";
import { ref, onValue, set } from "firebase/database";

const vocabKeyOf = (w) =>
  [
    String(w?.word || "").trim(),
    String(w?.kanji || "").trim(),
    String(w?.meaning || "").trim().toLowerCase(),
  ].join("|");

export default function StudySelector({ user, selectedLevel = "N5", onGoToNihongode }) {
  const userId = user ?? 0;

  // Source data from Firebase
  const [savedVocab, setSavedVocab] = useState([]);
  const [vocabGroups, setVocabGroups] = useState([]);
  const [learnedGrammarIds, setLearnedGrammarIds] = useState([]);
  const [customGrammar, setCustomGrammar] = useState([]);

  // User selections
  const [selectedVocabKeys, setSelectedVocabKeys] = useState([]);
  const [selectedGrammarIds, setSelectedGrammarIds] = useState([]);

  // UI filters
  const [activePanel, setActivePanel] = useState("vocab"); // 'vocab' | 'grammar'
  const [vocabSearch, setVocabSearch] = useState("");
  const [vocabLevelFilter, setVocabLevelFilter] = useState("ALL");
  const [vocabGroupFilter, setVocabGroupFilter] = useState("ALL");
  const [grammarSearch, setGrammarSearch] = useState("");
  const [grammarSourceFilter, setGrammarSourceFilter] = useState("ALL"); // 'ALL' | 'CUSTOM' | 'LEARNED'
  const [grammarLevelFilter, setGrammarLevelFilter] = useState("ALL");

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");

  // Subscribe to vocab, grammar, and saved selection from Firebase
  useEffect(() => {
    const unsubVocab = onValue(ref(db, `${userId}/vocab/words`), (snap) => {
      if (snap.exists()) {
        const raw = snap.val();
        const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
        setSavedVocab(
          arr
            .filter((w) => w && typeof w === "object" && (w.word || w.kanji))
            .map((w) => ({
              ...w,
              _key: vocabKeyOf(w),
              level: String(w.level || selectedLevel || "N5").toUpperCase(),
            }))
        );
      } else {
        setSavedVocab([]);
      }
    });

    const unsubGrammar = onValue(ref(db, `${userId}/grammar`), (snap) => {
      if (snap.exists()) {
        const gd = snap.val() || {};
        const learned = gd.GrammarLearned || [];
        const custom = gd.customPatterns || [];
        setLearnedGrammarIds(Array.isArray(learned) ? learned : Object.values(learned));
        setCustomGrammar(
          (Array.isArray(custom) ? custom : Object.values(custom)).filter(
            (c) => c && typeof c === "object" && c.pattern
          )
        );
      } else {
        setLearnedGrammarIds([]);
        setCustomGrammar([]);
      }
    });

    const unsubSelection = onValue(ref(db, `${userId}/nihongoNakaNi/selection`), (snap) => {
      if (snap.exists()) {
        const sel = snap.val() || {};
        const vKeys = sel.vocabKeys || [];
        const gIds = sel.grammarIds || [];
        setSelectedVocabKeys(Array.isArray(vKeys) ? vKeys : Object.values(vKeys));
        setSelectedGrammarIds(Array.isArray(gIds) ? gIds : Object.values(gIds));
      } else {
        setSelectedVocabKeys([]);
        setSelectedGrammarIds([]);
      }
    });

    const unsubGroups = onValue(ref(db, `${userId}/vocab/groups`), (snap) => {
      if (snap.exists()) {
        const raw = snap.val() || {};
        const list = Object.entries(raw)
          .filter(([, g]) => g && typeof g === "object" && g.name)
          .map(([id, g]) => {
            const rawKeys = g.wordKeys;
            const wordKeys = Array.isArray(rawKeys)
              ? rawKeys.filter(Boolean)
              : rawKeys && typeof rawKeys === "object"
                ? Object.values(rawKeys).filter(Boolean)
                : [];
            return {
              id: g.id || id,
              name: String(g.name),
              wordKeys,
              createdAt: Number(g.createdAt || 0),
            };
          })
          .sort((a, b) => a.createdAt - b.createdAt);
        setVocabGroups(list);
      } else {
        setVocabGroups([]);
      }
    });

    return () => {
      unsubVocab();
      unsubGroups();
      unsubGrammar();
      unsubSelection();
    };
  }, [userId, selectedLevel]);

  // Combined grammar list (custom inserted + learned from Grammar.json)
  const availableGrammar = useMemo(() => {
    const learnedSet = new Set(learnedGrammarIds);
    const customItems = customGrammar.map((c, idx) => ({
      id: c.id || `custom-${idx}`,
      pattern: c.pattern,
      meaning: c.meaning || "",
      usage: c.usage || "",
      level: String(c.level || selectedLevel || "N5").toUpperCase(),
      isCustom: true,
    }));
    const learnedItems = grammarCatalog
      .filter((g) => learnedSet.has(g.id))
      .map((g) => ({
        id: g.id,
        pattern: g.pattern,
        meaning: g.meaning || "",
        usage: g.usage || "",
        level: String(g.level || "N5").toUpperCase(),
        isCustom: false,
      }));
    return [...customItems, ...learnedItems];
  }, [customGrammar, learnedGrammarIds, selectedLevel]);

  const activeVocabGroup = useMemo(() => {
    if (vocabGroupFilter === "ALL") return null;
    return vocabGroups.find((g) => g.id === vocabGroupFilter) || null;
  }, [vocabGroups, vocabGroupFilter]);

  useEffect(() => {
    if (vocabGroupFilter !== "ALL" && !vocabGroups.some((g) => g.id === vocabGroupFilter)) {
      setVocabGroupFilter("ALL");
    }
  }, [vocabGroups, vocabGroupFilter]);

  const getGroupWordCount = (group) => {
    if (!group || !Array.isArray(group.wordKeys)) return 0;
    const keySet = new Set(group.wordKeys);
    return savedVocab.filter((w) => keySet.has(w._key)).length;
  };

  const filteredVocab = useMemo(() => {
    const q = vocabSearch.trim().toLowerCase();
    const groupKeySet = activeVocabGroup ? new Set(activeVocabGroup.wordKeys || []) : null;
    return savedVocab.filter((w) => {
      if (groupKeySet && !groupKeySet.has(w._key)) return false;
      if (vocabLevelFilter !== "ALL" && w.level !== vocabLevelFilter) return false;
      if (q) {
        const matchWord = String(w.word || "").toLowerCase().includes(q);
        const matchKanji = String(w.kanji || "").toLowerCase().includes(q);
        const matchMeaning = String(w.meaning || "").toLowerCase().includes(q);
        if (!matchWord && !matchKanji && !matchMeaning) return false;
      }
      return true;
    });
  }, [savedVocab, vocabSearch, vocabLevelFilter, activeVocabGroup]);

  const filteredGrammar = useMemo(() => {
    const q = grammarSearch.trim().toLowerCase();
    return availableGrammar.filter((g) => {
      if (grammarSourceFilter === "CUSTOM" && !g.isCustom) return false;
      if (grammarSourceFilter === "LEARNED" && g.isCustom) return false;
      if (grammarLevelFilter !== "ALL" && g.level !== grammarLevelFilter) return false;
      if (q) {
        const matchP = String(g.pattern || "").toLowerCase().includes(q);
        const matchM = String(g.meaning || "").toLowerCase().includes(q);
        if (!matchP && !matchM) return false;
      }
      return true;
    });
  }, [availableGrammar, grammarSearch, grammarSourceFilter, grammarLevelFilter]);

  const toggleVocab = (key) => {
    setSaveMessage("");
    setSelectedVocabKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const toggleGrammar = (id) => {
    setSaveMessage("");
    setSelectedGrammarIds((prev) =>
      prev.includes(id) ? prev.filter((k) => k !== id) : [...prev, id]
    );
  };

  const handleSelectShownVocab = () => {
    setSaveMessage("");
    const keys = filteredVocab.map((w) => w._key);
    setSelectedVocabKeys((prev) => Array.from(new Set([...prev, ...keys])));
  };

  const handleClearShownVocab = () => {
    setSaveMessage("");
    const keySet = new Set(filteredVocab.map((w) => w._key));
    setSelectedVocabKeys((prev) => prev.filter((k) => !keySet.has(k)));
  };

  const handleSelectShownGrammar = () => {
    setSaveMessage("");
    const ids = filteredGrammar.map((g) => g.id);
    setSelectedGrammarIds((prev) => Array.from(new Set([...prev, ...ids])));
  };

  const handleClearShownGrammar = () => {
    setSaveMessage("");
    const idSet = new Set(filteredGrammar.map((g) => g.id));
    setSelectedGrammarIds((prev) => prev.filter((id) => !idSet.has(id)));
  };

  const handleSaveSelection = async () => {
    setSaving(true);
    setSaveMessage("");
    try {
      const vKeySet = new Set(selectedVocabKeys);
      const gIdSet = new Set(selectedGrammarIds);

      const vocabItems = savedVocab
        .filter((w) => vKeySet.has(w._key))
        .map((w) => ({
          word: w.word || "",
          kanji: w.kanji || w.word || "",
          meaning: w.meaning || "",
          level: w.level || "N5",
        }));

      const grammarItems = availableGrammar
        .filter((g) => gIdSet.has(g.id))
        .map((g) => ({
          id: g.id,
          pattern: g.pattern,
          meaning: g.meaning,
          level: g.level,
          isCustom: g.isCustom,
        }));

      await set(ref(db, `${userId}/nihongoNakaNi/selection`), {
        vocabKeys: vocabItems.map((w) => vocabKeyOf(w)),
        vocabItems,
        grammarIds: grammarItems.map((g) => g.id),
        grammarItems,
        updatedAt: Date.now(),
      });

      setSaveMessage(
        `Saved ${vocabItems.length} vocab & ${grammarItems.length} grammar pattern${grammarItems.length === 1 ? "" : "s"} for 日本語で.`
      );
    } catch (err) {
      console.error("Failed to save study selection:", err);
      setSaveMessage("Could not save selection. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const vocabSet = useMemo(() => new Set(selectedVocabKeys), [selectedVocabKeys]);
  const grammarSet = useMemo(() => new Set(selectedGrammarIds), [selectedGrammarIds]);

  const activeSelectedVocabCount = useMemo(
    () => savedVocab.filter((w) => vocabSet.has(w._key)).length,
    [savedVocab, vocabSet]
  );

  const activeSelectedGrammarCount = useMemo(
    () => availableGrammar.filter((g) => grammarSet.has(g.id)).length,
    [availableGrammar, grammarSet]
  );

  return (
    <div className="study-sel-section">
      {/* Banner */}
      <div className="study-sel-banner">
        <div>
          <h2 className="study-sel-title">選択 | Study Selection</h2>
          <p className="study-sel-sub">
            Pick the exact vocab words and grammar patterns to include when generating passages in 日本語で.
          </p>
        </div>
        <div className="study-sel-badges">
          <span className="study-sel-badge">{activeSelectedVocabCount} Vocab Selected</span>
          <span className="study-sel-badge">{activeSelectedGrammarCount} Grammar Selected</span>
        </div>
      </div>

      {/* Save / Action Bar */}
      <div className="study-sel-actionbar">
        <div className="study-sel-tabs">
          <button
            type="button"
            className={`study-sel-tab ${activePanel === "vocab" ? "active" : ""}`}
            onClick={() => setActivePanel("vocab")}
          >
            📚 Vocab ({activeSelectedVocabCount}/{savedVocab.length})
          </button>
          <button
            type="button"
            className={`study-sel-tab ${activePanel === "grammar" ? "active" : ""}`}
            onClick={() => setActivePanel("grammar")}
          >
            ⛩️ Grammar ({activeSelectedGrammarCount}/{availableGrammar.length})
          </button>
        </div>

        <div className="study-sel-actions">
          <button
            type="button"
            className="study-sel-btn primary"
            onClick={handleSaveSelection}
            disabled={saving}
          >
            {saving ? "Saving…" : "💾 Save Selection"}
          </button>
          {typeof onGoToNihongode === "function" && (
            <button
              type="button"
              className="study-sel-btn ghost"
              onClick={onGoToNihongode}
            >
              Go to 日本語で →
            </button>
          )}
        </div>
      </div>

      {saveMessage && <div className="study-sel-toast">✓ {saveMessage}</div>}

      {/* Vocab Selection Panel */}
      {activePanel === "vocab" && (
        <div className="study-sel-card">
          <div className="study-sel-filters">
            <input
              type="text"
              className="study-sel-search"
              placeholder="Search saved vocab (kana, kanji, meaning)…"
              value={vocabSearch}
              onChange={(e) => setVocabSearch(e.target.value)}
            />
            <div className="study-sel-chips">
              {["ALL", "N5", "N4", "N3"].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`study-sel-chip ${vocabLevelFilter === lvl ? "active" : ""}`}
                  onClick={() => setVocabLevelFilter(lvl)}
                >
                  {lvl}
                </button>
              ))}
            </div>
            {vocabGroups.length > 0 && (
              <div className="study-sel-chips">
                <span className="study-sel-filter-label">Groups:</span>
                <button
                  type="button"
                  className={`study-sel-chip ${vocabGroupFilter === "ALL" ? "active" : ""}`}
                  onClick={() => setVocabGroupFilter("ALL")}
                >
                  All Saved ({savedVocab.length})
                </button>
                {vocabGroups.map((grp) => (
                  <button
                    key={grp.id}
                    type="button"
                    className={`study-sel-chip ${vocabGroupFilter === grp.id ? "active" : ""}`}
                    onClick={() => setVocabGroupFilter(grp.id)}
                  >
                    {grp.name} ({getGroupWordCount(grp)})
                  </button>
                ))}
              </div>
            )}
            <div className="study-sel-bulk">
              <button
                type="button"
                className="study-sel-bulk-btn"
                onClick={handleSelectShownVocab}
                disabled={filteredVocab.length === 0}
              >
                Select shown
              </button>
              <button
                type="button"
                className="study-sel-bulk-btn"
                onClick={handleClearShownVocab}
                disabled={filteredVocab.length === 0}
              >
                Clear shown
              </button>
            </div>
          </div>

          {filteredVocab.length === 0 ? (
            <div className="study-sel-empty">
              No saved vocab words match your current filter.
            </div>
          ) : (
            <div className="study-sel-grid">
              {filteredVocab.map((w) => {
                const selected = vocabSet.has(w._key);
                return (
                  <button
                    key={w._key}
                    type="button"
                    className={`study-sel-item ${selected ? "selected" : ""}`}
                    onClick={() => toggleVocab(w._key)}
                  >
                    <div className="study-sel-item-body">
                      <div className="study-sel-item-top">
                        <span className="study-sel-item-jp">{w.word}</span>
                        {w.kanji && w.kanji !== w.word && (
                          <span className="study-sel-item-kanji">({w.kanji})</span>
                        )}
                        <span className="study-sel-lvl">{w.level}</span>
                      </div>
                      <div className="study-sel-item-meaning">{w.meaning}</div>
                    </div>
                    <span className={`study-sel-check ${selected ? "checked" : ""}`}>
                      {selected ? "✓" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Grammar Selection Panel */}
      {activePanel === "grammar" && (
        <div className="study-sel-card">
          <div className="study-sel-filters">
            <input
              type="text"
              className="study-sel-search"
              placeholder="Search inserted or learned grammar patterns…"
              value={grammarSearch}
              onChange={(e) => setGrammarSearch(e.target.value)}
            />
            <div className="study-sel-chips">
              {[
                { id: "ALL", label: "All" },
                { id: "CUSTOM", label: "Custom" },
                { id: "LEARNED", label: "Learned" },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`study-sel-chip ${grammarSourceFilter === s.id ? "active" : ""}`}
                  onClick={() => setGrammarSourceFilter(s.id)}
                >
                  {s.label}
                </button>
              ))}
              {["ALL", "N5", "N4", "N3"].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`study-sel-chip ${grammarLevelFilter === lvl ? "active" : ""}`}
                  onClick={() => setGrammarLevelFilter(lvl)}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <div className="study-sel-bulk">
              <button
                type="button"
                className="study-sel-bulk-btn"
                onClick={handleSelectShownGrammar}
                disabled={filteredGrammar.length === 0}
              >
                Select shown
              </button>
              <button
                type="button"
                className="study-sel-bulk-btn"
                onClick={handleClearShownGrammar}
                disabled={filteredGrammar.length === 0}
              >
                Clear shown
              </button>
            </div>
          </div>

          {filteredGrammar.length === 0 ? (
            <div className="study-sel-empty">
              No grammar patterns found. Add custom patterns or mark learned patterns in the Grammar section.
            </div>
          ) : (
            <div className="study-sel-grid">
              {filteredGrammar.map((g) => {
                const selected = grammarSet.has(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    className={`study-sel-item ${selected ? "selected" : ""}`}
                    onClick={() => toggleGrammar(g.id)}
                  >
                    <div className="study-sel-item-body">
                      <div className="study-sel-item-top">
                        <span className="study-sel-item-jp">{g.pattern}</span>
                        <span className="study-sel-lvl">{g.level}</span>
                        {g.isCustom && <span className="study-sel-custom-tag">Custom</span>}
                      </div>
                      <div className="study-sel-item-meaning">{g.meaning}</div>
                    </div>
                    <span className={`study-sel-check ${selected ? "checked" : ""}`}>
                      {selected ? "✓" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
