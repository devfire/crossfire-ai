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
   * Emit speech_end after this many silent frames while was speaking.
   * ~12 frames × ~85ms ≈ 1.0s debounce (less thrash than 8).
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
 * Uses ScriptProcessor for broad support (AudioWorklet can replace later).
 */
export class MicCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private gain: GainNode | null = null;
  private seq = 0;
  private speaking = false;
  private silentFrames = 0;
  private pttHeld = false;
  private muted = false;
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

    this.handlers.onStatus("requesting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (e) {
      this.handlers.onStatus("error");
      this.handlers.onError(
        e instanceof Error ? e.message : "Microphone permission denied",
      );
      this.stream = null;
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.context = new AudioCtx();
    // Auto-start may run without a prior gesture; resume now and again on
    // the first user interaction if the context stays suspended.
    if (this.context.state === "suspended") {
      try {
        await this.context.resume();
      } catch {
        /* ignore — arm gesture resume below */
      }
    }
    if (this.context.state === "suspended") {
      this.armGestureResume(this.context);
    }

    this.source = this.context.createMediaStreamSource(this.stream);
    // 4096 samples ≈ 85ms @ 48k; fine for debate streaming.
    this.processor = this.context.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (ev) => this.onAudio(ev);

    // Keep processor alive; mute destination so we don't echo.
    this.gain = this.context.createGain();
    this.gain.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(this.gain);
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
    if (this.speaking) {
      this.handlers.onMark("speech_end");
      this.speaking = false;
    }
    this.disarmGestureResume();
    this.processor?.disconnect();
    this.source?.disconnect();
    this.gain?.disconnect();
    void this.context?.close();
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.stop();
      }
    }
    this.processor = null;
    this.source = null;
    this.gain = null;
    this.context = null;
    this.stream = null;
    this.seq = 0;
    this.handlers.onLocalLevel(0);
    this.handlers.onStatus("idle");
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
    window.addEventListener("pointerdown", resume, { once: true, signal: ac.signal });
    window.addEventListener("keydown", resume, { once: true, signal: ac.signal });
  }

  private disarmGestureResume(): void {
    this.gestureResumeAbort?.abort();
    this.gestureResumeAbort = null;
  }

  private onAudio(ev: AudioProcessingEvent): void {
    if (this.muted || !this.context) return;
    if (this.pushToTalk && !this.pttHeld) {
      this.handlers.onLocalLevel(0);
      return;
    }

    const input = ev.inputBuffer.getChannelData(0);
    const inputCopy = new Float32Array(input.length);
    inputCopy.set(input);

    const rms = computeRms(inputCopy);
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
      inputCopy,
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
