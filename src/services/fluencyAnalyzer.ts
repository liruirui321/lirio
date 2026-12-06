import type { SpeakSessionRecord, SpeakTurn, SpeechWordTiming } from './speakService';
import { loadTurnAudioBytes } from './turnAudioStore';

export type FluencySegmentKind = 'speech' | 'breath' | 'hesitation' | 'block' | 'filler';

export type PauseRootCause =
  | 'structure'
  | 'lexical'
  | 'syntax'
  | 'filler'
  | 'topic_pressure';

export interface FluencySegment {
  kind: FluencySegmentKind;
  startMs: number;
  endMs: number;
  durationMs: number;
  text?: string;
  cause?: PauseRootCause;
}

export interface TurnFluencyTelemetry {
  version: 1;
  durationMs: number;
  speakingMs: number;
  silenceMs: number;
  wordCount: number;
  articulationWpm: number;
  speechRatio: number;
  meanLengthOfRun: number;
  longestPauseMs: number;
  breathCount: number;
  hesitationCount: number;
  blockCount: number;
  filledPauseCount: number;
  selfRepairCount: number;
  segments: FluencySegment[];
}

export interface PauseClusterExample {
  turnId: string;
  sessionId: string;
  topicTitle: string;
  hasAudio: boolean;
  kind: 'hesitation' | 'block' | 'filler';
  startMs: number;
  durationMs: number;
  beforeText: string;
  marker: string;
  afterText: string;
}

export interface PauseClusterItem {
  cause: PauseRootCause;
  label: string;
  subtitle: string;
  count: number;
  sharePct: number;
  avgPauseMs: number;
  maxPauseMs: number;
  examples: PauseClusterExample[];
}

export interface TopicPauseHotspot {
  topicTitle: string;
  mode: 'companion' | 'examiner';
  turnCount: number;
  stallPerMin: number;
  avgWpm: number;
  avgMlr: number;
  longestPauseMs: number;
  topCause: PauseRootCause;
}

export interface TrainingRecommendation {
  id: string;
  cause: PauseRootCause;
  title: string;
  reason: string;
  method: string;
  targetModule: 'speak' | 'words' | 'listening';
  actionLabel: string;
  speakTopicHint?: { title: string; excerpt: string };
}

export interface FluencyAnalyticsReport {
  analyzedTurns: number;
  analyzedSessions: number;
  totalSpeakingSec: number;
  avgWpm: number;
  avgMlr: number;
  stallsPerMin: number;
  longestPauseMs: number;
  clusters: PauseClusterItem[];
  hotspots: TopicPauseHotspot[];
  recommendations: TrainingRecommendation[];
  trendPoints: Array<{ label: string; wpm: number; mlr: number; stallsPerMin: number }>;
}

interface TextToken {
  raw: string;
  clean: string;
  isWord: boolean;
  isFiller: boolean;
  isPunctEnd: boolean;
  isCjk: boolean;
}

interface AcousticAnalysis {
  durationMs: number;
  speechRuns: Array<{ startMs: number; endMs: number }>;
  silences: Array<{ startMs: number; endMs: number; durationMs: number }>;
}

const SINGLE_FILLERS = new Set([
  'um',
  'uh',
  'er',
  'ah',
  'hmm',
  'hm',
  'erm',
  'uhh',
  'umm',
  '嗯',
  '呃',
  '啊',
  '哦',
]);

const DISCOURSE_STRUCTURES = new Set([
  'because',
  'however',
  'actually',
  'firstly',
  'secondly',
  'finally',
  'so',
  'but',
  'although',
  'though',
  'well',
  'meanwhile',
  'therefore',
  'moreover',
  'besides',
  'personally',
  'honestly',
  'basically',
  'overall',
  'especially',
]);

const AUXILIARY_OR_FUNCTION_WORDS = new Set([
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'can',
  'could',
  'would',
  'will',
  'should',
  'might',
  'may',
  'must',
  'to',
  'that',
  'which',
  'who',
]);

const LEXICAL_PRECEDERS = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'at',
  'for',
  'from',
  'with',
  'about',
  'as',
  'into',
  'very',
  'really',
  'quite',
  'more',
  'most',
  'my',
  'your',
  'our',
  'their',
  'this',
  'these',
  'those',
  'some',
  'many',
  'much',
]);

const CAUSE_META: Record<PauseRootCause, { label: string; subtitle: string }> = {
  lexical: {
    label: '词汇与搭配提取',
    subtitle: '冠词/介词后卡住搜词，或突然切回中文替补表达',
  },
  structure: {
    label: '思路与框架组织',
    subtitle: '句首开篇犹豫，或因果/转折/举例连接处耗时较长',
  },
  syntax: {
    label: '句法衔接与自纠',
    subtitle: '助动词/从句处停顿拉长，或出现重复词/自我修正',
  },
  filler: {
    label: '填充词惯性垫音',
    subtitle: '用 um / uh / you know / 嗯 等无意垫词替代沉默缓冲',
  },
  topic_pressure: {
    label: '高压话题负载',
    subtitle: '复杂追问或陌生主题导致整体语速下滑与长断层',
  },
};

export function getPauseRootCauseMeta(cause: PauseRootCause): { label: string; subtitle: string } {
  return CAUSE_META[cause];
}

