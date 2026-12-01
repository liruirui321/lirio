export class AudioEngine {
  private ctx: AudioContext | null = null;
  private sources: Map<string, AudioBufferSourceNode> = new Map();
  private buffers: Map<string, AudioBuffer> = new Map();
  private gainNodes: Map<string, GainNode> = new Map();
  private mediaEl: HTMLAudioElement | null = null;
  private mediaUrl: string | null = null;
  private mediaStart = 0;
  private mediaEnd = 0;
  private startedAt = 0;
  private pausedAt = 0;
  private playing = false;
  private rate = 1;
  private rangeRequest = 0;

  private getFreshCtx(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed' || (this.ctx.state as string) === 'interrupted') {
      try { this.ctx?.close(); } catch {}
      this.ctx = new AudioContext();
    }
    return this.ctx;
  }

  private cleanupMedia() {
    const el = this.mediaEl;
    const url = this.mediaUrl;
    this.mediaEl = null;
    this.mediaUrl = null;
    if (el) {
      el.onended = null;
      el.onerror = null;
      try { el.pause(); } catch {}
      try {
        el.removeAttribute('src');
        el.load();
      } catch {}
    }
    if (url) {
      try { URL.revokeObjectURL(url); } catch {}
    }
  }

  private encodeBufferSliceToWav(buffer: AudioBuffer, startSec: number, endSec: number): ArrayBuffer {
    const sr = buffer.sampleRate || 44100;
    const startSample = Math.max(0, Math.min(buffer.length, Math.floor(startSec * sr)));
    const endSample = Math.max(startSample, Math.min(buffer.length, Math.ceil(endSec * sr)));
    const frameCount = Math.max(1, endSample - startSample);
    const numChannels = Math.max(1, Math.min(2, buffer.numberOfChannels || 1));
    const channels = Array.from({ length: numChannels }, (_, c) => buffer.getChannelData(c));
    const dataBytes = frameCount * numChannels * 2;
    const bytes = new Uint8Array(44 + dataBytes);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, dataBytes, true);

    let offset = 44;
    for (let i = 0; i < frameCount; i++) {
      const sampleIdx = startSample + i;
      for (let c = 0; c < numChannels; c++) {
        const s = sampleIdx < buffer.length ? Math.max(-1, Math.min(1, channels[c][sampleIdx] || 0)) : 0;
        view.setInt16(offset, Math.round(s * (s < 0 ? 32768 : 32767)), true);
        offset += 2;
      }
    }
    return bytes.buffer;
  }

  async loadAudio(id: string, arrayBuffer: ArrayBuffer): Promise<number> {
    const ctx = this.getFreshCtx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    this.buffers.set(id, audioBuffer);
    return audioBuffer.duration;
  }

  async play(tracks: Array<{ id: string; startTime: number; volume: number; muted: boolean }>) {
    if (this.playing) return;
    this.cleanupMedia();
    const ctx = this.getFreshCtx();
    await ctx.resume();
    const offset = this.pausedAt;

    for (const track of tracks) {
      const buffer = this.buffers.get(track.id);
      if (!buffer || offset >= track.startTime + buffer.duration) continue;

      const gain = ctx.createGain();
      gain.gain.value = track.muted ? 0 : track.volume;
      gain.connect(ctx.destination);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = this.rate;
      source.connect(gain);

      const trackOffset = Math.max(0, offset - track.startTime);
      const when = ctx.currentTime + Math.max(0, track.startTime - offset) / this.rate;
      source.start(when, trackOffset);

      this.sources.set(track.id, source);
      this.gainNodes.set(track.id, gain);
    }

    this.startedAt = ctx.currentTime;
    this.playing = true;
  }

  pause() {
    ++this.rangeRequest;
    const current = this.getCurrentTime();
    this.cleanupMedia();
    if (!this.playing) return;
    this.pausedAt = current;
    this.playing = false;
    this.sources.forEach(s => { try { s.stop(0); } catch {} });
    this.sources.forEach(s => s.disconnect());
    this.gainNodes.forEach(g => g.disconnect());
    this.sources.clear();
    this.gainNodes.clear();
  }

  stop() {
    this.pause();
    this.pausedAt = 0;
  }

  seek(time: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.pausedAt = time;
    return wasPlaying;
  }

  getCurrentTime(): number {
    if (this.playing && this.mediaEl) {
      return Math.min(this.mediaEnd, this.mediaStart + (this.mediaEl.currentTime || 0));
    }
    if (!this.ctx) return this.pausedAt;
    if (!this.playing) return this.pausedAt;
    return this.pausedAt + (this.ctx.currentTime - this.startedAt) * this.rate;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  setActiveRangeRate(rate: number) {
    const next = Math.max(0.5, Math.min(2, rate));
    if (this.playing && this.mediaEl) {
      this.rate = next;
      this.mediaEl.playbackRate = next;
      return;
    }
    if (this.playing && this.ctx) {
      this.pausedAt = this.getCurrentTime();
      this.startedAt = this.ctx.currentTime;
      this.rate = next;
      this.sources.forEach((s) => {
        s.playbackRate.value = next;
      });
      return;
    }
    this.rate = next;
  }

  async setPlaybackRate(rate: number, tracks: Array<{ id: string; startTime: number; volume: number; muted: boolean }>) {
    const resume = this.playing;
    if (resume) this.pause();
    this.rate = Math.max(0.5, Math.min(2, rate));
    if (resume) await this.play(tracks);
  }

  waveform(id: string, start: number, end: number, columns = 1000): number[] {
    const buffer = this.buffers.get(id);
    if (!buffer) return [];
    const data = buffer.getChannelData(0);
    const a = Math.max(0, Math.floor(start * buffer.sampleRate));
    const b = Math.min(data.length, Math.ceil(end * buffer.sampleRate));
    if (b <= a) return [];
    const peaks = Array.from({length: columns}, (_, i) => {
      const left = a + Math.floor((b-a)*i/columns), right = a + Math.floor((b-a)*(i+1)/columns);
      let peak = 0;
      for (let n=left;n<right;n++) peak = Math.max(peak, Math.abs(data[n]));
      return peak;
    });
    const max = Math.max(...peaks, 0.01);
    return peaks.map(p => p / max);
  }

  trimSilence(id: string, start: number, end: number): { start: number; end: number } {
    const buffer = this.buffers.get(id);
    if (!buffer || end - start < 0.15) return { start, end };
    const data = buffer.getChannelData(0);
    const sr = buffer.sampleRate;
    const a = Math.max(0, Math.floor(start * sr));
    const b = Math.min(data.length, Math.ceil(end * sr));
    if (b <= a) return { start, end };

    const frameLen = Math.max(1, Math.floor(sr * 0.01));
    const rmsList: number[] = [];
    let maxRms = 0;
    for (let i = a; i < b; i += frameLen) {
      const limit = Math.min(b, i + frameLen);
      let sum = 0;
      for (let n = i; n < limit; n++) {
        sum += data[n] * data[n];
      }
      const rms = Math.sqrt(sum / Math.max(1, limit - i));
      rmsList.push(rms);
      if (rms > maxRms) maxRms = rms;
    }

    if (maxRms < 0.003) return { start, end };
    const thresh = Math.max(0.006, maxRms * 0.06);
    let firstVoice = -1;
    let lastVoice = -1;
    for (let idx = 0; idx < rmsList.length; idx++) {
      if (rmsList[idx] >= thresh) {
        if (firstVoice < 0) firstVoice = idx;
        lastVoice = idx;
      }
    }
    if (firstVoice < 0 || lastVoice < firstVoice) return { start, end };

    const candidateStart = Math.max(start, start + firstVoice * 0.01 - 0.06);
    const candidateEnd = Math.min(end, start + (lastVoice + 1) * 0.01 + 0.10);
    const finalStart = candidateStart - start >= 0.08 ? candidateStart : start;
    const finalEnd = end - candidateEnd >= 0.15 ? candidateEnd : end;
    if (finalEnd - finalStart < 0.08) return { start, end };
    return { start: finalStart, end: finalEnd };
  }

  async exportWav(id: string): Promise<Uint8Array> {
    const original = this.buffers.get(id);
    if (!original) throw new Error('请先打开音频。');
    if (original.duration > 7200) throw new Error('单次识别暂限两小时音频。');
    const offline = new OfflineAudioContext(1, Math.ceil(original.duration * 16000), 16000);
    const source = offline.createBufferSource(); source.buffer = original; source.connect(offline.destination); source.start();
    const data = (await offline.startRendering()).getChannelData(0);
    const bytes = new Uint8Array(44 + data.length * 2); const view = new DataView(bytes.buffer);
    const tag = (offset:number,text:string) => [...text].forEach((c,i)=>view.setUint8(offset+i,c.charCodeAt(0)));
    tag(0,'RIFF');view.setUint32(4,bytes.length-8,true);tag(8,'WAVE');tag(12,'fmt ');view.setUint32(16,16,true);
    view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,'data');view.setUint32(40,data.length*2,true);
    for(let i=0;i<data.length;i++)view.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,data[i]))*(data[i]<0?32768:32767)),true);
    return bytes;
  }

  async playRange(id: string, start: number, end: number, rate = 1, onEnded?: () => void): Promise<boolean> {
    const buffer = this.buffers.get(id);
    if (!buffer) throw new Error('音频尚未加载。');
    this.stop();
    const request = ++this.rangeRequest;
    start = Math.max(0, start);
    end = Math.min(buffer.duration, end);
    if (end <= start) return false;

    const clampedRate = Math.max(0.5, Math.min(2, rate));
    if (
      end - start <= 120 &&
      typeof Audio !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      let endedDuringStart = false;
      try {
        const wavBuf = this.encodeBufferSliceToWav(buffer, start, end);
        const blobUrl = URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' }));
        if (request !== this.rangeRequest) {
          URL.revokeObjectURL(blobUrl);
          return false;
        }
        const audio = new Audio(blobUrl);
        audio.preload = 'auto';
        audio.volume = 1;
        audio.muted = false;
        audio.playbackRate = clampedRate;
        const pitchAudio = audio as HTMLAudioElement & {
          preservesPitch?: boolean;
          webkitPreservesPitch?: boolean;
        };
        pitchAudio.preservesPitch = true;
        pitchAudio.webkitPreservesPitch = true;

        this.mediaEl = audio;
        this.mediaUrl = blobUrl;
        this.mediaStart = start;
        this.mediaEnd = end;
        this.rate = clampedRate;
        this.pausedAt = start;

        audio.onended = () => {
          if (this.mediaEl !== audio) return;
          endedDuringStart = true;
          this.pausedAt = end;
          this.playing = false;
          this.cleanupMedia();
          onEnded?.();
        };
        audio.onerror = () => {
          if (this.mediaEl !== audio) return;
          this.playing = false;
          this.cleanupMedia();
        };

        await audio.play();
        if (request !== this.rangeRequest) {
          this.cleanupMedia();
          return false;
        }
        if (endedDuringStart) {
          return false;
        }
        this.playing = true;
        return true;
      } catch (err) {
        this.cleanupMedia();
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          return false;
        }
      }
    }

    let ctx = this.getFreshCtx();
    await ctx.resume().catch(() => {});
    if (ctx.state !== 'running') {
      try { await ctx.close(); } catch {}
      this.ctx = new AudioContext();
      ctx = this.ctx;
      await ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running' || request !== this.rangeRequest) return false;

    this.rate = clampedRate;
    this.pausedAt = start;
    this.startedAt = ctx.currentTime;
    this.playing = true;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = clampedRate;
    source.connect(ctx.destination);
    this.sources.set(id, source);
    source.onended = () => {
      if (this.sources.get(id) === source && this.playing) {
        this.pausedAt = end;
        this.playing = false;
        this.sources.delete(id);
        source.disconnect();
        onEnded?.();
      }
    };
    source.start(0, start, end - start);
    return true;
  }

  setVolume(id: string, volume: number, muted: boolean) {
    const gain = this.gainNodes.get(id);
    if (gain) gain.gain.value = muted ? 0 : volume;
  }

  retainBuffers(ids:string[]) {
    const keep=new Set(ids);for(const id of this.buffers.keys())if(!keep.has(id))this.buffers.delete(id);
  }

  dispose() {
    this.stop();
    this.cleanupMedia();
    this.ctx?.close();
    this.ctx = null;
    this.buffers.clear();
  }
}

export const audioEngine = new AudioEngine();
