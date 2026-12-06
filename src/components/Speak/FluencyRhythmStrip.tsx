import { useState } from 'react';
import {
  getPauseRootCauseMeta,
  type FluencySegment,
  type TurnFluencyTelemetry,
} from '../../services/fluencyAnalyzer';

function formatSegmentAria(seg: FluencySegment, canSeek: boolean): string {
  const sec = (seg.durationMs / 1000).toFixed(2);
  const causeText = seg.cause ? ` · ${getPauseRootCauseMeta(seg.cause).label}` : '';
  const seekSuffix = canSeek ? '（点击跳听）' : '';
  if (seg.kind === 'speech') return `流利语段 · ${sec}s${seekSuffix}`;
  if (seg.kind === 'breath') return `自然气口 · ${sec}s${seekSuffix}`;
  if (seg.kind === 'filler') return `填充词（${seg.text || 'um'}）· ${sec}s${causeText}${seekSuffix}`;
  if (seg.kind === 'block') return `长卡壳断层 · ${sec}s${causeText}${seekSuffix}`;
  return `构思停顿 · ${sec}s${causeText}${seekSuffix}`;
}

function getKindBadgeText(seg: FluencySegment): string {
  const sec = (seg.durationMs / 1000).toFixed(2);
  if (seg.kind === 'speech') return `流利语段 · ${sec}s`;
  if (seg.kind === 'breath') return `自然气口 · ${sec}s`;
  if (seg.kind === 'filler') return `填充词 · ${seg.text || 'um'}`;
  if (seg.kind === 'block') return `长卡壳 · ${sec}s`;
  return `构思停顿 · ${sec}s`;
}

function clipTailWords(raw: string, maxWords = 6): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  if (words.length <= maxWords) return cleaned;
  return `… ${words.slice(-maxWords).join(' ')}`;
}

function splitHeadWords(raw: string, maxWords = 6): { firstWord: string; rest: string } {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return { firstWord: '', rest: '' };
  const words = cleaned.split(' ');
  const clipped = words.slice(0, maxWords);
  const suffix = words.length > maxWords ? ' …' : '';
  return {
    firstWord: clipped[0] || '',
    rest: `${clipped.slice(1).join(' ')}${suffix}`,
  };
}

interface SegmentContext {
  beforeText: string;
  afterFirstWord: string;
  afterRest: string;
  speechText: string;
}

function extractSegmentContext(segments: FluencySegment[], idx: number): SegmentContext {
  const seg = segments[idx];
  if (!seg) {
    return { beforeText: '', afterFirstWord: '', afterRest: '', speechText: '' };
  }
  if (seg.kind === 'speech') {
    return {
      beforeText: '',
      afterFirstWord: '',
      afterRest: '',
      speechText: (seg.text || '').replace(/\s+/g, ' ').trim(),
    };
  }
  let beforeRaw = '';
  for (let i = idx - 1; i >= 0; i--) {
    if (segments[i]?.kind === 'speech' && segments[i].text?.trim()) {
      beforeRaw = segments[i].text!;
      break;
    }
  }
  let afterRaw = '';
  for (let i = idx + 1; i < segments.length; i++) {
    if (segments[i]?.kind === 'speech' && segments[i].text?.trim()) {
      afterRaw = segments[i].text!;
      break;
    }
  }
  const head = splitHeadWords(afterRaw, 6);
  return {
    beforeText: clipTailWords(beforeRaw, 6),
    afterFirstWord: head.firstWord,
    afterRest: head.rest,
    speechText: '',
  };
}

