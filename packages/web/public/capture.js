class AssistantCapture extends AudioWorkletProcessor {
  rate = 16000;
  phase = 0;
  sum = 0;
  count = 0;
  frame = new Int16Array(320);
  position = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (Number.isInteger(data) && data >= 8000 && data <= 96000) {
        this.rate = data;
        this.frame = new Int16Array(Math.round(data / 50));
        this.phase = this.position = this.sum = this.count = 0;
      }
    };
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.sum += sample;
      this.count++;
      this.phase += this.rate;
      while (this.phase >= sampleRate) {
        const average = this.count ? this.sum / this.count : sample;
        this.frame[this.position++] = Math.max(-32768, Math.min(32767, average * 32768));
        this.phase -= sampleRate;
        this.sum = this.count = 0;
        if (this.position === this.frame.length) {
          this.port.postMessage(this.frame, [this.frame.buffer]);
          this.frame = new Int16Array(Math.round(this.rate / 50));
          this.position = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('assistant-capture', AssistantCapture);
