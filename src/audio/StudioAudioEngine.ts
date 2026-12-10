export type StudioQuality = 24000 | 48000;

export interface StudioLevels {
  micLevel: number;
  deckALevel: number;
  deckBLevel: number;
  playlistLevel: number;
  masterLevel: number;
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private monitorGain: GainNode | null = null;

  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;
  private micAnalyser: AnalyserNode | null = null;

  private deckAEl: HTMLAudioElement | null = null;
  private deckASource: MediaElementAudioSourceNode | null = null;
  private deckAGain: GainNode | null = null;
  private deckAAnalyser: AnalyserNode | null = null;
  private onDeckAEnded: (() => void) | null = null;

  private deckBEl: HTMLAudioElement | null = null;
  private deckBSource: MediaElementAudioSourceNode | null = null;
  private deckBGain: GainNode | null = null;
  private deckBAnalyser: AnalyserNode | null = null;
  private onDeckBEnded: (() => void) | null = null;

  private playlistEl: HTMLAudioElement | null = null;
  private playlistSource: MediaElementAudioSourceNode | null = null;
  private playlistGain: GainNode | null = null;
  private playlistAnalyser: AnalyserNode | null = null;
  private onPlaylistEnded: (() => void) | null = null;

  private processorNode: ScriptProcessorNode | null = null;
  private silentSink: GainNode | null = null;

  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];

  private sequence = 0;
  private targetSampleRate: StudioQuality = 48000;
  private isStreaming = false;
  private onPcmFrame: ((buffer: ArrayBuffer) => void) | null = null;

  // Stateful low-pass + fractional resampler state for 24 kHz Voice mode
  private lpState = 0;
  private prevMonoSample = 0;
  private resamplePos = 0;

  private micVolume = 1.0;
  private micMuted = false;
  private crossfader = 0; // -1 = Deck A full, 0 = center, +1 = Deck B full
  private deckMasterGain = 0.85;
  private playlistVolume = 0.9;
  private autoDuck = true;
  private monitorEnabled = false;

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

    // Transparent safety limiter so mastered music stays dynamic without clipping when mic mixes in
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -4;
    this.compressor.knee.value = 6;
    this.compressor.ratio.value = 3;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.25;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.0;

    this.masterAnalyser = this.ctx.createAnalyser();
    this.masterAnalyser.fftSize = 256;
    this.masterAnalyser.smoothingTimeConstant = 0.78;

    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = this.monitorEnabled ? 0.75 : 0;

    this.recordDest = this.ctx.createMediaStreamDestination();

    // Wire Master Bus -> Limiter -> Master Gain -> Analyser -> Monitor & Recorder
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.masterAnalyser);
    this.masterAnalyser.connect(this.monitorGain);
    this.monitorGain.connect(this.ctx.destination);
    this.masterGain.connect(this.recordDest);

    // Setup Deck A (local objectURL audio)
    this.deckAEl = new Audio();
    this.deckAEl.preload = 'auto';
    this.deckAEl.onended = () => {
      this.onDeckAEnded?.();
    };
    this.deckASource = this.ctx.createMediaElementSource(this.deckAEl);
    this.deckAGain = this.ctx.createGain();
    this.deckAAnalyser = this.ctx.createAnalyser();
    this.deckAAnalyser.fftSize = 128;
    this.deckASource.connect(this.deckAGain);
    this.deckAGain.connect(this.deckAAnalyser);
    this.deckAAnalyser.connect(this.compressor);

    // Setup Deck B (local objectURL audio)
    this.deckBEl = new Audio();
    this.deckBEl.preload = 'auto';
    this.deckBEl.onended = () => {
      this.onDeckBEnded?.();
    };
    this.deckBSource = this.ctx.createMediaElementSource(this.deckBEl);
    this.deckBGain = this.ctx.createGain();
    this.deckBAnalyser = this.ctx.createAnalyser();
    this.deckBAnalyser.fftSize = 128;
    this.deckBSource.connect(this.deckBGain);
    this.deckBGain.connect(this.deckBAnalyser);
    this.deckBAnalyser.connect(this.compressor);

    // Setup Music Playlist Player (local objectURL audio streamed live via PCM)
    this.playlistEl = new Audio();
    this.playlistEl.preload = 'auto';
    this.playlistEl.onended = () => {
      this.onPlaylistEnded?.();
    };
    this.playlistSource = this.ctx.createMediaElementSource(this.playlistEl);
    this.playlistGain = this.ctx.createGain();
    this.playlistAnalyser = this.ctx.createAnalyser();
    this.playlistAnalyser.fftSize = 128;
    this.playlistSource.connect(this.playlistGain);
    this.playlistGain.connect(this.playlistAnalyser);
    this.playlistAnalyser.connect(this.compressor);

    // Stereo 2048-sample PCM encoder (~42-46ms frames: cuts WebSocket jitter & keeps full stereo image)
    this.processorNode = this.ctx.createScriptProcessor(2048, 2, 2);
    this.silentSink = this.ctx.createGain();
    this.silentSink.gain.value = 0;

    this.masterGain.connect(this.processorNode);
    this.processorNode.connect(this.silentSink);
    this.silentSink.connect(this.ctx.destination);

    this.processorNode.onaudioprocess = (event) => {
      if (!this.isStreaming || !this.onPcmFrame || !this.ctx) return;
      const left = event.inputBuffer.getChannelData(0);
      const right =
        event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : left;
      const encoded =
        this.targetSampleRate === 48000
          ? this.encodeStereoNativeFrame(left, right, this.ctx.sampleRate)
          : this.encodeMonoVoiceFrame(left, right, this.ctx.sampleRate, this.targetSampleRate);
      this.onPcmFrame(encoded);
    };

    this.applyDeckGains();
  }

  /**
   * Studio HD (0x02): True 16-bit Stereo PCM at exact AudioContext sample rate.
   * Avoids resampling distortion, frame-boundary phase discontinuities, and mono phase cancellation.
   */
  private encodeStereoNativeFrame(
    left: Float32Array,
    right: Float32Array,
    sampleRate: number
  ): ArrayBuffer {
    const frameCount = left.length;
    const headerBytes = 9;
    const buffer = new ArrayBuffer(headerBytes + frameCount * 4);
    const view = new DataView(buffer);
    view.setUint8(0, 0x02); // Binary Stereo Audio PCM Frame
    view.setUint32(1, this.sequence++, true);
    view.setFloat32(5, sampleRate, true);

    let offset = headerBytes;
    for (let i = 0; i < frameCount; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 4;
    }
    return buffer;
  }

  /**
   * Low-Latency Voice (0x01): Anti-aliased, stateful fractional downsampled Mono PCM.
   */
  private encodeMonoVoiceFrame(
    left: Float32Array,
    right: Float32Array,
    sourceRate: number,
    targetRate: number
  ): ArrayBuffer {
    const n = left.length;
    const filtered = new Float32Array(n);

    // Simple 1-pole anti-aliasing low-pass filter (~10 kHz cutoff at 44.1/48 kHz)
    const rc = 1 / (2 * Math.PI * Math.min(10000, targetRate * 0.42));
    const dt = 1 / sourceRate;
    const alpha = dt / (rc + dt);

    let lp = this.lpState;
    for (let i = 0; i < n; i++) {
      const mono = 0.5 * (left[i] + right[i]);
      lp += alpha * (mono - lp);
      filtered[i] = lp;
    }
    this.lpState = lp;

    const step = sourceRate / targetRate;
    const maxOut = Math.ceil(n / step) + 2;
    const outSamples = new Float32Array(maxOut);
    let outCount = 0;

    let pos = this.resamplePos;
    while (pos < n) {
      const idx0 = Math.floor(pos);
      const frac = pos - idx0;
      const s0 = idx0 < 0 ? this.prevMonoSample : filtered[idx0];
      const s1 = idx0 + 1 < n ? filtered[idx0 + 1] : filtered[n - 1];
      outSamples[outCount++] = s0 * (1 - frac) + s1 * frac;
      pos += step;
    }

    this.resamplePos = pos - n;
    this.prevMonoSample = filtered[n - 1];

    const headerBytes = 9;
    const buffer = new ArrayBuffer(headerBytes + outCount * 2);
    const view = new DataView(buffer);
    view.setUint8(0, 0x01); // Binary Mono Audio PCM Frame
    view.setUint32(1, this.sequence++, true);
    view.setFloat32(5, targetRate, true);

    for (let i = 0; i < outCount; i++) {
      const clamped = Math.max(-1, Math.min(1, outSamples[i]));
      view.setInt16(headerBytes + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    }
    return buffer;
  }

  public async enableMic(): Promise<void> {
    await this.init();
    if (!this.ctx || !this.compressor) return;
    if (this.micStream) return;

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    this.micGain = this.ctx.createGain();
    this.micGain.gain.value = this.micMuted ? 0 : this.micVolume;
    this.micAnalyser = this.ctx.createAnalyser();
    this.micAnalyser.fftSize = 128;

    this.micSource.connect(this.micGain);
    this.micGain.connect(this.micAnalyser);
    this.micAnalyser.connect(this.compressor);
    this.applyDeckGains();
  }

  public disableMic(): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.micGain = null;
    this.micAnalyser = null;
    this.applyDeckGains();
  }

  public setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    if (this.micGain && this.ctx) {
      this.micGain.gain.setTargetAtTime(muted ? 0 : this.micVolume, this.ctx.currentTime, 0.02);
    }
    this.applyDeckGains();
  }

  public setMicVolume(vol: number): void {
    this.micVolume = Math.max(0, Math.min(1.5, vol));
    if (this.micGain && this.ctx && !this.micMuted) {
      this.micGain.gain.setTargetAtTime(this.micVolume, this.ctx.currentTime, 0.02);
    }
  }

  public setAutoDuck(enabled: boolean): void {
    this.autoDuck = enabled;
    this.applyDeckGains();
  }

  public setCrossfader(value: number): void {
    this.crossfader = Math.max(-1, Math.min(1, value));
    this.applyDeckGains();
  }

  public setDeckMasterGain(vol: number): void {
    this.deckMasterGain = Math.max(0, Math.min(1.2, vol));
    this.applyDeckGains();
  }

  public setPlaylistVolume(vol: number): void {
    this.playlistVolume = Math.max(0, Math.min(1.2, vol));
    this.applyDeckGains();
  }

  public setMonitorEnabled(enabled: boolean): void {
    this.monitorEnabled = enabled;
    if (this.monitorGain && this.ctx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 0.75 : 0, this.ctx.currentTime, 0.03);
    }
  }

  private applyDeckGains(): void {
    if (!this.ctx) return;
    const norm = (this.crossfader + 1) / 2;
    const gainA = Math.cos(norm * Math.PI * 0.5);
    const gainB = Math.sin(norm * Math.PI * 0.5);
    const duckFactor = this.autoDuck && this.micStream && !this.micMuted ? 0.28 : 1.0;

    if (this.deckAGain) {
      this.deckAGain.gain.setTargetAtTime(gainA * this.deckMasterGain * duckFactor, this.ctx.currentTime, 0.05);
    }
    if (this.deckBGain) {
      this.deckBGain.gain.setTargetAtTime(gainB * this.deckMasterGain * duckFactor, this.ctx.currentTime, 0.05);
    }
    if (this.playlistGain) {
      this.playlistGain.gain.setTargetAtTime(this.playlistVolume * duckFactor, this.ctx.currentTime, 0.05);
    }
  }

  public getDeckElement(deck: 'A' | 'B'): HTMLAudioElement | null {
    return deck === 'A' ? this.deckAEl : this.deckBEl;
  }

  public async loadDeck(deck: 'A' | 'B', url: string): Promise<void> {
    await this.init();
    const el = this.getDeckElement(deck);
    if (!el) return;
    if (el.src !== url) {
      el.src = url;
      el.load();
    }
  }

  public async playDeck(deck: 'A' | 'B'): Promise<void> {
    await this.init();
    const el = this.getDeckElement(deck);
    if (el && el.src) {
      await el.play();
    }
  }

  public pauseDeck(deck: 'A' | 'B'): void {
    const el = this.getDeckElement(deck);
    if (el) el.pause();
  }

  public seekDeck(deck: 'A' | 'B', sec: number): void {
    const el = this.getDeckElement(deck);
    if (el && Number.isFinite(sec)) {
      el.currentTime = Math.max(0, sec);
    }
  }

  public setOnDeckEnded(deck: 'A' | 'B', cb: (() => void) | null): void {
    if (deck === 'A') this.onDeckAEnded = cb;
    else this.onDeckBEnded = cb;
  }

  public setOnPlaylistTrackEnded(cb: (() => void) | null): void {
    this.onPlaylistEnded = cb;
  }

  public async playPlaylistTrack(objectUrl: string): Promise<void> {
    await this.init();
    if (!this.playlistEl) return;
    if (this.playlistEl.src !== objectUrl) {
      this.playlistEl.src = objectUrl;
      this.playlistEl.load();
    }
    this.playlistEl.currentTime = 0;
    await this.playlistEl.play();
  }

  public async resumePlaylist(): Promise<void> {
    await this.init();
    if (this.playlistEl && this.playlistEl.src) {
      await this.playlistEl.play();
    }
  }

  public pausePlaylist(): void {
    this.playlistEl?.pause();
  }

  public stopPlaylist(): void {
    if (this.playlistEl) {
      this.playlistEl.pause();
      this.playlistEl.currentTime = 0;
    }
  }

  public seekPlaylist(sec: number): void {
    if (this.playlistEl && Number.isFinite(sec)) {
      this.playlistEl.currentTime = Math.max(0, sec);
    }
  }

  public getPlaylistProgress(): { currentTime: number; duration: number } {
    if (!this.playlistEl) return { currentTime: 0, duration: 0 };
    const duration = Number.isFinite(this.playlistEl.duration) ? this.playlistEl.duration : 0;
    return {
      currentTime: this.playlistEl.currentTime || 0,
      duration,
    };
  }

  public startStreaming(sampleRate: StudioQuality, onFrame: (buffer: ArrayBuffer) => void): void {
    this.targetSampleRate = sampleRate;
    this.onPcmFrame = onFrame;
    this.sequence = 0;
    this.lpState = 0;
    this.prevMonoSample = 0;
    this.resamplePos = 0;
    this.isStreaming = true;
  }

  public setTargetSampleRate(sampleRate: StudioQuality): void {
    this.targetSampleRate = sampleRate;
    this.lpState = 0;
    this.prevMonoSample = 0;
    this.resamplePos = 0;
  }

  public isPcmStreaming(): boolean {
    return this.isStreaming;
  }

  public stopStreaming(): void {
    this.isStreaming = false;
    this.onPcmFrame = null;
  }

  public startRecording(): boolean {
    if (!this.recordDest) return false;
    try {
      this.recordedChunks = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      this.mediaRecorder = new MediaRecorder(this.recordDest.stream, { mimeType });
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.recordedChunks.push(e.data);
      };
      this.mediaRecorder.start(500);
      return true;
    } catch {
      return false;
    }
  }

  public async stopRecording(): Promise<Blob | null> {
    if (!this.mediaRecorder) return null;
    const rec = this.mediaRecorder;
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.recordedChunks, { type: rec.mimeType || 'audio/webm' });
        this.recordedChunks = [];
        this.mediaRecorder = null;
        resolve(blob);
      };
      rec.stop();
    });
  }

  private computeRms(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 2.5);
  }

  public getLevels(): StudioLevels {
    return {
      micLevel: this.computeRms(this.micAnalyser),
      deckALevel: this.computeRms(this.deckAAnalyser),
      deckBLevel: this.computeRms(this.deckBAnalyser),
      playlistLevel: this.computeRms(this.playlistAnalyser),
      masterLevel: this.computeRms(this.masterAnalyser),
    };
  }

  public getMasterFrequencyData(): Uint8Array {
    if (!this.masterAnalyser) return new Uint8Array(0);
    const arr = new Uint8Array(this.masterAnalyser.frequencyBinCount);
    this.masterAnalyser.getByteFrequencyData(arr);
    return arr;
  }

  public dispose(): void {
    this.stopStreaming();
    this.disableMic();
    this.deckAEl?.pause();
    this.deckBEl?.pause();
    this.playlistEl?.pause();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
