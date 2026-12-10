import type { BroadcastState } from '../types/radio';

export interface EqSettings {
  bassDb: number;
  midDb: number;
  trebleDb: number;
}

const RING_CAPACITY = 48000 * 4; // 4 seconds circular ring capacity per channel

export class ListenerAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private playbackNode: ScriptProcessorNode | null = null;
  private silentKeepaliveSource: ConstantSourceNode | null = null;

  private mediaEl: HTMLAudioElement | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;

  // Continuous Stereo Ring Buffer for click-free, jitter-resilient live audio playback
  private ringL = new Float32Array(RING_CAPACITY);
  private ringR = new Float32Array(RING_CAPACITY);
  private writeIndex = 0; // monotonic sample counter
  private readIndex = 0;  // monotonic fractional sample counter
  private inputSampleRate = 48000;
  private isBuffering = true;
  private fadeGain = 0;
  private lastOutL = 0;
  private lastOutR = 0;

  private tunedIn = false;
  private volume = 0.9;
  private muted = false;
  private eq: EqSettings = { bassDb: 0, midDb: 0, trebleDb: 0 };
  private measuredLatencyMs = 0;
  private lastMediaUrl: string | null = null;

  private resetRingBuffer(sampleRate?: number): void {
    if (sampleRate && Number.isFinite(sampleRate) && sampleRate >= 8000) {
      this.inputSampleRate = sampleRate;
    }
    this.writeIndex = 0;
    this.readIndex = 0;
    this.isBuffering = true;
    this.fadeGain = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;
  }

  public async init(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: 'playback' });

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

    // Continuous stereo ring-buffer player eliminates frame-boundary clicks & overlapping sources
    // Feeding a silent 1-ch input ensures WebKit/Safari always pulls onaudioprocess reliably
    this.playbackNode = this.ctx.createScriptProcessor(2048, 1, 2);
    if (typeof this.ctx.createConstantSource === 'function') {
      const keepaliveGain = this.ctx.createGain();
      keepaliveGain.gain.value = 0;
      this.silentKeepaliveSource = this.ctx.createConstantSource();
      this.silentKeepaliveSource.offset.value = 0;
      this.silentKeepaliveSource.connect(keepaliveGain);
      keepaliveGain.connect(this.playbackNode);
      this.silentKeepaliveSource.start();
    }
    this.playbackNode.onaudioprocess = (event) => {
      const outL = event.outputBuffer.getChannelData(0);
      const outR =
        event.outputBuffer.numberOfChannels > 1 ? event.outputBuffer.getChannelData(1) : outL;
      this.renderOutputBlock(outL, outR);
    };

    this.playbackNode.connect(this.bassFilter);
    this.bassFilter.connect(this.midFilter);
    this.midFilter.connect(this.trebleFilter);
    this.trebleFilter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    // Media element fallback for server-synced recorded broadcasts
    this.mediaEl = new Audio();
    this.mediaEl.crossOrigin = 'anonymous';
    this.mediaEl.preload = 'auto';
    this.mediaSource = this.ctx.createMediaElementSource(this.mediaEl);
    this.mediaSource.connect(this.bassFilter);
  }

  private renderOutputBlock(outL: Float32Array, outR: Float32Array): void {
    const outLen = outL.length;
    if (!this.tunedIn || !this.ctx) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return;
    }

    const inRate = this.inputSampleRate;
    const outRate = this.ctx.sampleRate;
    const targetPrebufferSamples = Math.round(inRate * 0.16); // 160 ms smooth internet jitter buffer
    const highWaterSamples = Math.round(inRate * 0.36);
    const lowWaterSamples = Math.round(inRate * 0.08);
    const buffered = this.writeIndex - this.readIndex;

    if (this.isBuffering) {
      if (buffered >= targetPrebufferSamples) {
        this.isBuffering = false;
        this.fadeGain = 0;
      } else {
        outL.fill(0);
        if (outR !== outL) outR.fill(0);
        this.measuredLatencyMs = Math.max(0, Math.round((buffered / inRate) * 1000));
        return;
      }
    }

    // Gentle inaudible clock-drift lock (+/- 0.2%) so long sessions stay anchored around ~160ms
    let rateRatio = inRate / outRate;
    if (buffered > highWaterSamples) {
      rateRatio *= 1.0025;
    } else if (buffered < lowWaterSamples) {
      rateRatio *= 0.9975;
    }

    for (let i = 0; i < outLen; i++) {
      const avail = this.writeIndex - this.readIndex;
      if (avail < 2) {
        // Soft decay on underrun to avoid hard click, then re-buffer smoothly
        this.lastOutL *= 0.92;
        this.lastOutR *= 0.92;
        outL[i] = this.lastOutL;
        if (outR !== outL) outR[i] = this.lastOutR;
        this.isBuffering = true;
        this.fadeGain = 0;
        continue;
      }

      const i0 = Math.floor(this.readIndex);
      const frac = this.readIndex - i0;
      const idx0 = i0 % RING_CAPACITY;
      const idx1 = (i0 + 1) % RING_CAPACITY;

      const sL = this.ringL[idx0] * (1 - frac) + this.ringL[idx1] * frac;
      const sR = this.ringR[idx0] * (1 - frac) + this.ringR[idx1] * frac;

      if (this.fadeGain < 1) {
        this.fadeGain = Math.min(1, this.fadeGain + 1 / 128);
      }

      const vL = sL * this.fadeGain;
      const vR = sR * this.fadeGain;
      outL[i] = vL;
      if (outR !== outL) outR[i] = vR;
      this.lastOutL = vL;
      this.lastOutR = vR;
      this.readIndex += rateRatio;
    }

    const remaining = Math.max(0, this.writeIndex - this.readIndex);
    this.measuredLatencyMs = Math.round((remaining / inRate) * 1000);
  }

  public async tuneIn(broadcast: BroadcastState, serverOffsetMs: number): Promise<void> {
    await this.init();
    this.resetRingBuffer(broadcast.sampleRate || 48000);
    this.tunedIn = true;
    await this.syncBroadcast(broadcast, serverOffsetMs);
  }

  public tuneOut(): void {
    this.tunedIn = false;
    this.resetRingBuffer();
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
    if (!this.tunedIn || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const view = new DataView(buffer);
    if (buffer.byteLength <= 9) return;
    const frameType = view.getUint8(0);
    if (frameType !== 0x01 && frameType !== 0x02) return;

    const sampleRate = view.getFloat32(5, true);
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return;

    // Reset ring cleanly if stream switched sample rate (e.g., 24 kHz Voice <-> 48 kHz Studio HD)
    if (Math.abs(sampleRate - this.inputSampleRate) > 1) {
      this.resetRingBuffer(sampleRate);
    }

    const channels = frameType === 0x02 ? 2 : 1;
    const bytesPerSampleFrame = channels * 2;
    const sampleCount = Math.floor((buffer.byteLength - 9) / bytesPerSampleFrame);
    if (sampleCount <= 0) return;

    // If a network stall caused >550ms backlog burst, jump cleanly to live edge (160ms)
    const maxAllowedBacklog = Math.round(sampleRate * 0.55);
    const targetBacklog = Math.round(sampleRate * 0.16);
    if (this.writeIndex - this.readIndex > maxAllowedBacklog) {
      this.readIndex = Math.max(0, this.writeIndex - targetBacklog);
    }

    if (channels === 2) {
      let offset = 9;
      for (let i = 0; i < sampleCount; i++) {
        const slot = this.writeIndex % RING_CAPACITY;
        this.ringL[slot] = view.getInt16(offset, true) / 32768;
        this.ringR[slot] = view.getInt16(offset + 2, true) / 32768;
        this.writeIndex++;
        offset += 4;
      }
    } else {
      let offset = 9;
      for (let i = 0; i < sampleCount; i++) {
        const slot = this.writeIndex % RING_CAPACITY;
        const s = view.getInt16(offset, true) / 32768;
        this.ringL[slot] = s;
        this.ringR[slot] = s;
        this.writeIndex++;
        offset += 2;
      }
    }
  }

  public async syncBroadcast(broadcast: BroadcastState, serverOffsetMs: number): Promise<void> {
    if (!this.tunedIn || !this.mediaEl) return;

    if (broadcast.status !== 'live' || broadcast.mode !== 'media' || !broadcast.mediaUrl) {
      if (!this.mediaEl.paused) {
        this.mediaEl.pause();
      }
      return;
    }

    if (this.lastMediaUrl !== broadcast.mediaUrl) {
      this.lastMediaUrl = broadcast.mediaUrl;
      this.mediaEl.src = broadcast.mediaUrl;
      this.mediaEl.load();
    }

    const serverNow = Date.now() + serverOffsetMs;
    const elapsedSec =
      broadcast.isMediaPlaying && broadcast.mediaUpdatedAt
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
    if (this.silentKeepaliveSource) {
      try {
        this.silentKeepaliveSource.stop();
        this.silentKeepaliveSource.disconnect();
      } catch {
        // ignore
      }
      this.silentKeepaliveSource = null;
    }
    if (this.playbackNode) {
      try {
        this.playbackNode.disconnect();
      } catch {
        // ignore
      }
      this.playbackNode = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
