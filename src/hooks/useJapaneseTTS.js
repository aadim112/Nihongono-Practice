import { useState, useEffect, useRef, useCallback } from "react";

const DEFAULT_API_URL = (
  process.env.REACT_APP_TTS_API_URL || "https://aadi.taila3fdcb.ts.net:8443"
).replace(/\/+$/, "");

function deriveWsUrl(restUrl) {
  const base = String(restUrl || "https://aadi.taila3fdcb.ts.net:8443").replace(/\/+$/, "");
  if (base.startsWith("https://")) {
    return `wss://${base.slice("https://".length)}/ws/tts`;
  }
  if (base.startsWith("http://")) {
    return `ws://${base.slice("http://".length)}/ws/tts`;
  }
  return "wss://aadi.taila3fdcb.ts.net:8443/ws/tts";
}

const DEFAULT_WS_URL = (
  process.env.REACT_APP_TTS_WS_URL || deriveWsUrl(DEFAULT_API_URL)
).replace(/\/+$/, "");

const DEFAULT_API_KEY = process.env.REACT_APP_TTS_API_KEY || "";

export const FALLBACK_TTS_VOICES = [
  { id: "jf_alpha", label: "Alpha (Female)", gender: "female", language: "ja", available_on_kokoro: true },
  { id: "jf_gongitsune", label: "Gongitsune (Female)", gender: "female", language: "ja", available_on_kokoro: true },
  { id: "jf_tebukuro", label: "Tebukuro (Female)", gender: "female", language: "ja", available_on_kokoro: true },
  { id: "jf_nezumi", label: "Nezumi (Male)", gender: "male", language: "ja", available_on_kokoro: true },
];

const MAX_RECONNECT_ATTEMPTS = 2;

