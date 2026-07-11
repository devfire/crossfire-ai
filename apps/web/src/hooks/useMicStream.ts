import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveRoundSocket } from "../api/live";
import { MicCapture, type MicStatus } from "../audio/MicCapture";

export type MicStreamState = {
  status: MicStatus;
  localRms: number;
  serverRms: number;
  serverChunks: number;
  serverBytes: number;
  serverSpeaking: boolean;
  pushToTalk: boolean;
  error: string | null;
};

export type UseMicStreamOptions = {
  /**
   * When true, open the hardware mic as soon as the live socket is up.
   * Capture stays local (meters / VAD) even if uploads are gated.
   */
  autoStart?: boolean;
  /**
   * When false, do not send audio.* on the wire (server rejects until live+phase).
   * Local levels still update so the UI can show readiness before start_round.
   */
  uploadEnabled?: boolean;
};

/**
 * Binds MicCapture → LiveRoundSocket audio.* messages.
 * Socket is source of truth for server ack metrics.
 */
export function useMicStream(
  socket: LiveRoundSocket | null,
  opts: UseMicStreamOptions = {},
) {
  const autoStart = opts.autoStart ?? true;
  const uploadEnabled = opts.uploadEnabled ?? true;
  const uploadEnabledRef = useRef(uploadEnabled);
  uploadEnabledRef.current = uploadEnabled;

  const socketRef = useRef(socket);
  socketRef.current = socket;

  const micRef = useRef<MicCapture | null>(null);
  const startingRef = useRef(false);
  const [state, setState] = useState<MicStreamState>({
    status: "idle",
    localRms: 0,
    serverRms: 0,
    serverChunks: 0,
    serverBytes: 0,
    serverSpeaking: false,
    pushToTalk: false,
    error: null,
  });

  const stop = useCallback(() => {
    startingRef.current = false;
    micRef.current?.stop();
    micRef.current = null;
  }, []);

  const start = useCallback(async () => {
    const live = socketRef.current;
    if (!live?.isOpen) {
      setState((s) => ({
        ...s,
        error: "Live socket not connected",
        status: "error",
      }));
      return;
    }
    if (startingRef.current) return;
    // Already capturing (possibly muted) — leave it alone.
    if (micRef.current?.isAcquired) return;
    // Drop a failed shell so Retry / re-auto can rebuild.
    micRef.current = null;

    startingRef.current = true;
    setState((s) => ({ ...s, error: null }));
    const mic = new MicCapture(
      {
        onStatus: (status) => setState((s) => ({ ...s, status })),
        onLocalLevel: (localRms) => setState((s) => ({ ...s, localRms })),
        onChunk: (chunk) => {
          if (!uploadEnabledRef.current) return;
          // LiveRoundSocket drops silently while reconnecting (isOpen false).
          socketRef.current?.send({
            type: "audio.chunk",
            seq: chunk.seq,
            codec: chunk.codec,
            sampleRate: chunk.sampleRate,
            data: chunk.data,
          });
        },
        onMark: (event) => {
          if (!uploadEnabledRef.current) return;
          socketRef.current?.send({ type: "audio.mark", event });
        },
        onError: (message) =>
          setState((s) => ({ ...s, error: message, status: "error" })),
      },
      {
        pushToTalk: false,
        // Debounced VAD; silence frames ≈ 1s before speech_end; no PCM while silent.
        silenceFramesToEnd: 12,
        gateChunksOnVad: true,
      },
    );
    micRef.current = mic;
    try {
      await mic.start();
      // Permission denied leaves stream null — drop the shell for Retry.
      if (!mic.isAcquired) {
        micRef.current = null;
      }
    } finally {
      startingRef.current = false;
    }
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    micRef.current?.setMuted(muted);
  }, []);

  const applyServerAck = useCallback(
    (ack: {
      rms: number;
      chunks: number;
      bytes: number;
      speaking: boolean;
    }) => {
      setState((s) => ({
        ...s,
        serverRms: ack.rms,
        serverChunks: ack.chunks,
        serverBytes: ack.bytes,
        serverSpeaking: ack.speaking,
      }));
    },
    [],
  );

  // Auto-open mic once the parent reports the live socket is ready.
  // `autoStart` should flip true on conn==="live" (isOpen alone is not React state).
  useEffect(() => {
    if (!autoStart) return;
    if (!socket?.isOpen) return;
    const status = state.status;
    if (
      status === "live" ||
      status === "muted" ||
      status === "requesting" ||
      status === "unsupported" ||
      status === "error"
    ) {
      // Single-shot on idle; permanent denial needs the Retry control.
      return;
    }
    void start();
  }, [autoStart, socket, state.status, start]);

  useEffect(() => () => stop(), [stop]);

  return {
    state,
    start,
    stop,
    setMuted,
    applyServerAck,
  };
}
