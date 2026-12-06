# Changelog

## 0.5.8 — 2026-12-06

- 口语复盘重说录音持久化并支持点击节奏条任意位置精确跳听，修复重说记录重启后丢失问题；悬停节奏条改用下方上下文卡片直出卡点前后词，取消遮挡标题的悬浮文字气泡


## 0.5.7 — 2026-12-04

- 「学习日历」改用格内比例色块（高度表总时长、横向分段表精听/单词/口语占比）直出并取消易截断的长文悬浮气泡；「今日错词待巩固」悬浮提醒收窄至仅在主页显示，不遮挡各学习页底部控件


## 0.5.6 — 2026-12-01

- 设置架构精简为「账号 | 模型 | 通用 | 社区」：前端隐藏「云端服务 / 云端语音」并保留账号系统与学习记录云同步，默认走内置 Kokoro + Whisper 与用户自配置模型/流式语音转写


## 0.5.5 — 2026-12-01

- 新增客户端流式语音转写（腾讯云/Deepgram/Soniox）设置与 WebSocket CSP 放行、腾讯云每月 5 小时免费额度提示与 3 步图文配置指南、流式优先自动回退本地 Whisper，内置月度「学习日历」


## 0.5.4 — 2026-12-01

- 接入原生 Silero VAD v5、全应用图标化与按钮往返修复、播客系统代理直连、听写原生音频播放与5档倍速切换、数字逐位念法与缩写判分


## 0.5.3 — 2026-11-27

- 极简图标化界面、我的上传独立仓库、拖拽导入与字幕行内精校、Tab 重播直入听写、全面安全加固与纯 Edge 神经语音


## 0.4.0 — 2026-10-23

- Add a local material library with one-click dictation and per-material progress/favorites.
- Align transcript words to audio, then validate local Qwen LLM sentence boundaries; preserve full stops and fall back explicitly when needed.
- Add Option/Alt + Space to pause/resume, Option/Alt + arrows to navigate, and Command/Ctrl + Enter to submit.
- Keep previous dictation data when resegmenting; carry over exact sentence matches.
- Release unused audio buffers when switching materials.


## 0.3.1 — 2026-10-23

- Switch the app, dictation waveforms and flashcards to a blue-black theme while preserving the classic workspace layout.


## 0.3.0 — 2026-10-23

- Bundle offline Whisper transcription with silence splitting, progress and cancellation.
- Add sentence dictation, looping, hints, word-level grading, correction and SRT import/export.
- Rework dictation into a classic green dual-waveform workspace with sentence table and word sidebar.
- Restore the displayed playback rate when returning from dictation to the audio player.
- Add sentence/word favorites and audio flashcards with notes, review counts and mastery filtering.
- Persist dictation and cards in local cache and self-contained projects.
- Extend browser coverage for dictation, favorites and saved review state.


## 0.2.1 — 2026-10-23

- Detect macOS cloud placeholders before attempting audio reads.
- Show import stages and actionable decode errors.
- Expand file picker filters and handle uppercase extensions.
- Retain imported audio bytes for saving, avoiding a second dependency on the source file.
- Add regression coverage for cloud placeholder errors followed by successful import.

## 0.2.0 — 2026-10-23

- Add A–B repeat, 0.5–2× playback and Space / Esc / [ / ] shortcuts.
- Keep playback position consistent when changing speed.
- Reset to 1× when recording to preserve track alignment.
- Extend smoke tests to cover looping, half-speed and keyboard playback.
- Playback rate currently changes pitch; pitch-preserving playback is not implemented.

## 0.1.1 — 2026-10-23

- Build an Apple Silicon macOS application from the MIT community prototype.
- Use a distinct community bundle identifier and `.abmac` project format.
- Embed original audio and recordings in project files for reopening.
- Fix playback seeking, muted track updates, recording stop behavior and waveform lifecycle errors.
- Add Chinese controls and visible error messages.
- Add browser smoke tests with mocked file IPC and synthetic microphone input.

Known limits: no official Aboboo courseware or account support; real microphone validation remains pending.