function tokenizeTranscript(text: string): {
  tokens: TextToken[];
  filledPauseCount: number;
  selfRepairCount: number;
  wordCount: number;
} {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return { tokens: [], filledPauseCount: 0, selfRepairCount: 0, wordCount: 0 };
  }

  // Match English words (with internal apostrophe/hyphen), CJK sequences, or punctuation
  const regex = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|[\u4e00-\u9fff]+|[,.;:!?，。；！？、]+/g;
  const rawParts = normalized.match(regex) || [];
  const tokens: TextToken[] = [];
  let filledPauseCount = 0;
  let selfRepairCount = 0;
  let wordCount = 0;
  let prevCleanWord = '';

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    const isPunct = /^[,.;:!?，。；！？、]+$/.test(part);
    const isCjk = /[\u4e00-\u9fff]/.test(part);
    const clean = part.toLowerCase();
    const isWord = !isPunct;
    let isFiller = false;

    if (isWord) {
      if (SINGLE_FILLERS.has(clean) || (isCjk && /^(那个|就是|然后那个)+$/.test(part))) {
        isFiller = true;
        filledPauseCount++;
      } else if (clean === 'like' && i > 0) {
        const prev = rawParts[i - 1]?.toLowerCase() || '';
        const next = rawParts[i + 1]?.toLowerCase() || '';
        if (prev === ',' || next === ',' || prev === 'um' || prev === 'uh') {
          isFiller = true;
          filledPauseCount++;
        }
      } else if (
        (clean === 'know' && rawParts[i - 1]?.toLowerCase() === 'you') ||
        (clean === 'mean' && rawParts[i - 1]?.toLowerCase() === 'i') ||
        (clean === 'of' && (rawParts[i - 1]?.toLowerCase() === 'sort' || rawParts[i - 1]?.toLowerCase() === 'kind'))
      ) {
        if (tokens.length > 0 && !tokens[tokens.length - 1].isFiller) {
          tokens[tokens.length - 1].isFiller = true;
        }
        isFiller = true;
        filledPauseCount++;
      }

      if (!isFiller) {
        if (isCjk) {
          wordCount += Math.max(1, Math.round(part.length * 0.7));
        } else {
          wordCount += 1;
        }
        if (prevCleanWord && prevCleanWord === clean && clean.length >= 1) {
          selfRepairCount++;
        }
        prevCleanWord = clean;
      }
    }

    tokens.push({
      raw: part,
      clean,
      isWord,
      isFiller,
      isPunctEnd: isPunct,
      isCjk,
    });
  }

  return { tokens, filledPauseCount, selfRepairCount, wordCount };
}

function analyzeWavAcoustics(wav: Uint8Array): AcousticAnalysis | null {
  if (!wav || wav.length < 44 + 640) return null;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  // Check "RIFF" & "WAVE" headers loosely; fall back to 44-byte PCM16 16kHz
  let sampleRate = 16000;
  let dataOffset = 44;
  let dataLength = wav.length - 44;
  if (view.getUint32(0, false) === 0x52494646 && view.getUint32(8, false) === 0x57415645) {
    const sr = view.getUint32(24, true);
    if (sr >= 8000 && sr <= 48000) sampleRate = sr;
    let pos = 12;
    while (pos + 8 <= wav.length) {
      const chunkId = view.getUint32(pos, false);
      const chunkSize = view.getUint32(pos + 4, true);
      if (chunkId === 0x64617461) {
        dataOffset = pos + 8;
        dataLength = Math.min(chunkSize, wav.length - dataOffset);
        break;
      }
      pos += 8 + chunkSize + (chunkSize % 2);
    }
  }

  const totalSamples = Math.floor(dataLength / 2);
  if (totalSamples < sampleRate * 0.2) return null;

  const frameMs = 20;
  const frameSamples = Math.max(160, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.floor(totalSamples / frameSamples);
  if (frameCount < 5) return null;

  const rms = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sumSq = 0;
    const base = dataOffset + f * frameSamples * 2;
    for (let s = 0; s < frameSamples; s++) {
      const sample = view.getInt16(base + s * 2, true) / 32768;
      sumSq += sample * sample;
    }
    rms[f] = Math.sqrt(sumSq / frameSamples);
  }

  const sorted = Float32Array.from(rms).sort();
  const p15 = sorted[Math.floor(sorted.length * 0.15)] || 0;
  const p85 = sorted[Math.floor(sorted.length * 0.85)] || 0;
  const threshold = Math.min(Math.max(0.0085, p15 * 2.5, p85 * 0.14), 0.045);

  const active = new Uint8Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    active[f] = rms[f] >= threshold ? 1 : 0;
  }

  // Hangover smoothing: bridge gaps <= 120ms (6 frames) and discard < 60ms spikes
  const hangoverFrames = 6;
  let lastVoice = -999;
  const smoothed = new Uint8Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    if (active[f]) lastVoice = f;
    if (f - lastVoice <= hangoverFrames) smoothed[f] = 1;
  }

  // Find speech runs inside smoothed signal
  const rawRuns: Array<{ startMs: number; endMs: number }> = [];
  let runStart = -1;
  for (let f = 0; f < frameCount; f++) {
    if (smoothed[f] && runStart < 0) {
      runStart = f;
    } else if (!smoothed[f] && runStart >= 0) {
      const lenFrames = f - runStart;
      if (lenFrames >= 3) {
        rawRuns.push({
          startMs: runStart * frameMs,
          endMs: Math.max(runStart * frameMs + frameMs, (f - Math.min(hangoverFrames - 2, 2)) * frameMs),
        });
      }
      runStart = -1;
    }
  }
  if (runStart >= 0) {
    rawRuns.push({ startMs: runStart * frameMs, endMs: frameCount * frameMs });
  }

  const totalDurationMs = Math.round((totalSamples / sampleRate) * 1000);
  if (rawRuns.length === 0) {
    return {
      durationMs: totalDurationMs,
      speechRuns: [{ startMs: 0, endMs: totalDurationMs }],
      silences: [],
    };
  }

  // Merge gaps shorter than 260ms into a continuous speech run
  const speechRuns: Array<{ startMs: number; endMs: number }> = [rawRuns[0]];
  for (let i = 1; i < rawRuns.length; i++) {
    const prev = speechRuns[speechRuns.length - 1];
    const cur = rawRuns[i];
    if (cur.startMs - prev.endMs < 260) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
    } else {
      speechRuns.push({ ...cur });
    }
  }

  const silences: Array<{ startMs: number; endMs: number; durationMs: number }> = [];
  for (let i = 1; i < speechRuns.length; i++) {
    const startMs = speechRuns[i - 1].endMs;
    const endMs = speechRuns[i].startMs;
    const durationMs = Math.max(0, endMs - startMs);
    if (durationMs >= 260) {
      silences.push({ startMs, endMs, durationMs });
    }
  }

  return {
    durationMs: totalDurationMs,
    speechRuns,
    silences,
  };
}

