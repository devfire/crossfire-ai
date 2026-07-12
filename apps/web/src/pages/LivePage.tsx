import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type {
  ClientMessage,
  RoundActionName,
  RoundState,
  ServerMessage,
  Side,
} from "@crossfire/contracts";
import { getFormat } from "@crossfire/contracts";
import { LiveRoundSocket } from "../api/live";
import { useMicStream } from "../hooks/useMicStream";
import { formatMs } from "../lib/time";

function LevelMeter({ value, label }: { value: number; label: string }) {
  const pct = Math.min(100, Math.round(value * 200));
  return (
    <div className="meter">
      <div className="meter-label">
        <span>{label}</span>
        <span className="muted small">{pct}%</span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * Interpolate remaining speech ms from the last authoritative server sample
 * so the UI doesn't stair-step at 1Hz between clock.tick messages.
 */
function useInterpolatedMs(
  remaining: number | null,
  running: boolean,
  serverTimeMs: number | null,
): number | null {
  const [display, setDisplay] = useState(remaining);

  useEffect(() => {
    setDisplay(remaining);
    if (!running || remaining === null || serverTimeMs === null) {
      return;
    }
    const id = window.setInterval(() => {
      const elapsed = Date.now() - serverTimeMs;
      setDisplay(Math.max(0, remaining - elapsed));
    }, 100);
    return () => window.clearInterval(id);
  }, [remaining, running, serverTimeMs]);

  return display;
}

export function LivePage() {
  const { id = "" } = useParams();
  const [state, setState] = useState<RoundState | null>(null);
  const [conn, setConn] = useState<string>("connecting");
  const [socket, setSocket] = useState<LiveRoundSocket | null>(null);
  const [partial, setPartial] = useState("");
  const [finals, setFinals] = useState<{ id: string; text: string }[]>([]);
  const [flags, setFlags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Open hardware mic as soon as the live socket is up; only upload while the
  // server accepts audio (live + active phase) to avoid AUDIO_NOT_ALLOWED noise.
  const canUploadAudio =
    conn === "live" &&
    state?.status === "live" &&
    state.phaseId !== null;
  const mic = useMicStream(socket, {
    // Key off conn status (reactive) rather than socket.isOpen alone.
    autoStart: conn === "live",
    uploadEnabled: canUploadAudio,
  });
  const applyAckRef = useRef(mic.applyServerAck);
  const stopMicRef = useRef(mic.stop);
  applyAckRef.current = mic.applyServerAck;
  stopMicRef.current = mic.stop;

  const speechDisplayMs = useInterpolatedMs(
    state?.clock.speechMsRemaining ?? null,
    Boolean(state?.clock.running && state?.status === "live"),
    state?.clock.serverTimeMs ?? null,
  );

  useEffect(() => {
    if (!id) return;

    const live = new LiveRoundSocket(id, {
      onStatus: (s) => {
        setConn(s);
        if (s === "live") setError(null);
        if (s === "offline") {
          setError(
            "Live socket offline after repeated reconnect attempts — restart the API, then click Reconnect.",
          );
        }
        // Pause mic upload path metadata when dropping offline mid-stream
        // (socket.send no-ops while reconnecting; avoid confusing meters).
        if (s === "reconnecting" || s === "offline") {
          /* keep hardware open; chunks dropped until isOpen */
        }
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case "round.snapshot":
            setState(msg.state);
            break;
          case "clock.tick":
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    clock: {
                      speechMsRemaining: msg.speechMsRemaining,
                      running: msg.running,
                      serverTimeMs: msg.serverTimeMs,
                    },
                  }
                : prev,
            );
            break;
          case "audio.ack":
            applyAckRef.current({
              rms: msg.rms,
              chunks: msg.chunks,
              bytes: msg.bytes,
              speaking: msg.speaking,
            });
            break;
          case "transcript.partial":
            setPartial(msg.text);
            break;
          case "transcript.final":
            setPartial("");
            setFinals((f) =>
              [...f, { id: msg.utterance.id, text: msg.utterance.text }].slice(
                -30,
              ),
            );
            break;
          case "rule.flag":
            setFlags((f) =>
              [`${msg.flag.severity}: ${msg.flag.message}`, ...f].slice(0, 20),
            );
            break;
          case "error":
            setError(`${msg.code}: ${msg.message}`);
            break;
          default:
            break;
        }
      },
    });

    setSocket(live);
    live.connect();

    return () => {
      stopMicRef.current();
      live.close();
      setSocket(null);
    };
  }, [id]);

  const phaseLabel = useMemo(() => {
    if (!state || state.phaseId === null) return "Not started";
    const format = getFormat(state.format);
    return format.phases[state.phaseIndex]?.label ?? state.phaseId;
  }, [state]);

  /** Single write path: all controls go over WS intent so STT commit + snapshot stay atomic. */
  function act(
    name: RoundActionName,
    opts: { side?: Side; ms?: number } = {},
  ) {
    if (!id || !socket?.isOpen) {
      setError("Live socket not connected");
      return;
    }
    setError(null);
    const msg: ClientMessage =
      name === "use_prep"
        ? { type: "intent", name, side: opts.side, ms: opts.ms }
        : { type: "intent", name };
    socket.send(msg);
  }

  if (!id) {
    return <div className="card">Missing round id</div>;
  }

  const micLive = mic.state.status === "live";
  const micMuted = mic.state.status === "muted";
  const canPrep =
    state != null && (state.status === "live" || state.status === "paused");
  const canComplete =
    state != null && state.status !== "completed" && state.status !== "setup";

  return (
    <div className="stack">
      <div className="toolbar">
        <Link to="/" className="link">
          ← Setup
        </Link>
        <span
          className={
            conn === "live"
              ? "pill ok"
              : conn === "offline"
                ? "pill bad"
                : "pill"
          }
        >
          {conn}
        </span>
        {conn === "offline" && (
          <button
            type="button"
            className="linkish"
            onClick={() => socket?.reconnect()}
          >
            Reconnect
          </button>
        )}
        <span
          className={
            micLive ? "pill ok" : mic.state.status === "error" ? "pill bad" : "pill"
          }
        >
          mic: {mic.state.status}
        </span>
      </div>

      <section className="card timer-card">
        <div className="muted small">
          {state ? `${state.format.toUpperCase()} · ${state.mode}` : "…"}
        </div>
        <h1>{phaseLabel}</h1>
        <div className="timer">{formatMs(speechDisplayMs)}</div>
        <div className="meta-row">
          <span className="pill">status: {state?.status ?? "…"}</span>
          <span className="pill">
            prep aff {formatMs(state?.prep.affMs)} · neg{" "}
            {formatMs(state?.prep.negMs)}
          </span>
        </div>
        <p className="resolution">{state?.resolution}</p>
      </section>

      <section className="card">
        <h2>Microphone</h2>
        <p className="muted small">
          Opens automatically when this page connects. Streams mono PCM 16‑bit
          LE @ 16kHz as <code>audio.chunk</code> / <code>audio.mark</code> once
          the round is <strong>live</strong> with an active phase (STT:{" "}
          <code>mock</code>, <code>elevenlabs</code>, or <code>nova-sonic</code>
          ). First client to stream owns the mic for the round.
        </p>
        <div className="btn-row">
          <button
            type="button"
            disabled={!micLive && !micMuted}
            onClick={() => mic.setMuted(!micMuted)}
          >
            {micMuted ? "Unmute" : "Mute"}
          </button>
          {mic.state.status === "error" && (
            <button type="button" onClick={() => void mic.start()}>
              Retry mic
            </button>
          )}
        </div>
        {!canUploadAudio && (micLive || micMuted) && (
          <p className="muted small">
            Mic is open — audio uploads start after you press{" "}
            <strong>Start round</strong>.
          </p>
        )}
        <div className="meter-stack">
          <LevelMeter value={mic.state.localRms} label="Local level" />
          <LevelMeter value={mic.state.serverRms} label="Server ack RMS" />
        </div>
        <div className="meta-row">
          <span className="pill">
            chunks {mic.state.serverChunks}
            {mic.state.serverSpeaking ? " · speaking" : ""}
            {canUploadAudio ? " · uploading" : " · local only"}
          </span>
          <span className="pill">
            {(mic.state.serverBytes / 1024).toFixed(1)} KiB received by API
          </span>
        </div>
        {(mic.state.error || error) && (
          <div className="error-box">{mic.state.error ?? error}</div>
        )}
      </section>

      <section className="card">
        <h2>Controls</h2>
        <div className="btn-row">
          <button
            type="button"
            disabled={conn !== "live" || state?.status === "live"}
            onClick={() => act("start_round")}
          >
            Start round
          </button>
          <button
            type="button"
            onClick={() => act("end_speech")}
            disabled={!state || state.status !== "live" || conn !== "live"}
            title={
              state?.status === "paused"
                ? "Resume first — end speech while paused would skip a phase"
                : "End current speech and advance"
            }
          >
            End speech → next
          </button>
          <button
            type="button"
            onClick={() => act("pause")}
            disabled={!state || state.status !== "live" || conn !== "live"}
          >
            Pause
          </button>
          <button
            type="button"
            onClick={() => act("resume")}
            disabled={!state || state.status !== "paused" || conn !== "live"}
          >
            Resume
          </button>
          <button
            type="button"
            disabled={!canPrep || conn !== "live"}
            onClick={() => act("use_prep", { side: "aff", ms: 30_000 })}
          >
            Aff prep −0:30
          </button>
          <button
            type="button"
            disabled={!canPrep || conn !== "live"}
            onClick={() => act("use_prep", { side: "neg", ms: 30_000 })}
          >
            Neg prep −0:30
          </button>
          <button
            type="button"
            disabled={!canComplete || conn !== "live"}
            onClick={() => act("complete_round")}
          >
            Complete
          </button>
        </div>
      </section>

      <section className="grid-2">
        <div className="card">
          <h2>Live transcript</h2>
          <p className="muted small">
            Server STT → <code>transcript.partial</code> /{" "}
            <code>transcript.final</code>. Default provider is mock (no key).
            Set <code>STT_PROVIDER=elevenlabs</code> +{" "}
            <code>ELEVENLABS_API_KEY</code> for Scribe, or{" "}
            <code>STT_PROVIDER=nova-sonic</code> with AWS credentials for Nova
            2 Sonic.
          </p>
          <div className="transcript">
            {finals.map((line) => (
              <div key={line.id} className="final-line">
                {line.text}
              </div>
            ))}
            {partial ? (
              <div className="partial">{partial}</div>
            ) : (
              !finals.length && (
                <span className="muted">
                  {canUploadAudio && micLive
                    ? "Audio streaming — listening for transcript…"
                    : micLive || micMuted
                      ? "Start the round to begin STT"
                      : mic.state.status === "requesting"
                        ? "Requesting microphone permission…"
                        : mic.state.status === "error"
                          ? "Microphone error — use Retry mic"
                          : "Waiting for live connection…"}
                </span>
              )
            )}
          </div>
        </div>
        <div className="card">
          <h2>Rule flags / coach</h2>
          {flags.length === 0 ? (
            <p className="muted">No flags yet.</p>
          ) : (
            <ul className="flag-list">
              {flags.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
