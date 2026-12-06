import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeTurnFluency,
  backfillSessionFluencyFromAudio,
  clusterFluencyBottlenecks,
  extractStallDrillItems,
  getDrillAudioId,
  getPauseCauseShortLabel,
  getPauseRootCauseMeta,
  type FluencyDrillRecord,
  type PauseRootCause,
  type StallDrillItem,
} from '../services/fluencyAnalyzer';
import {
  VadVoiceRecorder,
  addPhraseToWordModule,
  analyzeSingleTurn,
  loadSpeakState,
  mergeMemory,
  saveSpeakState,
  subscribeSpeakState,
  synthesizeSpeech,
  transcribeVoice,
} from '../services/speakService';
import { loadTurnAudioUrl, saveTurnAudio, seekAudioElementToSec } from '../services/turnAudioStore';
import { CustomSelect } from './Corpus/CustomSelect';
import { FluencyRhythmStrip } from './Speak/FluencyRhythmStrip';
import {
  IconBookmark,
  IconChat,
  IconCheck,
  IconMic,
  IconSparkle,
  IconStop,
  IconVolume,
} from './Icons';

export function FluencyAnalyticsPanel({
  initialScopeSessionId = 'all',
  onStartLiveDrill,
  onBackToCall,
}: {
  initialScopeSessionId?: 'all' | string;
  onStartLiveDrill?: (ctx: { title: string; excerpt: string }) => void;
  onBackToCall?: () => void;
}) {
  const [persisted, setPersisted] = useState(() => loadSpeakState());
  const [backfilling, setBackfilling] = useState(false);
  const [scopeSessionId, setScopeSessionId] = useState<'all' | string>(initialScopeSessionId);

  useEffect(() => {
    setScopeSessionId(initialScopeSessionId || 'all');
  }, [initialScopeSessionId]);
  const [expandedCause, setExpandedCause] = useState<PauseRootCause | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [recordingTurnId, setRecordingTurnId] = useState<string | null>(null);
  const [recordingSec, setRecordingSec] = useState<number>(0);
  const [scoringTurnId, setScoringTurnId] = useState<string | null>(null);
  const [genSmoothTurnId, setGenSmoothTurnId] = useState<string | null>(null);
  const [savedPhraseTurns, setSavedPhraseTurns] = useState<Record<string, boolean>>({});
  const [drillError, setDrillError] = useState<string>('');

  const backfillStartedRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const drillRecorderRef = useRef<VadVoiceRecorder | null>(null);
  const recTimerRef = useRef<number | null>(null);

  const stopAllAudio = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPlayingKey(null);
  }, []);

  const stopActiveRecorder = useCallback(async () => {
    if (recTimerRef.current !== null) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    const rec = drillRecorderRef.current;
    drillRecorderRef.current = null;
    setRecordingTurnId(null);
    setRecordingSec(0);
    if (rec) {
      try {
        await rec.cancel();
      } catch {}
    }
  }, []);

  useEffect(() => {
    setPersisted(loadSpeakState());
    const unsub = subscribeSpeakState((next) => setPersisted(next));
    return () => {
      unsub();
      stopAllAudio();
      void stopActiveRecorder();
    };
  }, [stopAllAudio, stopActiveRecorder]);

  // Retroactively analyze any saved WAV clips from earlier sessions (including full mocks)
  useEffect(() => {
    if (backfillStartedRef.current) return;
    const needsBackfill = persisted.sessions.some((s) =>
      (s.turns || []).some((t) => t.role === 'user' && t.hasAudio && !t.fluency),
    );
    if (!needsBackfill) return;
    backfillStartedRef.current = true;
    setBackfilling(true);
    void backfillSessionFluencyFromAudio(persisted.sessions)
      .then(({ sessions, changedCount }) => {
        if (changedCount > 0) {
          const latest = loadSpeakState();
          const mapById = new Map(sessions.map((x) => [x.id, x]));
          saveSpeakState({
            ...latest,
            sessions: latest.sessions.map((s) => mapById.get(s.id) || s),
          });
        }
      })
      .finally(() => setBackfilling(false));
  }, [persisted.sessions]);

  const analyzedSessionsList = useMemo(
    () =>
      persisted.sessions.filter((s) =>
        (s.turns || []).some((t) => t.role === 'user' && t.fluency),
      ),
    [persisted.sessions],
  );

  const scopedSessions = useMemo(() => {
    if (scopeSessionId === 'all') return persisted.sessions;
    const hit = persisted.sessions.filter((s) => s.id === scopeSessionId);
    return hit.length > 0 ? hit : persisted.sessions;
  }, [persisted.sessions, scopeSessionId]);

  const report = useMemo(
    () => clusterFluencyBottlenecks(scopedSessions),
    [scopedSessions],
  );

  const drillItems = useMemo(
    () => extractStallDrillItems(scopedSessions, 5),
    [scopedSessions],
  );

  useEffect(() => {
    if (!expandedCause && report.clusters.length > 0) {
      setExpandedCause(report.clusters[0].cause);
    }
  }, [expandedCause, report.clusters]);

  const playAudioUrlManaged = useCallback(
    async (key: string, url: string, startSec = 0, maxPlayMs?: number) => {
      stopAllAudio();
      audioUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      if (startSec > 0) {
        await seekAudioElementToSec(audio, startSec);
      }
      audio.onended = () => stopAllAudio();
      audio.onerror = () => stopAllAudio();
      setPlayingKey(key);
      try {
        await audio.play();
        if (maxPlayMs) {
          stopTimerRef.current = window.setTimeout(() => stopAllAudio(), maxPlayMs);
        }
      } catch {
        stopAllAudio();
      }
    },
    [stopAllAudio],
  );

  const playExampleAt = async (turnId: string, startMs: number) => {
    const key = `${turnId}:${startMs}`;
    if (playingKey === key) {
      stopAllAudio();
      return;
    }
    const url = await loadTurnAudioUrl(turnId);
    if (!url) return;
    await playAudioUrlManaged(key, url, Math.max(0, startMs / 1000 - 0.35), 4200);
  };

  const playSmoothTts = async (turnId: string, text: string) => {
    const key = `tts:${turnId}`;
    if (playingKey === key) {
      stopAllAudio();
      return;
    }
    setDrillError('');
    try {
      const url = await synthesizeSpeech(text, persisted.config.accent);
      await playAudioUrlManaged(key, url, 0);
    } catch (e) {
      setDrillError('示范语音生成失败：' + String(e));
    }
  };

  const upsertDrillRecord = (turnId: string, patch: Partial<FluencyDrillRecord>) => {
    const latest = loadSpeakState();
    const prev = latest.fluencyDrills?.[turnId] || {
      turnId,
      cleared: false,
      attempts: 0,
      bestPauseMs: 999999,
      bestMlr: 0,
      bestWpm: 0,
      updatedAt: 0,
    };
    const nextRec: FluencyDrillRecord = {
      ...prev,
      ...patch,
      updatedAt: Date.now(),
    };
    saveSpeakState({
      ...latest,
      fluencyDrills: {
        ...(latest.fluencyDrills || {}),
        [turnId]: nextRec,
      },
    });
  };

  const handleGenerateSmooth = async (item: StallDrillItem) => {
    if (genSmoothTurnId) return;
    setDrillError('');
    setGenSmoothTurnId(item.turnId);
    try {
      const res = await analyzeSingleTurn(
        persisted.config,
        item.originalText,
        item.topicTitle,
        persisted.config.speakLevel || 'L2',
      );
      if (!res?.naturalRewrite) {
        setDrillError('暂未能生成顺口示范，请稍后重试。');
        return;
      }
      const firstVocab = res.vocabItems?.[0];
      upsertDrillRecord(item.turnId, {
        smoothText: res.naturalRewrite,
        smoothPhrase: firstVocab?.phrase || undefined,
        smoothZh: firstVocab?.zh || undefined,
      });
    } catch (e) {
      setDrillError('生成顺口示范失败：' + String(e));
    } finally {
      setGenSmoothTurnId(null);
    }
  };

  const handleToggleDrillRecord = async (item: StallDrillItem) => {
    if (scoringTurnId) return;
    setDrillError('');

    if (recordingTurnId === item.turnId && drillRecorderRef.current) {
      const rec = drillRecorderRef.current;
      drillRecorderRef.current = null;
      if (recTimerRef.current !== null) {
        window.clearInterval(recTimerRef.current);
        recTimerRef.current = null;
      }
      setRecordingTurnId(null);
      setRecordingSec(0);
      setScoringTurnId(item.turnId);
      try {
        const wav = await rec.forceFinish();
        if (wav.length < 3200) {
          setDrillError('录音过短，请完整说出整句后再点击结束。');
          return;
        }
        await saveTurnAudio(getDrillAudioId(item.turnId), wav);
        let spokenText = '';
        try {
          spokenText = (await transcribeVoice(wav)).trim();
        } catch {
          // Even if offline ASR fails, evaluate acoustic pause telemetry against smooth target or original
        }
        const drillSaved = persisted.fluencyDrills?.[item.turnId];
        const refText =
          spokenText || drillSaved?.smoothText || item.existingSmoothText || item.originalText;
        const newTelemetry = analyzeTurnFluency(refText, wav);
        const cleared =
          newTelemetry.wordCount >= 3 &&
          newTelemetry.blockCount === 0 &&
          (item.worstPauseMs >= 700
            ? newTelemetry.longestPauseMs < 550
            : newTelemetry.hesitationCount + newTelemetry.blockCount === 0);

        const latest = loadSpeakState();
        const prev = latest.fluencyDrills?.[item.turnId];
        const nextBestPause = prev?.attempts
          ? Math.min(prev.bestPauseMs, newTelemetry.longestPauseMs)
          : newTelemetry.longestPauseMs;
        const smoothPhrase = prev?.smoothPhrase || item.existingPhrase;

        const nextMemory =
          cleared && smoothPhrase
            ? mergeMemory(latest.memory, { targetPhrases: [smoothPhrase] })
            : latest.memory;

        saveSpeakState({
          ...latest,
          memory: nextMemory,
          fluencyDrills: {
            ...(latest.fluencyDrills || {}),
            [item.turnId]: {
              turnId: item.turnId,
              cleared: Boolean(prev?.cleared || cleared),
              attempts: (prev?.attempts || 0) + 1,
              bestPauseMs: nextBestPause,
              bestMlr: Math.max(prev?.bestMlr || 0, newTelemetry.meanLengthOfRun),
              bestWpm: Math.max(prev?.bestWpm || 0, newTelemetry.articulationWpm),
              lastTelemetry: newTelemetry,
              lastHasAudio: true,
              smoothText: prev?.smoothText || item.existingSmoothText,
              smoothPhrase,
              smoothZh: prev?.smoothZh || item.existingZh,
              updatedAt: Date.now(),
            },
          },
        });
      } catch (e) {
        setDrillError('重说评测失败：' + String(e));
      } finally {
        setScoringTurnId(null);
      }
      return;
    }

    stopAllAudio();
    await stopActiveRecorder();
    const rec = new VadVoiceRecorder();
    drillRecorderRef.current = rec;
    setRecordingTurnId(item.turnId);
    setRecordingSec(0);
    const t0 = Date.now();
    recTimerRef.current = window.setInterval(() => {
      setRecordingSec(Math.floor((Date.now() - t0) / 1000));
    }, 500);
    try {
      await rec.start({
        silenceMs: 60000,
        manualMode: true,
        onLevel: () => {},
        onSpeechEnd: () => {},
      });
    } catch (e) {
      await stopActiveRecorder();
      setDrillError('无法开启麦克风：' + String(e));
    }
  };

  const autoEnabled = persisted.config.autoFluencyCoaching !== false;
  const toggleAutoCoaching = () => {
    const latest = loadSpeakState();
    saveSpeakState({
      ...latest,
      config: {
        ...latest.config,
        autoFluencyCoaching: !autoEnabled,
      },
    });
  };

  if (report.analyzedTurns === 0) {
    return (
      <section className="study-stats-section fluency-empty-box">
        <h2>{backfilling ? '正在分析过往录音的停顿节奏…' : '暂无可诊断的口语语流记录'}</h2>
        <p className="study-section-meta">
          开始一段「对话」语音练习后，系统会自动对齐文本与停顿毫秒级切片，统计你的卡壳热点并提取原句供脱敏重说。
        </p>
        <div>
          <button
            type="button"
            className="primary"
            onClick={() => onBackToCall?.()}
          >
            <IconChat size={15} />
            <span>去练一轮口语</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="fluency-analytics-stack">
      <div className="fluency-scope-bar">
        <span className="fluency-scope-label">诊断统计范围</span>
        <CustomSelect
          value={scopeSessionId}
          minWidth={240}
          menuWidth={340}
          options={[
            {
              value: 'all',
              label: `全部聊天与模考汇总（共 ${analyzedSessionsList.length} 场）`,
            },
            ...analyzedSessionsList.map((s) => {
              const dt = new Date(s.timestamp);
              const mmdd = `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
              return {
                value: s.id,
                label: `${mmdd} · ${s.topicTitle}`,
              };
            }),
          ]}
          onChange={(v) => setScopeSessionId(v)}
        />
      </div>

      <section className="study-kpi-grid" aria-label="语流核心指标">
        <div className="study-kpi-card">
          <span className="study-kpi-label">平均语速</span>
          <strong className="study-kpi-val">
            {report.avgWpm > 0 ? `${report.avgWpm} WPM` : '—'}
          </strong>
        </div>
        <div className="study-kpi-card">
          <span className="study-kpi-label">平均连续词长</span>
          <strong className="study-kpi-val">{report.avgMlr} 词</strong>
        </div>
        <div className="study-kpi-card">
          <span className="study-kpi-label">卡壳频率</span>
          <strong className="study-kpi-val">{report.stallsPerMin} 次/分</strong>
        </div>
        <div className="study-kpi-card">
          <span className="study-kpi-label">最长单次停顿</span>
          <strong className="study-kpi-val">
            {report.longestPauseMs > 0 ? `${(report.longestPauseMs / 1000).toFixed(1)}s` : '—'}
          </strong>
          <span className="study-kpi-sub">
            覆盖 {report.analyzedSessions} 场 · {report.analyzedTurns} 轮作答
          </span>
        </div>
      </section>

      <section className="study-stats-section" aria-label="停顿根因聚类">
        <div className="study-section-head">
          <h2>停顿根因聚类分析</h2>
          {backfilling && (
            <span className="study-section-meta">正在回溯分析本地原声…</span>
          )}
        </div>

        {report.clusters.length === 0 ? (
          <p className="study-section-meta">目前暂未捕捉到显著异常停顿，你的语流相当流畅。</p>
        ) : (
          <div className="fluency-cluster-list">
            {report.clusters.map((cl) => {
              const isOpen = expandedCause === cl.cause;
              return (
                <div key={cl.cause} className={`fluency-cluster-card${isOpen ? ' open' : ''}`}>
                  <button
                    type="button"
                    className="fluency-cluster-head"
                    onClick={() => setExpandedCause((cur) => (cur === cl.cause ? null : cl.cause))}
                  >
                    <div className="fluency-cluster-title">
                      <strong>{cl.label}</strong>
                      <span>{cl.subtitle}</span>
                    </div>
                    <div className="fluency-cluster-nums">
                      <span>{cl.count} 次</span>
                      <span>均 {(cl.avgPauseMs / 1000).toFixed(1)}s</span>
                      <b>{cl.sharePct}%</b>
                    </div>
                  </button>
                  <div className="fluency-cluster-bar-track" aria-hidden="true">
                    <i
                      className={`fluency-cluster-bar ${cl.cause}`}
                      style={{ width: `${Math.max(4, cl.sharePct)}%` }}
                    />
                  </div>
                  {isOpen && cl.examples.length > 0 && (
                    <div className="fluency-cluster-examples">
                      {cl.examples.map((ex, i) => {
                        const key = `${ex.turnId}:${ex.startMs}`;
                        const isPlaying = playingKey === key;
                        return (
                          <div key={i} className="fluency-snippet-row">
                            <div className="fluency-snippet-text">
                              <span className="fluency-snippet-ctx">{ex.beforeText}</span>
                              <span
                                className={`fluency-pause-pill ${ex.kind === 'block' ? 'block' : 'hesitation'} inline`}
                              >
                                {ex.marker}
                              </span>
                              <span className="fluency-snippet-ctx">{ex.afterText}</span>
                              <small className="fluency-snippet-topic">{ex.topicTitle}</small>
                            </div>
                            {ex.hasAudio && (
                              <button
                                type="button"
                                className={`icon-btn${isPlaying ? ' active' : ''}`}
                                title={isPlaying ? '停止播放' : '跳听此处原声'}
                                aria-label={isPlaying ? '停止播放' : '跳听此处原声'}
                                onClick={() => void playExampleAt(ex.turnId, ex.startMs)}
                              >
                                {isPlaying ? <IconStop size={14} /> : <IconVolume size={14} />}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {report.hotspots.length > 0 && (
        <section className="study-stats-section" aria-label="高频卡壳话题热区">
          <div className="study-section-head">
            <h2>话题与场景卡壳分布</h2>
          </div>
          <div className="study-table-wrap">
            <table className="study-table">
              <thead>
                <tr>
                  <th>话题场景</th>
                  <th className="num">卡壳频次</th>
                  <th className="num">连续词长</th>
                  <th className="num">语速</th>
                  <th>主要瓶颈</th>
                  <th className="num">操作</th>
                </tr>
              </thead>
              <tbody>
                {report.hotspots.map((hp) => (
                  <tr key={hp.topicTitle}>
                    <td>
                      <span className="study-row-date">{hp.topicTitle}</span>
                      <span className="study-row-day">{hp.turnCount} 轮</span>
                    </td>
                    <td className="num">{hp.stallPerMin} 次/分</td>
                    <td className="num">{hp.avgMlr} 词</td>
                    <td className="num">{hp.avgWpm > 0 ? `${hp.avgWpm} WPM` : '—'}</td>
                    <td>{getPauseRootCauseMeta(hp.topCause).label}</td>
                    <td className="num">
                      <button
                        type="button"
                        className="study-filter-pill"
                        onClick={() =>
                          onStartLiveDrill?.({
                            title: `重练：${hp.topicTitle}`,
                            excerpt: `刚才用户在「${hp.topicTitle}」上卡壳频率较高（主要瓶颈：${getPauseRootCauseMeta(hp.topCause).label}），请陪用户用更短小自然的句子轻松重练 3 轮，多给正向节奏引导。`,
                          })
                        }
                      >
                        针对重练
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="study-stats-section" aria-label="卡壳原句脱敏重说">
        <div className="study-section-head">
          <h2>卡壳原句脱敏重说</h2>
          <button
            type="button"
            className={`study-filter-pill${autoEnabled ? ' active' : ''}`}
            title="开启后语音助手会在闲聊中自动针对你的停顿弱点进行引导带练"
            onClick={toggleAutoCoaching}
          >
            {autoEnabled ? '融入陪练：开' : '融入陪练：关'}
          </button>
        </div>

        {drillError && (
          <div className="app-error" style={{ borderRadius: 10 }} onClick={() => setDrillError('')}>
            {drillError}
          </div>
        )}

        {drillItems.length === 0 ? (
          <p className="study-section-meta">
            当前保留的语音切片中暂无 ≥0.6s 的明显卡壳句子，继续保持自然连贯输出即可。
          </p>
        ) : (
          <div className="stall-drill-list">
            {drillItems.map((item) => {
              const drill = persisted.fluencyDrills?.[item.turnId];
              const smoothText = drill?.smoothText || item.existingSmoothText || '';
              const smoothPhrase = drill?.smoothPhrase || item.existingPhrase || '';
              const smoothZh = drill?.smoothZh || item.existingZh || '';
              const isRecordingThis = recordingTurnId === item.turnId;
              const isScoringThis = scoringTurnId === item.turnId;
              const isGenThis = genSmoothTurnId === item.turnId;
              const isPlayingOrig = playingKey === `${item.turnId}:${item.worstStartMs}`;
              const isPlayingSmooth = playingKey === `tts:${item.turnId}`;
              const isSavedPhrase = Boolean(savedPhraseTurns[item.turnId]);

              return (
                <article
                  key={item.turnId}
                  className={`stall-drill-item${drill?.cleared ? ' cleared' : ''}`}
                >
                  <div className="stall-drill-head">
                    <div className="stall-drill-badges">
                      <strong className="stall-drill-topic">{item.topicTitle}</strong>
                      <span className="study-streak-pill">
                        {getPauseCauseShortLabel(item.primaryCause)}
                      </span>
                      {drill?.cleared ? (
                        <span className="stall-drill-badge cleared">
                          已攻克 · {(drill.bestPauseMs / 1000).toFixed(1)}s
                        </span>
                      ) : (
                        <span className="stall-drill-badge block">
                          原卡壳 {(item.worstPauseMs / 1000).toFixed(1)}s
                        </span>
                      )}
                    </div>
                    {item.hasAudio && (
                      <button
                        type="button"
                        className={`icon-btn${isPlayingOrig ? ' active' : ''}`}
                        title={isPlayingOrig ? '停止原声' : '跳听卡壳前原声'}
                        aria-label={isPlayingOrig ? '停止原声' : '跳听卡壳前原声'}
                        onClick={() => void playExampleAt(item.turnId, item.worstStartMs)}
                      >
                        {isPlayingOrig ? <IconStop size={14} /> : <IconVolume size={14} />}
                      </button>
                    )}
                  </div>

                  <FluencyRhythmStrip
                    telemetry={item.telemetry}
                    onSeekMs={
                      item.hasAudio
                        ? (ms) => void playExampleAt(item.turnId, ms)
                        : undefined
                    }
                  />

                  <div className="stall-drill-footer">
                    <div className="stall-drill-smooth">
                      {smoothText ? (
                        <div className="stall-smooth-row">
                          <span className="takeaway-tag accent">顺口示范</span>
                          <p>{smoothText}</p>
                          <div className="stall-smooth-icons">
                            <button
                              type="button"
                              className={`icon-btn${isPlayingSmooth ? ' active' : ''}`}
                              title={isPlayingSmooth ? '停止示范音' : '试听顺口示范'}
                              aria-label={isPlayingSmooth ? '停止示范音' : '试听顺口示范'}
                              onClick={() => void playSmoothTts(item.turnId, smoothText)}
                            >
                              {isPlayingSmooth ? <IconStop size={14} /> : <IconVolume size={14} />}
                            </button>
                            {smoothPhrase && (
                              <button
                                type="button"
                                className={`icon-btn${isSavedPhrase ? ' active' : ''}`}
                                title={
                                  isSavedPhrase
                                    ? `已收录「${smoothPhrase}」`
                                    : `收藏关键表达「${smoothPhrase}」`
                                }
                                aria-label="收藏关键表达"
                                onClick={() => {
                                  addPhraseToWordModule(smoothPhrase, smoothZh);
                                  const latest = loadSpeakState();
                                  saveSpeakState({
                                    ...latest,
                                    memory: mergeMemory(latest.memory, {
                                      targetPhrases: [smoothPhrase],
                                    }),
                                  });
                                  setSavedPhraseTurns((prev) => ({
                                    ...prev,
                                    [item.turnId]: true,
                                  }));
                                }}
                              >
                                {isSavedPhrase ? <IconCheck size={14} /> : <IconBookmark size={14} />}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="stall-gen-btn"
                          disabled={Boolean(genSmoothTurnId)}
                          onClick={() => void handleGenerateSmooth(item)}
                        >
                          <IconSparkle size={13} />
                          <span>{isGenThis ? '正在生成顺口示范…' : '生成顺口示范句'}</span>
                        </button>
                      )}
                    </div>

                    <div className="stall-drill-actions">
                      <button
                        type="button"
                        className={`stall-rec-btn${isRecordingThis ? ' recording' : ''}`}
                        disabled={Boolean(scoringTurnId) || (Boolean(recordingTurnId) && !isRecordingThis)}
                        onClick={() => void handleToggleDrillRecord(item)}
                      >
                        {isRecordingThis ? <IconStop size={14} /> : <IconMic size={14} />}
                        <span>
                          {isScoringThis
                            ? '正在检测停顿…'
                            : isRecordingThis
                              ? `说完测停顿 ${recordingSec}s`
                              : drill?.attempts
                                ? '再重说一遍'
                                : '原地重说这句'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {drill?.lastTelemetry && (() => {
                    const drillAudioId = getDrillAudioId(item.turnId);
                    const isPlayingDrill = Boolean(playingKey && playingKey.startsWith(`${drillAudioId}:`));
                    return (
                      <div className="stall-drill-result">
                        <div className="stall-drill-result-meta">
                          <span>
                            第 {drill.attempts} 次重说 · 最长停顿{' '}
                            <b>{(drill.lastTelemetry.longestPauseMs / 1000).toFixed(1)}s</b> · 连续词长{' '}
                            <b>{drill.lastTelemetry.meanLengthOfRun} 词</b>
                            {drill.cleared ? ' · 已压进 0.5s 内' : ' · 目标压至 <0.5s'}
                          </span>
                          {drill.lastHasAudio && (
                            <button
                              type="button"
                              className={`icon-btn${isPlayingDrill ? ' active' : ''}`}
                              title={isPlayingDrill ? '停止重说原声' : '播放本次重说'}
                              aria-label={isPlayingDrill ? '停止重说原声' : '播放本次重说'}
                              onClick={() =>
                                isPlayingDrill ? stopAllAudio() : void playExampleAt(drillAudioId, 0)
                              }
                            >
                              {isPlayingDrill ? <IconStop size={13} /> : <IconVolume size={13} />}
                            </button>
                          )}
                        </div>
                        <FluencyRhythmStrip
                          telemetry={drill.lastTelemetry}
                          compact
                          onSeekMs={
                            drill.lastHasAudio
                              ? (ms) => void playExampleAt(drillAudioId, ms)
                              : undefined
                          }
                        />
                      </div>
                    );
                  })()}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