function renderTokensToText(slice: TextToken[]): string {
  let out = '';
  for (const tk of slice) {
    if (!out) {
      out = tk.raw;
    } else if (tk.isPunctEnd) {
      out += tk.raw;
    } else if (tk.isCjk && !/[A-Za-z0-9]$/.test(out)) {
      out += tk.raw;
    } else {
      out += ' ' + tk.raw;
    }
  }
  return out.trim();
}

function inferRootCause(
  beforeTokens: TextToken[],
  afterTokens: TextToken[],
  startMs: number,
  durationMs: number,
): PauseRootCause {
  const beforeLast = [...beforeTokens].reverse().find((t) => t.isWord);
  const afterFirst = afterTokens.find((t) => t.isWord);
  const b = beforeLast?.clean || '';
  const a = afterFirst?.clean || '';

  if (afterFirst?.isFiller || beforeLast?.isFiller) {
    return 'filler';
  }
  if (beforeTokens.filter((t) => t.isWord).length <= 2 && startMs < 1400) {
    return 'structure';
  }
  if (DISCOURSE_STRUCTURES.has(a) || DISCOURSE_STRUCTURES.has(b)) {
    return 'structure';
  }
  if ((b && b === a) || AUXILIARY_OR_FUNCTION_WORDS.has(b) || AUXILIARY_OR_FUNCTION_WORDS.has(a)) {
    return 'syntax';
  }
  if (afterFirst?.isCjk || LEXICAL_PRECEDERS.has(b) || durationMs >= 900) {
    return 'lexical';
  }
  return 'structure';
}

function classifyPauseSegment(
  beforeTokens: TextToken[],
  afterTokens: TextToken[],
  startMs: number,
  endMs: number,
): FluencySegment {
  const durationMs = Math.max(0, Math.round(endMs - startMs));
  const endsWithBoundaryPunct = Boolean(beforeTokens.length && beforeTokens[beforeTokens.length - 1].isPunctEnd);
  let kind: FluencySegmentKind = 'hesitation';
  if (endsWithBoundaryPunct && durationMs < 720) {
    kind = 'breath';
  } else if (durationMs >= 1100 || (!endsWithBoundaryPunct && durationMs >= 760)) {
    kind = 'block';
  }
  const cause = kind === 'breath' ? undefined : inferRootCause(beforeTokens, afterTokens, startMs, durationMs);
  return {
    kind,
    startMs: Math.round(startMs),
    endMs: Math.round(endMs),
    durationMs,
    cause,
  };
}

