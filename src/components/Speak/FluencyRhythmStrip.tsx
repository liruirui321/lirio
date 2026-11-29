import {
  getPauseRootCauseMeta,
  type FluencySegment,
  type TurnFluencyTelemetry,
} from '../../services/fluencyAnalyzer';

function formatSegmentTooltip(seg: FluencySegment): string {
  const sec = (seg.durationMs / 1000).toFixed(2);
  const causeText = seg.cause ? ` · ${getPauseRootCauseMeta(seg.cause).label}` : '';
  if (seg.kind === 'speech') return `流利语段 · ${sec}s`;
  if (seg.kind === 'breath') return `自然气口 · ${sec}s`;
  if (seg.kind === 'filler') return `填充词（${seg.text || 'um'}）· ${sec}s${causeText}`;
  if (seg.kind === 'block') return `长卡壳断层 · ${sec}s${causeText}（点击跳听）`;
  return `构思停顿 · ${sec}s${causeText}（点击跳听）`;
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
  const durationMs = Math.max(1, telemetry.durationMs);
  const showMetricsEnabled = showMetrics !== false;
  const showPlayhead = currentTimeMs !== null && currentTimeMs >= 0 && (isPlaying || currentTimeMs > 0);
  const playheadPct = showPlayhead ? Math.min(100, Math.max(0, (currentTimeMs! / durationMs) * 100)) : 0;

  const isActiveSeg = (seg: FluencySegment) =>
    showPlayhead && currentTimeMs! >= seg.startMs && currentTimeMs! <= seg.endMs;

  const stallCount = telemetry.hesitationCount + telemetry.blockCount;

  return (
    <div className={`fluency-strip${compact ? ' compact' : ''}`}>
      <div className="fluency-ribbon" role="group" aria-label="语流节奏分布图">
        {telemetry.segments.map((seg, idx) => (
          <button
            key={idx}
            type="button"
            className={`fluency-seg ${seg.kind}${isActiveSeg(seg) ? ' is-current' : ''}`}
            style={{ flexGrow: Math.max(80, seg.durationMs) }}
            title={formatSegmentTooltip(seg)}
            aria-label={formatSegmentTooltip(seg)}
            onClick={(e) => {
              e.stopPropagation();
              onSeekMs?.(Math.max(0, seg.startMs - 240));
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

      {!compact && (
        <>
          <div className="fluency-aligned-text" aria-label="文本对齐停顿谱">
            {telemetry.segments.map((seg, idx) => {
              const active = isActiveSeg(seg);
              const seekTarget = Math.max(0, seg.startMs - 240);
              if (seg.kind === 'speech') {
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`fluency-text-chunk${active ? ' is-current' : ''}`}
                    title={formatSegmentTooltip(seg)}
                    onClick={() => onSeekMs?.(seekTarget)}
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
                    className={`fluency-breath-tick${active ? ' is-current' : ''}`}
                    title={formatSegmentTooltip(seg)}
                    onClick={() => onSeekMs?.(seekTarget)}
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
                    className={`fluency-filler-pill${active ? ' is-current' : ''}`}
                    title={formatSegmentTooltip(seg)}
                    onClick={() => onSeekMs?.(seekTarget)}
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
                  className={`fluency-pause-pill ${seg.kind}${active ? ' is-current' : ''}`}
                  title={formatSegmentTooltip(seg)}
                  onClick={() => onSeekMs?.(seekTarget)}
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
