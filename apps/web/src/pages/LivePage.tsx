import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { RoundState, ServerMessage } from "@crossfire/contracts";
import { getFormat } from "@crossfire/contracts";
import { postAction } from "../api/client";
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

export function LivePage() {
  const { id = "" } = useParams();
  const [state, setState] = useState<RoundState | null>(null);
  const [conn, setConn] = useState<string>("connecting");
  const [socket, setSocket] = useState<LiveRoundSocket | null>(null);
  const [partial, setPartial] = useState("");
  const [finals, setFinals] = useState<{ id: string; text: string }[]>([]);
  const [flags, setFlags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [speechDisplayMs, setSpeechDisplayMs] = useState<number | null>(null);

  const mic = useMicStream(socket);
  const applyAckRef = useRef(mic.applyServerAck);
  const stopMicRef = useRef(mic.stop);
  applyAckRef.current = mic.applyServerAck;
  stopMicRef.current = mic.stop;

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
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case "round.snapshot":
            setState(msg.state);
            setSpeechDisplayMs(msg.state.clock.speechMsRemaining);
            break;
          case "clock.tick":
            setSpeechDisplayMs(msg.speechMsRemaining);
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

  async function act(
    name: Parameters<typeof postAction>[1],
    opts?: Parameters<typeof postAction>[2],
  ) {
    if (!id) return;
    setError(null);
    try {
      const round = await postAction(id, name, opts);
      setState(round);
      setSpeechDisplayMs(round.clock.speechMsRemaining);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  if (!id) {
    return <div className="card">Missing round id</div>;
  }

  const micLive = mic.state.status === "live";
  const micMuted = mic.state.status === "muted";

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
          <button type="button" className="linkish" onClick={() => socket?.reconnect()}>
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
          Captures mono PCM 16‑bit LE @ 16kHz and streams{" "}
          <code>audio.chunk</code> / <code>audio.mark</code> on the live
          WebSocket. Server replies with <code>audio.ack</code> (RMS + bytes).
          STT vendor plugs in next without changing this path.
        </p>
        <div className="btn-row">
          {!micLive && !micMuted ? (
            <button
              type="button"
              disabled={conn !== "live"}
              onClick={() => void mic.start()}
            >
              Enable mic
            </button>
          ) : (
            <>
              <button type="button" onClick={() => mic.setMuted(!micMuted)}>
                {micMuted ? "Unmute" : "Mute"}
              </button>
              <button type="button" onClick={() => mic.stop()}>
                Stop mic
              </button>
            </>
          )}
        </div>
        <div className="meter-stack">
          <LevelMeter value={mic.state.localRms} label="Local level" />
          <LevelMeter value={mic.state.serverRms} label="Server ack RMS" />
        </div>
        <div className="meta-row">
          <span className="pill">
            chunks {mic.state.serverChunks}
            {mic.state.serverSpeaking ? " · speaking" : ""}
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
          <button type="button" onClick={() => void act("start_round")}>
            Start round
          </button>
          <button
            type="button"
            onClick={() => void act("end_speech")}
            disabled={!state || state.status !== "live"}
            title={
              state?.status === "paused"
                ? "Resume first — end speech while paused would previously skip a phase"
                : "End current speech and advance"
            }
          >
            End speech → next
          </button>
          <button
            type="button"
            onClick={() => void act("pause")}
            disabled={!state || state.status !== "live"}
          >
            Pause
          </button>
          <button
            type="button"
            onClick={() => void act("resume")}
            disabled={!state || state.status !== "paused"}
          >
            Resume
          </button>
          <button
            type="button"
            onClick={() => void act("use_prep", { side: "aff", ms: 30_000 })}
          >
            Aff prep −0:30
          </button>
          <button
            type="button"
            onClick={() => void act("use_prep", { side: "neg", ms: 30_000 })}
          >
            Neg prep −0:30
          </button>
          <button type="button" onClick={() => void act("complete_round")}>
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
            <code>ELEVENLABS_API_KEY</code> on the API for Scribe realtime.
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
                  {micLive
                    ? "Audio streaming — listening for transcript…"
                    : "Enable mic to start the audio path"}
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
