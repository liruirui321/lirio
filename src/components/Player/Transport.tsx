import { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../stores/playerStore';
import { useProjectStore } from '../../stores/projectStore';
import { audioEngine } from '../../services/audioEngine';
import { useParallelRecording } from '../../hooks/useParallelRecording';
import { CustomSelect } from '../Corpus/CustomSelect';
import { IconMic, IconPause, IconPlay, IconRepeat, IconStop } from '../Icons';

function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.floor((s % 1) * 10);
  return `${m}:${sec.toString().padStart(2, '0')}.${ms}`;
}

const RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => ({
  value: String(v),
  label: `${v}×`,
}));

export function Transport() {
  const { isPlaying, isRecording, currentTime, duration, setCurrentTime, setIsPlaying } = usePlayerStore();
  const { project } = useProjectStore();
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [rate, setRate] = useState(1);
  const loopingRef = useRef(false);
  useEffect(() => { setLoopA(null); setLoopB(null); setLoopEnabled(false); }, [project?.id]);
  const rafRef = useRef<number>(0);
  const { startRecording, stopRecording } = useParallelRecording();

  useEffect(() => {
    const tick = () => {
      if (audioEngine.isPlaying()) {
        const t = audioEngine.getCurrentTime();
        setCurrentTime(t);
        if (!isRecording && loopEnabled && loopA !== null && loopB !== null && t >= loopB && !loopingRef.current && project) {
          loopingRef.current = true;
          audioEngine.seek(loopA);
          setCurrentTime(loopA);
          void audioEngine.play(project.tracks).finally(() => { loopingRef.current = false; });
        } else if (duration > 0 && t >= duration) {
          if (isRecording) { void stopRecording(); return; }
          audioEngine.stop();
          setIsPlaying(false);
          setCurrentTime(0);
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [duration, isRecording, loopEnabled, loopA, loopB, project, stopRecording, setCurrentTime, setIsPlaying]);

  const handlePlayPause = async () => {
    if (!project) return;
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      const tracks = project.tracks.map(t => ({ id: t.id, startTime: t.startTime, volume: t.volume, muted: t.muted }));
      await audioEngine.setPlaybackRate(rate, tracks);
      await audioEngine.play(tracks);
      setIsPlaying(true);
    }
  };

  const handleStop = () => {
    if (isRecording) { void stopRecording(); return; }
    audioEngine.stop();
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleRecord = async () => {
    if (isRecording) {
      void stopRecording();
    } else {
      if (!project) return;
      setRate(1);
      await audioEngine.setPlaybackRate(1, project.tracks);
      await startRecording();
    }
  };

  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || !project) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(e.target.tagName))) return;
      if (e.code === 'Space' && !isRecording) { e.preventDefault(); void handlePlayPause(); }
      if (e.key === 'Escape') { e.preventDefault(); handleStop(); }
      if (e.key === '[' && !isRecording) { setLoopA(currentTime); setLoopB(null); setLoopEnabled(false); }
      if (e.key === ']' && !isRecording && loopA !== null && currentTime > loopA + 0.1) { setLoopB(currentTime); setLoopEnabled(true); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div className="transport-bar">
      <button
        type="button"
        className="icon-btn"
        title="停止"
        aria-label="停止"
        disabled={!project}
        onClick={handleStop}
      >
        <IconStop size={15} />
      </button>
      <button
        type="button"
        className="icon-btn primary"
        title={isPlaying ? '暂停' : '播放'}
        aria-label={isPlaying ? '暂停' : '播放'}
        disabled={!project || isRecording}
        onClick={handlePlayPause}
      >
        {isPlaying ? <IconPause size={15} /> : <IconPlay size={15} />}
      </button>
      <button
        type="button"
        className={`icon-btn${isRecording ? ' active danger' : ''}`}
        title={isRecording ? '结束并保存录音' : '跟读录音'}
        aria-label={isRecording ? '结束并保存录音' : '跟读录音'}
        disabled={!project}
        onClick={handleRecord}
      >
        {isRecording ? <IconStop size={15} /> : <IconMic size={15} />}
      </button>
      <CustomSelect
        value={String(rate)}
        options={RATE_OPTIONS}
        disabled={isRecording || !project}
        title="播放速度（当前使用音频采样变速）"
        minWidth={68}
        onChange={(v) => {
          const next = Number(v);
          setRate(next);
          if (project) void audioEngine.setPlaybackRate(next, project.tracks);
        }}
      />
      <button
        type="button"
        className="transport-pill"
        title="设当前位置为 A 点 ([)"
        disabled={!project || isRecording}
        onClick={() => { setLoopA(currentTime); setLoopB(null); setLoopEnabled(false); }}
      >
        A {loopA === null ? '—' : formatTime(loopA)}
      </button>
      <button
        type="button"
        className="transport-pill"
        title="设当前位置为 B 点并开启循环 (])"
        disabled={!project || isRecording || loopA === null || currentTime <= loopA + 0.1}
        onClick={() => { setLoopB(currentTime); setLoopEnabled(true); }}
      >
        B {loopB === null ? '—' : formatTime(loopB)}
      </button>
      <button
        type="button"
        className={`icon-btn${loopEnabled ? ' active' : ''}`}
        title="开关 A–B 循环"
        aria-label="开关 A–B 循环"
        disabled={isRecording || loopB === null}
        aria-pressed={loopEnabled}
        onClick={() => setLoopEnabled(!loopEnabled)}
      >
        <IconRepeat size={15} />
      </button>
      <div
        className="transport-progress"
        onClick={(e) => {
          if (!project || isRecording) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = (e.clientX - rect.left) / rect.width;
          const t = ratio * duration;
          const wasPlaying = audioEngine.seek(t);
          if (wasPlaying) void audioEngine.play(project.tracks);
          setCurrentTime(t);
        }}
      >
        <div className="transport-progress-fill" style={{ width: `${progress}%` }} />
      </div>
      <span className="transport-time">
        {formatTime(currentTime)} / {formatTime(duration)}
      </span>
    </div>
  );
}
