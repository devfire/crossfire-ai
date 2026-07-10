# Improvements tracker — Crossfire AI

Critical review residuals and demo-week hardening. Update as items land.

---

## Fixed

### Dual control planes race the round state — **fixed**
- Live UI controls send **WS `intent` only** (no REST for live mutations)
- REST `POST .../actions` still works for tools/tests and now **`commitRoundSpeech`** + `setPhaseForRound` on `end_speech` / `complete_round`
- Registry: `services/api/src/speech/roundSpeech.ts`

### Mic path without live phase — **fixed**
- FE disables Enable mic unless `status === "live"` and `phaseId !== null`
- Server `SpeechSession.allowAudio` rejects with `AUDIO_NOT_ALLOWED` otherwise
- Mic auto-stops when status leaves live

### Multi-mic partial clobber — **mitigated**
- First-writer **mic lock** (`claimMic` / `MIC_TAKEN`)
- Full speaker-tagged multi-stream model still deferred

### ElevenLabs fragility — **hardened**
- Lazy connect on first write/mark (projector tabs pay zero)
- Close reconnect with exponential backoff (cap 4)
- Broader error field parsing

### Energy VAD + continuous PCM — **fixed**
- Client debounced VAD (~1s silence → `speech_end`)
- `gateChunksOnVad`: no `audio.chunk` while not speaking
- No forced `speech_start` on mic open

### Mock STT invents silence text — **fixed**
- Partial/final only after RMS energy (`rms` on `SttWriteMeta`)

### Clock merge / staircase — **fixed (FE)**
- Live page interpolates remaining ms between `clock.tick` samples
- Mutations no longer REST-overwrite state (WS snapshot only)

### hello protocolVersion — **fixed**
- Server rejects mismatch with `BAD_PROTOCOL`

### Room history flooded by clock.tick — **fixed**
- History retains snapshots/transcripts/claims/coach/flags only

### Server `speaking` sticky on RMS — **fixed**
- Clears after sustained silent chunks

### Prep / complete UI gates + mic copy — **fixed**

---

## Still open / later

| Item | Priority | Notes |
|------|----------|--------|
| Speaker tags on `transcript.*` (`speakerSide` / connectionId) | Medium | Needed for true dual-mic |
| One shared STT stream per **round** (not per mic socket) | Medium | Quota + merge model |
| Auth / round ACL (not UUID obscurity) | Medium | Classroom multi-tenant |
| ElevenLabs soft-fail integration tests | Low | Vendor flakey offline |
| Mic auto-pause on WS reconnect + audio queue | Low | Chunks currently drop while reconnecting |
| Recording consent / export CX review | Product | Privacy vs coach workflow |
| Persist rounds (Postgres) | Roadmap | Leaves in-memory MVP |

---

## Architecture strengths (keep)

- Contracts-only FE; STT keys server-side
- Room vs local `eventSeq` + hub-owned clock
- Idle eviction protects open sockets
- Pure engine + unit tests for action matrix / pause guards
