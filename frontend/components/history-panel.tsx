"use client";

/**
 * HistoryPanel — Time-Travel Playback UI
 *
 * Design decisions:
 * • Absolutely overlays the editor section so the live Yjs provider keeps
 *   running underneath — other users can still edit, nothing is interrupted.
 * • Uses its own Monaco instance (key="history-<fileId>") so it is completely
 *   separate from the live editable instance.  readOnly + domReadOnly means
 *   the user literally cannot type into it.
 * • Replay calls are debounced at 100 ms on manual scrub, so dragging quickly
 *   doesn't fire a request on every pixel.
 * • Play mode uses a fixed 350 ms interval and calls replay directly (no
 *   debounce — the interval itself is the rate limiter).
 * • All mutable values touched inside the play interval are stored in refs
 *   to avoid stale-closure bugs.
 */

import Editor from "@monaco-editor/react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronFirst,
  ChevronLast,
  Clock,
  Loader2,
  Pause,
  Play,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchHistory, replayHistory, type HistoryTimeline } from "@/lib/api";
import { Button } from "@/components/ui/button";

// ── Types ──────────────────────────────────────────────────────────────────────

type Props = {
  slug: string;
  fileId: string;
  language: string;
  onClose: () => void;
};

// ── Helpers ────────────────────────────────────────────────────────────────────

const palette = [
  "#38BDF8", "#34D399", "#FBBF24", "#F472B6",
  "#A78BFA", "#FB923C", "#E879F9", "#22D3EE",
];

