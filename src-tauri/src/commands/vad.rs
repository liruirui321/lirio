#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
mod native {
    use super::super::kokoro::shared_ort_env;
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use ort::session::{builder::GraphOptimizationLevel, Session};
    use ort::value::Tensor;
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};
    use tauri::Manager;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    use tauri_plugin_fs::FsExt;

    const WINDOW_SAMPLES: usize = 512;
    const CONTEXT_SAMPLES: usize = 64;
    const INPUT_SAMPLES: usize = CONTEXT_SAMPLES + WINDOW_SAMPLES;
    const STATE_ELEMENTS: usize = 2 * 1 * 128;
    const SAMPLE_RATE: i64 = 16_000;

    pub(crate) struct SileroVadEngine {
        session: Session,
        state: Vec<f32>,
        context: [f32; CONTEXT_SAMPLES],
        pending: Vec<f32>,
        last_prob: f32,
    }

    static ENGINE: OnceLock<Mutex<Option<SileroVadEngine>>> = OnceLock::new();

    impl SileroVadEngine {
        fn new(session: Session) -> Self {
            Self {
                session,
                state: vec![0.0f32; STATE_ELEMENTS],
                context: [0.0f32; CONTEXT_SAMPLES],
                pending: Vec::with_capacity(2048),
                last_prob: 0.0,
            }
        }

        pub(crate) fn reset(&mut self) {
            self.state.fill(0.0);
            self.context.fill(0.0);
            self.pending.clear();
            self.last_prob = 0.0;
        }

        pub(crate) fn process_samples(&mut self, samples: &[f32]) -> Result<f32, String> {
            self.pending.extend_from_slice(samples);
            if self.pending.len() < WINDOW_SAMPLES {
                return Ok(self.last_prob);
            }

            let mut max_prob = 0.0f32;
            let total = self.pending.len();
            let full_frames = total / WINDOW_SAMPLES;
            for f_idx in 0..full_frames {
                let start = f_idx * WINDOW_SAMPLES;
                let frame = &self.pending[start..start + WINDOW_SAMPLES];

                let mut input_buf = Vec::with_capacity(INPUT_SAMPLES);
                input_buf.extend_from_slice(&self.context);
                input_buf.extend_from_slice(frame);

                let input_tensor = Tensor::from_array(([1usize, INPUT_SAMPLES], input_buf))
                    .map_err(|e| format!("构建 Silero VAD 输入张量失败：{e}"))?;
                let state_tensor = Tensor::from_array(([2usize, 1usize, 128usize], self.state.clone()))
                    .map_err(|e| format!("构建 Silero VAD 状态张量失败：{e}"))?;
                let sr_tensor = Tensor::from_array(([] as [usize; 0], vec![SAMPLE_RATE]))
                    .map_err(|e| format!("构建 Silero VAD 采样率张量失败：{e}"))?;

                let outputs = self
                    .session
                    .run(ort::inputs![
                        "input" => input_tensor,
                        "state" => state_tensor,
                        "sr" => sr_tensor
                    ])
                    .map_err(|e| format!("Silero VAD 推理失败：{e}"))?;

                let (_out_shape, out_vals) = outputs[0]
                    .try_extract_tensor::<f32>()
                    .map_err(|e| format!("提取 Silero VAD 输出概率失败：{e}"))?;
                let prob = out_vals.first().copied().unwrap_or(0.0).clamp(0.0, 1.0);
                if prob > max_prob {
                    max_prob = prob;
                }
                self.last_prob = prob;

                let (_st_shape, st_vals) = outputs[1]
                    .try_extract_tensor::<f32>()
                    .map_err(|e| format!("提取 Silero VAD 状态失败：{e}"))?;
                if st_vals.len() == STATE_ELEMENTS {
                    self.state.copy_from_slice(st_vals);
                }
                self.context
                    .copy_from_slice(&frame[WINDOW_SAMPLES - CONTEXT_SAMPLES..]);
            }

            let consumed = full_frames * WINDOW_SAMPLES;
            if consumed > 0 {
                self.pending.drain(..consumed);
            }
            Ok(max_prob)
        }

        pub(crate) fn process_pcm16_le(&mut self, pcm_bytes: &[u8]) -> Result<f32, String> {
            let sample_count = pcm_bytes.len() / 2;
            let mut samples = Vec::with_capacity(sample_count);
            for chunk in pcm_bytes.chunks_exact(2) {
                let s = i16::from_le_bytes([chunk[0], chunk[1]]);
                samples.push(s as f32 / 32768.0);
            }
            self.process_samples(&samples)
        }
    }

    pub(crate) fn build_session_from_file(model_path: &Path) -> Result<Session, String> {
        Session::builder(shared_ort_env()?)
            .map_err(|e| format!("创建 Silero VAD ONNX 会话失败：{e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("配置 Silero VAD 优化失败：{e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("配置 Silero VAD 线程失败：{e}"))?
            .commit_from_file(model_path)
            .map_err(|e| format!("加载 Silero VAD 模型失败：{e}"))
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    fn build_session_from_memory(bytes: &[u8]) -> Result<Session, String> {
        Session::builder(shared_ort_env()?)
            .map_err(|e| format!("创建 Silero VAD ONNX 会话失败：{e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("配置 Silero VAD 优化失败：{e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("配置 Silero VAD 线程失败：{e}"))?
            .commit_from_memory(bytes)
            .map_err(|e| format!("加载内存 Silero VAD 模型失败：{e}"))
    }

    fn find_desktop_model(app: &tauri::AppHandle) -> Option<PathBuf> {
        if let Ok(res_dir) = app.path().resource_dir() {
            let p = res_dir.join("resources").join("vad").join("silero_vad.onnx");
            if p.is_file() {
                return Some(p);
            }
        }
        let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("vad")
            .join("silero_vad.onnx");
        if dev_path.is_file() {
            return Some(dev_path);
        }
        if let Ok(data_dir) = app.path().app_data_dir() {
            let p = data_dir.join("vad").join("silero_vad.onnx");
            if p.is_file() {
                return Some(p);
            }
        }
        None
    }

    fn ensure_engine(app: &tauri::AppHandle) -> Result<bool, String> {
        let lock = ENGINE.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|_| "Silero VAD 引擎锁异常".to_string())?;
        if guard.is_none() {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let session = {
                let Some(path) = find_desktop_model(app) else {
                    return Ok(false);
                };
                build_session_from_file(&path)?
            };
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let session = {
                let res_dir = app
                    .path()
                    .resource_dir()
                    .map_err(|e| format!("无法获取资源目录：{e}"))?;
                let model_path = res_dir.join("resources").join("vad").join("silero_vad.onnx");
                let Ok(bytes) = app.fs().read(model_path) else {
                    return Ok(false);
                };
                build_session_from_memory(&bytes)?
            };
            *guard = Some(SileroVadEngine::new(session));
        }
        Ok(true)
    }

    pub fn reset(app: &tauri::AppHandle) -> Result<bool, String> {
        if !ensure_engine(app)? {
            return Ok(false);
        }
        let lock = ENGINE.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|_| "Silero VAD 引擎锁异常".to_string())?;
        if let Some(engine) = guard.as_mut() {
            engine.reset();
            return Ok(true);
        }
        Ok(false)
    }

    pub fn process(app: &tauri::AppHandle, pcm_base64: &str) -> Result<f32, String> {
        if !ensure_engine(app)? {
            return Err("Silero VAD 模型未就绪".into());
        }
        let pcm_bytes = STANDARD
            .decode(pcm_base64.trim())
            .map_err(|e| format!("解码音频分片失败：{e}"))?;
        let lock = ENGINE.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|_| "Silero VAD 引擎锁异常".to_string())?;
        let engine = guard
            .as_mut()
            .ok_or_else(|| "Silero VAD 引擎未初始化".to_string())?;
        engine.process_pcm16_le(&pcm_bytes)
    }

    #[cfg(test)]
    pub(crate) fn test_engine_from_path(path: &Path) -> Result<SileroVadEngine, String> {
        Ok(SileroVadEngine::new(build_session_from_file(path)?))
    }
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
#[tauri::command]
pub async fn silero_vad_reset(app: tauri::AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || native::reset(&app))
        .await
        .map_err(|e| format!("重置 Silero VAD 失败：{e}"))?
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
#[tauri::command]
pub async fn silero_vad_process(app: tauri::AppHandle, pcm_base64: String) -> Result<f32, String> {
    tauri::async_runtime::spawn_blocking(move || native::process(&app, &pcm_base64))
        .await
        .map_err(|e| format!("执行 Silero VAD 推理失败：{e}"))?
}

#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
#[tauri::command]
pub async fn silero_vad_reset(_app: tauri::AppHandle) -> Result<bool, String> {
    Ok(false)
}

#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
#[tauri::command]
pub async fn silero_vad_process(_app: tauri::AppHandle, _pcm_base64: String) -> Result<f32, String> {
    Err("Intel Mac fallback to RMS VAD".into())
}

#[cfg(all(test, not(all(target_os = "macos", target_arch = "x86_64"))))]
mod tests {
    use super::native::test_engine_from_path;
    use std::path::PathBuf;
    use std::time::Instant;

    #[test]
    fn silero_vad_detects_silence_and_reset_cleanly() {
        let model_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("vad")
            .join("silero_vad.onnx");
        assert!(model_path.is_file(), "missing {:?}", model_path);

        let t0 = Instant::now();
        let mut engine = test_engine_from_path(&model_path).expect("load silero_vad.onnx");
        let load_ms = t0.elapsed().as_millis();

        let silence = vec![0.0f32; 16_000];
        let t1 = Instant::now();
        let silence_prob = engine.process_samples(&silence).expect("infer silence");
        let infer_ms = t1.elapsed().as_millis();
        println!("[silero-vad-bench] load_ms={load_ms} 1s_infer_ms={infer_ms} silence_prob={silence_prob:.4}");
        assert!(
            silence_prob < 0.05,
            "expected silence prob < 0.05, got {silence_prob}"
        );

        engine.reset();
        let silence_pcm = vec![0u8; 512 * 2];
        let pcm_prob = engine.process_pcm16_le(&silence_pcm).expect("infer pcm16 silence");
        assert!(pcm_prob < 0.05, "expected pcm silence prob < 0.05, got {pcm_prob}");
    }

    #[test]
    fn silero_vad_detects_kokoro_speech_above_threshold() {
        let vad_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("vad")
            .join("silero_vad.onnx");
        let tts_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("tts");
        if !tts_dir.join("kokoro-v1.0.int8.onnx").is_file() {
            return;
        }

        let mut kokoro = crate::commands::kokoro::test_init_from_dir(&tts_dir).expect("kokoro init");
        let wav_24k = crate::commands::kokoro::test_infer_english(
            &mut kokoro,
            "Hello there, let us talk about your favorite coffee shop today.",
        );
        // Downsample 24k -> 16k via linear interpolation
        let out_len = (wav_24k.len() * 2) / 3;
        let mut wav_16k = Vec::with_capacity(out_len);
        for i in 0..out_len {
            let pos = (i as f64) * 1.5;
            let idx = (pos.floor() as usize).min(wav_24k.len().saturating_sub(1));
            let next = (idx + 1).min(wav_24k.len().saturating_sub(1));
            let frac = (pos - idx as f64) as f32;
            wav_16k.push(wav_24k[idx] + (wav_24k[next] - wav_24k[idx]) * frac);
        }

        let mut vad = test_engine_from_path(&vad_path).expect("load silero");
        let speech_prob = vad.process_samples(&wav_16k).expect("infer speech");
        println!("[silero-vad-speech] max_prob={speech_prob:.4}");
        assert!(
            speech_prob > 0.50,
            "expected speech prob > 0.50, got {speech_prob}"
        );
    }
}