export function stripTTSTags(text) {
  if (!text) return "";
  return String(text)
    .replace(/\[(?:pause|rate|baserate|voice):[^\]]+\]/gi, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function encodePcm16ChunksToWavBlob(chunks, sampleRate = 24000, channels = 1) {
  let totalBytes = 0;
  for (const c of chunks) {
    totalBytes += c.byteLength;
  }
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const buffer = new ArrayBuffer(44 + totalBytes);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + totalBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, totalBytes, true);

  const out = new Uint8Array(buffer, 44);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

export default function useJapaneseTTS({
  apiUrl = DEFAULT_API_URL,
  wsUrl = DEFAULT_WS_URL,
  apiKey = DEFAULT_API_KEY,
} = {}) {
  const [voices, setVoices] = useState(FALLBACK_TTS_VOICES);
  const [selectedVoice, setSelectedVoice] = useState("jf_alpha");
  const [speed, setSpeed] = useState(0.95);
  const [serverStatus, setServerStatus] = useState("unknown"); // 'online' | 'offline' | 'unknown'

  // Playback / streaming state
  const [status, setStatus] = useState("idle"); // 'idle' | 'connecting' | 'streaming' | 'playing' | 'paused' | 'complete' | 'error'
  const [error, setError] = useState("");
  const [activeSentenceIndex, setActiveSentenceIndex] = useState(-1);
  const [activeSentenceText, setActiveSentenceText] = useState("");
  const [completedSentences, setCompletedSentences] = useState(0);
  const [totalSentences, setTotalSentences] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [cachedAudioUrls, setCachedAudioUrls] = useState({}); // { [cacheKey]: wavBlobUrl }

  const wsRef = useRef(null);
  const audioCtxRef = useRef(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef(new Set());
  const sessionFormatRef = useRef({ sampleRate: 24000, channels: 1 });
  const sessionChunksRef = useRef([]);
  const activeCacheKeyRef = useRef("");
  const cachedUrlsRef = useRef({});
  const manualStopRef = useRef(false);
  const serverDoneRef = useRef(false);
  const serverErrorRef = useRef(false);
  const lastRequestRef = useRef(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const finishTimerRef = useRef(null);
  const unmountedRef = useRef(false);

  const buildHeaders = useCallback(() => {
    const headers = { "Content-Type": "application/json" };
    if (apiKey) {
      headers["X-API-Key"] = apiKey;
    }
    return headers;
  }, [apiKey]);

  const buildWsUrl = useCallback(() => {
    if (!apiKey) return wsUrl;
    const sep = wsUrl.includes("?") ? "&" : "?";
    return `${wsUrl}${sep}api_key=${encodeURIComponent(apiKey)}`;
  }, [wsUrl, apiKey]);

  const checkHealth = useCallback(async () => {
    try {
      const res = await fetch(`${apiUrl}/health`, {
        method: "GET",
        headers: apiKey ? { "X-API-Key": apiKey } : undefined,
      });
      if (res.ok) {
        setServerStatus("online");
        return await res.json();
      }
      setServerStatus("offline");
      return null;
    } catch {
      setServerStatus("offline");
      return null;
    }
  }, [apiUrl, apiKey]);

  // Fetch available voices from GET /voices with safe fallback
  useEffect(() => {
    let active = true;
    const loadVoices = async () => {
      try {
        const res = await fetch(`${apiUrl}/voices`, {
          method: "GET",
          headers: apiKey ? { "X-API-Key": apiKey } : undefined,
        });
        if (!res.ok) throw new Error("voices request failed");
        const data = await res.json();
        if (!active) return;
        const list = Array.isArray(data?.voices) && data.voices.length > 0
          ? data.voices
          : FALLBACK_TTS_VOICES;
        setVoices(list);
        if (data?.default_voice) {
          setSelectedVoice(data.default_voice);
        }
        setServerStatus("online");
      } catch {
        if (!active) return;
        setVoices(FALLBACK_TTS_VOICES);
        setServerStatus("offline");
      }
    };
    loadVoices();
    return () => {
      active = false;
    };
  }, [apiUrl, apiKey]);

  const ensureAudioContext = useCallback((sampleRate = 24000) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error("Web Audio API is not supported in this browser.");
    }
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioCtx({ sampleRate });
    }
    return audioCtxRef.current;
  }, []);

  const stopAllSources = useCallback(() => {
    if (finishTimerRef.current) {
      clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
    activeSourcesRef.current.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {}
    });
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
  }, []);

  const closeSocket = useCallback((sendCancel = false) => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    if (sendCancel && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "cancel" }));
      } catch {}
    }
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      try {
        ws.close();
      } catch {}
    }
  }, []);

  const schedulePcmChunk = useCallback(
    (arrayBuffer) => {
      if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 2) {
        return;
      }
      const { sampleRate, channels } = sessionFormatRef.current;
      const safeByteLength = arrayBuffer.byteLength - (arrayBuffer.byteLength % 2);
      if (safeByteLength <= 0) return;

      // Save raw PCM chunk so completed audio can be replayed infinitely without regenerating
      const chunkCopy = new Uint8Array(arrayBuffer.slice(0, safeByteLength));
      sessionChunksRef.current.push(chunkCopy);

      const pcm16 = new Int16Array(arrayBuffer, 0, safeByteLength / 2);
      const frameCount = Math.floor(pcm16.length / channels);
      if (frameCount <= 0) return;

      const ctx = ensureAudioContext(sampleRate);
      if (ctx.state === "suspended" && !isPaused) {
        ctx.resume().catch(() => {});
      }

      const audioBuffer = ctx.createBuffer(channels, frameCount, sampleRate);
      for (let ch = 0; ch < channels; ch++) {
        const channelData = audioBuffer.getChannelData(ch);
        if (channels === 1) {
          for (let i = 0; i < frameCount; i++) {
            channelData[i] = pcm16[i] / 32768.0;
          }
        } else {
          for (let i = 0; i < frameCount; i++) {
            channelData[i] = pcm16[i * channels + ch] / 32768.0;
          }
        }
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.05, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + audioBuffer.duration;
      activeSourcesRef.current.add(source);

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (
          !unmountedRef.current &&
          serverDoneRef.current &&
          activeSourcesRef.current.size === 0
        ) {
          setStatus("complete");
          setIsPaused(false);
          setActiveSentenceIndex(-1);
          setActiveSentenceText("");
          nextPlayTimeRef.current = 0;
        }
      };

      source.start(startAt);
    },
    [ensureAudioContext, isPaused]
  );

  const stop = useCallback(() => {
    manualStopRef.current = true;
    serverDoneRef.current = false;
    serverErrorRef.current = false;
    reconnectAttemptsRef.current = 0;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    closeSocket(true);
    stopAllSources();
    if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }
    setIsPaused(false);
    setStatus("idle");
    setActiveSentenceIndex(-1);
    setActiveSentenceText("");
    setCompletedSentences(0);
    setTotalSentences(0);
    setError("");
  }, [closeSocket, stopAllSources]);

  const pause = useCallback(async () => {
    if (!audioCtxRef.current || audioCtxRef.current.state !== "running") return;
    try {
      await audioCtxRef.current.suspend();
      setIsPaused(true);
      setStatus("paused");
    } catch {}
  }, []);

  const resume = useCallback(async () => {
    if (!audioCtxRef.current || audioCtxRef.current.state !== "suspended") return;
    try {
      await audioCtxRef.current.resume();
      setIsPaused(false);
      setStatus(serverDoneRef.current ? "playing" : "streaming");
    } catch {}
  }, []);

  const connectAndStream = useCallback(
    (text, voice, rate, sessionId) => {
      closeSocket(false);
      stopAllSources();

      setError("");
      setStatus("connecting");
      setIsPaused(false);
      setActiveSentenceIndex(-1);
      setActiveSentenceText("");
      setCompletedSentences(0);
      setTotalSentences(0);
      sessionChunksRef.current = [];
      serverDoneRef.current = false;
      serverErrorRef.current = false;

      // Ensure AudioContext is unlocked on user gesture
      try {
        const ctx = ensureAudioContext(24000);
        if (ctx.state === "suspended") {
          ctx.resume().catch(() => {});
        }
      } catch (ctxErr) {
        setStatus("error");
        setError(ctxErr.message || "Audio playback is unavailable.");
        return;
      }

      const fullWsUrl = buildWsUrl();
      let ws;
      try {
        ws = new WebSocket(fullWsUrl);
      } catch (err) {
        setStatus("error");
        setError("Could not open WebSocket connection to TTS server.");
        return;
      }

      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        if (manualStopRef.current || unmountedRef.current) {
          closeSocket(false);
          return;
        }
        reconnectAttemptsRef.current = 0;
        setServerStatus("online");
        setStatus("streaming");
        ws.send(
          JSON.stringify({
            type: "start",
            text,
            voice,
            speed: rate,
            session_id: sessionId,
          })
        );
      };

      ws.onmessage = (event) => {
        if (unmountedRef.current || manualStopRef.current) return;

        if (event.data instanceof ArrayBuffer) {
          schedulePcmChunk(event.data);
          return;
        }

        if (typeof event.data === "string") {
          let msg;
          try {
            msg = JSON.parse(event.data);
          } catch {
            return;
          }

          switch (msg.type) {
            case "start":
              sessionFormatRef.current = {
                sampleRate: Number(msg.sample_rate) || 24000,
                channels: Number(msg.channels) || 1,
              };
              setTotalSentences(Number(msg.total_sentences) || 0);
              setCompletedSentences(0);
              setStatus("streaming");
              break;

            case "sentence_started":
              setActiveSentenceIndex(
                typeof msg.sentence_index === "number" ? msg.sentence_index : -1
              );
              setActiveSentenceText(msg.text || "");
              if (!isPaused) {
                setStatus("streaming");
              }
              break;

            case "sentence_complete":
              setCompletedSentences((prev) => {
                const nextIdx = typeof msg.sentence_index === "number"
                  ? msg.sentence_index + 1
                  : prev + 1;
                return Math.max(prev, nextIdx);
              });
              break;

            case "pause":
              // Followed by binary PCM silence chunks
              break;

            case "complete":
              serverDoneRef.current = true;
              if (typeof msg.total_sentences === "number" && msg.total_sentences > 0) {
                setCompletedSentences(msg.total_sentences);
                setTotalSentences(msg.total_sentences);
              }
              // Build reusable WAV Blob URL from collected PCM chunks so user can replay anytime
              if (sessionChunksRef.current.length > 0 && activeCacheKeyRef.current) {
                try {
                  const { sampleRate, channels } = sessionFormatRef.current;
                  const wavBlob = encodePcm16ChunksToWavBlob(
                    sessionChunksRef.current,
                    sampleRate,
                    channels
                  );
                  const wavUrl = URL.createObjectURL(wavBlob);
                  const cacheKey = activeCacheKeyRef.current;
                  if (cachedUrlsRef.current[cacheKey]) {
                    try {
                      URL.revokeObjectURL(cachedUrlsRef.current[cacheKey]);
                    } catch {}
                  }
                  cachedUrlsRef.current[cacheKey] = wavUrl;
                  setCachedAudioUrls((prev) => ({ ...prev, [cacheKey]: wavUrl }));
                } catch {}
              }
              closeSocket(false);
              if (activeSourcesRef.current.size === 0) {
                setStatus("complete");
                setActiveSentenceIndex(-1);
                setActiveSentenceText("");
                nextPlayTimeRef.current = 0;
              } else {
                setStatus("playing");
              }
              break;

            case "cancelled":
              closeSocket(false);
              stopAllSources();
              setStatus("idle");
              setActiveSentenceIndex(-1);
              setActiveSentenceText("");
              break;

            case "error":
              serverErrorRef.current = true;
              setError(msg.message || "TTS streaming error.");
              setStatus("error");
              closeSocket(false);
              stopAllSources();
              break;

            default:
              break;
          }
        }
      };

      ws.onerror = () => {
        if (manualStopRef.current || serverDoneRef.current || unmountedRef.current) return;
        setServerStatus("offline");
      };

      ws.onclose = (event) => {
        wsRef.current = null;
        if (
          manualStopRef.current ||
          serverDoneRef.current ||
          serverErrorRef.current ||
          unmountedRef.current
        ) {
          return;
        }
        const closeDetail = event?.code
          ? ` (code ${event.code}${event.reason ? `: ${event.reason}` : ""})`
          : "";
        // Unexpected disconnect: attempt safe reconnection
        if (
          lastRequestRef.current &&
          reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS
        ) {
          reconnectAttemptsRef.current += 1;
          setStatus("connecting");
          setError(
            `Connection lost${closeDetail}. Reconnecting (${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})…`
          );
          reconnectTimerRef.current = setTimeout(() => {
            if (!manualStopRef.current && !unmountedRef.current && lastRequestRef.current) {
              const req = lastRequestRef.current;
              connectAndStream(req.text, req.voice, req.speed, req.sessionId);
            }
          }, 1200);
        } else {
          setStatus("error");
          setError(
            `Could not connect to Japanese TTS server (${wsUrl})${closeDetail}. Please check browser network permissions or verify the server is reachable.`
          );
        }
      };
    },
    [buildWsUrl, closeSocket, ensureAudioContext, isPaused, schedulePcmChunk, stopAllSources, wsUrl]
  );

  const play = useCallback(
    (text, opts = {}) => {
      const clean = String(text || "").trim();
      if (!clean) return;
      manualStopRef.current = false;
      reconnectAttemptsRef.current = 0;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const voiceToUse = opts.voice || selectedVoice || "jf_alpha";
      const speedToUse = Math.max(0.5, Math.min(2.0, Number(opts.speed ?? speed) || 0.95));
      const sessionId = opts.sessionId || `sess_${Date.now()}`;
      const cacheKey = opts.cacheKey || `${voiceToUse}|${speedToUse}|${clean}`;
      activeCacheKeyRef.current = cacheKey;
      lastRequestRef.current = {
        text: clean,
        voice: voiceToUse,
        speed: speedToUse,
        sessionId,
      };
      connectAndStream(clean, voiceToUse, speedToUse, sessionId);
    },
    [connectAndStream, selectedVoice, speed]
  );

  // Full cleanup on unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      manualStopRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
      closeSocket(true);
      stopAllSources();
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      Object.values(cachedUrlsRef.current).forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      });
      cachedUrlsRef.current = {};
    };
  }, [closeSocket, stopAllSources]);

  const getCachedAudioUrl = useCallback(
    (cacheKey) => cachedAudioUrls[cacheKey] || "",
    [cachedAudioUrls]
  );

  const isActive = status === "connecting" || status === "streaming" || status === "playing" || status === "paused";

  return {
    apiUrl,
    wsUrl,
    voices,
    selectedVoice,
    setSelectedVoice,
    speed,
    setSpeed,
    serverStatus,
    checkHealth,
    status,
    error,
    activeSentenceIndex,
    activeSentenceText,
    completedSentences,
    totalSentences,
    isActive,
    isPaused,
    isPlaying: status === "streaming" || status === "playing",
    isStreaming: status === "streaming",
    isConnecting: status === "connecting",
    getCachedAudioUrl,
    play,
    stop,
    pause,
    resume,
    buildHeaders,
  };
}
