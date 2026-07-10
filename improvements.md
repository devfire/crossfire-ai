# Critical code review — Crossfire AI

**HEAD:** `07c64d0`  
**Scope:** monorepo after bugfixes 1–3 + 5 (pause/`end_speech`, `eventSeq`, reconnect backoff, round eviction).  
**Relevance:** demo safety, multi-tab, STT path, clock/prep correctness — not packaging nitpicks.

Already fixed and **not** re-litigated: pause→endskip, private heartbeats eating `eventSeq`, 1Hz reconnect forever, unbounded maps. Residual issues below.

---

## 1. Dual control planes race the round state (High)

Controls on Live use **REST** `postAction`, while WS also accepts the same intents:

```ts
// apps/web/src/pages/LivePage.tsx — act()
const round = await postAction(id, name, opts);
setState(round);
```

```ts
// services/api/src/routes/live.ts — intent
const round = debateEngine.apply(roundId, msg.name, ...);
speech.setPhaseId(round.phaseId);
liveHub.snapshot(roundId, round);
```

| Path | Side effects |
|------|----------------|
| REST action | Applies engine → optional `liveHub.snapshot` from `rounds.ts` |
| WS `intent` | Applies engine → snapshot **and** `speech.commitTranscript()` on `end_speech` / `complete_round` |

Consequences:

1. **`end_speech` via REST never flushes STT** — offtail utterance can stick partial forever until mute/`speech_end`.
2. **Coach + projector** can double-apply if one uses future WS FAB and one uses REST (orders interleave without versioning).
3. Local `setState(round)` from REST can **overwrite** a newer WS `round.snapshot` if responses reorder.

**Fix direction:** Single write path. Prefer **intent over WS only** for live controls (REST becomes “create/read”), or have REST always notify speech sessions and use `updatedAt`/revision for FE merges.

---

## 2. Mic path connected without a live speech phase (High for STT demo)

`MicCapture.start()` immediately emits `speech_start` and streams PCM **regardless of** `RoundState.status`.

Server happily STTs into room transcripts and assigns `phaseId: null` from setup. Demo failure mode: “Enable mic” before “Start round” → mock/ElevenLabs garbage with no phase tag; coach later looks broken.

**Fix:** Gate enable mic on `status === "live"` **and** a speaking phase (or explicit practice-mode). Optionally server-reject `audio.chunk` when no live speech phase (defend projector mic accidents).

---

## 3. `transcript.partial` is room-broadcast → multi-mic clobber (High for dual-view design)

Each WS connection owns a full `SpeechSession`/STT stream. Two mics (aff tabs / coach + debater) → alternating partials overwrite a single FE `partial` slot with no speaker id.

Finals also lack `speakerSide`. For coach+projector with **one** mic this is fine; the architecture already implies multi-subscriber and one room seq.

**Fix short-term:** one authorized mic per round (`role` / first-writer lock).  
**Fix proper:** `connectionId` / `speakerSide` on `transcript.*` + FE line model keyed by stream.

---

## 4. ElevenLabs stream is fragile under real flakiness (High if vendor on)

`services/api/src/speech/stt/elevenlabs.ts`:

| Gap | Risk |
|-----|------|
| No reconnect after `ws` close | MID-speech Scribe drop → permanent silence (errors only on `error` event) |
| `ready` only on `session_started` | Some edge opens without that message → queue forever until 80-cap drop |
| Reads `data.error` / `data.message` only | Vendor fields may differ → empty error strings |
| No reconnect backoff / session budget | Hits rate limits without circuit break |
| `previous_text` only generic once | Lost after reset of `firstChunkSent` on marks — OK, but no resolution injection |
| Hardcoded `pcm_16000` + client sampleRate field | If client ever sends other rate, silent quality trash |

Also: **one ElevenLabs WS per browser live socket**, including projector tabs that never send audio. Connect-cost + possible quota waste.

**Fix:** Lazy-open STT on first `audio.chunk`; reconnect with cap; close/replace stream on fatal types; map known Scribe close codes; don’t open vendor for non-audio viewers.

---

## 5. Energy VAD + continuous PCM disagree with commit model (Medium–High)

Open-mic path:

1. On start → forced `speech_start` / `speaking=true`
2. Energy `speech_end` after **~8 silent ScriptProcessor frames** (~0.7s @ 48k/4096)
3. **Chunks still sent after `speech_end`** while stream is live (no gate on `this.speaking`)

Server:

- Marks drive ElevenLabs **manual commit**
- But silence still uploads base64 forever (CPU + bandwidth + STT bill)
- Rapid mark flip → thrashing commits / short garbage finals from mock + EL

