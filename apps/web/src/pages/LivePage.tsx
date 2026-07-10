import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { RoundState, ServerMessage } from "@crossfire/contracts";
import { getFormat } from "@crossfire/contracts";
import { postAction } from "../api/client";
import { LiveRoundSocket } from "../api/live";
import { formatMs } from "../lib/time";

export function LivePage() {
  const { id = "" } = useParams();
  const [state, setState] = useState<RoundState | null>(null);
  const [conn, setConn] = useState<string>("connecting");
  const [partial, setPartial] = useState("");
  const [flags, setFlags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [speechDisplayMs, setSpeechDisplayMs] = useState<number | null>(null);

  useEffect(() => {
    if (!id) return;
    const socket = new LiveRoundSocket(id, {
      onStatus: setConn,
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
          case "transcript.partial":
            setPartial(msg.text);
            break;
          case "transcript.final":
            setPartial("");
            break;
          case "rule.flag":
            setFlags((f) => [`${msg.flag.severity}: ${msg.flag.message}`, ...f].slice(0, 20));
            break;
          case "error":
            setError(`${msg.code}: ${msg.message}`);
            break;
          default:
            break;
        }
      },
    });
    socket.connect();
    return () => socket.close();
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

  return (
    <div className="stack">
      <div className="toolbar">
        <Link to="/" className="link">
          ← Setup
        </Link>
        <span className={conn === "live" ? "pill ok" : "pill"}>{conn}</span>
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
        <h2>Controls</h2>
        <div className="btn-row">
          <button type="button" onClick={() => void act("start_round")}>
            Start round
          </button>
          <button type="button" onClick={() => void act("end_speech")}>
            End speech → next
          </button>
          <button type="button" onClick={() => void act("pause")}>
            Pause
          </button>
          <button type="button" onClick={() => void act("resume")}>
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
        {error && <div className="error-box">{error}</div>}
      </section>

      <section className="grid-2">
        <div className="card">
          <h2>Live transcript</h2>
          <p className="muted small">
            Audio → STT lands here via <code>transcript.*</code> events. Mic
            capture is next; server already accepts <code>audio.chunk</code>.
          </p>
          <div className="transcript">
            {partial || <span className="muted">Waiting for speech…</span>}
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
