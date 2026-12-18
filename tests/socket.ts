import type { CommandInput, Envelope, EventType } from '../packages/protocol/src/index';

const BunSocket = WebSocket as unknown as new (url: URL, options: { headers: Record<string, string> }) => WebSocket;
export class TestSocket {
  readonly events: Envelope[] = [];
  readonly socket: WebSocket;
  onAudio?: (frame: ArrayBuffer) => void;
  private handlers = new Set<() => void>();
  constructor(origin: URL, token: string, lastSeq = 0, instanceId?: string) {
    this.socket = new BunSocket(new URL('/ws', origin.href.replace(/^http/, 'ws')), { headers: { Origin: origin.origin } });
    this.socket.binaryType = 'arraybuffer';
    this.socket.onopen = () => this.send({ type: 'hello', token, lastSeq, instanceId });
    this.socket.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) { this.onAudio?.(data); return; }
      this.events.push(JSON.parse(data) as Envelope);
      for (const handler of [...this.handlers]) handler();
    };
  }
  send(command: CommandInput) { this.socket.send(JSON.stringify({ v: 1, ...command })); }
  wait<K extends EventType>(type: K, match: (event: Envelope<K>) => boolean = () => true, ms = 8000): Promise<Envelope<K>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.handlers.delete(inspect);
        reject(new Error(`Expected ${type}; received ${this.events.map((entry) => entry.type).join(', ')}`));
      }, ms);
      const inspect = () => {
        const event = this.events.find((entry) => entry.type === type && match(entry as Envelope<K>));
        if (event) {
          this.handlers.delete(inspect);
          clearTimeout(timer);
          resolve(event as Envelope<K>);
        }
      };
      this.handlers.add(inspect);
      inspect();
    });
  }
  close() { this.socket.close(); }
}