**Fix:** Stop `audio.chunk` while not speaking (or only VAD-gated chunks); debounced end (1.2–1.5s); or use EL `commit_strategy=vad` and stop dual VAD.

---

## 6. Mock STT ≠ silence-aware → demo lies offline (Medium)

Mock grows partials on **every write**, including silence RMS. Mic always piping → eternal “debate phrase” staircase while silence is on the mic. Good for plumbing, **bad** as “coach is hearing me” confidence.

**Fix:** Only advance mock when `rms > ε` (pass RMS into `SttWriteMeta`), or require PTT for mock demos.

---

## 7. Clock authority has double-tick + client merge holes (Medium)

Hub ticks once per second (good). Client **also** updates from REST `act` without comparing `serverTimeMs`. Between REST response and next `clock.tick` / concurrent tabs, display can jump.

No client interpolation: timer only moves on messages → **visual 1s staircase** under load / tab backgrounding.

**Fix:** Drop local REST state for clock when WS is live; optional render-side `remaining - (now - serverTimeMs)` while `running`.

---

## 8. `hello` / protocolVersion never validated (Medium)

Client can send any `protocolVersion`; server never rejects or negotiates. Fine while v1-only; first contract break will fail opaquely.

Bootstrap waits for client `hello`. If a non-FE client only opens WS and never hellos, it gets **ticks after subscribe** but no snapshot until hello — OK for current FE, easy to footgun.

---

## 9. Room replay is incomplete by design residual (Medium for “resume”)

- **History does not include connection-local join snapshots** — correct for multi-tab seq, but reconnect after long idle may miss every `transcript.final` still shown in UI state the other tab has.
- **Clock ticks fill history fiercely** (~1/s). At 256 cap ≈ **4 minutes** of pure ticks push out transcript finals → `lastEventSeq` “resume” often becomes **snapshot-only**, which is what you already converge to — make that explicit, or **don’t store ticks in history** / separate watermark.

**Recommended history policy:** store mutations + finals + claims; **exclude** `clock.tick` from replay buffer.

---

## 10. `speaking` never returns false on rms alone (Low–Medium)

Server sets `speaking = true` when `rms > 0.02` but never clears it without a speech mark. Sticky true until mark; metrics say “speaking” through long silence after energy start. Meters/ack mislead.

---

## 11. Prep / complete controls not status-gated in UI (Low)

UI disables end/pause/resume correctly, but **Aff/Neg prep** and **Complete** stay hot in `setup` → engine errors spam `error-box` (`Prep not available`).

Mic card copy still says “STT vendor plugs in next” after Scribe is wired — doc drift only.

---

## 12. Privacy / school demo hygiene (Medium product)

- Base64 PCM Cloudflare/logs: Fastify may log request bodies if log level noise increases — keep WS frames out of access logs.
- No recording consent surface.
- Finals live only in FE array (30 lines) and RAM — good for privacy, **no export** yet for “review this CX”.
- `transcript.final` room-broadcast could leak speech to unexpected open tabs on shared round URL (no auth).

URLs are raw UUIDs — security by obscurity. Acceptable POC; not classroom multi-tenant.

---

## 13. Architecture strengths (keep)

- Clear contracts package; no vendor keys in `VITE_*`.
- STT adapter boundary + mock default.
- Room vs local `eventSeq` + hub-owned clock.
- Idle eviction with “protected if subscribed”.
- Engine pure enough to unit test action matrix.
- Explicit illegality of pause→advance.

---

## Priority fix order (local demo week)

1. **Single write path for actions** + commit STT from REST path (or kill REST actions on live).
2. **Gate mic** + server audio to live phases.
3. **Lazy STT**, one upstream stream per round, reconnect / no open for mute viewers.
4. **Stop PCM after speech_end** + debounced VAD (or vendor VAD only).
5. **History without clock.tick** so resume has a chance.
6. **Authenticate mic owner** / speaker tag before dual-tab demos.
7. **UI status gates** on prep/complete; fix leftover mic copy.

---

## Test gaps (intentional)

- Multi-tab REST vs WS action race.
- ElevenLabs adapter (no integration / soft-fail tests).
- Mic reconnect while capture open: `socket.send` rechecks `isOpen` — **chunks drop while reconnecting without queue**; no remic. Accept for now; optional mic auto-pause when `conn !== live`.
- Clock interpolation, eviction during open tab beyond protected (OK — protected).
- Base64 audio size under real speech (~85ms frames) vs EL limits under network lag (queue 80).

---

## Verdict

Solid decoupled MVP spine; four pri0 parallelism/STT footguns will show up the first busy demo with two tabs or a real key. The engine/hub seq ownership is now teachable; **control-plane duality** and **“projectors own SpeechSessions”** are the next correctness cliffs.
