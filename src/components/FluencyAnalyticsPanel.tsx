import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  backfillSessionFluencyFromAudio,
  clusterFluencyBottlenecks,
  getPauseRootCauseMeta,
  type PauseRootCause,
  type TrainingRecommendation,
} from '../services/fluencyAnalyzer';
import { loadSpeakState, saveSpeakState, subscribeSpeakState } from '../services/speakService';
import { type StudyModule } from '../services/studyTimeService';
import { loadTurnAudioUrl } from '../services/turnAudioStore';
import { IconChat, IconStop, IconVolume } from './Icons';

export function FluencyAnalyticsPanel({
  onJumpModule,
  onLaunchSpeakDrill,
}: {
  onJumpModule?: (mod: StudyModule) => void;
  onLaunchSpeakDrill?: (ctx: { title: string; excerpt: string }) => void;
}) {
  const [persisted, setPersisted] = useState(() => loadSpeakState());
  const [backfilling, setBackfilling] = useState(false);
  const [expandedCause, setExpandedCause] = useState<PauseRootCause | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);

  const backfillStartedRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const stopSnippetAudio = useCallback(() => {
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

  useEffect(() => {
    setPersisted(loadSpeakState());
    const unsub = subscribeSpeakState((next) => setPersisted(next));
    return () => {
      unsub();
      stopSnippetAudio();
    };
  }, [stopSnippetAudio]);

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

  const report = useMemo(
    () => clusterFluencyBottlenecks(persisted.sessions),
    [persisted.sessions],
  );

  useEffect(() => {
    if (!expandedCause && report.clusters.length > 0) {
      setExpandedCause(report.clusters[0].cause);
    }
  }, [expandedCause, report.clusters]);

  const playExampleAt = async (turnId: string, startMs: number) => {
    const key = `${turnId}:${startMs}`;
    if (playingKey === key) {
      stopSnippetAudio();
      return;
    }
    stopSnippetAudio();
    const url = await loadTurnAudioUrl(turnId);
    if (!url) return;
    audioUrlRef.current = url;
    const audio = new Audio(url);
    audioRef.current = audio;
    const targetSec = Math.max(0, startMs / 1000 - 0.35);
    audio.onloadedmetadata = () => {
      try {
        if (targetSec < audio.duration) audio.currentTime = targetSec;
      } catch {}
    };
    audio.onended = () => stopSnippetAudio();
    audio.onerror = () => stopSnippetAudio();
    setPlayingKey(key);
    try {
      await audio.play();
      stopTimerRef.current = window.setTimeout(() => stopSnippetAudio(), 4200);
    } catch {
      stopSnippetAudio();
    }
  };

  const handleLaunchDrill = (rec: TrainingRecommendation) => {
    if (rec.targetModule === 'speak' && rec.speakTopicHint && onLaunchSpeakDrill) {
      onLaunchSpeakDrill(rec.speakTopicHint);
      return;
    }
    onJumpModule?.(rec.targetModule);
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
          开始一段「对话」语音练习后，系统会自动对齐文本与停顿毫秒级切片，统计你的卡壳热点并推荐专项训练。
        </p>
        <div>
          <button
            type="button"
            className="primary"
            onClick={() => onJumpModule?.('speak')}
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
      <section className="study-kpi-grid" aria-label="语流核心指标">
        <div className="study-kpi-card">
          <span className="study-kpi-label">平均语速</span>
          <strong className="study-kpi-val">
            {report.avgWpm > 0 ? `${report.avgWpm} WPM` : '—'}
          </strong>
          <span className="study-kpi-sub">净发音语速（去除沉默）</span>
        </div>
        <div className="study-kpi-card">
          <span className="study-kpi-label">平均连续词长</span>
          <strong className="study-kpi-val">{report.avgMlr} 词</strong>
          <span className="study-kpi-sub">每遇到停顿前平均输出词数</span>
        </div>
        <div className="study-kpi-card">
          <span className="study-kpi-label">卡壳频率</span>
          <strong className="study-kpi-val">{report.stallsPerMin} 次/分</strong>
          <span className="study-kpi-sub">含构思犹豫、长断层与填充词</span>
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
          <span className="study-section-meta">
            {backfilling ? '正在回溯分析本地原声…' : '点击分类展开典型卡壳现场与原声跳听'}
          </span>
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
                              <span className="fluency-pause-pill block inline">{ex.marker}</span>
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
            <span className="study-section-meta">按每分钟卡壳频率降序排列</span>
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
                          onLaunchSpeakDrill?.({
                            title: `重练：${hp.topicTitle}`,
                            excerpt: `刚才我在「${hp.topicTitle}」上卡壳频率较高（主要瓶颈：${getPauseRootCauseMeta(hp.topCause).label}），请陪我用更短小自然的句子重练 3 轮。`,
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

      {report.recommendations.length > 0 && (
        <section className="study-stats-section" aria-label="语音助手自适应训练方案">
          <div className="study-section-head">
            <h2>语音助手自适应训练方案</h2>
            <button
              type="button"
              className={`study-filter-pill${autoEnabled ? ' active' : ''}`}
              onClick={toggleAutoCoaching}
            >
              {autoEnabled ? '自动融入聊天：已开启' : '自动融入聊天：已暂停'}
            </button>
          </div>
          <div className={`fluency-sync-banner${autoEnabled ? ' active' : ''}`}>
            <span className="fluency-sync-dot" aria-hidden="true" />
            <span>
              {autoEnabled
                ? '已自动沉淀给语音助手 · 平时直接开聊就会按上述弱点悄悄带练（下方也可随时手动专项加练）'
                : '已暂停自动带练 · 开启后语音助手会自动按上述停顿弱点在闲聊中针对性引导'}
            </span>
          </div>
          <div className="fluency-drill-grid">
            {report.recommendations.map((rec) => (
              <div key={rec.id} className="fluency-drill-card">
                <div className="fluency-drill-top">
                  <strong>{rec.title}</strong>
                  <span className="study-streak-pill">{getPauseRootCauseMeta(rec.cause).label}</span>
                </div>
                <p className="fluency-drill-reason">{rec.reason}</p>
                <p className="fluency-drill-method">{rec.method}</p>
                <div className="fluency-drill-foot">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => handleLaunchDrill(rec)}
                  >
                    {rec.actionLabel}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
