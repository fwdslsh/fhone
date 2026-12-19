import { decodeAudio, decodeRoutedAudio, encodeAudio, encodeRoutedAudio, stream, type CommandInput, type Envelope } from './index';

export interface ClientOptions {
  token: string; cursor?: { instanceId: string; seq: number };
  onEvent(event: Envelope, replaying: boolean): void;
  onAudio(samples: Int16Array, playbackId?: string): void;
  onConnection(state: 'connecting' | 'connected' | 'disconnected' | 'unpaired'): void;
  onCursor?(cursor: { instanceId: string; seq: number }): void;
}

export class AssistantClient {
  private ws?: WebSocket;
  private ready = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private interval = 400;
  private cursor;
  constructor(private options: ClientOptions) { this.cursor = options.cursor; }

  connect() {
    if (this.closed) return;
    this.options.onConnection('connecting');
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(JSON.stringify({
      v: 1, type: 'hello', token: this.options.token, lastSeq: this.cursor?.seq ?? 0, instanceId: this.cursor?.instanceId
    }));
    ws.onmessage = ({ data }) => {
      if (this.closed || this.ws !== ws) return;
      if (data instanceof ArrayBuffer) {
        if (!this.ready) return;
        const queued = decodeRoutedAudio(data, stream.queuedOutput);
        if (queued) this.options.onAudio(queued.pcm, queued.id);
        else {
          const pcm = decodeAudio(data, stream.output);
          if (pcm) this.options.onAudio(pcm);
        }
        return;
      }
      let event: Envelope;
      try { event = JSON.parse(data) as Envelope; } catch { return; }
      if (event.v !== 1) return;
      if (event.type === 'hello.accepted') {
        const { instanceId, highWater } = event.payload;
        if (this.cursor?.instanceId !== instanceId || this.cursor.seq > highWater) this.cursor = { instanceId, seq: 0 };
      }
      if (event.seq && this.cursor) {
        if (event.seq <= this.cursor.seq) return;
        this.cursor = { ...this.cursor, seq: event.seq };
        this.options.onCursor?.(this.cursor);
      }
      if (event.type === 'replay.ready') {
        this.ready = true;
        this.interval = 400;
        this.options.onConnection('connected');
      }
      this.options.onEvent(event, !this.ready);
    };
    ws.onclose = ({ code }) => {
      this.ready = false;
      if (this.closed || this.ws !== ws) return;
      if (code === 4003) { this.options.onConnection('unpaired'); return; }
      this.options.onConnection('disconnected');
      if (code === 4000) return;
      this.timer = setTimeout(() => this.connect(), this.interval);
      this.interval = Math.min(this.interval * 2, 8000);
    };
  }

  send(command: CommandInput) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ v: 1, ...command }));
    return true;
  }
  audio(frame: Int16Array, conversationId?: string) {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN && this.ws.bufferedAmount < 192_000) {
      this.ws.send(conversationId ? encodeRoutedAudio(stream.routedInput, conversationId, frame) : encodeAudio(stream.input, frame));
    }
  }
  close() {
    this.closed = true;
    this.ready = false;
    clearTimeout(this.timer);
    this.ws?.close();
  }
}