export function analyzeTurnFluency(
  text: string,
  wav16k?: Uint8Array | null,
  wordTimings?: SpeechWordTiming[],
): TurnFluencyTelemetry {
  const { tokens, filledPauseCount, selfRepairCount, wordCount } = tokenizeTranscript(text);
  const acoustic = wav16k ? analyzeWavAcoustics(wav16k) : null;

  let segments: FluencySegment[] = [];
  let durationMs = acoustic?.durationMs || 0;

  // Prefer exact word timestamps from Tencent ASR when aligned with words
  const validWords = (wordTimings || []).filter((w) => w.word && w.endMs >= w.startMs);
  if (validWords.length >= 2) {
    const startOffset = validWords[0].startMs;
    const endOffset = Math.max(durationMs, validWords[validWords.length - 1].endMs);
    durationMs = Math.max(endOffset, acoustic?.durationMs || 0);

    let chunkWords: TextToken[] = [];
    let chunkStart = validWords[0].startMs;
    let lastEnd = validWords[0].endMs;

    for (let i = 0; i < validWords.length; i++) {
      const w = validWords[i];
      const gap = i > 0 ? w.startMs - lastEnd : 0;
      const isFillerWord = SINGLE_FILLERS.has(w.word.toLowerCase());
      const tk: TextToken = {
        raw: w.word,
        clean: w.word.toLowerCase(),
        isWord: !/^[,.;:!?，。；！？、]+$/.test(w.word),
        isFiller: isFillerWord,
        isPunctEnd: /[,.;:!?，。；！？、]$/.test(w.word),
        isCjk: /[\u4e00-\u9fff]/.test(w.word),
      };

      if (i > 0 && gap >= 260) {
        if (chunkWords.length > 0) {
          segments.push({
            kind: 'speech',
            startMs: Math.round(chunkStart),
            endMs: Math.round(lastEnd),
            durationMs: Math.max(100, Math.round(lastEnd - chunkStart)),
            text: renderTokensToText(chunkWords),
          });
        }
        const pauseSeg = classifyPauseSegment(chunkWords, [tk], lastEnd, w.startMs);
        segments.push(pauseSeg);
        chunkWords = [];
        chunkStart = w.startMs;
      }

      if (isFillerWord) {
        if (chunkWords.length > 0) {
          segments.push({
            kind: 'speech',
            startMs: Math.round(chunkStart),
            endMs: Math.round(w.startMs),
            durationMs: Math.max(80, Math.round(w.startMs - chunkStart)),
            text: renderTokensToText(chunkWords),
          });
          chunkWords = [];
        }
        segments.push({
          kind: 'filler',
          startMs: Math.round(w.startMs),
          endMs: Math.round(w.endMs),
          durationMs: Math.max(120, Math.round(w.endMs - w.startMs)),
          text: w.word,
          cause: 'filler',
        });
        chunkStart = w.endMs;
      } else {
        chunkWords.push(tk);
      }
      lastEnd = Math.max(lastEnd, w.endMs);
    }

    if (chunkWords.length > 0) {
      segments.push({
        kind: 'speech',
        startMs: Math.round(chunkStart),
        endMs: Math.round(lastEnd),
        durationMs: Math.max(100, Math.round(lastEnd - chunkStart)),
        text: renderTokensToText(chunkWords),
      });
    } else if (startOffset > durationMs) {
      durationMs = lastEnd;
    }
  } else if (acoustic && acoustic.speechRuns.length > 0 && tokens.length > 0) {
    // Proportionally distribute tokens across detected acoustic speech runs, snapping near punctuation when possible
    const runs = acoustic.speechRuns;
    const totalRunMs = runs.reduce((acc, r) => acc + Math.max(80, r.endMs - r.startMs), 0);
    const totalWordTokens = Math.max(1, tokens.filter((t) => t.isWord).length);

    let cursor = 0;
    const runSlices: TextToken[][] = [];
    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      if (rIdx === runs.length - 1) {
        runSlices.push(tokens.slice(cursor));
        break;
      }
      const runMs = Math.max(80, runs[rIdx].endMs - runs[rIdx].startMs);
      const targetWordCount = Math.max(1, Math.round((runMs / totalRunMs) * totalWordTokens));
      let collectedWords = 0;
      let endIdx = cursor;
      while (endIdx < tokens.length && collectedWords < targetWordCount) {
        if (tokens[endIdx].isWord) collectedWords++;
        endIdx++;
      }
      while (endIdx < tokens.length && tokens[endIdx].isPunctEnd) {
        endIdx++;
      }
      // Prefer snapping within +/-2 tokens to a punctuation boundary for natural clause alignment
      for (let probe = Math.max(cursor + 1, endIdx - 2); probe <= Math.min(tokens.length, endIdx + 2); probe++) {
        if (tokens[probe - 1]?.isPunctEnd) {
          endIdx = probe;
          break;
        }
      }
      runSlices.push(tokens.slice(cursor, endIdx));
      cursor = endIdx;
    }

    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const slice = runSlices[i] || [];
      if (slice.length > 0) {
        // Split inline fillers inside speech slice so they highlight clearly
        const runDur = Math.max(100, run.endMs - run.startMs);
        let accNonFiller: TextToken[] = [];
        let segStart = run.startMs;
        for (let k = 0; k < slice.length; k++) {
          const tk = slice[k];
          if (tk.isFiller) {
            const estEnd = run.startMs + Math.round(((k + 0.5) / slice.length) * runDur);
            if (accNonFiller.length > 0) {
              segments.push({
                kind: 'speech',
                startMs: Math.round(segStart),
                endMs: Math.max(Math.round(segStart) + 80, estEnd),
                durationMs: Math.max(80, estEnd - Math.round(segStart)),
                text: renderTokensToText(accNonFiller),
              });
              accNonFiller = [];
            }
            const fillerEnd = Math.min(run.endMs, estEnd + 240);
            segments.push({
              kind: 'filler',
              startMs: estEnd,
              endMs: Math.max(estEnd + 160, fillerEnd),
              durationMs: Math.max(160, fillerEnd - estEnd),
              text: tk.raw,
              cause: 'filler',
            });
            segStart = Math.max(estEnd + 160, fillerEnd);
          } else {
            accNonFiller.push(tk);
          }
        }
        if (accNonFiller.length > 0) {
          segments.push({
            kind: 'speech',
            startMs: Math.round(segStart),
            endMs: Math.round(run.endMs),
            durationMs: Math.max(100, Math.round(run.endMs - segStart)),
            text: renderTokensToText(accNonFiller),
          });
        }
      }

      if (i < runs.length - 1) {
        const nextRun = runs[i + 1];
        const nextSlice = runSlices[i + 1] || [];
        if (nextRun.startMs - run.endMs >= 260) {
          segments.push(classifyPauseSegment(slice, nextSlice, run.endMs, nextRun.startMs));
        }
      }
    }
  } else {
    // Text-only fallback when neither acoustic audio nor word timestamps are available
    const estDuration = Math.max(1200, wordCount * 420);
    durationMs = estDuration;
    if (tokens.length > 0) {
      let acc: TextToken[] = [];
      let cursorMs = 0;
      for (let i = 0; i < tokens.length; i++) {
        const tk = tokens[i];
        const tAt = Math.round((i / tokens.length) * estDuration);
        if (tk.isFiller) {
          if (acc.length > 0) {
            segments.push({
              kind: 'speech',
              startMs: cursorMs,
              endMs: Math.max(cursorMs + 100, tAt),
              durationMs: Math.max(100, tAt - cursorMs),
              text: renderTokensToText(acc),
            });
            acc = [];
          }
          segments.push({
            kind: 'filler',
            startMs: tAt,
            endMs: tAt + 280,
            durationMs: 280,
            text: tk.raw,
            cause: 'filler',
          });
          cursorMs = tAt + 280;
        } else {
          acc.push(tk);
        }
      }
      if (acc.length > 0) {
        segments.push({
          kind: 'speech',
          startMs: cursorMs,
          endMs: Math.max(cursorMs + 150, estDuration),
          durationMs: Math.max(150, estDuration - cursorMs),
          text: renderTokensToText(acc),
        });
      }
    }
  }

  let speakingMs = 0;
  let silenceMs = 0;
  let longestPauseMs = 0;
  let breathCount = 0;
  let hesitationCount = 0;
  let blockCount = 0;
  const runWordCounts: number[] = [];
  let curRunWords = 0;

  for (const seg of segments) {
    if (seg.kind === 'speech') {
      speakingMs += seg.durationMs;
      const wCount = seg.text ? tokenizeTranscript(seg.text).wordCount : 0;
      curRunWords += wCount;
    } else if (seg.kind === 'breath') {
      silenceMs += seg.durationMs;
      breathCount++;
      if (curRunWords > 0) {
        runWordCounts.push(curRunWords);
        curRunWords = 0;
      }
    } else if (seg.kind === 'hesitation') {
      silenceMs += seg.durationMs;
      hesitationCount++;
      if (seg.durationMs > longestPauseMs) longestPauseMs = seg.durationMs;
      if (curRunWords > 0) {
        runWordCounts.push(curRunWords);
        curRunWords = 0;
      }
    } else if (seg.kind === 'block') {
      silenceMs += seg.durationMs;
      blockCount++;
      if (seg.durationMs > longestPauseMs) longestPauseMs = seg.durationMs;
      if (curRunWords > 0) {
        runWordCounts.push(curRunWords);
        curRunWords = 0;
      }
    } else if (seg.kind === 'filler') {
      speakingMs += seg.durationMs;
      if (curRunWords > 0) {
        runWordCounts.push(curRunWords);
        curRunWords = 0;
      }
    }
  }
  if (curRunWords > 0) {
    runWordCounts.push(curRunWords);
  }

  const effectiveTotalMs = Math.max(durationMs, speakingMs + silenceMs, 500);
  const articulationWpm =
    speakingMs > 300 && wordCount > 0 ? Math.min(240, Math.round((wordCount / (speakingMs / 60000)))) : 0;
  const speechRatio = Math.min(1, Math.max(0, Number((speakingMs / effectiveTotalMs).toFixed(2))));
  const meanLengthOfRun =
    runWordCounts.length > 0
      ? Number((runWordCounts.reduce((a, b) => a + b, 0) / runWordCounts.length).toFixed(1))
      : wordCount;

  return {
    version: 1,
    durationMs: effectiveTotalMs,
    speakingMs,
    silenceMs,
    wordCount,
    articulationWpm,
    speechRatio,
    meanLengthOfRun,
    longestPauseMs,
    breathCount,
    hesitationCount,
    blockCount,
    filledPauseCount,
    selfRepairCount,
    segments,
  };
}

