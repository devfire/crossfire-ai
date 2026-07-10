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

/**
 * Binds MicCapture → LiveRoundSocket audio.* messages.
 * Socket is source of truth for server ack metrics.
 */
export function useMicStream(socket: LiveRoundSocket | null) {
  const micRef = useRef<MicCapture | null>(null);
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
    micRef.current?.stop();
    micRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!socket?.isOpen) {
      setState((s) => ({
        ...s,
        error: "Live socket not connected",
        status: "error",
      }));
      return;
    }
    stop();
    const mic = new MicCapture(
      {
        onStatus: (status) => setState((s) => ({ ...s, status })),
        onLocalLevel: (localRms) => setState((s) => ({ ...s, localRms })),
        onChunk: (chunk) => {
          // LiveRoundSocket drops silently while reconnecting (isOpen false).
          socket.send({
            type: "audio.chunk",
            seq: chunk.seq,
            codec: chunk.codec,
            sampleRate: chunk.sampleRate,
            data: chunk.data,
          });
        },
        onMark: (event) => {
          socket.send({ type: "audio.mark", event });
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
    await mic.start();
  }, [socket, stop]);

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

  useEffect(() => () => stop(), [stop]);

  return {
    state,
    start,
    stop,
    setMuted,
    applyServerAck,
  };
}