function colorFromName(name: string): string {
  return palette[
    name.split("").reduce((s, c) => s + c.charCodeAt(0), 0) % palette.length
  ];
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString([], {
    month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

const PLAY_INTERVAL_MS = 350; // ms between auto-advance steps

// ── Component ──────────────────────────────────────────────────────────────────

export function HistoryPanel({ slug, fileId, language, onClose }: Props) {
  // ── State ──────────────────────────────────────────────────────────────────
  const [timeline, setTimeline]           = useState<HistoryTimeline | null>(null);
  const [isLoading, setIsLoading]         = useState(true);
  const [error, setError]                 = useState("");
  const [scrubIndex, setScrubIndex]       = useState(0);
  const [replayContent, setReplayContent] = useState("");
  const [isReplaying, setIsReplaying]     = useState(false);
  const [isPlaying, setIsPlaying]         = useState(false);

  // ── Refs (stable across renders, safe inside intervals) ────────────────────
  const timelineRef     = useRef<HistoryTimeline | null>(null);
  const scrubIndexRef   = useRef(0);
  const debounceRef     = useRef<ReturnType<typeof setTimeout>>();
  const playIntervalRef = useRef<ReturnType<typeof setInterval>>();
  const isReplayingRef  = useRef(false); // guard against overlapping replays during play

  // Keep timeline ref in sync
  useEffect(() => { timelineRef.current = timeline; }, [timeline]);

  // ── Core replay function ───────────────────────────────────────────────────
  /**
   * Asks the server to reconstruct the file at position `index` in the
   * timeline.  index=0 means "before any recorded edits".
   * index=updates.length means "latest recorded state".
   */
  const performReplay = useCallback(
    async (index: number, tl?: HistoryTimeline) => {
      const t = tl ?? timelineRef.current;
      if (!t) return;

      if (isReplayingRef.current) return; // skip if already in flight (during play)
      isReplayingRef.current = true;
      setIsReplaying(true);

      // Determine the timestamp we want content "up to".
      // index 0 → use fileCreatedAt (will return empty or initial snapshot).
      // index k → use timestamp of the k-th update (1-indexed).
      const upTo =
        index === 0
          ? t.fileCreatedAt
          : t.updates[Math.min(index, t.updates.length) - 1].timestamp;

      try {
        const result = await replayHistory(slug, fileId, upTo);
        if (result) setReplayContent(result.content);
      } catch {
        // Keep showing the last good content — a transient network error
        // during scrubbing shouldn't blank the editor.
      } finally {
        isReplayingRef.current = false;
        setIsReplaying(false);
      }
    },
    [slug, fileId]
  );

  // ── Load timeline on mount ─────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);

    fetchHistory(slug, fileId)
      .then(async (data) => {
        if (cancelled || !data) {
          if (!cancelled) setError("Failed to load history.");
          return;
        }
        setTimeline(data);
        timelineRef.current = data;

        // Default to the latest position so user sees the current state first.
        const latest = data.updates.length;
        setScrubIndex(latest);
        scrubIndexRef.current = latest;

        if (latest > 0) {
          await performReplay(latest, data);
        }
      })
      .catch(() => { if (!cancelled) setError("Failed to load history."); })
      .finally(() => { if (!cancelled) setIsLoading(false); });

    return () => { cancelled = true; };
  }, [slug, fileId, performReplay]);

  // ── Cleanup intervals on unmount ───────────────────────────────────────────
  useEffect(() => {
    return () => {
      clearTimeout(debounceRef.current);
      clearInterval(playIntervalRef.current);
    };
  }, []);

  // ── Scrub handler (debounced 100 ms) ───────────────────────────────────────
  function handleScrubChange(index: number) {
    setScrubIndex(index);
    scrubIndexRef.current = index;
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => performReplay(index), 100);
  }

  // ── Play / Pause ───────────────────────────────────────────────────────────
  function togglePlay() {
    if (isPlaying) {
      clearInterval(playIntervalRef.current);
      setIsPlaying(false);
      return;
    }

    const t = timelineRef.current;
    if (!t || t.updates.length === 0) return;

    // Restart from beginning if already at the end.
    if (scrubIndexRef.current >= t.updates.length) {
      setScrubIndex(0);
      scrubIndexRef.current = 0;
    }

    setIsPlaying(true);

    playIntervalRef.current = setInterval(() => {
      const t = timelineRef.current;
      if (!t) return;

      const next = scrubIndexRef.current + 1;
      if (next > t.updates.length) {
        clearInterval(playIntervalRef.current);
        setIsPlaying(false);
        return;
      }

      setScrubIndex(next);
      scrubIndexRef.current = next;
      performReplay(next);
    }, PLAY_INTERVAL_MS);
  }

  // ── Derived values ─────────────────────────────────────────────────────────
  const totalUpdates  = timeline?.updates.length ?? 0;
  const isAtLatest    = scrubIndex >= totalUpdates;
  const currentEntry  = scrubIndex > 0 && timeline
    ? timeline.updates[Math.min(scrubIndex, totalUpdates) - 1]
    : null;

  // Unique authors in the order they first appear
  const authors = timeline
    ? Array.from(new Map(timeline.updates.map((u) => [u.clientId, u])).values())
    : [];

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className="absolute inset-0 z-20 flex flex-col"
      style={{ background: "#080A0F" }}
    >
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[#181C26] bg-[#0B0D12] px-3">
        {/* Icon + title */}
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Clock className="h-4 w-4 text-[#F2994A]" />
          <span>History</span>
        </div>

        {/* Who / when */}
        <div className="ml-1 hidden text-xs text-[#868C9C] sm:block">
          {isLoading
            ? "Loading…"
            : totalUpdates === 0
            ? "— no edits recorded yet"
            : currentEntry
            ? (
              <span>
                — edit by{" "}
                <span style={{ color: colorFromName(currentEntry.clientId) }}>
                  {currentEntry.clientId}
                </span>{" "}
                · {formatDate(currentEntry.timestamp)}
              </span>
            )
            : "— before any edits"}
        </div>

        {/* Author legend */}
        <div className="ml-auto hidden shrink-0 items-center gap-3 sm:flex">
          {authors.map(({ clientId }) => (
            <span key={clientId} className="flex items-center gap-1 text-xs text-[#868C9C]">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: colorFromName(clientId) }}
              />
              {clientId}
            </span>
          ))}
        </div>

        {/* Controls */}
        <div className="flex shrink-0 items-center gap-0.5 sm:ml-4">
          {/* Jump to start */}
          <Button
            variant="ghost" size="icon"
            className="h-7 w-7"
            disabled={isLoading || scrubIndex === 0}
            onClick={() => handleScrubChange(0)}
            title="Jump to start"
          >
            <ChevronFirst className="h-4 w-4" />
          </Button>

          {/* Play / Pause */}
          <Button
            variant="ghost" size="icon"
            className="h-7 w-7"
            disabled={isLoading || totalUpdates === 0}
            onClick={togglePlay}
            title={isPlaying ? "Pause" : "Play history"}
          >
            {isPlaying
              ? <Pause className="h-4 w-4 text-[#F2994A]" />
              : <Play  className="h-4 w-4 text-[#F2994A]" />}
          </Button>

          {/* Jump to latest */}
          <Button
            variant="ghost" size="icon"
            className="h-7 w-7"
            disabled={isLoading || isAtLatest}
            onClick={() => handleScrubChange(totalUpdates)}
            title="Jump to latest"
          >
            <ChevronLast className="h-4 w-4" />
          </Button>

          {/* Divider */}
          <span className="mx-1 h-4 w-px bg-[#232838]" />

          {/* Close */}
          <Button
            variant="ghost" size="icon"
            className="h-7 w-7"
            onClick={onClose}
            title="Close history"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* ── Read-only editor area ───────────────────────────────────────────── */}
      <div className="relative min-h-0 flex-1">
        {/* Replay loading spinner overlay */}
        <AnimatePresence>
          {(isLoading || isReplaying) && (
            <motion.div
              key="overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-10 flex items-center justify-center"
              style={{ background: "rgba(8,10,15,0.55)", backdropFilter: "blur(4px)" }}
            >
              <Loader2 className="h-6 w-6 animate-spin text-[#F2994A]" />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Error state */}
        {!isLoading && error && (
          <div className="flex h-full items-center justify-center text-sm text-red-400">
            {error}
          </div>
        )}

        {/* Empty-history placeholder */}
        {!isLoading && !error && totalUpdates === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-[#3A4152]">
            <Clock className="h-12 w-12 opacity-25" />
            <div className="text-center">
              <p className="text-sm font-medium text-[#868C9C]">No history captured yet</p>
              <p className="mt-1 max-w-xs text-xs opacity-80">
                Every edit from this point forward will be recorded here.
                Start typing to generate your first history entry.
              </p>
            </div>
          </div>
        )}

        {/* Read-only Monaco — an entirely separate instance from the live editor.
            The `key` prop forces React to mount a fresh instance per file,
            preventing any state leaking between history view and live editing. */}
        {!error && (
          <Editor
            key={`history-${fileId}`}
            height="100%"
            theme="vs-dark"
            language={language}
            value={replayContent}
            options={{
              readOnly:             true,
              domReadOnly:          true,
              automaticLayout:      true,
              minimap:              { enabled: false },
              scrollBeyondLastLine: false,
              fontSize:             14,
              lineHeight:           22,
              padding:              { top: 16, bottom: 16 },
              renderLineHighlight:  "none",
              // Subtle visual cue that this is read-only
              renderWhitespace:     "none",
              cursorStyle:          "underline",
            }}
          />
        )}
      </div>

      {/* ── Timeline scrubber ──────────────────────────────────────────────── */}
      <div className="shrink-0 border-t border-[#181C26] bg-[#0D0F16] px-4 pb-3 pt-3">
        {!isLoading && totalUpdates > 0 ? (
          <>
            {/* Time labels row */}
            <div className="mb-2 flex items-center justify-between text-[10px] text-[#3A4152]">
              <span>{formatTime(timeline!.fileCreatedAt)}</span>
              {isAtLatest ? (
                <span className="flex items-center gap-1.5 font-medium text-[#2DD4BF]">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#2DD4BF]" />
                  LIVE
                </span>
              ) : (
                <span>{formatTime(timeline!.updates[totalUpdates - 1].timestamp)}</span>
              )}
            </div>

            {/* ── Scrubber track ────────────────────────────────────────────── */}
            <div className="relative flex h-10 items-center">
              {/* Background track */}
              <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[#181C26]" />

              {/* Filled (progress) track */}
              <div
                className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-[#F2994A] to-[#F59E0B] transition-all duration-100"
                style={{ width: `${(scrubIndex / totalUpdates) * 100}%` }}
              />

              {/* ── Tick marks — one per update, coloured by author ──────────
                  We render up to 800 ticks; above that we sub-sample so the
                  DOM doesn't get overwhelming. */}
              {(totalUpdates <= 800
                ? timeline!.updates
                : timeline!.updates.filter((_, i) => i % Math.ceil(totalUpdates / 800) === 0)
              ).map((update, i, arr) => {
                // Re-map sampled index back to proportional position
                const originalIndex =
                  totalUpdates <= 800
                    ? i
                    : i * Math.ceil(totalUpdates / 800);
                const pct = ((originalIndex + 1) / totalUpdates) * 100;
                const isMajor = originalIndex % 10 === 9;

                return (
                  <span
                    key={update.id}
                    className="absolute rounded-full opacity-75 transition-opacity hover:opacity-100"
                    style={{
                      left:            `${pct}%`,
                      top:             "50%",
                      width:           "2px",
                      height:          isMajor ? "14px" : "8px",
                      transform:       "translate(-50%, -50%)",
                      backgroundColor: colorFromName(update.clientId),
                    }}
                    title={`${update.clientId} · ${formatTime(update.timestamp)}`}
                  />
                );
              })}

              {/* Thumb — positioned at scrubIndex */}
              <div
                className="absolute top-1/2 z-10 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-lg ring-2 ring-[#F2994A] transition-all duration-100"
                style={{
                  left:       `${(scrubIndex / totalUpdates) * 100}%`,
                  background: "#0B0D12",
                }}
              />

              {/* Transparent range input overlaid for pointer interaction.
                  `opacity-0` keeps it invisible; pointer-events stay active. */}
              <input
                type="range"
                min={0}
                max={totalUpdates}
                step={1}
                value={scrubIndex}
                onChange={(e) => {
                  if (isPlaying) {
                    clearInterval(playIntervalRef.current);
                    setIsPlaying(false);
                  }
                  handleScrubChange(Number(e.target.value));
                }}
                className="absolute inset-0 w-full cursor-pointer opacity-0"
                aria-label="History scrubber"
              />
            </div>

            {/* Step counter row */}
            <div className="mt-1.5 flex items-center justify-between text-[10px] text-[#3A4152]">
              <span>
                Edit <span className="text-[#868C9C]">{scrubIndex}</span> of{" "}
                <span className="text-[#868C9C]">{totalUpdates}</span>
              </span>
              {currentEntry && (
                <span>
                  by{" "}
                  <span style={{ color: colorFromName(currentEntry.clientId) }}>
                    {currentEntry.clientId}
                  </span>
                </span>
              )}
            </div>
          </>
        ) : !isLoading && (
          <div className="py-1 text-center text-xs text-[#3A4152]">
            Start editing to generate history
          </div>
        )}

        {isLoading && (
          <div className="flex items-center justify-center gap-2 py-2 text-xs text-[#3A4152]">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading timeline…
          </div>
        )}
      </div>
    </motion.div>
  );
}
