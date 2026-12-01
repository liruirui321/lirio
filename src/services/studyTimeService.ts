import { saveStateBackup } from './stateSync';

export type StudyModule = 'listening' | 'words' | 'speak';

export interface DailyStudyBucket {
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
  updatedAt: number;
}

export interface StudyTimeState {
  days: Record<string, DailyStudyBucket>;
}

export interface HeatmapCell {
  dateKey: string;
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
  totalSec: number;
  activeSec: number;
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
}

export interface StudyPeriodSummary {
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
  totalSec: number;
  activeDays: number;
  spanDays: number;
}

export interface DailyStudyRow {
  dateKey: string;
  displayDate: string;
  weekdayLabel: string;
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
  totalSec: number;
  isToday: boolean;
}

const STORAGE_KEY = 'lirio-study-time-v1';
const DISK_KEY = 'study_time_v1';
const MAX_DAYS_KEEP = 400;

const listeners = new Set<() => void>();

export function formatLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatStudyDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s === 0) return '0 分钟';
  if (s < 60) return '< 1 分钟';
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h} 小时`;
}

export function formatCompactStudyDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s === 0) return '';
  if (s < 60) return '<1m';
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export function loadStudyTimeState(): StudyTimeState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { days: {} };
    const parsed = JSON.parse(raw) as Partial<StudyTimeState>;
    const daysRaw = parsed?.days;
    if (!daysRaw || typeof daysRaw !== 'object') return { days: {} };
    const clean: Record<string, DailyStudyBucket> = {};
    for (const [k, v] of Object.entries(daysRaw)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') continue;
      clean[k] = {
        listeningSec: Math.max(0, Math.round(Number(v.listeningSec) || 0)),
        wordsSec: Math.max(0, Math.round(Number(v.wordsSec) || 0)),
        speakSec: Math.max(0, Math.round(Number(v.speakSec) || 0)),
        updatedAt: Number(v.updatedAt) || 0,
      };
    }
    return { days: clean };
  } catch {
    return { days: {} };
  }
}

export function subscribeStudyTime(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function persistStudyTimeState(state: StudyTimeState): void {
  const keys = Object.keys(state.days).sort();
  if (keys.length > MAX_DAYS_KEEP) {
    const trimmed: Record<string, DailyStudyBucket> = {};
    for (const k of keys.slice(-MAX_DAYS_KEEP)) {
      trimmed[k] = state.days[k];
    }
    state = { days: trimmed };
  }
  try {
    const serialized = JSON.stringify(state);
    localStorage.setItem(STORAGE_KEY, serialized);
    saveStateBackup(DISK_KEY, serialized);
  } catch {}
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

export function recordStudySeconds(
  module: StudyModule,
  seconds: number,
  date = new Date(),
): void {
  const delta = Math.max(0, Math.round(Number(seconds) || 0));
  if (delta <= 0) return;
  const dateKey = formatLocalDateKey(date);
  const state = loadStudyTimeState();
  const prev = state.days[dateKey] || {
    listeningSec: 0,
    wordsSec: 0,
    speakSec: 0,
    updatedAt: 0,
  };
  const next: DailyStudyBucket = {
    listeningSec: prev.listeningSec + (module === 'listening' ? delta : 0),
    wordsSec: prev.wordsSec + (module === 'words' ? delta : 0),
    speakSec: prev.speakSec + (module === 'speak' ? delta : 0),
    updatedAt: Date.now(),
  };
  persistStudyTimeState({
    days: {
      ...state.days,
      [dateKey]: next,
    },
  });
}

export function getTodayStudySummary(state: StudyTimeState = loadStudyTimeState()): {
  dateKey: string;
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
  totalSec: number;
} {
  const dateKey = formatLocalDateKey();
  const bucket = state.days[dateKey];
  const listeningSec = bucket?.listeningSec || 0;
  const wordsSec = bucket?.wordsSec || 0;
  const speakSec = bucket?.speakSec || 0;
  return {
    dateKey,
    listeningSec,
    wordsSec,
    speakSec,
    totalSec: listeningSec + wordsSec + speakSec,
  };
}

export function getStudyStreakDays(state: StudyTimeState = loadStudyTimeState()): number {
  const today = new Date();
  const todayKey = formatLocalDateKey(today);
  const bucketTotal = (k: string) => {
    const b = state.days[k];
    return b ? b.listeningSec + b.wordsSec + b.speakSec : 0;
  };
  let cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (bucketTotal(todayKey) === 0) {
    cursor.setDate(cursor.getDate() - 1);
  }
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    const k = formatLocalDateKey(cursor);
    if (bucketTotal(k) <= 0) break;
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function getHeatmapCells(
  state: StudyTimeState,
  weeks = 26,
  filter: 'all' | StudyModule = 'all',
): HeatmapCell[] {
  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const todayKey = formatLocalDateKey(end);
  const totalDays = Math.max(7, weeks * 7);
  // Align leftmost column to Monday when end is Sunday, or roll back (weeks*7 - 1) days keeping weekday columns crisp
  const dowFromMon = (end.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const start = new Date(end);
  start.setDate(end.getDate() - ((weeks - 1) * 7 + dowFromMon));

  const cells: HeatmapCell[] = [];
  const cursor = new Date(start);
  let guard = 0;
  while (cursor <= end && guard < totalDays + 7) {
    const dateKey = formatLocalDateKey(cursor);
    const b = state.days[dateKey];
    const listeningSec = b?.listeningSec || 0;
    const wordsSec = b?.wordsSec || 0;
    const speakSec = b?.speakSec || 0;
    const totalSec = listeningSec + wordsSec + speakSec;
    const activeSec =
      filter === 'listening'
        ? listeningSec
        : filter === 'words'
          ? wordsSec
          : filter === 'speak'
            ? speakSec
            : totalSec;
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (activeSec > 0 && activeSec < 300) level = 1;
    else if (activeSec >= 300 && activeSec < 900) level = 2;
    else if (activeSec >= 900 && activeSec < 1800) level = 3;
    else if (activeSec >= 1800) level = 4;

    cells.push({
      dateKey,
      listeningSec,
      wordsSec,
      speakSec,
      totalSec,
      activeSec,
      level,
      isToday: dateKey === todayKey,
    });
    cursor.setDate(cursor.getDate() + 1);
    guard++;
  }
  return cells;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function parseDateKeyLocal(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export interface CalendarDayCell extends HeatmapCell {
  day: number;
  weekdayLabel: string;
  isFuture: boolean;
}

export interface MonthCalendarGrid {
  year: number;
  monthIndex: number;
  leadingBlanks: number;
  days: CalendarDayCell[];
  studiedDays: number;
  elapsedDays: number;
  totalActiveSec: number;
  listeningSec: number;
  wordsSec: number;
  speakSec: number;
}

export function getMonthCalendarGrid(
  state: StudyTimeState,
  year: number,
  monthIndex: number,
  filter: 'all' | StudyModule = 'all',
): MonthCalendarGrid {
  const now = new Date();
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = formatLocalDateKey(todayDate);
  const firstDay = new Date(year, monthIndex, 1);
  const leadingBlanks = (firstDay.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();

  const days: CalendarDayCell[] = [];
  let studiedDays = 0;
  let elapsedDays = 0;
  let totalActiveSec = 0;
  let sumListening = 0;
  let sumWords = 0;
  let sumSpeak = 0;

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, monthIndex, day);
    const dateKey = formatLocalDateKey(d);
    const isFuture = d > todayDate;
    const isToday = dateKey === todayKey;
    const b = state.days[dateKey];
    const listeningSec = b?.listeningSec || 0;
    const wordsSec = b?.wordsSec || 0;
    const speakSec = b?.speakSec || 0;
    const totalSec = listeningSec + wordsSec + speakSec;
    const activeSec =
      filter === 'listening'
        ? listeningSec
        : filter === 'words'
          ? wordsSec
          : filter === 'speak'
            ? speakSec
            : totalSec;

    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (activeSec > 0 && activeSec < 300) level = 1;
    else if (activeSec >= 300 && activeSec < 900) level = 2;
    else if (activeSec >= 900 && activeSec < 1800) level = 3;
    else if (activeSec >= 1800) level = 4;

    if (!isFuture) {
      elapsedDays++;
      if (activeSec > 0) studiedDays++;
    }
    totalActiveSec += activeSec;
    sumListening += listeningSec;
    sumWords += wordsSec;
    sumSpeak += speakSec;

    days.push({
      dateKey,
      day,
      weekdayLabel: WEEKDAY_LABELS[d.getDay()],
      listeningSec,
      wordsSec,
      speakSec,
      totalSec,
      activeSec,
      level,
      isToday,
      isFuture,
    });
  }

  return {
    year,
    monthIndex,
    leadingBlanks,
    days,
    studiedDays,
    elapsedDays,
    totalActiveSec,
    listeningSec: sumListening,
    wordsSec: sumWords,
    speakSec: sumSpeak,
  };
}

export function getStudyPeriodSummary(
  state: StudyTimeState,
  days: number | 'all',
): StudyPeriodSummary {
  let listeningSec = 0;
  let wordsSec = 0;
  let speakSec = 0;
  let activeDays = 0;

  if (days === 'all') {
    const entries = Object.values(state.days);
    for (const b of entries) {
      const l = b?.listeningSec || 0;
      const w = b?.wordsSec || 0;
      const s = b?.speakSec || 0;
      listeningSec += l;
      wordsSec += w;
      speakSec += s;
      if (l + w + s > 0) activeDays++;
    }
    return {
      listeningSec,
      wordsSec,
      speakSec,
      totalSec: listeningSec + wordsSec + speakSec,
      activeDays,
      spanDays: Math.max(1, entries.length),
    };
  }

  const spanDays = Math.max(1, Math.round(days));
  const today = new Date();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (let i = 0; i < spanDays; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() - i);
    const b = state.days[formatLocalDateKey(d)];
    if (!b) continue;
    const l = b.listeningSec || 0;
    const w = b.wordsSec || 0;
    const s = b.speakSec || 0;
    listeningSec += l;
    wordsSec += w;
    speakSec += s;
    if (l + w + s > 0) activeDays++;
  }
  return {
    listeningSec,
    wordsSec,
    speakSec,
    totalSec: listeningSec + wordsSec + speakSec,
    activeDays,
    spanDays,
  };
}

export function getDailyStudyRows(
  state: StudyTimeState,
  range: 7 | 30 | 'all',
  onlyActive = false,
): DailyStudyRow[] {
  const today = new Date();
  const currentYear = today.getFullYear();
  const todayKey = formatLocalDateKey(today);

  const toRow = (dateKey: string, dateObj: Date): DailyStudyRow => {
    const b = state.days[dateKey];
    const listeningSec = b?.listeningSec || 0;
    const wordsSec = b?.wordsSec || 0;
    const speakSec = b?.speakSec || 0;
    const totalSec = listeningSec + wordsSec + speakSec;
    const [, mm, dd] = dateKey.split('-');
    const displayDate = dateObj.getFullYear() === currentYear ? `${mm}-${dd}` : dateKey;
    return {
      dateKey,
      displayDate,
      weekdayLabel: WEEKDAY_LABELS[dateObj.getDay()],
      listeningSec,
      wordsSec,
      speakSec,
      totalSec,
      isToday: dateKey === todayKey,
    };
  };

  let rows: DailyStudyRow[];
  if (range === 'all') {
    const keys = Object.keys(state.days).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    if (keys.length === 0) {
      keys.push(todayKey);
    }
    rows = keys.map((k) => toRow(k, parseDateKeyLocal(k)));
  } else {
    const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    rows = [];
    for (let i = 0; i < range; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      rows.push(toRow(formatLocalDateKey(d), d));
    }
  }

  return onlyActive ? rows.filter((r) => r.totalSec > 0 || r.isToday) : rows;
}
