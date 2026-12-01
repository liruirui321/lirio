import { useEffect, useMemo, useState } from 'react';
import {
  formatCompactStudyDuration,
  formatLocalDateKey,
  formatStudyDuration,
  getMonthCalendarGrid,
  loadStudyTimeState,
  subscribeStudyTime,
  type CalendarDayCell,
  type StudyModule,
} from '../services/studyTimeService';
import { IconNext, IconPrev } from './Icons';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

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
  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), monthIndex: now.getMonth() };
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => formatLocalDateKey());
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  useEffect(() => {
    setStudyState(loadStudyTimeState());
    return subscribeStudyTime(() => setStudyState(loadStudyTimeState()));
  }, []);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonthIndex = now.getMonth();
  const isCurrentMonth =
    viewMonth.year === currentYear && viewMonth.monthIndex === currentMonthIndex;

  const grid = useMemo(
    () => getMonthCalendarGrid(studyState, viewMonth.year, viewMonth.monthIndex, filter),
    [studyState, viewMonth.year, viewMonth.monthIndex, filter],
  );

  const selectedCell: CalendarDayCell | null = useMemo(() => {
    if (!grid.days.length) return null;
    if (selectedKey) {
      const found = grid.days.find((d) => d.dateKey === selectedKey);
      if (found) return found;
    }
    const todayCell = grid.days.find((d) => d.isToday);
    if (todayCell) return todayCell;
    const lastStudied = [...grid.days].reverse().find((d) => !d.isFuture && d.activeSec > 0);
    if (lastStudied) return lastStudied;
    return [...grid.days].reverse().find((d) => !d.isFuture) ?? grid.days[grid.days.length - 1];
  }, [grid.days, selectedKey]);

  const displayCell: CalendarDayCell | null = useMemo(
    () => (hoveredKey ? grid.days.find((d) => d.dateKey === hoveredKey) : null) ?? selectedCell,
    [grid.days, hoveredKey, selectedCell],
  );

  const shiftMonth = (delta: number) => {
    const nextDate = new Date(viewMonth.year, viewMonth.monthIndex + delta, 1);
    const nextYear = nextDate.getFullYear();
    const nextMonth = nextDate.getMonth();
    if (nextYear > currentYear || (nextYear === currentYear && nextMonth > currentMonthIndex)) {
      return;
    }
    setViewMonth({ year: nextYear, monthIndex: nextMonth });
    setSelectedKey(
      nextYear === currentYear && nextMonth === currentMonthIndex ? formatLocalDateKey() : null,
    );
  };

  const jumpToday = () => {
    setViewMonth({ year: currentYear, monthIndex: currentMonthIndex });
    setSelectedKey(formatLocalDateKey());
  };

  const toggleFilter = (mod: StudyModule) => {
    setFilter((cur) => (cur === mod ? 'all' : mod));
  };

  return (
    <section
      className={`study-heatmap study-calendar${compact ? ' compact' : ''}${embedded ? ' embedded' : ''}`}
      aria-label="每日学习日历"
    >
      <div className="study-cal-head">
        <div className="study-cal-nav-group">
          <button
            type="button"
            className="study-cal-nav-btn"
            aria-label="上个月"
            title="上个月"
            onClick={() => shiftMonth(-1)}
          >
            <IconPrev size={15} />
          </button>
          <strong className="study-cal-month-title">
            {viewMonth.year} 年 {viewMonth.monthIndex + 1} 月
          </strong>
          <button
            type="button"
            className="study-cal-nav-btn"
            aria-label="下个月"
            title="下个月"
            disabled={isCurrentMonth}
            onClick={() => shiftMonth(1)}
          >
            <IconNext size={15} />
          </button>
          {!isCurrentMonth && (
            <button type="button" className="study-cal-today-btn" onClick={jumpToday}>
              本月
            </button>
          )}
          {!hideSummary && (
            <span className="study-cal-month-meta">
              已学 {grid.studiedDays} / {grid.elapsedDays} 天 · 共 {formatStudyDuration(grid.totalActiveSec)}
            </span>
          )}
          {hideSummary && (
            <span className="study-cal-month-meta">
              已学 {grid.studiedDays} / {grid.elapsedDays} 天 · {formatStudyDuration(grid.totalActiveSec)}
            </span>
          )}
        </div>

        <div className="study-module-chips" role="group" aria-label="按板块筛选学习日历">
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
            title="双击跳转听力"
            onClick={() => toggleFilter('listening')}
            onDoubleClick={() => onJumpModule?.('listening')}
          >
            <i className="study-chip-dot listening" aria-hidden="true" />
            精听
          </button>
          <button
            type="button"
            className={`study-mod-chip${filter === 'words' ? ' active' : ''}`}
            title="双击跳转单词"
            onClick={() => toggleFilter('words')}
            onDoubleClick={() => onJumpModule?.('words')}
          >
            <i className="study-chip-dot words" aria-hidden="true" />
            单词
          </button>
          <button
            type="button"
            className={`study-mod-chip${filter === 'speak' ? ' active' : ''}`}
            title="双击跳转对话"
            onClick={() => toggleFilter('speak')}
            onDoubleClick={() => onJumpModule?.('speak')}
          >
            <i className="study-chip-dot speak" aria-hidden="true" />
            口语
          </button>
        </div>
      </div>

      <div className="study-cal-weekdays" aria-hidden="true">
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>

      <div
        className="study-cal-grid"
        data-mod={filter}
        onMouseLeave={() => setHoveredKey(null)}
      >
        {Array.from({ length: grid.leadingBlanks }).map((_, i) => (
          <span key={`blank-${i}`} className="study-cal-blank" aria-hidden="true" />
        ))}
        {grid.days.map((cell) => {
          const isSelected = selectedCell?.dateKey === cell.dateKey;
          const compactDur = cell.activeSec > 0 ? formatCompactStudyDuration(cell.activeSec) : '';
          const stateClass = cell.isFuture
            ? 'future'
            : cell.activeSec > 0
              ? 'studied'
              : 'empty';
          return (
            <button
              key={cell.dateKey}
              type="button"
              disabled={cell.isFuture}
              className={`study-cal-cell lv-${cell.level} ${stateClass}${cell.isToday ? ' today' : ''}${isSelected ? ' selected' : ''}`}
              aria-label={`${cell.dateKey} ${cell.weekdayLabel} ${cell.activeSec > 0 ? `学习 ${formatStudyDuration(cell.activeSec)}` : '未学习'}`}
              aria-pressed={isSelected}
              onMouseEnter={() => {
                if (!cell.isFuture) setHoveredKey(cell.dateKey);
              }}
              onClick={() => setSelectedKey(cell.dateKey)}
            >
              <span className="study-cal-cell-top">
                <span className="study-cal-day-wrap">
                  <span className="study-cal-day">{cell.day}</span>
                  {cell.isToday && <span className="study-cal-today-tag">今</span>}
                </span>
                {compactDur && <span className="study-cal-dur">{compactDur}</span>}
              </span>
              <span className="study-cal-bar-slot" aria-hidden="true">
                {cell.activeSec > 0 ? (
                  <span className={`study-cal-blocks lv-${cell.level}`}>
                    {filter === 'all' ? (
                      <>
                        {cell.listeningSec > 0 && (
                          <i className="listening" style={{ flexGrow: cell.listeningSec }} />
                        )}
                        {cell.wordsSec > 0 && (
                          <i className="words" style={{ flexGrow: cell.wordsSec }} />
                        )}
                        {cell.speakSec > 0 && (
                          <i className="speak" style={{ flexGrow: cell.speakSec }} />
                        )}
                      </>
                    ) : (
                      <i className={filter} style={{ flexGrow: 1 }} />
                    )}
                  </span>
                ) : (
                  !cell.isFuture && <span className="study-cal-none">·</span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="study-cal-foot">
        <div className="study-cal-detail">
          {displayCell ? (
            <>
              <strong className="study-cal-detail-date">
                {displayCell.dateKey} {displayCell.isToday ? '今天' : displayCell.weekdayLabel}
              </strong>
              {displayCell.totalSec > 0 ? (
                <>
                  <span className="study-cal-detail-total">
                    共 {formatStudyDuration(displayCell.totalSec)}
                  </span>
                  <div className="study-cal-detail-tags">
                    {displayCell.listeningSec > 0 && (
                      <button
                        type="button"
                        className="study-cal-tag listening"
                        onClick={() => onJumpModule?.('listening')}
                      >
                        <i aria-hidden="true" />
                        精听 {formatStudyDuration(displayCell.listeningSec)}
                      </button>
                    )}
                    {displayCell.wordsSec > 0 && (
                      <button
                        type="button"
                        className="study-cal-tag words"
                        onClick={() => onJumpModule?.('words')}
                      >
                        <i aria-hidden="true" />
                        单词 {formatStudyDuration(displayCell.wordsSec)}
                      </button>
                    )}
                    {displayCell.speakSec > 0 && (
                      <button
                        type="button"
                        className="study-cal-tag speak"
                        onClick={() => onJumpModule?.('speak')}
                      >
                        <i aria-hidden="true" />
                        口语 {formatStudyDuration(displayCell.speakSec)}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <span className="study-cal-detail-empty">当日未学习</span>
              )}
            </>
          ) : null}
        </div>

        <div className="study-cal-legend" data-mod={filter} aria-hidden="true">
          {filter === 'all' ? (
            <>
              <span className="study-cal-key">
                <i className="listening" />
                精听
              </span>
              <span className="study-cal-key">
                <i className="words" />
                单词
              </span>
              <span className="study-cal-key">
                <i className="speak" />
                口语
              </span>
            </>
          ) : (
            <>
              <span>未学</span>
              <i className="lv-0" />
              <i className="lv-1" />
              <i className="lv-2" />
              <i className="lv-3" />
              <i className="lv-4" />
              <span>多</span>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