export function FluencyRhythmStrip({
  telemetry,
  currentTimeMs = null,
  isPlaying = false,
  onSeekMs,
  compact = false,
  showMetrics = true,
  showLegend = false,
}: {
  telemetry: TurnFluencyTelemetry;
  currentTimeMs?: number | null;
  isPlaying?: boolean;
  onSeekMs?: (ms: number) => void;
  compact?: boolean;
  showMetrics?: boolean;
  showLegend?: boolean;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const durationMs = Math.max(1, telemetry.durationMs);
  const showMetricsEnabled = showMetrics !== false;
  const showPlayhead = currentTimeMs !== null && currentTimeMs >= 0 && (isPlaying || currentTimeMs > 0);
  const playheadPct = showPlayhead ? Math.min(100, Math.max(0, (currentTimeMs! / durationMs) * 100)) : 0;
  const canSeek = Boolean(onSeekMs);

  const isActiveSeg = (seg: FluencySegment) =>
    showPlayhead && currentTimeMs! >= seg.startMs && currentTimeMs! <= seg.endMs;

  const stallCount = telemetry.hesitationCount + telemetry.blockCount;
  const hoveredSeg = hoveredIdx !== null ? telemetry.segments[hoveredIdx] ?? null : null;
  const hoveredCtx = hoveredIdx !== null ? extractSegmentContext(telemetry.segments, hoveredIdx) : null;
  const hoveredCause = hoveredSeg?.cause ? getPauseRootCauseMeta(hoveredSeg.cause).label : '';

  return (
    <div
      className={`fluency-strip${compact ? ' compact' : ''}`}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <div className="fluency-ribbon" role="group" aria-label="语流节奏分布图">
        {telemetry.segments.map((seg, idx) => (
          <button
            key={idx}
            type="button"
            className={`fluency-seg ${seg.kind}${canSeek ? ' is-seekable' : ''}${isActiveSeg(seg) ? ' is-current' : ''}${hoveredIdx === idx ? ' is-hovered' : ''}`}
            style={{ flexGrow: Math.max(80, seg.durationMs) }}
            aria-label={formatSegmentAria(seg, canSeek)}
            onMouseEnter={() => setHoveredIdx(idx)}
            onFocus={() => setHoveredIdx(idx)}
            onBlur={() => setHoveredIdx((cur) => (cur === idx ? null : cur))}
            onClick={(e) => {
              e.stopPropagation();
              if (onSeekMs) {
                onSeekMs(Math.max(0, seg.startMs - 240));
              }
            }}
          />
        ))}
        {showPlayhead && (
          <span
            className="fluency-playhead"
            style={{ left: `${playheadPct.toFixed(2)}%` }}
            aria-hidden="true"
          />
        )}
      </div>

      {hoveredSeg && hoveredCtx && (
        <div className="fluency-hover-card" aria-live="polite">
          <div className="fluency-hover-meta">
            <div className="fluency-hover-meta-left">
              <span className={`fluency-hover-badge ${hoveredSeg.kind}`}>
                {getKindBadgeText(hoveredSeg)}
              </span>
              {hoveredCause && <span className="fluency-hover-cause">{hoveredCause}</span>}
            </div>
            {(canSeek || hoveredSeg.kind !== 'speech') && (
              <span className={`fluency-hover-action${canSeek ? ' is-seekable' : ' is-muted'}`}>
                {canSeek ? '点击跳听' : '重新录一遍后可跳听'}
              </span>
            )}
          </div>

          <div className="fluency-hover-context">
            {hoveredSeg.kind === 'speech' ? (
              <span className="fluency-ctx-speech">
                {hoveredCtx.speechText || '流利输出片段'}
              </span>
            ) : (
              <>
                <span className="fluency-ctx-before">
                  {hoveredCtx.beforeText || '句首开篇'}
                </span>
                <span className={`fluency-ctx-gap ${hoveredSeg.kind}`}>
                  {hoveredSeg.kind === 'filler'
                    ? hoveredSeg.text || 'um'
                    : `${(hoveredSeg.durationMs / 1000).toFixed(2)}s`}
                </span>
                {hoveredCtx.afterFirstWord ? (
                  <span className="fluency-ctx-after">
                    <strong className="fluency-ctx-next-word">{hoveredCtx.afterFirstWord}</strong>
                    {hoveredCtx.afterRest ? ` ${hoveredCtx.afterRest}` : ''}
                  </span>
                ) : (
                  <span className="fluency-ctx-muted">句末收尾</span>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {!compact && (
        <>
          <div className="fluency-aligned-text" aria-label="文本对齐停顿谱">
            {telemetry.segments.map((seg, idx) => {
              const active = isActiveSeg(seg);
              const hovered = hoveredIdx === idx;
              const seekTarget = Math.max(0, seg.startMs - 240);
              const bindHover = {
                onMouseEnter: () => setHoveredIdx(idx),
                onFocus: () => setHoveredIdx(idx),
                onBlur: () => setHoveredIdx((cur: number | null) => (cur === idx ? null : cur)),
                onClick: () => {
                  if (onSeekMs) onSeekMs(seekTarget);
                },
              };
              if (seg.kind === 'speech') {
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`fluency-text-chunk${canSeek ? ' is-seekable' : ''}${active ? ' is-current' : ''}${hovered ? ' is-hovered' : ''}`}
                    {...bindHover}
                  >
                    {seg.text}
                  </button>
                );
              }
              if (seg.kind === 'breath') {
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`fluency-breath-tick${canSeek ? ' is-seekable' : ''}${active ? ' is-current' : ''}${hovered ? ' is-hovered' : ''}`}
                    {...bindHover}
                  >
                    ·
                  </button>
                );
              }
              if (seg.kind === 'filler') {
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`fluency-filler-pill${canSeek ? ' is-seekable' : ''}${active ? ' is-current' : ''}${hovered ? ' is-hovered' : ''}`}
                    {...bindHover}
                  >
                    {seg.text || 'um'}
                  </button>
                );
              }
              const secLabel = `${(seg.durationMs / 1000).toFixed(1)}s`;
              return (
                <button
                  key={idx}
                  type="button"
                  className={`fluency-pause-pill ${seg.kind}${canSeek ? ' is-seekable' : ''}${active ? ' is-current' : ''}${hovered ? ' is-hovered' : ''}`}
                  {...bindHover}
                >
                  {secLabel}
                </button>
              );
            })}
          </div>

          {showMetricsEnabled && (
            <div className="fluency-metrics-row">
              <span>
                语速 <b>{telemetry.articulationWpm > 0 ? `${telemetry.articulationWpm} WPM` : '—'}</b>
              </span>
              <span>
                连续词长 <b>{telemetry.meanLengthOfRun} 词</b>
              </span>
              <span>
                卡壳 <b>{stallCount} 次</b>
              </span>
              <span>
                最长停顿{' '}
                <b>{telemetry.longestPauseMs > 0 ? `${(telemetry.longestPauseMs / 1000).toFixed(1)}s` : '—'}</b>
              </span>

              {showLegend && (
                <div className="fluency-legend" aria-label="色阶图例">
                  <span>
                    <i className="fluency-dot speech" aria-hidden="true" />
                    流利输出
                  </span>
                  <span>
                    <i className="fluency-dot breath" aria-hidden="true" />
                    气口
                  </span>
                  <span>
                    <i className="fluency-dot hesitation" aria-hidden="true" />
                    思考停顿
                  </span>
                  <span>
                    <i className="fluency-dot block" aria-hidden="true" />
                    长卡壳
                  </span>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
