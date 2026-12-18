import type { Theme } from './platform';

export interface AudioFeatures { input?: Int16Array; output?: Int16Array }
export type AssistantState = 'idle' | 'listening' | 'speaking' | 'overlap' | 'muted' | 'processing' | 'disconnected';
export interface Visualization {
  mount(container: HTMLElement): void;
  resize(width: number, height: number): void;
  updateAudio(frame: AudioFeatures): void;
  updateState(state: AssistantState): void;
  updateTheme(theme: Theme): void;
  destroy(): void;
}

export class Waves implements Visualization {
  private canvas = document.createElement('canvas');
  private observer?: ResizeObserver;
  private frame = 0;
  private target: { input?: Int16Array; output?: Int16Array } = {};
  private state: AssistantState = 'idle';
  private theme: Theme = {};
  private width = 0;
  private height = 0;
  private motion = matchMedia('(prefers-reduced-motion: reduce)');
  constructor(private mode: 'dual-waveform' | 'minimal' | 'portrait') {}

  mount(container: HTMLElement) {
    this.canvas.setAttribute('aria-hidden', 'true');
    container.append(this.canvas);
    this.observer = new ResizeObserver(([entry]) => this.resize(entry.contentRect.width, entry.contentRect.height));
    this.observer.observe(container);
    this.frame = requestAnimationFrame(this.draw);
  }
  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    const scale = devicePixelRatio || 1;
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.canvas.getContext('2d')?.setTransform(scale, 0, 0, scale, 0, 0);
  }
  updateAudio(frame: AudioFeatures) { Object.assign(this.target, frame); }
  updateState(state: AssistantState) { this.state = state; }
  updateTheme(theme: Theme) { this.theme = theme; }
  destroy() {
    cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.canvas.remove();
  }
  private draw = (now: number) => {
    this.frame = requestAnimationFrame(this.draw);
    const ctx = this.canvas.getContext('2d');
    const { width, height } = this;
    if (!ctx || width < 5 || height < 5) return;
    ctx.clearRect(0, 0, width, height);
    const input = this.theme.input ?? '#43cbb4';
    const output = this.theme.output ?? '#ae9cf5';
    if (this.mode !== 'dual-waveform') {
      const radius = Math.min(width, height) * 0.33;
      const talking = ['speaking', 'overlap'].includes(this.state);
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
      ctx.fillStyle = this.theme.panel ?? '#302a50';
      ctx.fill();
      ctx.strokeStyle = talking ? output : this.state === 'listening' ? input : '#777094';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = talking ? output : input;
      if (this.mode === 'portrait') {
        ctx.beginPath();
        ctx.arc(width / 2, height / 2 - radius * .22, radius * .25, 0, Math.PI * 2);
        ctx.moveTo(width / 2 - radius * .55, height / 2 + radius * .58);
        ctx.quadraticCurveTo(width / 2 - radius * .51, height / 2 + radius * .04, width / 2, height / 2 + radius * .04);
        ctx.quadraticCurveTo(width / 2 + radius * .51, height / 2 + radius * .04, width / 2 + radius * .55, height / 2 + radius * .58);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.font = `600 ${radius * 0.8}px system-ui`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('∿', width / 2, height / 2 + 2);
      }
      return;
    }
    const count = Math.min(85, Math.max(21, Math.floor(width / 7)));
    const center = height * 0.54;
    const division = Math.max(11, Math.floor(width / 20));
    ctx.fillStyle = 'rgba(200, 220, 186, .27)';
    if (height > 55) for (let x = division; x < width - division / 2; x += division) {
      for (let y = division; y < height - division / 2; y += division) ctx.fillRect(x, y, 1, 1);
    }
    const margin = Math.min(18, width * 0.06);
    const span = width - 2 * margin;
    ctx.strokeStyle = this.theme.grid ?? 'rgba(200, 220, 186, .23)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    for (const y of [center - height * 0.24, center + height * 0.24]) {
      ctx.moveTo(margin, y); ctx.lineTo(width - margin, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(margin, center); ctx.lineTo(width - margin, center);
    ctx.stroke();
    const peak = (frame: Int16Array | undefined, position: number) => {
      if (!frame?.length) return 0;
      const step = Math.max(1, Math.floor(frame.length / count));
      let high = 0;
      for (let at = position * step; at < Math.min((position + 1) * step, frame.length); at++) {
        high = Math.max(high, Math.abs(frame[at]));
      }
      return Math.min(1, high / 14500);
    };
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.5, span / count * 0.46);
    for (let index = 0; index < count; index++) {
      const x = margin + index / (count - 1) * span;
      const envelope = Math.sin((index + 1) / (count + 1) * Math.PI) ** 0.5;
      const pulse = this.state === 'processing' && !this.motion.matches
        ? Math.max(0, 1 - Math.abs(index / count - (now % 1700) / 1700) * 7) * 9 : 0;
      const up = (3 + peak(this.target.input, index) * height * 0.34 + pulse) * envelope;
      const down = (3 + peak(this.target.output, index) * height * 0.34 + pulse) * envelope;
      ctx.strokeStyle = this.target.input ? input : '#8ca08e';
      ctx.beginPath(); ctx.moveTo(x, center - 1); ctx.lineTo(x, center - up); ctx.stroke();
      ctx.strokeStyle = this.target.output ? output : '#8ca08e';
      ctx.beginPath(); ctx.moveTo(x, center + 1); ctx.lineTo(x, center + down); ctx.stroke();
    }
  };
}
