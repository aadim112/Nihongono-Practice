import './Vocab.css'
import { useState, useEffect, useMemo, useRef } from 'react';
import { ref, update, get, onValue, set, remove } from "firebase/database";
import db from './firebase'
import jmdictData from '../data/jmdict.json';
import kanjiCatalog from '../data/kanjiCatalog.json';
import { recordLearningActivity } from '../utils/activityTracker';


const VocabSection = ({user, userName, users = [], selectedLevel = 'N5'}) => {
    const [inputValue, setInputValue] = useState('');
    const [romanjiBuffer, setRomanjiBuffer] = useState(''); 
    const [words, setWords] = useState([]);
    const [uploadedWord, setUploadedWords] = useState([]);
    const [toggle,setToggle] = useState(false);

    const [isRevisionMode, setIsRevisionMode] = useState(false);
    const [revisionQuestion, setRevisionQuestion] = useState(null);
    const [revisionLocked, setRevisionLocked] = useState(false);
    const [correctCount, setCorrectCount] = useState(0);
    const [wrongAnswers, setWrongAnswers] = useState([]); // { prompt, correctAnswer, chosenAnswer, mode, word, kanji, meaning }
    const [revisionMode, setRevisionMode] = useState('jp_to_en'); // 'jp_to_en' | 'en_to_jp'
    const [isQuestionLoading, setIsQuestionLoading] = useState(false);
    const [listLevelFilter, setListLevelFilter] = useState('ALL'); // 'ALL' | 'N5' | 'N4' | 'N3'
    const [vocabSearchQuery, setVocabSearchQuery] = useState('');
    const [vocabGroups, setVocabGroups] = useState([]); // [{ id, name, wordKeys: string[], createdAt }]
    const [selectedGroupFilter, setSelectedGroupFilter] = useState('ALL'); // 'ALL' | groupId

    // Group modal state (used for both creating and editing a group)
    const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
    const [editingGroupId, setEditingGroupId] = useState(null); // null = create new
    const [groupNameInput, setGroupNameInput] = useState('');
    const [groupSelectedKeys, setGroupSelectedKeys] = useState([]);
    const [groupModalSearch, setGroupModalSearch] = useState('');
    const [groupModalLevelFilter, setGroupModalLevelFilter] = useState('ALL');
    const [isSavingGroup, setIsSavingGroup] = useState(false);

    // Revision source state
    const [revisionSourceType, setRevisionSourceType] = useState('ALL'); // 'ALL' | 'N5' | 'N4' | 'GROUP'
    const [revisionGroupId, setRevisionGroupId] = useState('');

    // Custom vocab state
    const [showCustomVocabForm, setShowCustomVocabForm] = useState(false);
    const [customWord, setCustomWord] = useState('');
    const [customKanji, setCustomKanji] = useState('');
    const [customMeaning, setCustomMeaning] = useState('');
    const [customLevel, setCustomLevel] = useState(selectedLevel || 'N5');
    const [isSavingCustom, setIsSavingCustom] = useState(false);

    // Edit vocab meaning state
    const [editingWordKey, setEditingWordKey] = useState(null);
    const [editingMeaningInput, setEditingMeaningInput] = useState('');
    const [isSavingMeaning, setIsSavingMeaning] = useState(false);

    // Print vocab modal state
    const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
    const [printSourceType, setPrintSourceType] = useState('LEVEL'); // 'LEVEL' | 'GROUP'
    const [printLevel, setPrintLevel] = useState('ALL'); // 'ALL' | 'N5' | 'N4' | 'N3'
    const [printGroupId, setPrintGroupId] = useState('');
    const [printRangeFrom, setPrintRangeFrom] = useState(1);
    const [printRangeTo, setPrintRangeTo] = useState(20);

    const revisionSessionRef = useRef({ sig: '', remainingIds: [], asked: new Set() });
    const revisionAutoStartedRef = useRef(false);
    const revisionPickInFlightRef = useRef(false);
    const vocabCleanupRef = useRef(false);
    const revisionPoolRef = useRef([]);
    const revisionQuestionRef = useRef(null);
    const revisionModeRef = useRef('jp_to_en');

    const BACKEND_URL = 'https://nihongono-practice.onrender.com/';
    const [maxScoresByUser, setMaxScoresByUser] = useState({});
    
    const [suggestions, setSuggestions] = useState([]);
    const [showSuggestions, setShowSuggestions] = useState(false);

    useEffect(() => {
        // Reset per-user revision session/UI state when switching users
        setRevisionQuestion(null);
        setRevisionLocked(false);
        setCorrectCount(0);
        setWrongAnswers([]);
        setSelectedGroupFilter('ALL');
        setRevisionSourceType('ALL');
        setRevisionGroupId('');
        setVocabSearchQuery('');
        setIsGroupModalOpen(false);
        revisionSessionRef.current = { sig: '', remainingIds: [], asked: new Set() };
        revisionAutoStartedRef.current = false;
        revisionPickInFlightRef.current = false;
        vocabCleanupRef.current = false;
        revisionQuestionRef.current = null;

        const vocabRef = ref(db, `${user}/vocab`);

        const unsubscribe = onValue(vocabRef, (snapshot) => {
            if (snapshot.exists()) {
                const data = snapshot.val();
                const rawWords = Array.isArray(data) ? data : (data.words ?? data);
                const wordList = toWordArray(rawWords);
                const uniqueWords = dedupeVocabWords(wordList);

                setUploadedWords(uniqueWords);
                setMaxScoresByUser(prev => ({
                    ...prev,
                    [user]: Number((!Array.isArray(data) && data.revisionMaxScore) ?? 0)
                }));

                const rawGroups = (!Array.isArray(data) && data.groups) ? data.groups : null;
                if (rawGroups && typeof rawGroups === 'object') {
                    const parsedGroups = Object.entries(rawGroups)
                        .filter(([, g]) => g && typeof g === 'object' && g.name)
                        .map(([key, g]) => {
                            const rawKeys = g.wordKeys;
                            const wordKeys = Array.isArray(rawKeys)
                                ? rawKeys.filter(Boolean)
                                : (rawKeys && typeof rawKeys === 'object' ? Object.values(rawKeys).filter(Boolean) : []);
                            return {
                                id: g.id || key,
                                name: String(g.name),
                                wordKeys,
                                createdAt: Number(g.createdAt || 0)
                            };
                        })
                        .sort((a, b) => a.createdAt - b.createdAt);
                    setVocabGroups(parsedGroups);
                } else {
                    setVocabGroups([]);
                }

                if (!vocabCleanupRef.current && uniqueWords.length < wordList.length) {
                    vocabCleanupRef.current = true;
                    update(vocabRef, {
                        words: uniqueWords,
                        totalCount: uniqueWords.length
                    }).catch((e) => {
                        console.error("Failed to remove duplicate vocab words:", e);
                        vocabCleanupRef.current = false;
                    });
                }
            } else {
                setUploadedWords([]);
                setVocabGroups([]);
                setMaxScoresByUser(prev => ({ ...prev, [user]: 0 }));
            }
        });

        return () => unsubscribe();
    }, [user]);

    useEffect(() => {
        if (!isRevisionMode) return;
        const currentMax = Number(maxScoresByUser?.[user] ?? 0);
        if (correctCount <= currentMax) return;

        const vocabRef = ref(db, `${user}/vocab`);
        setMaxScoresByUser(prev => ({ ...prev, [user]: correctCount }));
        update(vocabRef, { revisionMaxScore: correctCount }).catch((e) => {
            console.error("Failed to update revisionMaxScore:", e);
        });
    }, [correctCount, maxScoresByUser, isRevisionMode, user]);

    useEffect(() => {
        if (!Array.isArray(users) || users.length === 0) return;

        const unsubscribes = users.map(u => {
            const userId = u?.id;
            if (userId === undefined || userId === null) return null;

            const scoreRef = ref(db, `${userId}/vocab/revisionMaxScore`);
            return onValue(scoreRef, (snapshot) => {
                const val = snapshot.exists() ? Number(snapshot.val() ?? 0) : 0;
                setMaxScoresByUser(prev => ({ ...prev, [userId]: val }));
            });
        }).filter(Boolean);

        return () => {
            unsubscribes.forEach(fn => {
                try { fn(); } catch {}
            });
        };
    }, [users]);

    const getUserDisplayName = (userId) => {
        const fromList = Array.isArray(users) ? users.find(u => u?.id === userId)?.name : undefined;
        if (fromList) return fromList;
        if (userId === user) return (userName || String(userId));
        return String(userId);
    };

    const dictionaryLoaded = !!(jmdictData && jmdictData.words && Array.isArray(jmdictData.words));

    const shuffle = (arr) => {
        const copy = [...arr];
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    };

    const getWordConfidence = (w) => {
        const n = Number(w?.confidence);
        return Number.isFinite(n) ? n : 0;
    };

    const toWordArray = (raw) => {
        if (!raw) return [];
        if (Array.isArray(raw)) return raw.filter((w) => w && typeof w === 'object');
        if (typeof raw === 'object') {
            return Object.values(raw).filter((w) => w && typeof w === 'object' && (w.word || w.meaning));
        }
        return [];
    };

    const vocabIdentityKey = (w) => [
        String(w?.word || '').trim(),
        String(w?.kanji || '').trim(),
        String(w?.meaning || '').trim().toLowerCase(),
    ].join('|');

    const mergeVocabCopies = (a, b) => {
        const keep = getWordConfidence(b) > getWordConfidence(a) ? b : a;
        const other = keep === a ? b : a;
        return {
            ...other,
            ...keep,
            word: keep.word || other.word,
            kanji: keep.kanji || other.kanji,
            meaning: keep.meaning || other.meaning,
            level: keep.level || other.level,
            confidence: Math.max(getWordConfidence(a), getWordConfidence(b)),
        };
    };

    const dedupeVocabWords = (words) => {
        const byKey = new Map();
        for (const word of words || []) {
            if (!word?.word) continue;
            const key = vocabIdentityKey(word);
            if (!byKey.has(key)) {
                byKey.set(key, word);
            } else {
                byKey.set(key, mergeVocabCopies(byKey.get(key), word));
            }
        }
        return Array.from(byKey.values());
    };

    const allSavedWordsWithIds = useMemo(() => {
        return (uploadedWord || [])
            .map((w, idx) => ({ ...w, id: vocabIdentityKey(w) || String(idx) }))
            .filter(w => w.word && w.meaning);
    }, [uploadedWord]);

    const activeListGroup = useMemo(() => {
        if (selectedGroupFilter === 'ALL') return null;
        return vocabGroups.find(g => g.id === selectedGroupFilter) || null;
    }, [vocabGroups, selectedGroupFilter]);

    const activeRevisionGroup = useMemo(() => {
        if (revisionSourceType !== 'GROUP') return null;
        return vocabGroups.find(g => g.id === revisionGroupId) || null;
    }, [vocabGroups, revisionSourceType, revisionGroupId]);

    // If the currently selected group is deleted, fall back cleanly
    useEffect(() => {
        if (selectedGroupFilter !== 'ALL' && !vocabGroups.some(g => g.id === selectedGroupFilter)) {
            setSelectedGroupFilter('ALL');
        }
    }, [vocabGroups, selectedGroupFilter]);

    useEffect(() => {
        if (revisionSourceType === 'GROUP' && revisionGroupId && !vocabGroups.some(g => g.id === revisionGroupId)) {
            setRevisionGroupId(vocabGroups[0]?.id || '');
        }
    }, [vocabGroups, revisionSourceType, revisionGroupId]);

    const getGroupWordCount = (group) => {
        if (!group || !Array.isArray(group.wordKeys)) return 0;
        const keySet = new Set(group.wordKeys);
        return allSavedWordsWithIds.filter(w => keySet.has(w.id)).length;
    };

    const validRevisionPool = useMemo(() => {
        if (revisionSourceType === 'N5' || revisionSourceType === 'N4') {
            return allSavedWordsWithIds.filter(w => {
                const itemLvl = (w.level || selectedLevel || 'N5').toUpperCase();
                return itemLvl === revisionSourceType;
            });
        }
        if (revisionSourceType === 'GROUP') {
            if (!activeRevisionGroup) return [];
            const keySet = new Set(activeRevisionGroup.wordKeys || []);
            return allSavedWordsWithIds.filter(w => keySet.has(w.id));
        }
        return allSavedWordsWithIds;
    }, [allSavedWordsWithIds, revisionSourceType, activeRevisionGroup, selectedLevel]);

    const revisionSourceKey = revisionSourceType === 'GROUP'
        ? `GROUP:${revisionGroupId}`
        : revisionSourceType;

    const revisionPoolConfidence = useMemo(() => {
        if (!validRevisionPool || validRevisionPool.length === 0) return 0;
        const totalConf = validRevisionPool.reduce((sum, w) => sum + getWordConfidence(w), 0);
        return Math.round(totalConf / validRevisionPool.length);
    }, [validRevisionPool]);

    const filteredWords = useMemo(() => {
        if (!uploadedWord) return [];
        const query = vocabSearchQuery.trim().toLowerCase();
        const groupKeySet = activeListGroup ? new Set(activeListGroup.wordKeys || []) : null;

        return uploadedWord.filter(w => {
            if (groupKeySet && !groupKeySet.has(vocabIdentityKey(w))) {
                return false;
            }
            if (listLevelFilter !== 'ALL') {
                const itemLvl = (w.level || selectedLevel || 'N5').toUpperCase();
                if (itemLvl !== listLevelFilter.toUpperCase()) return false;
            }
            if (query) {
                const wordStr = String(w.word || '').toLowerCase();
                const kanjiStr = String(w.kanji || '').toLowerCase();
                const meaningStr = String(w.meaning || '').toLowerCase();
                if (!wordStr.includes(query) && !kanjiStr.includes(query) && !meaningStr.includes(query)) {
                    return false;
                }
            }
            return true;
        });
    }, [uploadedWord, listLevelFilter, selectedLevel, vocabSearchQuery, activeListGroup]);

    const modalFilteredWords = useMemo(() => {
        const q = groupModalSearch.trim().toLowerCase();
        return allSavedWordsWithIds.filter(w => {
            if (groupModalLevelFilter !== 'ALL') {
                const itemLvl = (w.level || selectedLevel || 'N5').toUpperCase();
                if (itemLvl !== groupModalLevelFilter.toUpperCase()) return false;
            }
            if (q) {
                const wordStr = String(w.word || '').toLowerCase();
                const kanjiStr = String(w.kanji || '').toLowerCase();
                const meaningStr = String(w.meaning || '').toLowerCase();
                if (!wordStr.includes(q) && !kanjiStr.includes(q) && !meaningStr.includes(q)) {
                    return false;
                }
            }
            return true;
        });
    }, [allSavedWordsWithIds, groupModalSearch, groupModalLevelFilter, selectedLevel]);

    const openCreateGroupModal = () => {
        setEditingGroupId(null);
        setGroupNameInput('');
        setGroupSelectedKeys([]);
        setGroupModalSearch('');
        setGroupModalLevelFilter('ALL');
        setIsGroupModalOpen(true);
    };

    const openEditGroupModal = (group) => {
        if (!group) return;
        setEditingGroupId(group.id);
        setGroupNameInput(group.name || '');
        setGroupSelectedKeys(Array.isArray(group.wordKeys) ? [...group.wordKeys] : []);
        setGroupModalSearch('');
        setGroupModalLevelFilter('ALL');
        setIsGroupModalOpen(true);
    };

    const closeGroupModal = () => {
        setIsGroupModalOpen(false);
        setEditingGroupId(null);
        setGroupNameInput('');
        setGroupSelectedKeys([]);
        setGroupModalSearch('');
        setGroupModalLevelFilter('ALL');
    };

    const toggleGroupModalWord = (wordKey) => {
        setGroupSelectedKeys(prev => (
            prev.includes(wordKey)
                ? prev.filter(k => k !== wordKey)
                : [...prev, wordKey]
        ));
    };

    const handleSelectAllFilteredInModal = () => {
        const filteredKeys = modalFilteredWords.map(w => w.id);
        setGroupSelectedKeys(prev => Array.from(new Set([...prev, ...filteredKeys])));
    };

    const handleClearFilteredInModal = () => {
        const filteredKeySet = new Set(modalFilteredWords.map(w => w.id));
        setGroupSelectedKeys(prev => prev.filter(k => !filteredKeySet.has(k)));
    };

    const handleSaveGroup = async () => {
        const trimmedName = groupNameInput.trim();
        if (!trimmedName) {
            alert('Please enter a group name.');
            return;
        }
        if (user === undefined || user === null || user === '') return;

        setIsSavingGroup(true);
        try {
            const uniqueKeys = Array.from(new Set(groupSelectedKeys.filter(Boolean)));
            const existingGroup = editingGroupId
                ? vocabGroups.find(g => g.id === editingGroupId)
                : null;
            const groupId = existingGroup
                ? existingGroup.id
                : `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

            const groupPayload = {
                id: groupId,
                name: trimmedName,
                wordKeys: uniqueKeys,
                createdAt: existingGroup?.createdAt || Date.now()
            };

            await set(ref(db, `${user}/vocab/groups/${groupId}`), groupPayload);
            setSelectedGroupFilter(groupId);
            closeGroupModal();
        } catch (err) {
            console.error('Failed to save group:', err);
            alert('Could not save the group. Please try again.');
        } finally {
            setIsSavingGroup(false);
        }
    };

    const handleDeleteGroup = async (group) => {
        if (!group) return;
        const confirmed = window.confirm(`Delete group "${group.name}"? Your saved vocab words will not be deleted.`);
        if (!confirmed) return;

        try {
            await remove(ref(db, `${user}/vocab/groups/${group.id}`));
            if (selectedGroupFilter === group.id) {
                setSelectedGroupFilter('ALL');
            }
        } catch (err) {
            console.error('Failed to delete group:', err);
            alert('Could not delete the group. Please try again.');
        }
    };

    const handleRemoveWordFromGroup = async (group, wordKey) => {
        if (!group || !wordKey) return;
        const nextKeys = (group.wordKeys || []).filter(k => k !== wordKey);
        try {
            await update(ref(db, `${user}/vocab/groups/${group.id}`), {
                wordKeys: nextKeys
            });
        } catch (err) {
            console.error('Failed to remove word from group:', err);
        }
    };

    const printCandidateWords = useMemo(() => {
        let base = uploadedWord || [];
        if (printSourceType === 'GROUP') {
            const grp = vocabGroups.find(g => g.id === printGroupId);
            if (!grp) return [];
            const keySet = new Set(grp.wordKeys || []);
            base = base.filter(w => keySet.has(vocabIdentityKey(w)));
        } else if (printLevel !== 'ALL') {
            base = base.filter(w => (w.level || selectedLevel || 'N5').toUpperCase() === printLevel.toUpperCase());
        }
        return [...base]
            .filter(w => w && w.word)
            .sort((a, b) => getWordConfidence(a) - getWordConfidence(b));
    }, [uploadedWord, printSourceType, printLevel, printGroupId, vocabGroups, selectedLevel]);

    const normalizedPrintRange = useMemo(() => {
        const total = printCandidateWords.length;
        if (total === 0) return { start: 0, end: 0, items: [] };
        const rawFrom = Math.max(1, Number(printRangeFrom) || 1);
        const rawTo = Math.max(rawFrom, Number(printRangeTo) || total);
        const start = Math.min(rawFrom, total);
        const end = Math.min(rawTo, total);
        return {
            start,
            end,
            items: printCandidateWords.slice(start - 1, end),
        };
    }, [printCandidateWords, printRangeFrom, printRangeTo]);

    const openPrintModal = () => {
        if (activeListGroup) {
            setPrintSourceType('GROUP');
            setPrintGroupId(activeListGroup.id);
        } else {
            setPrintSourceType('LEVEL');
            setPrintLevel(listLevelFilter || 'ALL');
            setPrintGroupId(vocabGroups[0]?.id || '');
        }
        const initialCount = (activeListGroup
            ? uploadedWord.filter(w => (activeListGroup.wordKeys || []).includes(vocabIdentityKey(w)))
            : listLevelFilter === 'ALL'
                ? uploadedWord
                : uploadedWord.filter(w => (w.level || selectedLevel || 'N5').toUpperCase() === listLevelFilter.toUpperCase())
        ).length;
        setPrintRangeFrom(1);
        setPrintRangeTo(initialCount > 0 ? Math.min(20, initialCount) : 1);
        setIsPrintModalOpen(true);
    };

    const escapeHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const handlePrintVocab = () => {
        const { start, end, items } = normalizedPrintRange;
        if (items.length === 0) return;

        const sourceLabel = printSourceType === 'GROUP'
            ? `Group: ${vocabGroups.find(g => g.id === printGroupId)?.name || 'Selected Group'}`
            : `Level: ${printLevel}`;

        const cardsHtml = items
            .map((w, idx) => `
                <div class="print-item">
                    <span class="print-num">${start + idx}.</span>
                    <span class="WordCardMain">${escapeHtml(w.word)}</span>
                </div>
            `)
            .join('');

        const printWin = window.open('', '_blank', 'width=860,height=680');
        if (!printWin) {
            alert('Please allow pop-ups to print your vocabulary list.');
            return;
        }

        printWin.document.write(`<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <title>Vocabulary Print (${escapeHtml(sourceLabel)} | ${start}-${end})</title>
  <style>
    body {
      font-family: "Hiragino Sans", "Yu Gothic", "Meiryo", -apple-system, BlinkMacSystemFont, sans-serif;
      margin: 28px;
      color: #111827;
    }
    .print-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 2px solid #111827;
      padding-bottom: 10px;
      margin-bottom: 20px;
    }
    .print-title {
      font-size: 20px;
      font-weight: 800;
      margin: 0;
    }
    .print-meta {
      font-size: 13px;
      color: #4b5563;
      font-weight: 600;
    }
    .print-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 14px 20px;
    }
    .print-item {
      border: 1px solid #d1d5db;
      border-radius: 8px;
      padding: 12px 14px;
      display: flex;
      align-items: baseline;
      gap: 8px;
      break-inside: avoid;
    }
    .print-num {
      font-size: 12px;
      font-weight: 700;
      color: #6b7280;
      min-width: 22px;
    }
    .WordCardMain {
      font-size: 20px;
      font-weight: 800;
      color: #111827;
    }
    @media print {
      body { margin: 14mm; }
    }
  </style>
</head>
<body>
  <div class="print-header">
    <h1 class="print-title">語彙 Vocabulary Print</h1>
    <div class="print-meta">${escapeHtml(sourceLabel)} &middot; Words ${start}–${end} (${items.length})</div>
  </div>
  <div class="print-grid">${cardsHtml}</div>
</body>
</html>`);
        printWin.document.close();
        printWin.focus();
        setTimeout(() => {
            printWin.print();
        }, 250);
    };

    const handleAddCustomVocab = async (e) => {
        e.preventDefault();
        const wordText = customWord.trim();
        const meaningText = customMeaning.trim();
        const kanjiText = customKanji.trim() || wordText;
        const levelText = (customLevel || selectedLevel || 'N5').toUpperCase();

        if (!wordText || !meaningText) return;

        setIsSavingCustom(true);
        try {
            const newItem = {
                word: wordText,
                kanji: kanjiText,
                meaning: meaningText,
                level: levelText,
                confidence: 0,
                custom: true,
            };

            const vocabRef = ref(db, `${user}/vocab`);
            const snapshot = await get(vocabRef);
            const data = snapshot.exists() ? snapshot.val() : {};
            const existingWords = toWordArray(data.words || data);
            const updatedWords = dedupeVocabWords([...existingWords, newItem]);

            await update(vocabRef, {
                words: updatedWords,
                totalCount: updatedWords.length,
            });

            recordLearningActivity(user, {
                section: 'vocab',
                action: 'vocab_add',
                itemId: wordText,
                effort: 2,
                metadata: { wordCount: 1, custom: true },
            }).catch(() => {});

            fetch(`${BACKEND_URL}/api/add-vocab`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ words: [newItem] }),
            }).catch(() => {});

            const userLevels = getUserKanjiLevels(user);
            if (userLevels.length > 0) {
                await updateKanjiTracking([newItem]);
            }

            setCustomWord('');
            setCustomKanji('');
            setCustomMeaning('');
            setShowCustomVocabForm(false);
        } catch (err) {
            console.error('Failed to save custom vocab:', err);
            alert('Could not save your custom word. Please try again.');
        } finally {
            setIsSavingCustom(false);
        }
    };

    const startEditMeaning = (wordItem) => {
        setEditingWordKey(vocabIdentityKey(wordItem));
        setEditingMeaningInput(String(wordItem?.meaning || ''));
    };

    const cancelEditMeaning = () => {
        setEditingWordKey(null);
        setEditingMeaningInput('');
    };

    const handleSaveEditedMeaning = async (wordItem) => {
        const newMeaning = editingMeaningInput.trim();
        if (!wordItem || !newMeaning) return;

        const oldKey = vocabIdentityKey(wordItem);
        const targetIndex = uploadedWord.findIndex(w => vocabIdentityKey(w) === oldKey);
        if (targetIndex === -1) {
            cancelEditMeaning();
            return;
        }

        const updatedItem = { ...uploadedWord[targetIndex], meaning: newMeaning };
        const newKey = vocabIdentityKey(updatedItem);

        setIsSavingMeaning(true);
        try {
            const updatedWords = [...uploadedWord];
            updatedWords[targetIndex] = updatedItem;

            await update(ref(db, `${user}/vocab`), {
                words: updatedWords,
                totalCount: updatedWords.length,
            });

            // Keep any groups referencing this word pointed at the updated identity key
            if (oldKey !== newKey && vocabGroups.length > 0) {
                const groupUpdates = vocabGroups
                    .filter(g => Array.isArray(g.wordKeys) && g.wordKeys.includes(oldKey))
                    .map(g => {
                        const nextKeys = Array.from(
                            new Set(g.wordKeys.map(k => (k === oldKey ? newKey : k)))
                        );
                        return update(ref(db, `${user}/vocab/groups/${g.id}`), {
                            wordKeys: nextKeys,
                        });
                    });
                await Promise.all(groupUpdates);
            }

            fetch(`${BACKEND_URL}/api/add-vocab`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    words: [{
                        word: updatedItem.word,
                        kanji: updatedItem.kanji || '',
                        meaning: newMeaning,
                        level: updatedItem.level || selectedLevel || 'N5',
                        confidence: getWordConfidence(updatedItem),
                    }],
                }),
            }).catch(() => {});

            setUploadedWords(updatedWords);
            cancelEditMeaning();
        } catch (err) {
            console.error('Failed to update vocab meaning:', err);
            alert('Could not update meaning. Please try again.');
        } finally {
            setIsSavingMeaning(false);
        }
    };

    const handleRevisionSourceChange = (sourceType, groupId = '') => {
        setRevisionSourceType(sourceType);
        if (sourceType === 'GROUP') {
            setRevisionGroupId(groupId || revisionGroupId || vocabGroups[0]?.id || '');
        }
        setRevisionQuestion(null);
        setRevisionLocked(false);
        setWrongAnswers([]);
        setCorrectCount(0);
        revisionSessionRef.current = { sig: '', remainingIds: [], asked: new Set() };
        revisionAutoStartedRef.current = false;
        revisionPickInFlightRef.current = false;
        revisionQuestionRef.current = null;
    };

    revisionPoolRef.current = validRevisionPool;
    revisionQuestionRef.current = revisionQuestion;
    revisionModeRef.current = revisionMode;

    const overallConfidence = useMemo(() => {
        if (!uploadedWord || uploadedWord.length === 0) return 100;
        const totalConf = uploadedWord.reduce((sum, w) => sum + getWordConfidence(w), 0);
        return Math.round(totalConf / uploadedWord.length);
    }, [uploadedWord]);

    const updateWordConfidence = (wordId, wordText, wordMeaning, isCorrect) => {
        if (user === undefined || user === null || user === '') return;

        let targetIndex = uploadedWord.findIndex((w, idx) =>
            vocabIdentityKey(w) === wordId || (w.id !== undefined && w.id === wordId) || idx === wordId
        );

        if (targetIndex === -1) {
            targetIndex = uploadedWord.findIndex(w =>
                w && wordText && w.word && w.word.trim() === wordText.trim() &&
                w.meaning && wordMeaning && w.meaning.trim() === wordMeaning.trim()
            );
        }

        if (targetIndex === -1) {
            targetIndex = uploadedWord.findIndex(w =>
                w && wordText && w.word && w.word.trim() === wordText.trim()
            );
        }

        if (targetIndex === -1) return;

        const currentWord = uploadedWord[targetIndex];
        const currentConfidence = getWordConfidence(currentWord);

        // Boost +25% on correct answer, decrease by -15% on wrong answer (clamped between 0 and 100)
        const delta = isCorrect ? 25 : -15;
        const newConfidence = Math.max(0, Math.min(100, currentConfidence + delta));

        console.log(`[Confidence Update] TargetIndex: ${targetIndex}, Word: "${wordText}", isCorrect: ${isCorrect}, Old: ${currentConfidence}, New: ${newConfidence}`);

        // 1. Update local React state immediately
        setUploadedWords(prevWords => {
            const updated = [...prevWords];
            updated[targetIndex] = {
                ...updated[targetIndex],
                confidence: newConfidence
            };
            return updated;
        });

        // 2. Persist only to the canonical vocab words path
        update(ref(db, `${user}/vocab/words/${targetIndex}`), { confidence: newConfidence }).catch(() => {});

        // 3. Persist to Weaviate database via Flask backend
        fetch(`${BACKEND_URL}/api/update-vocab-confidence`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                word: wordText,
                kanji: currentWord?.kanji || '',
                meaning: wordMeaning,
                level: currentWord?.level || selectedLevel || 'N5',
                confidence: newConfidence
            })
        }).then(res => res.json()).then(resData => {
            console.log('[Weaviate Sync] Updated confidence in Weaviate:', resData);
        }).catch(err => {
            console.error('[Weaviate Sync Error] Failed to update confidence in Weaviate:', err);
        });
    };

    const buildRevisionQuestionForItem = (item, mode, pool) => {
        if (!item) return null;

        if (mode === 'en_to_jp') {
            const correct = `${item.word} | ${item.kanji}`;
            const distractorPool = (pool || [])
                .filter(p => p.id !== item.id)
                .map(p => `${p.word} | ${p.kanji}`);
            const distractors = shuffle(Array.from(new Set(distractorPool))).slice(0, 3);
            const options = shuffle([correct, ...distractors]);
            return {
                id: item.id,
                mode,
                word: item.word,
                kanji: item.kanji,
                meaning: item.meaning,
                prompt: item.meaning,
                options,
                correctAnswer: correct,
            };
        }

        const correct = item.meaning;
        const distractorPool = (pool || [])
            .filter(p => p.id !== item.id)
            .map(p => p.meaning);
        const distractors = shuffle(Array.from(new Set(distractorPool))).slice(0, 3);
        const options = shuffle([correct, ...distractors]);
        return {
            id: item.id,
            mode,
            word: item.word,
            kanji: item.kanji,
            meaning: item.meaning,
            prompt: `${item.word} (${item.kanji})`,
            options,
            correctAnswer: correct,
        };
    };

    const compareByConfidence = (a, b) => {
        const confDiff = getWordConfidence(a) - getWordConfidence(b);
        if (confDiff !== 0) return confDiff;
        return String(a?.id || '').localeCompare(String(b?.id || ''));
    };

    const initRevisionSessionIfNeeded = (forceReset = false) => {
        const pool = revisionPoolRef.current || [];
        // Order-independent signature: confidence re-sorts must not restart the session
        const sig = [...pool.map(v => v.id)].sort().join('||');
        const session = revisionSessionRef.current;

        if (forceReset) {
            session.sig = sig;
            session.asked = new Set();
            session.remainingIds = [...pool].sort(compareByConfidence).map(v => v.id);
            return;
        }

        if (session.sig === sig) return;

        session.sig = sig;
        const asked = session.asked instanceof Set ? session.asked : new Set();
        session.asked = asked;
        const sortedPool = [...pool].sort(compareByConfidence);
        session.remainingIds = sortedPool
            .map(v => v.id)
            .filter(id => !asked.has(id));
    };

    const startNextRevisionQuestion = (overrideMode) => {
        initRevisionSessionIfNeeded();

        const pool = revisionPoolRef.current || [];
        const asked = revisionSessionRef.current.asked;
        const currentId = revisionQuestionRef.current?.id;
        if (currentId !== undefined && currentId !== null) {
            asked.add(currentId);
        }

        let remaining = (revisionSessionRef.current.remainingIds || [])
            .filter(id => !asked.has(id) && id !== currentId);

        remaining.sort((idA, idB) => {
            const itemA = pool.find(v => v.id === idA);
            const itemB = pool.find(v => v.id === idB);
            return compareByConfidence(itemA, itemB);
        });

        const nextId = remaining.shift();
        revisionSessionRef.current.remainingIds = remaining;

        if (nextId === undefined || nextId === null) {
            setIsQuestionLoading(false);
            setRevisionQuestion(null);
            setRevisionLocked(false);
            revisionPickInFlightRef.current = false;
            return;
        }

        asked.add(nextId);
        const item = pool.find(v => v.id === nextId);
        if (!item) {
            startNextRevisionQuestion(overrideMode);
            return;
        }

        const modeToUse = overrideMode || revisionModeRef.current;
        const question = buildRevisionQuestionForItem(item, modeToUse, pool);
        revisionQuestionRef.current = question;
        setRevisionQuestion(question);
        setIsQuestionLoading(false);
        setRevisionLocked(false);
        revisionPickInFlightRef.current = false;
    };

    const flipRevisionMode = () => {
        const nextMode = revisionMode === 'jp_to_en' ? 'en_to_jp' : 'jp_to_en';
        setRevisionMode(nextMode);
        const current = revisionQuestion;
        if (current && !current.error) {
            const item = validRevisionPool.find(v => v.id === current.id)
                || validRevisionPool.find(v => vocabIdentityKey(v) === vocabIdentityKey(current));
            if (item) {
                setRevisionQuestion(buildRevisionQuestionForItem(item, nextMode, validRevisionPool));
                setRevisionLocked(false);
                return;
            }
        }
        setRevisionLocked(false);
        startNextRevisionQuestion(nextMode);
    };

    useEffect(() => {
        if (!isRevisionMode) {
            revisionAutoStartedRef.current = false;
            revisionPickInFlightRef.current = false;
            return;
        }
        if (validRevisionPool.length < 4) {
            setRevisionQuestion(null);
            revisionQuestionRef.current = null;
            revisionAutoStartedRef.current = false;
            return;
        }
        if (revisionAutoStartedRef.current && revisionSessionRef.current.sourceKey === revisionSourceKey) {
            return;
        }
        revisionAutoStartedRef.current = true;
        initRevisionSessionIfNeeded(true);
        revisionSessionRef.current.sourceKey = revisionSourceKey;
        startNextRevisionQuestion();
    }, [isRevisionMode, revisionSourceKey, validRevisionPool.length]);


    const normalize = (str) => str.trim().normalize("NFKC");

    const searchIndex = useMemo(() => {
        if (!jmdictData) return new Map();
        
        const map = new Map();

        jmdictData.words.forEach(word => {
            word.kana?.forEach(k => {
                if (!map.has(k.text)) {
                    map.set(k.text, []);
                }
                map.get(k.text).push(word);
            });
            word.kanji?.forEach(k => {
                if (!map.has(k.text)) {
                    map.set(k.text, []);
                }
                map.get(k.text).push(word);
            });
        });

        return map;
    }, [jmdictData]);

    const searchInDictionary = (word) => {
        const normalized = normalize(word);
        const entries = searchIndex.get(normalized);
        
        if (!entries || entries.length === 0) return null;

        const allSuggestions = [];

        entries.forEach(entry => {
            const kanjiVariants = entry.kanji?.map(k => ({
                text: k.text,
                common: k.common
            })) || [];

            if (kanjiVariants.length === 0) {
                kanjiVariants.push({ text: word, common: true });
            }

            entry.sense.forEach((sense, senseIndex) => {
                const meanings = sense.gloss
                    .filter(g => g.lang === "eng")
                    .map(g => g.text)
                    .join("; ");

                const applicableKanji = sense.appliesToKanji || ["*"];
                
                kanjiVariants.forEach(kanjiVar => {
                    const applies = applicableKanji.includes("*") || 
                                   applicableKanji.includes(kanjiVar.text);
                    
                    if (applies && meanings) {
                        allSuggestions.push({
                            word: word,
                            kanji: kanjiVar.text,
                            meaning: meanings,
                            partOfSpeech: sense.partOfSpeech.join(", "),
                            common: kanjiVar.common,
                            entryId: entry.id,
                            senseIndex: senseIndex
                        });
                    }
                });
            });
        });

        const groupedByMeaning = {};
        
        allSuggestions.forEach(suggestion => {
            const key = `${suggestion.meaning}|${suggestion.partOfSpeech}`;
            
            if (!groupedByMeaning[key]) {
                groupedByMeaning[key] = {
                    word: suggestion.word,
                    meaning: suggestion.meaning,
                    partOfSpeech: suggestion.partOfSpeech,
                    kanjiVariants: [],
                    primaryKanji: null,
                    hasCommon: false
                };
            }
            
            groupedByMeaning[key].kanjiVariants.push({
                text: suggestion.kanji,
                common: suggestion.common
            });
            
            if (suggestion.common && !groupedByMeaning[key].hasCommon) {
                groupedByMeaning[key].primaryKanji = suggestion.kanji;
                groupedByMeaning[key].hasCommon = true;
            } else if (!groupedByMeaning[key].primaryKanji) {
                groupedByMeaning[key].primaryKanji = suggestion.kanji;
            }
        });

        const groupedSuggestions = Object.values(groupedByMeaning);

        groupedSuggestions.sort((a, b) => {
            if (a.hasCommon !== b.hasCommon) return b.hasCommon ? 1 : -1;
            return a.primaryKanji.localeCompare(b.primaryKanji);
        });

        return groupedSuggestions;
    };

    const getUserKanjiLevels = (userId) => {
        const userLevelMap = {
            '0': ['N5'],           // User 0: Only N5
            '1': ['N5', 'N4'],     // User 1: N5 and N4
            '2': ['N5', 'N4', 'N3'], // Example: User 2 could have N5, N4, N3
            // Add more users as needed
        };
        
        return userLevelMap[userId] || [];
    };

    const getKanjisForLevels = (levels) => {
        const set = new Set();
        (levels || []).forEach(lvl => {
            const list = kanjiCatalog[lvl.toUpperCase()] || [];
            list.forEach(k => set.add(k.character));
        });
        return set;
    };

    const findKanjisInWord = (word, userId) => {
        const levels = getUserKanjiLevels(userId);
        const trackedKanjis = getKanjisForLevels(levels);
        const foundKanjis = [];
        
        for (let char of word) {
            if (trackedKanjis.has(char)) {
                foundKanjis.push(char);
            }
        }
        
        return foundKanjis;
    };

    const romanjiMap = {
        'a': 'あ', 'i': 'い', 'u': 'う', 'e': 'え', 'o': 'お',
        
        'ka': 'か', 'ki': 'き', 'ku': 'く', 'ke': 'け', 'ko': 'こ',
        'kya': 'きゃ', 'kyu': 'きゅ', 'kyo': 'きょ',
        
        'sa': 'さ', 'shi': 'し', 'su': 'す', 'se': 'せ', 'so': 'そ',
        'sha': 'しゃ', 'shu': 'しゅ', 'sho': 'しょ',
        
        'ta': 'た', 'chi': 'ち', 'tsu': 'つ', 'te': 'て', 'to': 'と',
        'cha': 'ちゃ', 'chu': 'ちゅ', 'cho': 'ちょ',
        
        'na': 'な', 'ni': 'に', 'nu': 'ぬ', 'ne': 'ね', 'no': 'の',
        'nya': 'にゃ', 'nyu': 'にゅ', 'nyo': 'にょ',
        'n': 'ん',
        
        'ha': 'は', 'hi': 'ひ', 'fu': 'ふ', 'he': 'へ', 'ho': 'ほ',
        'hya': 'ひゃ', 'hyu': 'ひゅ', 'hyo': 'ひょ',
        
        'ma': 'ま', 'mi': 'み', 'mu': 'む', 'me': 'め', 'mo': 'も',
        'mya': 'みゃ', 'myu': 'みゅ', 'myo': 'みょ',
        
        'ya': 'や', 'yu': 'ゆ', 'yo': 'よ',
        
        'ra': 'ら', 'ri': 'り', 'ru': 'る', 're': 'れ', 'ro': 'ろ',
        'rya': 'りゃ', 'ryu': 'りゅ', 'ryo': 'りょ',
        
        'wa': 'わ', 'wo': 'を',
        
        'ga': 'が', 'gi': 'ぎ', 'gu': 'ぐ', 'ge': 'げ', 'go': 'ご',
        'gya': 'ぎゃ', 'gyu': 'ぎゅ', 'gyo': 'ぎょ',
        
        'za': 'ざ', 'ji': 'じ', 'zu': 'ず', 'ze': 'ぜ', 'zo': 'ぞ',
        'ja': 'じゃ', 'ju': 'じゅ', 'jo': 'じょ',
        
        'da': 'だ', 'di': 'ぢ', 'du': 'づ', 'de': 'で', 'do': 'ど',
        
        'ba': 'ば', 'bi': 'び', 'bu': 'ぶ', 'be': 'べ', 'bo': 'ぼ',
        'bya': 'びゃ', 'byu': 'びゅ', 'byo': 'びょ',
        
        'pa': 'ぱ', 'pi': 'ぴ', 'pu': 'ぷ', 'pe': 'ぺ', 'po': 'ぽ',
        'pya': 'ぴゃ', 'pyu': 'ぴゅ', 'pyo': 'ぴょ',
    };

    const romajiMapKatakana = {
        'a': 'ア', 'i': 'イ', 'u': 'ウ', 'e': 'エ', 'o': 'オ',
        
        'ka': 'カ', 'ki': 'キ', 'ku': 'ク', 'ke': 'ケ', 'ko': 'コ',
        'kya': 'キャ', 'kyu': 'キュ', 'kyo': 'キョ',
        
        'sa': 'サ', 'shi': 'シ', 'su': 'ス', 'se': 'セ', 'so': 'ソ',
        'sha': 'シャ', 'shu': 'シュ', 'sho': 'ショ',
        
        'ta': 'タ', 'chi': 'チ', 'tsu': 'ツ', 'te': 'テ', 'to': 'ト',
        'cha': 'チャ', 'chu': 'チュ', 'cho': 'チョ',
        
        'na': 'ナ', 'ni': 'ニ', 'nu': 'ヌ', 'ne': 'ネ', 'no': 'ノ',
        'nya': 'ニャ', 'nyu': 'ニュ', 'nyo': 'ニョ',
        'n': 'ン',
        
        'ha': 'ハ', 'hi': 'ヒ', 'fu': 'フ', 'he': 'ヘ', 'ho': 'ホ',
        'hya': 'ヒャ', 'hyu': 'ヒュ', 'hyo': 'ヒョ',
        
        'ma': 'マ', 'mi': 'ミ', 'mu': 'ム', 'me': 'メ', 'mo': 'モ',
        'mya': 'ミャ', 'myu': 'ミュ', 'myo': 'ミョ',
        
        'ya': 'ヤ', 'yu': 'ユ', 'yo': 'ヨ',
        
        'ra': 'ラ', 'ri': 'リ', 'ru': 'ル', 're': 'レ', 'ro': 'ロ',
        'rya': 'リャ', 'ryu': 'リュ', 'ryo': 'リョ',
        
        'wa': 'ワ', 'wo': 'ヲ',
        
        'ga': 'ガ', 'gi': 'ギ', 'gu': 'グ', 'ge': 'ゲ', 'go': 'ゴ',
        'gya': 'ギャ', 'gyu': 'ギュ', 'gyo': 'ギョ',
        
        'za': 'ザ', 'ji': 'ジ', 'zu': 'ズ', 'ze': 'ゼ', 'zo': 'ゾ',
        'ja': 'ジャ', 'ju': 'ジュ', 'jo': 'ジョ',
        
        'da': 'ダ', 'di': 'ヂ', 'du': 'ヅ', 'de': 'デ', 'do': 'ド',
        
        'ba': 'バ', 'bi': 'ビ', 'bu': 'ブ', 'be': 'ベ', 'bo': 'ボ',
        'bya': 'ビャ', 'byu': 'ビュ', 'byo': 'ビョ',
        
        'pa': 'パ', 'pi': 'ピ', 'pu': 'プ', 'pe': 'ペ', 'po': 'ポ',
        'pya': 'ピャ', 'pyu': 'ピュ', 'pyo': 'ピョ',
    };


    const convertToHiragana = (text, isRealtime = false) => {
        let result = '';
        let i = 0;
    
        while (i < text.length) {
            let matched = false;
            
            for (let len = 3; len >= 1; len--) {
                const substr = text.substr(i, len).toLowerCase();
                
                if (romanjiMap[substr]) {
                    if (isRealtime && substr === 'n' && i + 1 === text.length) {
                        result += 'n';
                        i += len;
                        matched = true;
                        break;
                    }
                    
                    if (substr === 'n' && i + 1 < text.length) {
                        const next = text[i + 1].toLowerCase();
                        if ('aiueoy'.includes(next)) {
                            continue;
                        }
                    }
                    
                    result += romanjiMap[substr];
                    i += len;
                    matched = true;
                    break;
                }
            }
            
            if (!matched) {
                result += text[i];
                i++;
            }
        }
        
        return result;
    };

    const handleInputChangeH = (e) => {
        const romanji = e.target.value;
        
        setRomanjiBuffer(romanji);
        
        const hiragana = convertToHiragana(romanji, true);
        setInputValue(hiragana);
    };

    const convertToKatakana = (text, isRealtime = false) => {
        let result = '';
        let i = 0;

        while (i < text.length) {
            let matched = false;

            for (let len = 3; len >= 1; len--) {
                const substr = text.substr(i, len).toLowerCase();

                if (romajiMapKatakana[substr]) {
                    if (isRealtime && substr === 'n' && i + 1 === text.length) {
                        result += 'n';
                        i += len;
                        matched = true;
                        break;
                    }

                    if (substr === 'n' && i + 1 < text.length) {
                        const next = text[i + 1].toLowerCase();
                        if ('aiueoy'.includes(next)) {
                            continue;
                        }
                    }

                    result += romajiMapKatakana[substr];
                    i += len;
                    matched = true;
                    break;
                }
            }

            if (!matched) {
                result += text[i];
                i++;
            }
        }

        return result;
    };

    const handleInputChangeK = (e) => {
        const romanji = e.target.value;
        
        setRomanjiBuffer(romanji);
        
        const katakana = convertToKatakana(romanji, true);
        setInputValue(katakana);
    };
    const handleAdd = async () => {
        if (!romanjiBuffer.trim()) return;

        // Check if dictionary is available
        if (!dictionaryLoaded) {
            alert("Dictionary data is not available. Please make sure jmdict.json is bundled with the app.");
            return;
        }

        const finalHiragana = convertToHiragana(romanjiBuffer, false);

        const dictionaryForm = toDictionaryForm(finalHiragana);

        const results = searchInDictionary(dictionaryForm);

        if (!results || results.length === 0) {
            alert(`Word "${finalHiragana}" not found in dictionary. Please try a different word.`);
            return;
        }

        if (results.length === 1) {
            const vocabObject = {
                word: finalHiragana,
                meaning: results[0].meaning,
                kanji: results[0].primaryKanji,
                level: selectedLevel || "N5"
            };

            setWords(prev => [...prev, vocabObject]);
            setInputValue('');
            setRomanjiBuffer('');
        } else {
            // Multiple results - show suggestions
            setSuggestions(results);
            setShowSuggestions(true);
        }
    };

    const handleSelectSuggestion = (suggestion) => {
        const vocabObject = {
            word: suggestion.word,
            meaning: suggestion.meaning,
            kanji: suggestion.primaryKanji,
            level: selectedLevel || "N5"
        };

        setWords(prev => [...prev, vocabObject]);
        setInputValue('');
        setRomanjiBuffer('');
        setShowSuggestions(false);
        setSuggestions([]);
    };

    const handleCancelSuggestions = () => {
        setShowSuggestions(false);
        setSuggestions([]);
    };

    const handleKeyPress = (e) => {
        if (e.key === 'Enter') {
            handleAdd();
        }
    };

    const removeElement = (id) => {
        setWords(prevItems => prevItems.filter((_, index) => index !== id));
    };

    const toDictionaryForm = (word) => {
    if (word.endsWith("ます")) {
        const stem = word.slice(0, -2);

        const godanMap = {
            "き": "く",
            "ぎ": "ぐ",
            "し": "す",
            "ち": "つ",
            "に": "ぬ",
            "び": "ぶ",
            "み": "む",
            "り": "る",
        };

        const lastChar = stem.slice(-1);

        if (godanMap[lastChar]) {
            return stem.slice(0, -1) + godanMap[lastChar];
        }

        return stem + "る";
    }

    return word;
};


    const handleSubmitArray = async (array) => {
        if (array.length === 0) return;

        const safeArray = array.filter(
            w => w.word && w.meaning && w.kanji
        );

        if (safeArray.length === 0) return;

        try {
            const vocabRef = ref(db, `${user}/vocab`);
            const snapshot = await get(vocabRef);
            const data = snapshot.exists() ? snapshot.val() : {};

            const existingWords = toWordArray(data.words || data);
            const updatedWords = dedupeVocabWords([...existingWords, ...safeArray]);

            await update(vocabRef, {
                words: updatedWords,
                totalCount: updatedWords.length
            });

            recordLearningActivity(user, {
                section: 'vocab',
                action: 'vocab_add',
                itemId: safeArray[0]?.word || Date.now(),
                effort: Math.min(8, safeArray.length * 2),
                metadata: { wordCount: safeArray.length }
            }).catch(() => {});

            // Also sync newly added words to Weaviate vector database
            fetch(`${BACKEND_URL}/api/add-vocab`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    words: safeArray.map(w => ({
                        word: w.word,
                        kanji: w.kanji || '',
                        meaning: w.meaning,
                        level: w.level || selectedLevel || 'N5',
                        confidence: w.confidence ?? 0
                    }))
                })
            }).then(res => res.json()).then(resData => {
                console.log('[Weaviate Sync] Added new words to Weaviate:', resData);
            }).catch(err => {
                console.error('[Weaviate Sync Error] Failed to add words to Weaviate:', err);
            });

            const userLevels = getUserKanjiLevels(user);
            if (userLevels.length > 0) {
                await updateKanjiTracking(safeArray);
            }

            setWords([]);

        } catch (error) {
            console.error("Firebase error:", error);
        }
    };

    const updateKanjiTracking = async (vocabArray) => {
        try {
            const kanjiRef = ref(db, `${user}/kanji`);
            const snapshot = await get(kanjiRef);
            const existingKanjiData = snapshot.exists() ? snapshot.val() : {};

            vocabArray.forEach(vocabItem => {
                const kanjisInWord = findKanjisInWord(vocabItem.kanji, user);
                
                kanjisInWord.forEach(kanji => {
                    if (!existingKanjiData[kanji]) {
                        existingKanjiData[kanji] = [];
                    }
                    
                    const isDuplicate = existingKanjiData[kanji].some(
                        v => v.word === vocabItem.word && v.kanji === vocabItem.kanji
                    );
                    
                    if (!isDuplicate) {
                        existingKanjiData[kanji].push({
                            word: vocabItem.word,
                            kanji: vocabItem.kanji,
                            meaning: vocabItem.meaning
                        });
                    }
                });
            });

            await update(kanjiRef, existingKanjiData);
            
        } catch (error) {
            console.error("Kanji tracking error:", error);
        }
    };

    return(
        <div className='VocabSection'>
            <div className='VocabBanner'>
                <h2 className='VocabText'>語彙 | Vocabulary</h2>
                <span className='VocabSubtitle'>Master Essential Vocabulary & Interactive Flashcards</span>
            </div>
            <div className='VocabContents'>
                {dictionaryLoaded && (
                    <div style={{ 
                        marginTop: '15px', 
                        padding: '10px', 
                        backgroundColor: '#d4edda', 
                        borderRadius: '6px',
                        color: '#155724',
                        fontSize: '14px'
                    }}>
                        ✓ Dictionary loaded: {jmdictData.words.length.toLocaleString()} entries
                    </div>
                )}

                {/* Suggestions Modal */}
                {showSuggestions && (
                    <div style={{
                        position: 'fixed',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: '100%',
                        backgroundColor: 'rgba(0, 0, 0, 0.5)',
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        zIndex: 1000
                    }}>
                        <div style={{
                            backgroundColor: 'white',
                            borderRadius: '12px',
                            padding: '30px',
                            maxWidth: '600px',
                            maxHeight: '80vh',
                            overflow: 'auto',
                            boxShadow: '0 10px 40px rgba(0,0,0,0.3)'
                        }}>
                            <h3 style={{ 
                                marginBottom: '20px',
                                fontSize: '24px',
                                color: '#333'
                            }}>
                                Select the correct meaning:
                            </h3>
                            
                            <div style={{ marginBottom: '20px' }}>
                                {suggestions.map((suggestion, index) => (
                                    <div
                                        key={index}
                                        onClick={() => handleSelectSuggestion(suggestion)}
                                        style={{
                                            padding: '15px',
                                            marginBottom: '10px',
                                            backgroundColor: '#f8f9fa',
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            border: '2px solid transparent',
                                            transition: 'all 0.2s'
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = '#f3f4f6';
                                            e.currentTarget.style.borderColor = '#c5050c';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = '#f8f9fa';
                                            e.currentTarget.style.borderColor = 'transparent';
                                        }}
                                    >
                                        <div style={{ 
                                            fontSize: '20px', 
                                            fontWeight: 'bold',
                                            marginBottom: '5px',
                                            color: '#c5050c'
                                        }}>
                                            {suggestion.word} ({suggestion.kanjiVariants.map(k => k.text).join(' / ')})
                                        </div>
                                        <div style={{ 
                                            fontSize: '16px',
                                            color: '#555',
                                            marginBottom: '5px'
                                        }}>
                                            {suggestion.meaning}
                                        </div>
                                        {suggestion.partOfSpeech && (
                                            <div style={{ 
                                                fontSize: '12px',
                                                color: '#888',
                                                fontStyle: 'italic'
                                            }}>
                                                {suggestion.partOfSpeech}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>

                            <button
                                onClick={handleCancelSuggestions}
                                style={{
                                    width: '100%',
                                    padding: '12px',
                                    backgroundColor: '#6c757d',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '6px',
                                    cursor: 'pointer',
                                    fontSize: '16px',
                                    fontWeight: '600'
                                }}
                                onMouseEnter={(e) => {
                                    e.currentTarget.style.backgroundColor = '#5a6268';
                                }}
                                onMouseLeave={(e) => {
                                    e.currentTarget.style.backgroundColor = '#6c757d';
                                }}
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                )}

                {/* Create / Edit Group Modal */}
                {isGroupModalOpen && (
                    <div className="WordPickerOverlay" onClick={(e) => { if (e.target === e.currentTarget) closeGroupModal(); }}>
                        <div className="WordPickerPanel GroupModalPanel">
                            <div className="WordPickerHeader">
                                <span className="WordPickerTitle">
                                    {editingGroupId ? 'Manage Group' : 'Create New Vocab Group'}
                                </span>
                                <button
                                    type="button"
                                    className="WordPickerClose"
                                    onClick={closeGroupModal}
                                    aria-label="Close group dialog"
                                >
                                    ✕
                                </button>
                            </div>

                            <div className="GroupModalBody">
                                <div className="GroupModalField">
                                    <label className="GroupModalLabel" htmlFor="vocab-group-name-input">Group Name</label>
                                    <input
                                        id="vocab-group-name-input"
                                        type="text"
                                        className="VocabInputField GroupModalNameInput"
                                        placeholder="e.g. Food & Dining, Travel Verbs, Exam Prep..."
                                        value={groupNameInput}
                                        onChange={(e) => setGroupNameInput(e.target.value)}
                                        maxLength={60}
                                    />
                                </div>

                                <div className="GroupModalControls">
                                    <div className="VocabSearchWrap GroupModalSearchWrap">
                                        <span className="VocabSearchIcon">🔍</span>
                                        <input
                                            type="text"
                                            className="VocabSearchInput"
                                            placeholder="Search saved vocab (kana, kanji, meaning)..."
                                            value={groupModalSearch}
                                            onChange={(e) => setGroupModalSearch(e.target.value)}
                                        />
                                        {groupModalSearch && (
                                            <button
                                                type="button"
                                                className="VocabSearchClear"
                                                onClick={() => setGroupModalSearch('')}
                                                aria-label="Clear search"
                                            >
                                                ✕
                                            </button>
                                        )}
                                    </div>

                                    <div className="GroupModalFilterRow">
                                        <div className="LevelFilterBar" style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                            {['ALL', 'N5', 'N4', 'N3'].map(lvl => (
                                                <button
                                                    key={lvl}
                                                    type="button"
                                                    className={`LevelFilterChip ${groupModalLevelFilter === lvl ? 'active' : ''}`}
                                                    onClick={() => setGroupModalLevelFilter(lvl)}
                                                >
                                                    {lvl}
                                                </button>
                                            ))}
                                        </div>
                                        <div className="GroupModalBulkActions">
                                            <button
                                                type="button"
                                                className="GroupBulkBtn"
                                                onClick={handleSelectAllFilteredInModal}
                                                disabled={modalFilteredWords.length === 0}
                                            >
                                                Select shown
                                            </button>
                                            <button
                                                type="button"
                                                className="GroupBulkBtn"
                                                onClick={handleClearFilteredInModal}
                                                disabled={modalFilteredWords.length === 0}
                                            >
                                                Clear shown
                                            </button>
                                        </div>
                                    </div>
                                </div>

                                <div className="GroupModalSummary">
                                    <span><strong>{groupSelectedKeys.length}</strong> word{groupSelectedKeys.length === 1 ? '' : 's'} selected</span>
                                    <span className="GroupModalSummaryHint">Showing {modalFilteredWords.length} of {allSavedWordsWithIds.length} saved</span>
                                </div>

                                <div className="WordPickerList GroupModalList">
                                    {allSavedWordsWithIds.length === 0 ? (
                                        <div className="GroupModalEmpty">
                                            No saved vocab words yet. You can still create this group now and add words later!
                                        </div>
                                    ) : modalFilteredWords.length === 0 ? (
                                        <div className="GroupModalEmpty">
                                            No saved words match your search or level filter.
                                        </div>
                                    ) : (
                                        modalFilteredWords.map((w) => {
                                            const isSelected = groupSelectedKeys.includes(w.id);
                                            return (
                                                <button
                                                    key={w.id}
                                                    type="button"
                                                    className={`WordPickerItem GroupModalItem ${isSelected ? 'selected' : ''}`}
                                                    onClick={() => toggleGroupModalWord(w.id)}
                                                >
                                                    <div className="GroupModalItemInfo">
                                                        <div className="GroupModalItemWordRow">
                                                            <span className="GroupModalItemWord">{w.word}</span>
                                                            {w.kanji && <span className="GroupModalItemKanji">({w.kanji})</span>}
                                                            <span className="WordCardLevelBadge">{w.level || selectedLevel || 'N5'}</span>
                                                        </div>
                                                        <div className="GroupModalItemMeaning">{w.meaning}</div>
                                                    </div>
                                                    <span className={`GroupModalCheck ${isSelected ? 'checked' : ''}`}>
                                                        {isSelected ? '✓' : ''}
                                                    </span>
                                                </button>
                                            );
                                        })
                                    )}
                                </div>

                                <div className="GroupModalFooter">
                                    <button
                                        type="button"
                                        className="GroupCancelBtn"
                                        onClick={closeGroupModal}
                                        disabled={isSavingGroup}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="WordPickerDone GroupSaveBtn"
                                        onClick={handleSaveGroup}
                                        disabled={isSavingGroup || !groupNameInput.trim()}
                                    >
                                        {isSavingGroup ? 'Saving...' : (editingGroupId ? 'Save Changes' : 'Create Group')}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Print Vocab Modal */}
                {isPrintModalOpen && (
                    <div className="WordPickerOverlay" onClick={(e) => { if (e.target === e.currentTarget) setIsPrintModalOpen(false); }}>
                        <div className="WordPickerPanel GroupModalPanel PrintModalPanel">
                            <div className="WordPickerHeader">
                                <span className="WordPickerTitle">🖨 Print Vocabulary (WordCardMain)</span>
                                <button
                                    type="button"
                                    className="WordPickerClose"
                                    onClick={() => setIsPrintModalOpen(false)}
                                    aria-label="Close print dialog"
                                >
                                    ✕
                                </button>
                            </div>

                            <div className="GroupModalBody">
                                <div className="PrintSourceRow">
                                    <div className="PrintSourceTabs">
                                        <button
                                            type="button"
                                            className={`LevelFilterChip ${printSourceType === 'LEVEL' ? 'active' : ''}`}
                                            onClick={() => setPrintSourceType('LEVEL')}
                                        >
                                            By Level
                                        </button>
                                        <button
                                            type="button"
                                            className={`LevelFilterChip ${printSourceType === 'GROUP' ? 'active' : ''}`}
                                            onClick={() => {
                                                setPrintSourceType('GROUP');
                                                if (!printGroupId && vocabGroups.length > 0) {
                                                    setPrintGroupId(vocabGroups[0].id);
                                                }
                                            }}
                                            disabled={vocabGroups.length === 0}
                                        >
                                            By Group
                                        </button>
                                    </div>

                                    {printSourceType === 'LEVEL' ? (
                                        <div className="PrintLevelRow">
                                            {['ALL', 'N5', 'N4', 'N3'].map(lvl => (
                                                <button
                                                    key={lvl}
                                                    type="button"
                                                    className={`LevelFilterChip ${printLevel === lvl ? 'active' : ''}`}
                                                    onClick={() => setPrintLevel(lvl)}
                                                >
                                                    {lvl}
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <select
                                            className="RevisionGroupSelect PrintGroupSelect"
                                            value={printGroupId}
                                            onChange={(e) => setPrintGroupId(e.target.value)}
                                        >
                                            {vocabGroups.map(g => (
                                                <option key={g.id} value={g.id}>
                                                    {g.name} ({getGroupWordCount(g)} words)
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>

                                <div className="PrintRangeRow">
                                    <label className="PrintRangeField">
                                        <span>From #</span>
                                        <input
                                            type="number"
                                            min={1}
                                            max={Math.max(1, printCandidateWords.length)}
                                            className="VocabInputField PrintRangeInput"
                                            value={printRangeFrom}
                                            onChange={(e) => setPrintRangeFrom(e.target.value)}
                                        />
                                    </label>
                                    <label className="PrintRangeField">
                                        <span>To #</span>
                                        <input
                                            type="number"
                                            min={1}
                                            max={Math.max(1, printCandidateWords.length)}
                                            className="VocabInputField PrintRangeInput"
                                            value={printRangeTo}
                                            onChange={(e) => setPrintRangeTo(e.target.value)}
                                        />
                                    </label>
                                    <button
                                        type="button"
                                        className="GroupBulkBtn PrintAllBtn"
                                        onClick={() => {
                                            setPrintRangeFrom(1);
                                            setPrintRangeTo(Math.max(1, printCandidateWords.length));
                                        }}
                                        disabled={printCandidateWords.length === 0}
                                    >
                                        All ({printCandidateWords.length})
                                    </button>
                                </div>

                                <div className="GroupModalSummary">
                                    <span>
                                        Printing <strong>{normalizedPrintRange.items.length}</strong> word{normalizedPrintRange.items.length === 1 ? '' : 's'}
                                        {normalizedPrintRange.items.length > 0 && ` (#${normalizedPrintRange.start}–#${normalizedPrintRange.end})`}
                                    </span>
                                    <span className="GroupModalSummaryHint">{printCandidateWords.length} available</span>
                                </div>

                                <div className="PrintPreviewGrid">
                                    {normalizedPrintRange.items.length === 0 ? (
                                        <div className="GroupModalEmpty">No vocabulary words match this selection.</div>
                                    ) : (
                                        normalizedPrintRange.items.map((w, idx) => (
                                            <div key={`${w.word}-${w.kanji}-${idx}`} className="PrintPreviewChip">
                                                <span className="PrintPreviewNum">{normalizedPrintRange.start + idx}.</span>
                                                <span className="WordCardMain">{w.word}</span>
                                            </div>
                                        ))
                                    )}
                                </div>

                                <div className="GroupModalFooter">
                                    <button
                                        type="button"
                                        className="GroupCancelBtn"
                                        onClick={() => setIsPrintModalOpen(false)}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="WordPickerDone GroupSaveBtn"
                                        onClick={handlePrintVocab}
                                        disabled={normalizedPrintRange.items.length === 0}
                                    >
                                        🖨 Print {normalizedPrintRange.items.length} Word{normalizedPrintRange.items.length === 1 ? '' : 's'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                <div className='VocabInputCard'>
                    <h3 className='VocabInputCardTitle'>Add New Japanese Word</h3>
                    
                    <div className='VocabInputRow'>
                        <input 
                            className='VocabInputField'
                            type='text' 
                            placeholder='Type word in Romaji (e.g. taberu)...' 
                            value={inputValue} 
                            onChange={toggle ? handleInputChangeH : handleInputChangeK} 
                            onKeyPress={handleKeyPress}
                            disabled={!dictionaryLoaded}
                        />
                        <button 
                            className='LanguageChange' 
                            onClick={() => setToggle(!toggle)}
                            title="Toggle Hiragana / Katakana input mode"
                        >
                            {toggle ? "あ" : "ア"}
                        </button>
                        <button 
                            className='AddWordBtn' 
                            onClick={handleAdd}
                            disabled={!romanjiBuffer.trim()}
                        >
                            + Add Word
                        </button>
                    </div>

                    <div className='VocabToolsRow'>
                        <button
                            className='ModeToggleBtn'
                            onClick={() => {
                                setIsRevisionMode(prev => !prev);
                                setRevisionQuestion(null);
                                setRevisionLocked(false);
                                setWrongAnswers([]);
                                setCorrectCount(0);
                                revisionSessionRef.current = { sig: '', remainingIds: [], asked: new Set() };
                                revisionAutoStartedRef.current = false;
                                revisionPickInFlightRef.current = false;
                                revisionQuestionRef.current = null;
                            }}
                        >
                            {isRevisionMode ? '← Back to Vocab List' : '📖 Vocab Revision Session'}
                        </button>
                        <button
                            type='button'
                            className={`ModeToggleBtn ${showCustomVocabForm ? 'active' : ''}`}
                            onClick={() => {
                                setCustomLevel(selectedLevel || 'N5');
                                setShowCustomVocabForm(prev => !prev);
                            }}
                        >
                            {showCustomVocabForm ? '✕ Close Custom Form' : '+ Add Custom Vocab'}
                        </button>
                        <button
                            type='button'
                            className='ModeToggleBtn'
                            onClick={openPrintModal}
                            disabled={uploadedWord.length === 0}
                            title='Print WordCardMain for a selected range and level or group'
                        >
                            🖨 Print Vocab
                        </button>
                    </div>

                    {showCustomVocabForm && (
                        <form className='CustomVocabForm' onSubmit={handleAddCustomVocab}>
                            <div className='CustomVocabGrid'>
                                <div className='CustomVocabField'>
                                    <label className='CustomVocabLabel' htmlFor='custom-vocab-word'>Reading / Word *</label>
                                    <input
                                        id='custom-vocab-word'
                                        type='text'
                                        className='VocabInputField CustomVocabInput'
                                        placeholder='e.g. たべる or コーヒー'
                                        value={customWord}
                                        onChange={(e) => setCustomWord(e.target.value)}
                                        required
                                    />
                                </div>
                                <div className='CustomVocabField'>
                                    <label className='CustomVocabLabel' htmlFor='custom-vocab-kanji'>Kanji (optional)</label>
                                    <input
                                        id='custom-vocab-kanji'
                                        type='text'
                                        className='VocabInputField CustomVocabInput'
                                        placeholder='e.g. 食べる'
                                        value={customKanji}
                                        onChange={(e) => setCustomKanji(e.target.value)}
                                    />
                                </div>
                                <div className='CustomVocabField CustomVocabFieldWide'>
                                    <label className='CustomVocabLabel' htmlFor='custom-vocab-meaning'>Meaning *</label>
                                    <input
                                        id='custom-vocab-meaning'
                                        type='text'
                                        className='VocabInputField CustomVocabInput'
                                        placeholder='e.g. to eat'
                                        value={customMeaning}
                                        onChange={(e) => setCustomMeaning(e.target.value)}
                                        required
                                    />
                                </div>
                                <div className='CustomVocabField CustomVocabFieldLevel'>
                                    <label className='CustomVocabLabel' htmlFor='custom-vocab-level'>Level</label>
                                    <select
                                        id='custom-vocab-level'
                                        className='VocabInputField CustomVocabInput'
                                        value={customLevel}
                                        onChange={(e) => setCustomLevel(e.target.value)}
                                    >
                                        <option value='N5'>N5</option>
                                        <option value='N4'>N4</option>
                                        <option value='N3'>N3</option>
                                    </select>
                                </div>
                            </div>
                            <div className='CustomVocabActions'>
                                <button
                                    type='submit'
                                    className='AddWordBtn'
                                    disabled={isSavingCustom || !customWord.trim() || !customMeaning.trim()}
                                >
                                    {isSavingCustom ? 'Saving…' : 'Save Custom Word'}
                                </button>
                                <button
                                    type='button'
                                    className='ModeToggleBtn'
                                    onClick={() => {
                                        setShowCustomVocabForm(false);
                                        setCustomWord('');
                                        setCustomKanji('');
                                        setCustomMeaning('');
                                    }}
                                >
                                    Cancel
                                </button>
                            </div>
                        </form>
                    )}
                </div>

                {words.length > 0 && (
                    <div className='AddedWordsContainer'>
                        <div className='AddedWordsHeader'>
                            <span className='AddedWordsTitle'>Pending Words to Save ({words.length})</span>
                            <button 
                                className='SubmitButton' 
                                onClick={() => handleSubmitArray(words)}
                            >
                                Save {words.length} Word{words.length > 1 ? 's' : ''} to Account
                            </button>
                        </div>
                        <ul className='AddedWordsSection'>
                            {words.map((w, index) => (
                                <li key={index} className='AddedWordChip'>
                                    <span>{w.word} ({w.kanji}) — {w.meaning}</span>
                                    <span 
                                        className='AddedWordChipRemove' 
                                        onClick={() => removeElement(index)}
                                        title="Remove word"
                                    >
                                        ✕
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {!isRevisionMode && (
                    <div className="WordsSectionCard">
                        <div className="SectionCardHeader" style={{ justifyContent: 'space-between', width: '100%', flexWrap: 'wrap', gap: '12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span className="SectionCardIcon">📚</span>
                                <h3>
                                    {filteredWords.length} Words {activeListGroup ? `in "${activeListGroup.name}"` : 'Learned'}
                                    {listLevelFilter !== 'ALL' && ` (${listLevelFilter})`}
                                </h3>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                <div className="LevelFilterBar" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#555', marginRight: '4px' }}>Level:</span>
                                    {['ALL', 'N5', 'N4', 'N3'].map(lvl => (
                                        <button
                                            key={lvl}
                                            type="button"
                                            className={`LevelFilterChip ${listLevelFilter === lvl ? 'active' : ''}`}
                                            onClick={() => setListLevelFilter(lvl)}
                                        >
                                            {lvl}
                                        </button>
                                    ))}
                                </div>
                                <div className="ConfidenceScoreBadge">
                                    🎯 Confidence: <strong>{overallConfidence}%</strong>
                                </div>
                            </div>
                        </div>

                        {/* Search + Groups Toolbar */}
                        <div className="VocabToolbar">
                            <div className="VocabSearchWrap">
                                <span className="VocabSearchIcon">🔍</span>
                                <input
                                    type="text"
                                    className="VocabSearchInput"
                                    placeholder="Search your vocab by hiragana, kanji, or meaning..."
                                    value={vocabSearchQuery}
                                    onChange={(e) => setVocabSearchQuery(e.target.value)}
                                />
                                {vocabSearchQuery && (
                                    <button
                                        type="button"
                                        className="VocabSearchClear"
                                        onClick={() => setVocabSearchQuery('')}
                                        aria-label="Clear vocab search"
                                    >
                                        ✕
                                    </button>
                                )}
                            </div>

                            <div className="VocabGroupsRow">
                                <span className="VocabGroupsLabel">Groups:</span>
                                <button
                                    type="button"
                                    className={`GroupFilterChip ${selectedGroupFilter === 'ALL' ? 'active' : ''}`}
                                    onClick={() => setSelectedGroupFilter('ALL')}
                                >
                                    All Saved ({allSavedWordsWithIds.length})
                                </button>
                                {vocabGroups.map(group => (
                                    <button
                                        key={group.id}
                                        type="button"
                                        className={`GroupFilterChip ${selectedGroupFilter === group.id ? 'active' : ''}`}
                                        onClick={() => setSelectedGroupFilter(group.id)}
                                    >
                                        {group.name} ({getGroupWordCount(group)})
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    className="GroupCreateChipBtn"
                                    onClick={openCreateGroupModal}
                                >
                                    + New Group
                                </button>
                            </div>

                            {activeListGroup && (
                                <div className="ActiveGroupBar">
                                    <span className="ActiveGroupInfo">
                                        Viewing group <strong>{activeListGroup.name}</strong> ({getGroupWordCount(activeListGroup)} words)
                                    </span>
                                    <div className="ActiveGroupActions">
                                        <button
                                            type="button"
                                            className="ActiveGroupBtn"
                                            onClick={() => openEditGroupModal(activeListGroup)}
                                        >
                                            ✎ Manage Words / Rename
                                        </button>
                                        <button
                                            type="button"
                                            className="ActiveGroupBtn danger"
                                            onClick={() => handleDeleteGroup(activeListGroup)}
                                        >
                                            Delete Group
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {filteredWords.length === 0 ? (
                            <div style={{ padding: '30px', textAlign: 'center', color: '#666', fontSize: '14px' }}>
                                {vocabSearchQuery.trim()
                                    ? `No vocabulary words match "${vocabSearchQuery.trim()}".`
                                    : activeListGroup
                                        ? `No words in "${activeListGroup.name}" yet. Click "Manage Words / Rename" to add saved vocab.`
                                        : `No ${listLevelFilter === 'ALL' ? '' : `${listLevelFilter} `}vocabulary words found in your account.`}
                            </div>
                        ) : (
                            <ul className="WordsGridList">
                                {[...filteredWords]
                                    .sort((a, b) => getWordConfidence(a) - getWordConfidence(b))
                                    .map((w, index) => {
                                    const itemConfidence = getWordConfidence(w);
                                    const wordKey = vocabIdentityKey(w);
                                    const isEditing = editingWordKey === wordKey;
                                    return (
                                        <li key={`${w.word}-${w.kanji}-${index}`} className="WordCardItem">
                                            <div className="WordCardConfidenceBar" style={{ width: `${itemConfidence}%` }} />
                                            <div className="WordCardHeader">
                                                <div className="WordCardJapanese">
                                                    <span className="WordCardMain">{w.word}</span>
                                                    {w.kanji && <span className="WordCardKanji">({w.kanji})</span>}
                                                </div>
                                                <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                                    <span className="WordCardLevelBadge">{w.level || selectedLevel || 'N5'}</span>
                                                    <span className="WordCardConfidenceTag">{itemConfidence}%</span>
                                                    <button
                                                        type="button"
                                                        className="WordCardEditBtn"
                                                        title="Edit meaning"
                                                        onClick={() => startEditMeaning(w)}
                                                    >
                                                        ✎
                                                    </button>
                                                    {activeListGroup && (
                                                        <button
                                                            type="button"
                                                            className="WordCardRemoveFromGroup"
                                                            title={`Remove from ${activeListGroup.name}`}
                                                            onClick={() => handleRemoveWordFromGroup(activeListGroup, wordKey)}
                                                        >
                                                            ✕
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                            {isEditing ? (
                                                <div className="WordCardEditForm">
                                                    <input
                                                        type="text"
                                                        className="WordCardEditInput"
                                                        value={editingMeaningInput}
                                                        onChange={(e) => setEditingMeaningInput(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') {
                                                                e.preventDefault();
                                                                handleSaveEditedMeaning(w);
                                                            } else if (e.key === 'Escape') {
                                                                cancelEditMeaning();
                                                            }
                                                        }}
                                                        autoFocus
                                                    />
                                                    <div className="WordCardEditActions">
                                                        <button
                                                            type="button"
                                                            className="WordCardEditSaveBtn"
                                                            onClick={() => handleSaveEditedMeaning(w)}
                                                            disabled={isSavingMeaning || !editingMeaningInput.trim()}
                                                        >
                                                            {isSavingMeaning ? 'Saving…' : 'Save'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="WordCardEditCancelBtn"
                                                            onClick={cancelEditMeaning}
                                                            disabled={isSavingMeaning}
                                                        >
                                                            Cancel
                                                        </button>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="WordCardMeaning">{w.meaning}</div>
                                            )}
                                        </li>
                                    );
                                })}
                                {!activeListGroup && !vocabSearchQuery.trim() && listLevelFilter === 'ALL' && (
                                    <>
                                        <li className="WordCardItem">
                                            <div className="WordCardConfidenceBar" style={{ width: '100%' }} />
                                            <div className="WordCardJapanese">
                                                <span className="WordCardMain">ようこそ</span>
                                            </div>
                                            <div className="WordCardMeaning">Welcome</div>
                                        </li>
                                        <li className="WordCardItem">
                                            <div className="WordCardConfidenceBar" style={{ width: '100%' }} />
                                            <div className="WordCardJapanese">
                                                <span className="WordCardMain">ありがとうございます</span>
                                            </div>
                                            <div className="WordCardMeaning">Thank you very much</div>
                                        </li>
                                    </>
                                )}
                            </ul>
                        )}
                    </div>
                )}

                {isRevisionMode && (
                    <div className="RevisionLayout">
                        <div className="RevisionMain">
                            {/* Revision Source Selector */}
                            <div className="RevisionSourceBar">
                                <div className="RevisionSourceLeft">
                                    <span className="RevisionSourceLabel">Revise from:</span>
                                    <div className="RevisionSourceOptions">
                                        {[
                                            { id: 'ALL', label: 'All' },
                                            { id: 'N5', label: 'N5' },
                                            { id: 'N4', label: 'N4' },
                                            { id: 'GROUP', label: 'Groups' }
                                        ].map(opt => (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                className={`RevisionSourceBtn ${revisionSourceType === opt.id ? 'active' : ''}`}
                                                onClick={() => handleRevisionSourceChange(opt.id)}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>

                                    {revisionSourceType === 'GROUP' && (
                                        vocabGroups.length > 0 ? (
                                            <select
                                                className="RevisionGroupSelect"
                                                value={revisionGroupId}
                                                onChange={(e) => handleRevisionSourceChange('GROUP', e.target.value)}
                                            >
                                                {vocabGroups.map(g => (
                                                    <option key={g.id} value={g.id}>
                                                        {g.name} ({getGroupWordCount(g)} words)
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <button
                                                type="button"
                                                className="GroupCreateChipBtn"
                                                onClick={openCreateGroupModal}
                                            >
                                                + Create a Group
                                            </button>
                                        )
                                    )}
                                </div>
                                <span className="RevisionPoolBadge">
                                    {validRevisionPool.length} word{validRevisionPool.length === 1 ? '' : 's'} in pool
                                </span>
                            </div>

                            <div className="RevisionHeader">
                                <div className="RevisionScore">
                                    Correct: <span className="RevisionScoreNumber">{correctCount}</span>
                                    <span style={{ marginLeft: '12px' }}>
                                        Confidence: <span className="RevisionScoreNumber">{revisionPoolConfidence}%</span>
                                    </span>
                                    <span style={{ marginLeft: '12px' }}>
                                        {users.length > 0 ? (
                                            <>
                                                {users.map((u, idx) => (
                                                    <span key={u.id} style={{ marginLeft: idx === 0 ? 0 : '10px' }}>
                                                        Max ({getUserDisplayName(u.id)}):{" "}
                                                        <span className="RevisionScoreNumber">{Number(maxScoresByUser?.[u.id] ?? 0)}</span>
                                                    </span>
                                                ))}
                                            </>
                                        ) : (
                                            <>
                                                Max ({userName || user}):{" "}
                                                <span className="RevisionScoreNumber">{Number(maxScoresByUser?.[user] ?? 0)}</span>
                                            </>
                                        )}
                                    </span>
                                </div>
                                <div>

                                <button
                                    className="RevisionFlip"
                                    onClick={flipRevisionMode}
                                    disabled={revisionLocked || validRevisionPool.length < 4}
                                    title="Flip question/answer direction"
                                >
                                    Flip
                                </button>
                                <button
                                    className="RevisionNext"
                                    onClick={() => {
                                        if (revisionLocked) return;
                                        startNextRevisionQuestion();
                                    }}
                                    disabled={revisionLocked || validRevisionPool.length < 4}
                                >
                                    Skip
                                </button>
                                </div>
                            </div>

                            {revisionSourceType === 'GROUP' && vocabGroups.length === 0 ? (
                                <div className="RevisionCard">
                                    <div style={{ textAlign: 'center', color: '#444' }}>
                                        No vocab groups yet. Create a group and add saved words to revise from it.
                                    </div>
                                    <button
                                        type="button"
                                        className="RevisionNext"
                                        style={{ margin: '0 auto', display: 'block' }}
                                        onClick={openCreateGroupModal}
                                    >
                                        + Create Group
                                    </button>
                                </div>
                            ) : validRevisionPool.length < 4 ? (
                                <div className="RevisionCard">
                                    <div style={{ textAlign: 'center', color: '#444' }}>
                                        {revisionSourceType === 'GROUP' && activeRevisionGroup
                                            ? `Group "${activeRevisionGroup.name}" has ${validRevisionPool.length} word${validRevisionPool.length === 1 ? '' : 's'}. Add at least 4 words to start revision.`
                                            : revisionSourceType === 'ALL'
                                                ? `You have ${validRevisionPool.length} saved word${validRevisionPool.length === 1 ? '' : 's'}. Add at least 4 saved words to start revision.`
                                                : `${revisionSourceType} has ${validRevisionPool.length} saved word${validRevisionPool.length === 1 ? '' : 's'}. Add at least 4 ${revisionSourceType} words to start revision.`}
                                    </div>
                                    {revisionSourceType === 'GROUP' && activeRevisionGroup && (
                                        <button
                                            type="button"
                                            className="RevisionNext"
                                            style={{ margin: '0 auto', display: 'block' }}
                                            onClick={() => openEditGroupModal(activeRevisionGroup)}
                                        >
                                            ✎ Manage Words in "{activeRevisionGroup.name}"
                                        </button>
                                    )}
                                </div>

                            ) : isQuestionLoading ? (
                                <div className="RevisionCard RevisionCardLoading">
                                    <div className="RevisionSpinner"></div>
                                    <p className="RevisionLoadingText">Preparing your next question...</p>
                                </div>
                            ) : revisionQuestion?.error ? (
                                <div className="RevisionCard">
                                    <div style={{ color: '#c5050c', fontWeight: 700, marginBottom: '8px' }}>&#9888;&#65039; Backend Error</div>
                                    <div style={{ fontSize: '13px', color: '#555', marginBottom: '16px' }}>{revisionQuestion.error}</div>
                                    <button className="RevisionNext" onClick={() => startNextRevisionQuestion()}>Try Again</button>
                                </div>
                            ) : !revisionQuestion ? (
                                <div className="RevisionCard">
                                    <div style={{ marginBottom: '16px', fontWeight: 600, color: '#333' }}>
                                        🎉 You’ve gone through all saved words for this session!
                                    </div>
                                    <button 
                                        className="RevisionNext" 
                                        style={{ margin: '0 auto', display: 'block' }}
                                        onClick={() => {
                                            revisionPickInFlightRef.current = false;
                                            initRevisionSessionIfNeeded(true);
                                            startNextRevisionQuestion();
                                        }}
                                    >
                                        🔄 Restart Revision Session
                                    </button>
                                </div>
                            ) : (
                                <div className="RevisionCard" key={revisionQuestion.id}>
                                    <div className="RevisionPrompt">
                                        {revisionQuestion?.mode === 'en_to_jp' ? (
                                            <div className="RevisionKana" style={{ width: '100%' }}>
                                                {revisionQuestion?.meaning}
                                            </div>
                                        ) : (
                                            <>
                                                <div className="RevisionKana">{revisionQuestion?.word}</div>
                                                <div className="RevisionKanji">{revisionQuestion?.kanji}</div>
                                            </>
                                        )}
                                    </div>

                                    <div className="RevisionOptions">
                                        {(revisionQuestion?.options || []).map((opt, idx) => (
                                            <button
                                                key={`${opt}-${idx}`}
                                                className="RevisionOption"
                                                disabled={revisionLocked}
                                                onClick={() => {
                                                    if (revisionLocked || !revisionQuestion) return;
                                                    setRevisionLocked(true);

                                                    const isCorrect = revisionQuestion.mode === 'en_to_jp'
                                                        ? (opt.includes(revisionQuestion.word) || (revisionQuestion.kanji && opt.includes(revisionQuestion.kanji)) || String(opt).trim().toLowerCase() === String(revisionQuestion.correctAnswer).trim().toLowerCase())
                                                        : String(opt).trim().toLowerCase() === String(revisionQuestion.correctAnswer).trim().toLowerCase();

                                                    revisionQuestionRef.current = revisionQuestion;
                                                    revisionSessionRef.current.asked.add(revisionQuestion.id);

                                                    if (isCorrect) {
                                                        setCorrectCount(c => c + 1);
                                                    } else {
                                                        setWrongAnswers(prev => ([
                                                            {
                                                                mode: revisionQuestion.mode,
                                                                prompt: revisionQuestion.mode === 'en_to_jp' ? revisionQuestion.meaning : `${revisionQuestion.word} (${revisionQuestion.kanji})`,
                                                                word: revisionQuestion.word,
                                                                kanji: revisionQuestion.kanji,
                                                                meaning: revisionQuestion.meaning,
                                                                correctAnswer: revisionQuestion.correctAnswer,
                                                                chosenAnswer: opt
                                                            },
                                                            ...prev
                                                        ]));
                                                    }

                                                    startNextRevisionQuestion();
                                                    updateWordConfidence(
                                                        revisionQuestion.id,
                                                        revisionQuestion.word,
                                                        revisionQuestion.meaning,
                                                        isCorrect
                                                    );
                                                    recordLearningActivity(user, {
                                                        section: 'vocab',
                                                        action: 'vocab_quiz',
                                                        itemId: revisionQuestion.id,
                                                        effort: 1,
                                                        metadata: {
                                                            word: revisionQuestion.word,
                                                            isCorrect,
                                                            mode: revisionQuestion.mode
                                                        }
                                                    }).catch(() => {});
                                                }}
                                            >
                                                {opt}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="RevisionSidebar">
                            <div className="RevisionSidebarTitle">Wrong answers</div>
                            {wrongAnswers.length === 0 ? (
                                <div className="RevisionSidebarEmpty">No wrong answers yet.</div>
                            ) : (
                                <ul className="RevisionWrongList">
                                    {wrongAnswers.map((w, i) => (
                                        <li key={`${w.word}-${w.kanji}-${i}`} className="RevisionWrongItem">
                                            <div className="RevisionWrongWord">
                                                {w.mode === 'en_to_jp' ? w.meaning : `${w.word} (${w.kanji})`}
                                            </div>
                                            <div className="RevisionWrongMeta">
                                                Correct: {w.correctAnswer}
                                            </div>
                                            <div className="RevisionWrongMeta">
                                                You chose: {w.chosenAnswer}
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

export default VocabSection;