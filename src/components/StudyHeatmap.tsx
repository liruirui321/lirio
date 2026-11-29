import { useEffect, useMemo, useState } from 'react';
import {
  formatStudyDuration,
  getHeatmapCells,
  getStudyStreakDays,
  getTodayStudySummary,
  loadStudyTimeState,
  subscribeStudyTime,
  type HeatmapCell,
  type StudyModule,
} from '../services/studyTimeService';

export function StudyHeatmap({
  compact = false,
  embedded = false,
  hideSummary = false,
  onJumpModule,
}: {
  compact?: boolean;
  embedded?: boolean;
  hideSummary?: boolean;
  onJumpModule?: (mod: StudyModule) => void;
}) {
  const [studyState, setStudyState] = useState(() => loadStudyTimeState());
  const [filter, setFilter] = useState<'all' | StudyModule>('all');
  const [hovered, setHovered] = useState<HeatmapCell | null>(null);

  useEffect(() => {
    setStudyState(loadStudyTimeState());
    return subscribeStudyTime(() => setStudyState(loadStudyTimeState()));
  }, []);

  const today = useMemo(() => getTodayStudySummary(studyState), [studyState]);
  const streak = useMemo(() => getStudyStreakDays(studyState), [studyState]);
  const cells = useMemo(() => getHeatmapCells(studyState, 26, filter), [studyState, filter]);

  const columns = useMemo(() => {
    const cols: HeatmapCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) {
      cols.push(cells.slice(i, i + 7));
    }
    return cols;
  }, [cells]);

  const toggleFilter = (mod: StudyModule) => {
    setFilter((cur) => (cur === mod ? 'all' : mod));
  };

  return (
    <section
      className={`study-heatmap${compact ? ' compact' : ''}${embedded ? ' embedded' : ''}`}
      aria-label="每日学时热力图"
    >
      <div className={`study-heatmap-head${hideSummary ? ' compact-head' : ''}`}>
        {!hideSummary && (
          <div className="study-heatmap-stats">
            <span className="study-total-pill">
              <strong>今日</strong>
              <span>{formatStudyDuration(today.totalSec)}</span>
            </span>
            {streak > 0 && (
              <span className="study-streak-pill">连续 {streak} 天</span>
            )}
          </div>
        )}
        <div className="study-module-chips" role="group" aria-label="按板块筛选学时">
          <button
            type="button"
            className={`study-mod-chip${filter === 'all' ? ' active' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部
          </button>
          <button
            type="button"
            className={`study-mod-chip${filter === 'listening' ? ' active' : ''}`}
            title="点击筛选精听学时；双击跳转听力"
            onClick={() => toggleFilter('listening')}
            onDoubleClick={() => onJumpModule?.('listening')}
          >
            {hideSummary ? '精听' : `精听 ${formatStudyDuration(today.listeningSec)}`}
          </button>
          <button
            type="button"
            className={`study-mod-chip${filter === 'words' ? ' active' : ''}`}
            title="点击筛选单词听写学时；双击跳转单词"
            onClick={() => toggleFilter('words')}
            onDoubleClick={() => onJumpModule?.('words')}
          >
            {hideSummary ? '单词' : `单词 ${formatStudyDuration(today.wordsSec)}`}
          </button>
          <button
            type="button"
            className={`study-mod-chip${filter === 'speak' ? ' active' : ''}`}
            title="点击筛选口语对话学时；双击跳转对话"
            onClick={() => toggleFilter('speak')}
            onDoubleClick={() => onJumpModule?.('speak')}
          >
            {hideSummary ? '口语' : `口语 ${formatStudyDuration(today.speakSec)}`}
          </button>
        </div>
      </div>

      <div className="study-heatmap-scroll">
        <div
          className="study-heatmap-grid"
          data-mod={filter}
          onMouseLeave={() => setHovered(null)}
        >
          {columns.map((col, ci) => (
            <div key={ci} className="study-heatmap-col">
              {col.map((cell) => (
                <button
                  key={cell.dateKey}
                  type="button"
                  className={`study-cell lv-${cell.level}${cell.isToday ? ' today' : ''}`}
                  aria-label={`${cell.dateKey} 共 ${formatStudyDuration(cell.totalSec)}`}
                  onMouseEnter={() => setHovered(cell)}
                  onFocus={() => setHovered(cell)}
                  onClick={() => setHovered(cell)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="study-heatmap-foot">
        {hovered ? (
          <span>
            {hovered.dateKey} · 共 {formatStudyDuration(hovered.totalSec)}（精听{' '}
            {formatStudyDuration(hovered.listeningSec)} · 单词 {formatStudyDuration(hovered.wordsSec)} · 口语{' '}
            {formatStudyDuration(hovered.speakSec)}）
          </span>
        ) : (
          <span>
            近 26 周练习分布 · 精听 {formatStudyDuration(today.listeningSec)} · 单词{' '}
            {formatStudyDuration(today.wordsSec)} · 口语 {formatStudyDuration(today.speakSec)}
          </span>
        )}
      </div>
    </section>
  );
}
