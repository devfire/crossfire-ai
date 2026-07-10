import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { DebateFormatId, DebateMode, FormatDefinition } from "@crossfire/contracts";
import { createRound, fetchFormats, healthCheck } from "../api/client";
import { apiBaseUrl, wsBaseUrl } from "../config";

export function SetupPage() {
  const navigate = useNavigate();
  const [formats, setFormats] = useState<FormatDefinition[]>([]);
  const [format, setFormat] = useState<DebateFormatId>("pf");
  const [mode, setMode] = useState<DebateMode>("coach");
  const [resolution, setResolution] = useState(
    "Resolved: The United States should substantially increase its investment in high-speed rail.",
  );
  const [affLabel, setAffLabel] = useState("Aff");
  const [negLabel, setNegLabel] = useState("Neg");
  const [apiOk, setApiOk] = useState<boolean | null>(null);
  const [sttLabel, setSttLabel] = useState<string>("…");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const health = await healthCheck();
      setApiOk(health?.ok === true);
      if (health?.stt) {
        setSttLabel(`${health.stt.active}${health.stt.configured !== health.stt.active ? ` (cfg ${health.stt.configured})` : ""}`);
      } else if (health) {
        setSttLabel("unknown");
      } else {
        setSttLabel("offline");
      }
      try {
        setFormats(await fetchFormats());
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const round = await createRound({
        format,
        mode,
        resolution,
        affLabel,
        negLabel,
      });
      navigate(`/rounds/${round.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <section className="card">
        <h1>New round</h1>
        <p className="muted">
          Frontend is a thin client. Timers, phases, and rules are owned by the
          API — the same split Amplify (UI) + container API will use in prod.
        </p>
        <div className="meta-row">
          <span className={apiOk ? "pill ok" : apiOk === false ? "pill bad" : "pill"}>
            API {apiOk === null ? "…" : apiOk ? "reachable" : "down"}
          </span>
          <span className="pill muted-pill">STT: {sttLabel}</span>
          <span className="pill muted-pill">{apiBaseUrl}</span>
          <span className="pill muted-pill">{wsBaseUrl}</span>
        </div>
      </section>

      <form className="card stack" onSubmit={onSubmit}>
        <label>
          Format
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as DebateFormatId)}
          >
            {(formats.length
              ? formats
              : [
                  { id: "pf", name: "Public Forum" },
                  { id: "ld", name: "Lincoln-Douglas" },
                  { id: "policy", name: "Policy Debate" },
                ]
            ).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>

        <label>
          Mode
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as DebateMode)}
          >
            <option value="coach">Coach</option>
            <option value="spar">Sparring partner</option>
          </select>
        </label>

        <label>
          Resolution
          <textarea
            rows={3}
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
            required
          />
        </label>

        <div className="grid-2">
          <label>
            Aff label
            <input
              value={affLabel}
              onChange={(e) => setAffLabel(e.target.value)}
            />
          </label>
          <label>
            Neg label
            <input
              value={negLabel}
              onChange={(e) => setNegLabel(e.target.value)}
            />
          </label>
        </div>

        {error && <div className="error-box">{error}</div>}

        <button type="submit" disabled={busy || apiOk === false}>
          {busy ? "Creating…" : "Create live round"}
        </button>
      </form>
    </div>
  );
}
