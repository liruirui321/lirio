import { useEffect, useMemo, useState } from 'react';
import {
  formatStudyDuration,
  getDailyStudyRows,
  getStudyPeriodSummary,
  getStudyStreakDays,
  getTodayStudySummary,
  loadStudyTimeState,
  subscribeStudyTime,
  type StudyModule,
} from '../services/studyTimeService';
import { StudyHeatmap } from './StudyHeatmap';
import { FluencyAnalyticsPanel } from './FluencyAnalyticsPanel';
import { IconChat, IconCorpus, IconHeadphones } from './Icons';

type PeriodFilter = 1 | 7 | 30 | 'all';
type TableRange = 7 | 30 | 'all';

const PERIOD_OPTIONS: ReadonlyArray<{ key: PeriodFilter; label: string }> = [
  { key: 1, label: '今日' },
  { key: 7, label: '近 7 天' },
  { key: 30, label: '近 30 天' },
  { key: 'all', label: '全部' },
];

const TABLE_RANGE_OPTIONS: ReadonlyArray<{ key: TableRange; label: string }> = [
  { key: 7, label: '近 7 天' },
  { key: 30, label: '近 30 天' },
  { key: 'all', label: '全部记录' },
];

export function StudyStatsPage({
  onJumpModule,
  onLaunchSpeakDrill,
}: {
  onJumpModule?: (mod: StudyModule) => void;
  onLaunchSpeakDrill?: (ctx: { title: string; excerpt: string }) => void;
}) {
  const [studyState, setStudyState] = useState(() => loadStudyTimeState());
  const [activeTab, setActiveTab] = useState<'time' | 'fluency'>('time');
  const [period, setPeriod] = useState<PeriodFilter>(7);
  const [tableRange, setTableRange] = useState<TableRange>(7);
  const [onlyActive, setOnlyActive] = useState(false);

  useEffect(() => {
    setStudyState(loadStudyTimeState());
    return subscribeStudyTime(() => setStudyState(loadStudyTimeState()));
  }, []);

  const today = useMemo(() => getTodayStudySummary(studyState), [studyState]);
  const last7 = useMemo(() => getStudyPeriodSummary(studyState, 7), [studyState]);
  const last30 = useMemo(() => getStudyPeriodSummary(studyState, 30), [studyState]);
  const allTime = useMemo(() => getStudyPeriodSummary(studyState, 'all'), [studyState]);
  const streak = useMemo(() => getStudyStreakDays(studyState), [studyState]);

  const activePeriodSummary = useMemo(() => {
    if (period === 1) {
      return {
        listeningSec: today.listeningSec,
        wordsSec: today.wordsSec,
        speakSec: today.speakSec,
        totalSec: today.totalSec,
        activeDays: today.totalSec > 0 ? 1 : 0,
        spanDays: 1,
      };
    }
    if (period === 7) return last7;
    if (period === 30) return last30;
    return allTime;
  }, [period, today, last7, last30, allTime]);

  const rows = useMemo(
    () => getDailyStudyRows(studyState, tableRange, tableRange === 30 ? onlyActive : false),
    [studyState, tableRange, onlyActive],
  );

  const maxRowTotalSec = useMemo(
    () => Math.max(60, ...rows.map((r) => r.totalSec)),
    [rows],
  );

  const todayActiveModules =
    (today.listeningSec > 0 ? 1 : 0) + (today.wordsSec > 0 ? 1 : 0) + (today.speakSec > 0 ? 1 : 0);

  const periodTotal = activePeriodSummary.totalSec;
  const pctOf = (sec: number) => (periodTotal > 0 ? Math.round((sec / periodTotal) * 100) : 0);
  const widthOf = (sec: number) => (periodTotal > 0 ? `${((sec / periodTotal) * 100).toFixed(2)}%` : '0%');

  const moduleBreakdown: ReadonlyArray<{
    key: StudyModule;
    label: string;
    sec: number;
    icon: JSX.Element;
  }> = [
    {
      key: 'listening',
      label: '听力精听',
      sec: activePeriodSummary.listeningSec,
      icon: <IconHeadphones size={16} />,
    },
    {
      key: 'words',
      label: '单词听写',
      sec: activePeriodSummary.wordsSec,
      icon: <IconCorpus size={16} />,
    },
    {
      key: 'speak',
      label: '口语对话',
      sec: activePeriodSummary.speakSec,
      icon: <IconChat size={16} />,
    },
  ];

  return (
    <main className="study-stats-page">
      <div className="study-stats-inner">
        <header className="study-stats-header">
          <div className="study-stats-title-group">
            <h1>{activeTab === 'fluency' ? '口语停顿与语流诊断' : '学习时长统计'}</h1>
            <p>
              {activeTab === 'fluency'
                ? '毫秒级停顿切片 · 卡壳聚类 · 针对性训练建议'
                : '精听 · 单词 · 口语 每日投入一览'}
            </p>
          </div>
          <div className="study-stats-header-controls">
            <div className="seg-pill" role="tablist" aria-label="统计子视图切换">
              <button
                type="button"
                className={activeTab === 'time' ? 'active' : ''}
                onClick={() => setActiveTab('time')}
              >
                学时统计
              </button>
              <button
                type="button"
                className={activeTab === 'fluency' ? 'active' : ''}
                onClick={() => setActiveTab('fluency')}
              >
                语流诊断
              </button>
            </div>
            {activeTab === 'time' && (
              <div className="seg-pill" role="tablist" aria-label="统计周期切换">
                {PERIOD_OPTIONS.map((opt) => (
                  <button
                    key={String(opt.key)}
                    type="button"
                    className={period === opt.key ? 'active' : ''}
                    onClick={() => setPeriod(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>

        {activeTab === 'fluency' ? (
          <FluencyAnalyticsPanel
            onJumpModule={onJumpModule}
            onLaunchSpeakDrill={onLaunchSpeakDrill}
          />
        ) : (
          <>
        <section className="study-kpi-grid" aria-label="学时概览">
          <div className="study-kpi-card">
            <span className="study-kpi-label">今日学时</span>
            <strong className="study-kpi-val">{formatStudyDuration(today.totalSec)}</strong>
            <span className="study-kpi-sub">
              {todayActiveModules > 0 ? `已练 ${todayActiveModules} 个板块` : '持续累计中'}
            </span>
          </div>
          <div className="study-kpi-card">
            <span className="study-kpi-label">近 7 天</span>
            <strong className="study-kpi-val">{formatStudyDuration(last7.totalSec)}</strong>
            <span className="study-kpi-sub">
              日均 {formatStudyDuration(Math.round(last7.totalSec / 7))}
            </span>
          </div>
          <div className="study-kpi-card">
            <span className="study-kpi-label">近 30 天</span>
            <strong className="study-kpi-val">{formatStudyDuration(last30.totalSec)}</strong>
            <span className="study-kpi-sub">活跃 {last30.activeDays} 天</span>
          </div>
          <div className="study-kpi-card">
            <span className="study-kpi-label">连续学习</span>
            <strong className="study-kpi-val">{streak} 天</strong>
            <span className="study-kpi-sub">累计 {formatStudyDuration(allTime.totalSec)}</span>
          </div>
        </section>

        <section className="study-stats-section" aria-label="三板块学时分布">
          <div className="study-section-head">
            <h2>板块投入占比</h2>
            <span className="study-section-meta">
              合计 {formatStudyDuration(activePeriodSummary.totalSec)} · 活跃 {activePeriodSummary.activeDays} 天
            </span>
          </div>
          <div className="study-bar-track" aria-hidden="true">
            {periodTotal > 0 && (
              <>
                <span
                  className="study-bar-seg listening"
                  style={{ width: widthOf(activePeriodSummary.listeningSec) }}
                />
                <span
                  className="study-bar-seg words"
                  style={{ width: widthOf(activePeriodSummary.wordsSec) }}
                />
                <span
                  className="study-bar-seg speak"
                  style={{ width: widthOf(activePeriodSummary.speakSec) }}
                />
              </>
            )}
          </div>
          <div className="study-mod-breakdown">
            {moduleBreakdown.map((item) => (
              <button
                key={item.key}
                type="button"
                className="study-mod-row"
                title={`进入${item.label}`}
                onClick={() => onJumpModule?.(item.key)}
              >
                <span className={`study-mod-dot ${item.key}`} aria-hidden="true" />
                <span className="study-mod-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="study-mod-name">{item.label}</span>
                <span className="study-mod-val">
                  {item.sec > 0 ? formatStudyDuration(item.sec) : '—'}
                </span>
                <span className="study-mod-pct">{pctOf(item.sec)}%</span>
              </button>
            ))}
          </div>
        </section>

        <section className="study-stats-section" aria-label="26 周学习分布">
          <div className="study-section-head">
            <h2>26 周学习分布</h2>
            <span className="study-section-meta">点击或悬停方块查看当日分项，双击板块筹码可跳转</span>
          </div>
          <StudyHeatmap embedded hideSummary onJumpModule={onJumpModule} />
        </section>

        <section className="study-stats-section" aria-label="每日时长明细表">
          <div className="study-section-head">
            <h2>每日时长明细表</h2>
            <div className="study-table-controls">
              {tableRange === 30 && (
                <button
                  type="button"
                  className={`study-filter-pill${onlyActive ? ' active' : ''}`}
                  onClick={() => setOnlyActive((v) => !v)}
                >
                  仅看有记录
                </button>
              )}
              <div className="seg-pill" role="tablist" aria-label="明细表范围">
                {TABLE_RANGE_OPTIONS.map((opt) => (
                  <button
                    key={String(opt.key)}
                    type="button"
                    className={tableRange === opt.key ? 'active' : ''}
                    onClick={() => setTableRange(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="study-table-wrap">
            <table className="study-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="num">听力精听</th>
                  <th className="num">单词听写</th>
                  <th className="num">口语对话</th>
                  <th className="num total-col">当日合计</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="study-table-empty">
                      当前范围暂无学习记录
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const barFillRatio = row.totalSec > 0 ? Math.max(0.08, row.totalSec / maxRowTotalSec) : 0;
                    const lShare = row.totalSec > 0 ? (row.listeningSec / row.totalSec) * 100 : 0;
                    const wShare = row.totalSec > 0 ? (row.wordsSec / row.totalSec) * 100 : 0;
                    const sShare = row.totalSec > 0 ? (row.speakSec / row.totalSec) * 100 : 0;
                    return (
                      <tr key={row.dateKey} className={row.isToday ? 'is-today' : undefined}>
                        <td className="date-cell">
                          <span className="study-row-date">{row.displayDate}</span>
                          <span className="study-row-day">{row.isToday ? '今天' : row.weekdayLabel}</span>
                        </td>
                        <td className="num">
                          {row.listeningSec > 0 ? (
                            formatStudyDuration(row.listeningSec)
                          ) : (
                            <span className="study-zero">—</span>
                          )}
                        </td>
                        <td className="num">
                          {row.wordsSec > 0 ? (
                            formatStudyDuration(row.wordsSec)
                          ) : (
                            <span className="study-zero">—</span>
                          )}
                        </td>
                        <td className="num">
                          {row.speakSec > 0 ? (
                            formatStudyDuration(row.speakSec)
                          ) : (
                            <span className="study-zero">—</span>
                          )}
                        </td>
                        <td className="num total-col">
                          <div className="study-row-total">
                            <span className="study-row-bar" aria-hidden="true">
                              {row.totalSec > 0 && (
                                <span
                                  className="study-row-bar-fill"
                                  style={{ width: `${(barFillRatio * 100).toFixed(1)}%` }}
                                >
                                  <i className="listening" style={{ width: `${lShare.toFixed(1)}%` }} />
                                  <i className="words" style={{ width: `${wShare.toFixed(1)}%` }} />
                                  <i className="speak" style={{ width: `${sShare.toFixed(1)}%` }} />
                                </span>
                              )}
                            </span>
                            <strong>{row.totalSec > 0 ? formatStudyDuration(row.totalSec) : '—'}</strong>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
          </>
        )}
      </div>
    </main>
  );
}
