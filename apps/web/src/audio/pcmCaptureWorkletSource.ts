/**
 * AudioWorklet source loaded via Blob URL (not a `?url` import).
 * Keeps the worklet out of the main-module graph so HMR cannot drop
 * MicCapture exports when the worklet file changes shape.
 *
 * Processor name: "crossfire-pcm-capture" (keep in sync with MicCapture.ts).
 */
export const PCM_CAPTURE_PROCESSOR_NAME = "crossfire-pcm-capture" as const;

/**
 * Samples the worklet accumulates before posting one frame to the main thread
 * (~85ms @ 48k). Batching here — instead of posting every ~128-sample quantum —
 * cuts cross-thread messages/allocations ~32x and matches the prior
 * ScriptProcessor callback size the VAD debounce was tuned against.
 */
export const PCM_CAPTURE_FRAME_SAMPLES = 4096;

export const PCM_CAPTURE_WORKLET_SOURCE = `
const FRAME_SAMPLES = ${PCM_CAPTURE_FRAME_SAMPLES};

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(FRAME_SAMPLES);
    this._filled = 0;
    this.port.onmessage = (ev) => {
      if (ev.data && ev.data.type === "flush") {
        this._flush();
      }
    };
  }

  _postFrame(samples) {
    // Transfer the buffer so the main thread owns it without a copy.
    this.port.postMessage({ type: "frame", samples }, [samples.buffer]);
  }

  // Emit any buffered residual (< one frame) plus a terminal marker so the
  // main thread can process the last partial frame before tearing down.
  _flush() {
    if (this._filled > 0) {
      const out = new Float32Array(this._filled);
      out.set(this._buf.subarray(0, this._filled));
      this._filled = 0;
      this.port.postMessage({ type: "frame", samples: out, final: true }, [
        out.buffer,
      ]);
    } else {
      this.port.postMessage({ type: "flushed", final: true });
    }
  }

  process(inputs) {
    const channels = inputs[0];
    const channel = channels && channels[0];
    if (!channel || channel.length === 0) {
      return true;
    }
    let i = 0;
    const n = channel.length;
    while (i < n) {
      const take = Math.min(FRAME_SAMPLES - this._filled, n - i);
      this._buf.set(channel.subarray(i, i + take), this._filled);
      this._filled += take;
      i += take;
      if (this._filled === FRAME_SAMPLES) {
        const out = new Float32Array(FRAME_SAMPLES);
        out.set(this._buf);
        this._filled = 0;
        this._postFrame(out);
      }
    }
    return true;
  }
}

registerProcessor("${PCM_CAPTURE_PROCESSOR_NAME}", PcmCaptureProcessor);
`.trim();
