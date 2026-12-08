import type { BroadcastState } from '../types/radio';

export interface EqSettings {
  bassDb: number;
  midDb: number;
  trebleDb: number;
}

export class ListenerAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;

  private mediaEl: HTMLAudioElement | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;

  private nextPlayTime = 0;
  private tunedIn = false;
  private volume = 0.9;
  private muted = false;
  private eq: EqSettings = { bassDb: 0, midDb: 0, trebleDb: 0 };
  private measuredLatencyMs = 0;
  private lastMediaUrl: string | null = null;

  public async init(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: 'interactive' });

    this.bassFilter = this.ctx.createBiquadFilter();
    this.bassFilter.type = 'lowshelf';
    this.bassFilter.frequency.value = 120;
    this.bassFilter.gain.value = this.eq.bassDb;

    this.midFilter = this.ctx.createBiquadFilter();
    this.midFilter.type = 'peaking';
    this.midFilter.frequency.value = 1400;
    this.midFilter.Q.value = 1.0;
    this.midFilter.gain.value = this.eq.midDb;

    this.trebleFilter = this.ctx.createBiquadFilter();
    this.trebleFilter.type = 'highshelf';
    this.trebleFilter.frequency.value = 6000;
    this.trebleFilter.gain.value = this.eq.trebleDb;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.8;

    this.bassFilter.connect(this.midFilter);
    this.midFilter.connect(this.trebleFilter);
    this.trebleFilter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    // Media element for server-synced recorded broadcasts
    this.mediaEl = new Audio();
    this.mediaEl.crossOrigin = 'anonymous';
    this.mediaEl.preload = 'auto';
    this.mediaSource = this.ctx.createMediaElementSource(this.mediaEl);
    this.mediaSource.connect(this.bassFilter);
  }

  public async tuneIn(broadcast: BroadcastState, serverOffsetMs: number): Promise<void> {
    await this.init();
    this.tunedIn = true;
    this.nextPlayTime = this.ctx ? this.ctx.currentTime + 0.045 : 0;
    await this.syncBroadcast(broadcast, serverOffsetMs);
  }

  public tuneOut(): void {
    this.tunedIn = false;
    this.nextPlayTime = 0;
    this.measuredLatencyMs = 0;
    if (this.mediaEl) {
      this.mediaEl.pause();
    }
  }

  public isTunedIn(): boolean {
    return this.tunedIn;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  public setEq(next: EqSettings): void {
    this.eq = next;
    if (!this.ctx) return;
    this.bassFilter?.gain.setTargetAtTime(next.bassDb, this.ctx.currentTime, 0.03);
    this.midFilter?.gain.setTargetAtTime(next.midDb, this.ctx.currentTime, 0.03);
    this.trebleFilter?.gain.setTargetAtTime(next.trebleDb, this.ctx.currentTime, 0.03);
  }

  public handlePcmFrame(buffer: ArrayBuffer): void {
    if (!this.tunedIn || !this.ctx || !this.bassFilter) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const view = new DataView(buffer);
    if (buffer.byteLength <= 9 || view.getUint8(0) !== 0x01) return;

    const sampleRate = view.getFloat32(5, true);
    const sampleCount = (buffer.byteLength - 9) / 2;
    if (sampleCount <= 0 || !Number.isFinite(sampleRate) || sampleRate < 8000) return;

    const audioBuffer = this.ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = audioBuffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(9 + i * 2, true) / 32768;
    }

    const source = this.ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.bassFilter);

    const now = this.ctx.currentTime;
    // Zero-latency jitter buffer: snap back to live edge if drifted behind or ahead
    if (this.nextPlayTime < now + 0.015 || this.nextPlayTime > now + 0.28) {
      this.nextPlayTime = now + 0.045;
    }

    source.start(this.nextPlayTime);
    const bufferedMs = Math.max(0, Math.round((this.nextPlayTime - now) * 1000));
    this.measuredLatencyMs = bufferedMs;
    this.nextPlayTime += audioBuffer.duration;
  }

  public async syncBroadcast(broadcast: BroadcastState, serverOffsetMs: number): Promise<void> {
    if (!this.tunedIn || !this.mediaEl) return;

    if (broadcast.status !== 'live' || broadcast.mode !== 'media' || !broadcast.mediaUrl) {
      if (!this.mediaEl.paused) {
        this.mediaEl.pause();
      }
      return;
    }

    // Server-clock-synchronized recorded media playback
    if (this.lastMediaUrl !== broadcast.mediaUrl) {
      this.lastMediaUrl = broadcast.mediaUrl;
      this.mediaEl.src = broadcast.mediaUrl;
      this.mediaEl.load();
    }

    const serverNow = Date.now() + serverOffsetMs;
    const elapsedSec = broadcast.isMediaPlaying && broadcast.mediaUpdatedAt
      ? Math.max(0, (serverNow - broadcast.mediaUpdatedAt) / 1000)
      : 0;
    const targetSec = broadcast.mediaOffsetSec + elapsedSec;

    const applySeekAndPlay = async () => {
      if (!this.mediaEl) return;
      if (Number.isFinite(this.mediaEl.duration) && this.mediaEl.duration > 0) {
        const clamped = Math.min(this.mediaEl.duration - 0.1, Math.max(0, targetSec));
        if (Math.abs(this.mediaEl.currentTime - clamped) > 0.35) {
          this.mediaEl.currentTime = clamped;
        }
      } else if (targetSec > 0.5) {
        this.mediaEl.currentTime = targetSec;
      }

      if (broadcast.isMediaPlaying && this.mediaEl.paused) {
        try {
          await this.mediaEl.play();
        } catch {
          // autoplay gate handled on next user gesture
        }
      } else if (!broadcast.isMediaPlaying && !this.mediaEl.paused) {
        this.mediaEl.pause();
      }
      this.measuredLatencyMs = Math.round(Math.abs((this.mediaEl.currentTime || 0) - targetSec) * 1000);
    };

    if (this.mediaEl.readyState >= 1) {
      await applySeekAndPlay();
    } else {
      this.mediaEl.onloadedmetadata = () => {
        applySeekAndPlay().catch(() => {});
      };
    }
  }

  public getMeasuredLatencyMs(): number {
    return this.measuredLatencyMs;
  }

  public getFrequencyData(): Uint8Array {
    if (!this.analyser) return new Uint8Array(0);
    const arr = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(arr);
    return arr;
  }

  public dispose(): void {
    this.tuneOut();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