export async function backfillSessionFluencyFromAudio(
  sessions: SpeakSessionRecord[],
  maxBackfillClips = 60,
): Promise<{ sessions: SpeakSessionRecord[]; changedCount: number }> {
  let processed = 0;
  let changedCount = 0;
  const nextSessions: SpeakSessionRecord[] = [];

  for (const s of sessions) {
    let sessionChanged = false;
    const nextTurns: SpeakTurn[] = [];
    for (const t of s.turns || []) {
      if (t.role === 'user' && t.hasAudio && !t.fluency && processed < maxBackfillClips) {
        processed++;
        const wav = await loadTurnAudioBytes(t.id);
        if (wav && wav.length >= 44) {
          const telemetry = analyzeTurnFluency(t.text, wav);
          nextTurns.push({ ...t, fluency: telemetry });
          sessionChanged = true;
          changedCount++;
          continue;
        }
      }
      nextTurns.push(t);
    }
    nextSessions.push(sessionChanged ? { ...s, turns: nextTurns } : s);
  }

  return { sessions: nextSessions, changedCount };
}

function shortenEdgeText(txt: string, fromStart: boolean): string {
  const words = txt.trim().split(/\s+/);
  if (words.length <= 12) return txt.trim();
  return fromStart ? `${words.slice(0, 12).join(' ')}…` : `…${words.slice(-12).join(' ')}`;
}

