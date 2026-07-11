import {
  AUDIO_CODEC_PCM_S16LE,
  TARGET_PCM_SAMPLE_RATE,
} from "@crossfire/contracts";
import {
  arrayBufferToBase64,
  computeRms,
  downsampleToRate,
  floatTo16BitPCM,
} from "./pcm";
import {
  PCM_CAPTURE_PROCESSOR_NAME,
  PCM_CAPTURE_WORKLET_SOURCE,
} from "./pcmCaptureWorkletSource";

/** One Blob URL per page load — AudioWorklet registers processors once per context. */
let workletModuleUrl: string | null = null;

function pcmCaptureWorkletUrl(): string {
  if (!workletModuleUrl) {
    const blob = new Blob([PCM_CAPTURE_WORKLET_SOURCE], {
      type: "application/javascript",
    });
    workletModuleUrl = URL.createObjectURL(blob);
  }
  return workletModuleUrl;
}

export type MicStatus =
  | "idle"
  | "requesting"
  | "live"
  | "muted"
  | "error"
  | "unsupported";

export type MicCaptureHandlers = {
  onStatus: (status: MicStatus) => void;
  onLocalLevel: (rms: number) => void;
  onChunk: (chunk: {
    seq: number;
    codec: typeof AUDIO_CODEC_PCM_S16LE;
    sampleRate: number;
    data: string;
  }) => void;
  onMark: (event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up") => void;
  onError: (message: string) => void;
};

export type MicCaptureOptions = {
  /** If true, only emit chunks while PTT is held. */
  pushToTalk?: boolean;
  /** Energy threshold for speech_start / speech_end marks (0..1). */
  speechThreshold?: number;
  /**
   * Emit speech_end after this many silent *process frames* while was speaking.
   * A process frame is ~4096 input samples (~85ms @ 48k) so 12 ≈ 1.0s debounce.
   */
  silenceFramesToEnd?: number;
  /**
   * If true, only emit audio.chunk while energy-VAD thinks we are speaking
   * (after speech_start, until speech_end). Cuts silence / STT bill.
   */
  gateChunksOnVad?: boolean;
};

/**
 * Browser mic → mono PCM s16le @ 16k → base64 chunks for the live WS path.
 * Capture graph: MediaStreamSource → AudioWorkletNode → silent Gain → destination.
 */
export class MicCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private seq = 0;
  private speaking = false;
  private silentFrames = 0;
  private pttHeld = false;
  private muted = false;
  /**
   * Bumped on every start()/stop() so an in-flight start() can detect it was
   * torn down mid-await and abort instead of resurrecting a stale graph.
   */
  private generation = 0;
  /** True while a flush-then-teardown round-trip is in progress. */
  private stopping = false;
  private readonly pushToTalk: boolean;
  private readonly speechThreshold: number;
  private readonly silenceFramesToEnd: number;
  private readonly gateChunksOnVad: boolean;

  constructor(
    private readonly handlers: MicCaptureHandlers,
    opts: MicCaptureOptions = {},
  ) {
    this.pushToTalk = opts.pushToTalk ?? false;
    this.speechThreshold = opts.speechThreshold ?? 0.02;
    this.silenceFramesToEnd = opts.silenceFramesToEnd ?? 12;
    this.gateChunksOnVad = opts.gateChunksOnVad ?? true;
  }

  get isLive(): boolean {
    return this.stream !== null && !this.muted;
  }

  /** True after getUserMedia succeeded (live or muted). */
  get isAcquired(): boolean {
    return this.stream !== null;
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.handlers.onStatus("unsupported");
      this.handlers.onError("Microphone API not available in this browser");
      return;
    }
    if (this.stream) return;

    const gen = ++this.generation;
    this.stopping = false;
    this.handlers.onStatus("requesting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (e) {
      if (gen !== this.generation) return;
      this.handlers.onStatus("error");
      this.handlers.onError(
        e instanceof Error ? e.message : "Microphone permission denied",
      );
      this.stream = null;
      return;
    }
    // stop() landed while getUserMedia was in flight — release the orphan mic
    // instead of building a graph nobody references (StrictMode double-mount).
    if (gen !== this.generation) {
      for (const track of stream.getAudioTracks()) track.stop();
      return;
    }
    this.stream = stream;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.context = new AudioCtx();

    if (!this.context.audioWorklet) {
      this.teardownGraph();
      this.handlers.onStatus("unsupported");
      this.handlers.onError(
        "AudioWorklet is not available (use a modern browser over HTTPS/localhost)",
      );
      return;
    }

    // Auto-start may run without a prior gesture; resume now and again on
    // the first user interaction if the context stays suspended.
    if (this.context.state === "suspended") {
      try {
        await this.context.resume();
      } catch {
        /* ignore — arm gesture resume below */
      }
    }
    if (gen !== this.generation) {
      this.teardownGraph();
      return;
    }
    if (this.context.state === "suspended") {
      this.armGestureResume(this.context);
    }

    try {
      await this.context.audioWorklet.addModule(pcmCaptureWorkletUrl());
    } catch (e) {
      if (gen !== this.generation) {
        this.teardownGraph();
        return;
      }
      this.teardownGraph();
      this.handlers.onStatus("error");
      this.handlers.onError(
        e instanceof Error
          ? `Failed to load mic worklet: ${e.message}`
          : "Failed to load mic worklet",
      );
      return;
    }
    if (gen !== this.generation) {
      this.teardownGraph();
      return;
    }

    this.source = this.context.createMediaStreamSource(this.stream);
    this.worklet = new AudioWorkletNode(
      this.context,
      PCM_CAPTURE_PROCESSOR_NAME,
      {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: "explicit",
      },
    );
    this.worklet.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { type?: string; samples?: Float32Array };
      if (data?.type === "frame" && data.samples) {
        this.processFrame(data.samples);
      }
    };
    this.worklet.onprocessorerror = () => {
      // Tear the graph down so the hardware mic is released and useMicStream
      // sees isAcquired === false, letting Retry rebuild a fresh capture.
      this.teardownGraph();
      this.handlers.onLocalLevel(0);
      this.handlers.onStatus("error");
      this.handlers.onError("Audio worklet processor error");
    };

    // Keep the graph alive; mute destination so we don't echo.
    this.gain = this.context.createGain();
    this.gain.gain.value = 0;
    this.source.connect(this.worklet);
    this.worklet.connect(this.gain);
    this.gain.connect(this.context.destination);

    this.muted = false;
    this.speaking = false;
    this.silentFrames = 0;
    this.handlers.onStatus("live");
    // Do **not** force speech_start on open — wait for energy (or PTT).
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    this.handlers.onStatus(muted ? "muted" : this.stream ? "live" : "idle");
    if (muted && this.speaking) {
      this.speaking = false;
      this.handlers.onMark("speech_end");
    }
  }

  setPushToTalk(held: boolean): void {
    if (!this.pushToTalk) return;
    this.pttHeld = held;
    this.handlers.onMark(held ? "ptt_down" : "ptt_up");
    if (!held && this.speaking) {
      this.speaking = false;
      this.handlers.onMark("speech_end");
    }
  }

  stop(): void {
    this.generation += 1; // abort any in-flight start()
    if (this.stopping) return;
    if (this.worklet && this.context) {
      this.flushThenTeardown();
      return;
    }
    if (this.speaking) {
      this.handlers.onMark("speech_end");
      this.speaking = false;
    }
    this.teardownGraph();
    this.finishStop();
  }

  /**
   * Ask the worklet to emit its buffered residual (up to ~1 frame of the last
   * utterance) and process it before closing the graph, so trailing audio still
   * reaches STT. Falls back to a hard teardown if the audio thread never answers.
   */
  private flushThenTeardown(): void {
    const worklet = this.worklet;
    if (!worklet || !this.context) {
      this.teardownGraph();
      this.finishStop();
      return;
    }
    this.stopping = true;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const complete = () => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      if (this.speaking) {
        this.handlers.onMark("speech_end");
        this.speaking = false;
      }
      this.teardownGraph();
      this.finishStop();
      this.stopping = false;
    };
    worklet.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as {
        type?: string;
        samples?: Float32Array;
        final?: boolean;
      };
      // Process the residual with VAD/speaking state still intact, then finish
      // once the worklet's terminal marker arrives.
      if (data?.type === "frame" && data.samples) {
        this.processFrame(data.samples);
      }
      if (data?.final) complete();
    };
    timer = setTimeout(complete, 250);
    worklet.port.postMessage({ type: "flush" });
  }

  private finishStop(): void {
    this.seq = 0;
    this.handlers.onLocalLevel(0);
    this.handlers.onStatus("idle");
  }

  private teardownGraph(): void {
    this.disarmGestureResume();
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.onprocessorerror = null;
      this.worklet.disconnect();
    }
    this.source?.disconnect();
    this.gain?.disconnect();
    void this.context?.close();
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.stop();
      }
    }
    this.worklet = null;
    this.source = null;
    this.gain = null;
    this.context = null;
    this.stream = null;
  }

  private gestureResumeAbort: AbortController | null = null;

  private armGestureResume(ctx: AudioContext): void {
    this.disarmGestureResume();
    const ac = new AbortController();
    this.gestureResumeAbort = ac;
    const resume = () => {
      void ctx.resume().catch(() => undefined);
      this.disarmGestureResume();
    };
    window.addEventListener("pointerdown", resume, {
      once: true,
      signal: ac.signal,
    });
    window.addEventListener("keydown", resume, {
      once: true,
      signal: ac.signal,
    });
  }

  private disarmGestureResume(): void {
    this.gestureResumeAbort?.abort();
    this.gestureResumeAbort = null;
  }

  private processFrame(input: Float32Array): void {
    if (this.muted || !this.context) return;
    if (this.pushToTalk && !this.pttHeld) {
      this.handlers.onLocalLevel(0);
      return;
    }

    const rms = computeRms(input);
    this.handlers.onLocalLevel(rms);

    // Energy VAD for marks (open mic mode).
    if (!this.pushToTalk) {
      if (rms >= this.speechThreshold) {
        this.silentFrames = 0;
        if (!this.speaking) {
          this.speaking = true;
          this.handlers.onMark("speech_start");
        }
      } else if (this.speaking) {
        this.silentFrames += 1;
        if (this.silentFrames >= this.silenceFramesToEnd) {
          this.speaking = false;
          this.handlers.onMark("speech_end");
        }
      }
    } else if (this.pttHeld && !this.speaking && rms >= this.speechThreshold) {
      this.speaking = true;
      this.handlers.onMark("speech_start");
    }

    // Skip PCM upload while not speaking (open-mic VAD gate).
    if (this.gateChunksOnVad && !this.speaking) {
      return;
    }

    const down = downsampleToRate(
      input,
      this.context.sampleRate,
      TARGET_PCM_SAMPLE_RATE,
    );
    if (down.length === 0) return;

    const pcm = floatTo16BitPCM(down);
    const data = arrayBufferToBase64(pcm);
    this.seq += 1;
    this.handlers.onChunk({
      seq: this.seq,
      codec: AUDIO_CODEC_PCM_S16LE,
      sampleRate: TARGET_PCM_SAMPLE_RATE,
      data,
    });
  }
}
