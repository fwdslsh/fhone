export function androidPhoneInputs(devices: MediaDeviceInfo[]) {
  // Chromium exposes Android communication devices as audio inputs.
  const inputs = devices.filter((device) => device.kind === 'audioinput' && device.deviceId
    && device.deviceId !== 'default' && device.deviceId !== 'communications');
  return {
    speaker: inputs.find((device) => /^speakerphone$/i.test(device.label.trim()))?.deviceId,
    earpiece: inputs.find((device) => /^(?:headset )?earpiece$/i.test(device.label.trim()))?.deviceId
  };
}

export class BrowserAudio {
  private context?: AudioContext;
  private media?: MediaStream;
  private input?: MediaStreamAudioSourceNode;
  private worklet?: AudioWorkletNode;
  private output?: GainNode;
  private outputLevel = 1;
  private playbackSources = new Set<AudioBufferSourceNode>();
  private at = 0;
  private disposed = false;
  private outputTimer?: ReturnType<typeof setTimeout>;
  private muted = false;
  private rate = 16_000;
  constructor(
    private frame: (pcm: Int16Array) => void, private visual: (direction: 'input' | 'output', pcm?: Int16Array) => void,
    private playback: (playing: boolean) => void
  ) {}

  private async capture(inputId?: string) {
    if (!navigator.mediaDevices) throw new Error('Open the assistant on HTTPS or localhost to use the microphone.');
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
          ...(inputId ? { deviceId: { exact: inputId } } : {})
        }
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'No audio device';
      throw new Error(`Microphone unavailable: ${reason}`);
    }
  }

  async start(inputId?: string, outputId?: string, captureFirst = false) {
    // Android chooses the Web Audio output usage when the context opens.
    // Open Android's communication input before starting that output stream.
    let media = captureFirst ? await this.capture(inputId) : undefined;
    if (this.disposed) { media?.getTracks().forEach((track) => track.stop()); return; }
    this.media = media;
    const context = new AudioContext({ latencyHint: 'interactive' });
    this.context = context;
    const resume = context.resume();
    void resume.catch(() => undefined);
    media ??= await this.capture(inputId);
    if (this.disposed) { media.getTracks().forEach((track) => track.stop()); return; }
    this.media = media;
    await resume;
    if (outputId && 'setSinkId' in context) await (context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(outputId);
    await context.audioWorklet.addModule('/capture.js');
    if (this.disposed) return;
    const source = context.createMediaStreamSource(media);
    this.input = source;
    const worklet = new AudioWorkletNode(context, 'assistant-capture', { outputChannelCount: [1] });
    this.worklet = worklet;
    worklet.port.postMessage(this.rate);
    worklet.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
      if (this.muted || this.disposed) return;
      this.visual('input', data);
      this.frame(data);
    };
    const silence = context.createGain();
    silence.gain.value = 0;
    source.connect(worklet).connect(silence).connect(context.destination);
    this.output = context.createGain();
    this.output.gain.value = this.outputLevel;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 256;
    this.output.connect(this.analyser).connect(context.destination);
  }

  async switchInput(inputId?: string) {
    const { context, worklet } = this;
    if (!context || !worklet || this.disposed) return;
    const media = await this.capture(inputId);
    if (this.disposed) { media.getTracks().forEach((track) => track.stop()); return; }
    let source: MediaStreamAudioSourceNode;
    try {
      media.getAudioTracks().forEach((track) => { track.enabled = !this.muted; });
      source = context.createMediaStreamSource(media);
      source.connect(worklet);
    } catch (error) {
      media.getTracks().forEach((track) => track.stop());
      throw error;
    }
    this.input?.disconnect();
    this.media?.getTracks().forEach((track) => track.stop());
    this.input = source;
    this.media = media;
  }

  inputRate(rate: number) { this.rate = rate; this.worklet?.port.postMessage(rate); }

  setOutputLevel(level: number) {
    this.outputLevel = level;
    if (this.context && this.output && !this.disposed) {
      this.output.gain.setTargetAtTime(level, this.context.currentTime, 0.02);
    }
  }

  mute(value: boolean) {
    this.muted = value;
    this.media?.getAudioTracks().forEach((track) => { track.enabled = !value; });
    if (value) this.visual('input');
  }

  play(pcm: Int16Array, rate: number) {
    const context = this.context;
    if (!context || !this.output || this.disposed) return;
    if (this.at - context.currentTime > 45) return;
    const source = context.createBufferSource();
    const buffer = context.createBuffer(1, pcm.length, rate);
    buffer.copyToChannel(Float32Array.from(pcm, (sample) => sample / 32768), 0);
    source.buffer = buffer;
    source.connect(this.output);
    const at = Math.max(this.at, context.currentTime + 0.016);
    if (this.playbackSources.size === 0) this.playback(true);
    this.playbackSources.add(source);
    source.start(at);
    this.at = at + buffer.duration;
    if (at - context.currentTime < 0.07) this.visual('output', pcm);
    else {
      // The analyser supplies real output samples while queued audio reaches the speakers.
      this.updateOutput();
    }
    source.onended = () => {
      this.playbackSources.delete(source);
      source.disconnect();
      if (!this.playbackSources.size) {
        this.playback(false);
        this.visual('output');
      }
    };
  }

  private analyser?: AnalyserNode;
  private updateOutput() {
    if (!this.analyser || this.outputTimer || this.disposed) return;
    this.outputTimer = setTimeout(() => {
      this.outputTimer = undefined;
      if (!this.playbackSources.size || !this.analyser) return;
      const frame = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(frame);
      this.visual('output', Int16Array.from(frame, (sample) => Math.max(-32768, Math.min(32767, sample * 32768))));
      this.updateOutput();
    }, 28);
  }

  interrupt() {
    for (const source of this.playbackSources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.playbackSources.clear();
    this.at = 0;
    this.playback(false);
    this.visual('output');
  }

  close() {
    this.disposed = true;
    clearTimeout(this.outputTimer);
    this.interrupt();
    this.input?.disconnect();
    this.worklet?.disconnect();
    this.media?.getTracks().forEach((track) => track.stop());
    void this.context?.close().catch(() => undefined);
  }
}