export function clusterFluencyBottlenecks(sessions: SpeakSessionRecord[]): FluencyAnalyticsReport {
  const causeStats = new Map<
    PauseRootCause,
    { count: number; totalPauseMs: number; maxPauseMs: number; examples: PauseClusterExample[] }
  >();
  const ensureCause = (c: PauseRootCause) => {
    let entry = causeStats.get(c);
    if (!entry) {
      entry = { count: 0, totalPauseMs: 0, maxPauseMs: 0, examples: [] };
      causeStats.set(c, entry);
    }
    return entry;
  };

  const topicMap = new Map<
    string,
    {
      topicTitle: string;
      mode: 'companion' | 'examiner';
      turnCount: number;
      totalMs: number;
      wpmSum: number;
      wpmCount: number;
      mlrSum: number;
      stalls: number;
      longestPauseMs: number;
      causes: Map<PauseRootCause, number>;
    }
  >();

  let analyzedTurns = 0;
  let analyzedSessions = 0;
  let totalDurationMs = 0;
  let totalStalls = 0;
  let wpmSum = 0;
  let wpmCount = 0;
  let mlrSum = 0;
  let longestPauseMs = 0;
  const trendPoints: Array<{ label: string; wpm: number; mlr: number; stallsPerMin: number }> = [];

  for (const s of sessions) {
    const userTurns = (s.turns || []).filter((t) => t.role === 'user' && t.fluency);
    if (!userTurns.length) continue;
    analyzedSessions++;

    let sDurationMs = 0;
    let sWpmSum = 0;
    let sWpmCnt = 0;
    let sMlrSum = 0;
    let sStalls = 0;

    for (const t of userTurns) {
      const fl = t.fluency!;
      analyzedTurns++;
      totalDurationMs += fl.durationMs;
      sDurationMs += fl.durationMs;
      mlrSum += fl.meanLengthOfRun;
      sMlrSum += fl.meanLengthOfRun;
      if (fl.articulationWpm > 0) {
        wpmSum += fl.articulationWpm;
        wpmCount++;
        sWpmSum += fl.articulationWpm;
        sWpmCnt++;
      }
      if (fl.longestPauseMs > longestPauseMs) longestPauseMs = fl.longestPauseMs;

      const tStalls = fl.hesitationCount + fl.blockCount + fl.filledPauseCount;
      totalStalls += tStalls;
      sStalls += tStalls;

      let topicEntry = topicMap.get(s.topicTitle);
      if (!topicEntry) {
        topicEntry = {
          topicTitle: s.topicTitle,
          mode: s.mode,
          turnCount: 0,
          totalMs: 0,
          wpmSum: 0,
          wpmCount: 0,
          mlrSum: 0,
          stalls: 0,
          longestPauseMs: 0,
          causes: new Map(),
        };
        topicMap.set(s.topicTitle, topicEntry);
      }
      topicEntry.turnCount++;
      topicEntry.totalMs += fl.durationMs;
      if (fl.articulationWpm > 0) {
        topicEntry.wpmSum += fl.articulationWpm;
        topicEntry.wpmCount++;
      }
      topicEntry.mlrSum += fl.meanLengthOfRun;
      topicEntry.stalls += tStalls;
      if (fl.longestPauseMs > topicEntry.longestPauseMs) {
        topicEntry.longestPauseMs = fl.longestPauseMs;
      }

      for (let i = 0; i < fl.segments.length; i++) {
        const seg = fl.segments[i];
        if (seg.kind !== 'hesitation' && seg.kind !== 'block' && seg.kind !== 'filler') continue;
        const cause: PauseRootCause = seg.cause || (seg.kind === 'filler' ? 'filler' : 'lexical');
        const bucket = ensureCause(cause);
        bucket.count++;
        bucket.totalPauseMs += seg.durationMs;
        if (seg.durationMs > bucket.maxPauseMs) bucket.maxPauseMs = seg.durationMs;
        topicEntry.causes.set(cause, (topicEntry.causes.get(cause) || 0) + 1);

        const prevSeg = fl.segments
          .slice(0, i)
          .reverse()
          .find((x) => x.kind === 'speech' && x.text);
        const nextSeg = fl.segments.slice(i + 1).find((x) => x.kind === 'speech' && x.text);
        bucket.examples.push({
          turnId: t.id,
          sessionId: s.id,
          topicTitle: s.topicTitle,
          hasAudio: Boolean(t.hasAudio),
          kind: seg.kind,
          startMs: seg.startMs,
          durationMs: seg.durationMs,
          beforeText: prevSeg?.text ? shortenEdgeText(prevSeg.text, false) : '（起句）',
          marker: seg.kind === 'filler' ? seg.text || 'um' : `${(seg.durationMs / 1000).toFixed(1)}s`,
          afterText: nextSeg?.text ? shortenEdgeText(nextSeg.text, true) : '（句尾）',
        });
      }
    }

    const sMinutes = Math.max(0.2, sDurationMs / 60000);
    trendPoints.push({
      label: new Date(s.timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }),
      wpm: sWpmCnt > 0 ? Math.round(sWpmSum / sWpmCnt) : 0,
      mlr: Number((sMlrSum / userTurns.length).toFixed(1)),
      stallsPerMin: Number((sStalls / sMinutes).toFixed(1)),
    });
  }

  const totalClusterCount = Math.max(
    1,
    Array.from(causeStats.values()).reduce((sum, x) => sum + x.count, 0),
  );
  const clusters: PauseClusterItem[] = Array.from(causeStats.entries())
    .map(([cause, d]) => {
      const seenEx = new Set<string>();
      const topExamples = [...d.examples]
        .sort((a, b) => b.durationMs - a.durationMs)
        .filter((ex) => {
          const key = `${ex.turnId}:${ex.startMs}`;
          if (seenEx.has(key)) return false;
          seenEx.add(key);
          return true;
        })
        .slice(0, 4);
      return {
        cause,
        label: CAUSE_META[cause].label,
        subtitle: CAUSE_META[cause].subtitle,
        count: d.count,
        sharePct: Math.round((d.count / totalClusterCount) * 100),
        avgPauseMs: Math.round(d.totalPauseMs / Math.max(1, d.count)),
        maxPauseMs: d.maxPauseMs,
        examples: topExamples,
      };
    })
    .sort((a, b) => b.count - a.count);

  const hotspots: TopicPauseHotspot[] = Array.from(topicMap.values())
    .map((tp) => {
      const mins = Math.max(0.25, tp.totalMs / 60000);
      let topCause: PauseRootCause = 'lexical';
      let topCount = -1;
      for (const [c, n] of tp.causes.entries()) {
        if (n > topCount) {
          topCount = n;
          topCause = c;
        }
      }
      return {
        topicTitle: tp.topicTitle,
        mode: tp.mode,
        turnCount: tp.turnCount,
        stallPerMin: Number((tp.stalls / mins).toFixed(1)),
        avgWpm: tp.wpmCount > 0 ? Math.round(tp.wpmSum / tp.wpmCount) : 0,
        avgMlr: Number((tp.mlrSum / Math.max(1, tp.turnCount)).toFixed(1)),
        longestPauseMs: tp.longestPauseMs,
        topCause,
      };
    })
    .sort((a, b) => b.stallPerMin - a.stallPerMin || b.longestPauseMs - a.longestPauseMs)
    .slice(0, 6);

  const recommendations: TrainingRecommendation[] = [];
  const topHotspot = hotspots[0];
  for (const cl of clusters.slice(0, 3)) {
    if (cl.cause === 'lexical') {
      recommendations.push({
        id: 'rec-lexical',
        cause: 'lexical',
        title: '语境核心搭配与错词巩固',
        reason: `共有 ${cl.count} 次停顿发生在搜词/搭配提取阶段，平均停顿 ${(cl.avgPauseMs / 1000).toFixed(1)}s。`,
        method: '先进入「单词」刷一遍口语积累与高频错词，再回到对话有意识复用目标短语。',
        targetModule: 'words',
        actionLabel: '去单词巩固',
      });
    } else if (cl.cause === 'structure') {
      recommendations.push({
        id: 'rec-structure',
        cause: 'structure',
        title: '45 秒结构化快速作答训练',
        reason: `开篇与逻辑连接处出现 ${cl.count} 次停顿，主要卡在「观点 → 原因 → 例子」衔接。`,
        method: '用 PREP 四步框架限定 45 秒内说出观点，先用简单连接词保流畅，再做细节扩展。',
        targetModule: 'speak',
        actionLabel: '开启框定训练',
        speakTopicHint: {
          title: topHotspot ? `重练：${topHotspot.topicTitle}` : '结构化流利度专项',
          excerpt: '请在对话中专门练习 3 轮 PREP 结构作答：先用一句话给立场，再用 for instance 接 1 个真实小例子，要求句首停顿不超过 1 秒。',
        },
      });
    } else if (cl.cause === 'syntax') {
      recommendations.push({
        id: 'rec-syntax',
        cause: 'syntax',
        title: '短句连贯与零重复跟读',
        reason: `共捕捉到 ${cl.count} 次句法衔接停顿或自我修正，打断了自然节奏（MLR）。`,
        method: '先去精听原声逐句跟读建立句型肌肉记忆，开口时优先用主谓宾完整短句。',
        targetModule: 'listening',
        actionLabel: '去精听跟读',
      });
    } else if (cl.cause === 'filler') {
      recommendations.push({
        id: 'rec-filler',
        cause: 'filler',
        title: '「静默停顿替代 um/uh」控速练习',
        reason: `检测到 ${cl.count} 处填充词垫音，会稀释表达权威感与考官流利度印象分。`,
        method: '有意识在意群边界停顿 0.4 秒换气思考，取代 um / you know / 嗯 等口癖。',
        targetModule: 'speak',
        actionLabel: '开启专项对话',
        speakTopicHint: {
          title: '零填充词表达训练',
          excerpt: '请对我做一轮节奏训练：每当我回答时故意减少 um / uh，请你给我的流畅度和连续词长（MLR）做即时反馈。',
        },
      });
    }
  }

  if (recommendations.length === 0 && analyzedTurns > 0) {
    recommendations.push({
      id: 'rec-flow-maintain',
      cause: 'topic_pressure',
      title: '维持高压话题连续输出（MLR 进阶）',
      reason: `当前平均连贯词长 ${Number((mlrSum / Math.max(1, analyzedTurns)).toFixed(1))} 词，语流整体稳定。`,
      method: '建议切入 IELTS Part 3 抽象追问或加练跨领域对话，把连续词长稳步推到 12 词以上。',
      targetModule: 'speak',
      actionLabel: '进入高阶对话',
      speakTopicHint: {
        title: 'Part 3 高压追问流利度挑战',
        excerpt: '请用雅思 Part 3 深度追问节奏和我对话，要求我每次回答连续扩展 2–3 个逻辑层次。',
      },
    });
  }

  const totalSpeakingSec = Math.round(totalDurationMs / 1000);
  const totalMins = Math.max(0.25, totalDurationMs / 60000);

  return {
    analyzedTurns,
    analyzedSessions,
    totalSpeakingSec,
    avgWpm: wpmCount > 0 ? Math.round(wpmSum / wpmCount) : 0,
    avgMlr: analyzedTurns > 0 ? Number((mlrSum / analyzedTurns).toFixed(1)) : 0,
    stallsPerMin: analyzedTurns > 0 ? Number((totalStalls / totalMins).toFixed(1)) : 0,
    longestPauseMs,
    clusters,
    hotspots,
    recommendations,
    trendPoints: trendPoints.reverse().slice(-10),
  };
}

export interface FluencyDrillRecord {
  turnId: string;
  cleared: boolean;
  attempts: number;
  bestPauseMs: number;
  bestMlr: number;
  bestWpm: number;
  lastTelemetry?: TurnFluencyTelemetry;
  lastHasAudio?: boolean;
  smoothText?: string;
  smoothPhrase?: string;
  smoothZh?: string;
  updatedAt: number;
}

export function getDrillAudioId(turnId: string): string {
  return `drill:${turnId}`;
}

export interface StallDrillItem {
  turnId: string;
  sessionId: string;
  topicTitle: string;
  hasAudio: boolean;
  originalText: string;
  telemetry: TurnFluencyTelemetry;
  worstPauseMs: number;
  worstStartMs: number;
  stallCount: number;
  primaryCause: PauseRootCause;
  existingSmoothText?: string;
  existingPhrase?: string;
  existingZh?: string;
}

const SHORT_CAUSE_LABELS: Record<PauseRootCause, string> = {
  structure: '思路框架',
  lexical: '选词提取',
  syntax: '句法衔接',
  filler: '填充词',
  topic_pressure: '话题负载',
};

export function getPauseCauseShortLabel(cause: PauseRootCause): string {
  return SHORT_CAUSE_LABELS[cause] || '选词提取';
}

export function extractStallDrillItems(
  sessions: SpeakSessionRecord[],
  limit = 5,
): StallDrillItem[] {
  const candidates: Array<StallDrillItem & { severity: number }> = [];
  const seenText = new Set<string>();

  for (const s of sessions) {
    for (const t of s.turns || []) {
      if (t.role !== 'user' || !t.fluency) continue;
      const fl = t.fluency;
      if (fl.wordCount < 4) continue;
      const stallCount = fl.hesitationCount + fl.blockCount + fl.filledPauseCount;
      if (
        fl.longestPauseMs < 550 &&
        fl.blockCount === 0 &&
        fl.hesitationCount < 2 &&
        fl.filledPauseCount < 2
      ) {
        continue;
      }

      const norm = t.text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
      if (!norm || seenText.has(norm)) continue;
      seenText.add(norm);

      let worstPauseMs = 0;
      let worstStartMs = 0;
      const causeCount = new Map<PauseRootCause, number>();
      for (const seg of fl.segments) {
        if (seg.kind !== 'hesitation' && seg.kind !== 'block' && seg.kind !== 'filler') continue;
        if (seg.durationMs > worstPauseMs) {
          worstPauseMs = seg.durationMs;
          worstStartMs = seg.startMs;
        }
        const c: PauseRootCause = seg.cause || (seg.kind === 'filler' ? 'filler' : 'lexical');
        causeCount.set(c, (causeCount.get(c) || 0) + 1);
      }

      let primaryCause: PauseRootCause = 'lexical';
      let topCnt = -1;
      for (const [c, n] of causeCount.entries()) {
        if (n > topCnt) {
          topCnt = n;
          primaryCause = c;
        }
      }

      const severity =
        fl.longestPauseMs +
        fl.blockCount * 700 +
        fl.hesitationCount * 220 +
        fl.filledPauseCount * 160;

      const firstVocab = t.review?.vocabItems?.[0];
      candidates.push({
        turnId: t.id,
        sessionId: s.id,
        topicTitle: s.topicTitle,
        hasAudio: Boolean(t.hasAudio),
        originalText: t.text,
        telemetry: fl,
        worstPauseMs: worstPauseMs || fl.longestPauseMs,
        worstStartMs,
        stallCount,
        primaryCause,
        existingSmoothText: t.review?.naturalRewrite || undefined,
        existingPhrase: firstVocab?.phrase || undefined,
        existingZh: firstVocab?.zh || undefined,
        severity,
      });
    }
  }

  return candidates
    .sort((a, b) => b.severity - a.severity)
    .slice(0, limit)
    .map(({ severity: _sev, ...item }) => item);
}

const CAUSE_TACTICS: Record<PauseRootCause, string> = {
  lexical:
    'Lexical retrieval bottleneck: Naturally weave crisp everyday collocations and phrases related to what they are trying to express into your own reply, and follow up on the same topic angle so they can comfortably reuse the wording without feeling tested.',
  structure:
    'Planning & framing bottleneck: Ask focused single-angle questions with gentle built-in scaffolding (for instance offering two natural angles or inviting "what is one quick example?") so they can start speaking immediately in a 1-point + 1-example rhythm.',
  syntax:
    'Syntax & self-repair bottleneck: Keep your own sentences clean and rhythmic (8–14 words per clause), gently recast any tangled or self-repaired structure in passing without correcting, subtly nudging shorter complete clauses.',
  filler:
    'Filler-word habit: Model calm phrasing and occasionally invite crisp gut-reaction answers ("give me your instant take in one line") to encourage clean short pauses instead of um/uh padding.',
  topic_pressure:
    'High-pressure topic load: Break complex topics down into concrete personal experiences first before asking an abstract "why", letting their speaking confidence stabilize.',
};

export function buildAdaptiveFluencyCoachingPrompt(
  sessions: SpeakSessionRecord[],
  latestUserTurn?: SpeakTurn | null,
  drills?: Record<string, FluencyDrillRecord>,
): string {
  const report = clusterFluencyBottlenecks(sessions);
  const curFl = latestUserTurn?.fluency;
  const drillList = drills ? Object.values(drills) : [];
  if (report.analyzedTurns === 0 && !curFl && drillList.length === 0) return '';

  const lines: string[] = [];
  if (report.analyzedTurns > 0) {
    const topCauses = report.clusters
      .slice(0, 2)
      .map((c) => `${c.cause} (${c.sharePct}%, avg ${(c.avgPauseMs / 1000).toFixed(1)}s)`);
    const topTopics = report.hotspots.slice(0, 2).map((h) => `"${h.topicTitle}" (${h.stallPerMin} stalls/min)`);
    lines.push(
      `- Observed profile across ${report.analyzedTurns} spoken turns: ~${report.avgWpm || '—'} WPM, average fluent run ${report.avgMlr} words before pausing, ${report.stallsPerMin} stalls/min.`,
    );
    if (topCauses.length) {
      lines.push(`- Primary pause bottlenecks: ${topCauses.join('; ')}.`);
    }
    if (topTopics.length) {
      lines.push(`- High-friction topics: ${topTopics.join('; ')} — revisit related angles organically during casual chat until their flow loosens up.`);
    }
    for (const c of report.clusters.slice(0, 2)) {
      lines.push(`- Tactic (${c.cause}): ${CAUSE_TACTICS[c.cause]}`);
    }
  }

  if (drillList.length > 0) {
    const drillFocus = drillList
      .sort((a, b) => (a.cleared === b.cleared ? b.updatedAt - a.updatedAt : a.cleared ? 1 : -1))
      .map((d) => d.smoothPhrase || d.smoothText)
      .filter((x): x is string => Boolean(x && x.trim().length > 0))
      .slice(0, 3);
    if (drillFocus.length > 0) {
      lines.push(
        `- Target smooth expressions from recent stall drills (re-use naturally in context so they stick): ${drillFocus.join(' | ')}`,
      );
    }
  }

  if (curFl && (curFl.blockCount >= 1 || curFl.longestPauseMs >= 1300 || curFl.hesitationCount >= 2)) {
    const segCauses = curFl.segments
      .filter((s) => (s.kind === 'block' || s.kind === 'hesitation' || s.kind === 'filler') && s.cause)
      .map((s) => s.cause!);
    const domCause: PauseRootCause = segCauses[0] || 'lexical';
    const maxSec = (curFl.longestPauseMs / 1000).toFixed(1);
    lines.push(
      `- Live signal on the turn they just spoke: noticeable pause (up to ${maxSec}s, MLR ${curFl.meanLengthOfRun} words, likely ${domCause}). Validate warmly, subtly supply natural idiomatic phrasing for what they reached for, and ask an easy follow-up so momentum recovers smoothly.`,
    );
  }

  if (!lines.length) return '';
  return [
    '\nSilent Adaptive Fluency Coaching Plan (INTERNAL ONLY — NEVER announce these metrics, NEVER say you detected a pause, and NEVER sound like a teacher; weave these adjustments invisibly into warm friend-like conversation):',
    ...lines,
  ].join('\n');
}
