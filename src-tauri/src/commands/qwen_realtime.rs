use std::net::TcpStream;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;
use tungstenite::client::IntoClientRequest;
use tungstenite::http::HeaderValue;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{connect, Message};

#[derive(serde::Deserialize)]
pub struct QwenHistoryTurn {
    pub role: String,
    pub text: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(tag = "type")]
enum QwenRtEvent {
    #[serde(rename = "ready")]
    Ready,
    #[serde(rename = "audio")]
    Audio { pcm_base64: String },
    #[serde(rename = "assistant_delta")]
    AssistantDelta { delta: String },
    #[serde(rename = "user_text")]
    UserText { text: String },
    #[serde(rename = "turn_complete")]
    TurnComplete { cancelled: bool, failed: bool },
    #[serde(rename = "error")]
    Error { message: String },
    #[serde(rename = "closed")]
    Closed,
}

struct ActiveQwenSession {
    gen: u64,
    tx: Sender<Option<String>>,
}

static ACTIVE_SESSION: OnceLock<Mutex<Option<ActiveQwenSession>>> = OnceLock::new();
static SESSION_GEN: AtomicU64 = AtomicU64::new(1);

fn set_read_timeout(stream: &MaybeTlsStream<TcpStream>, dur: Option<Duration>) {
    match stream {
        MaybeTlsStream::Plain(s) => {
            let _ = s.set_read_timeout(dur);
        }
        MaybeTlsStream::Rustls(s) => {
            let _ = s.sock.set_read_timeout(dur);
        }
        _ => {}
    }
}

fn close_existing_session() {
    let lock = ACTIVE_SESSION.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        if let Some(prev) = guard.take() {
            let _ = prev.tx.send(None);
        }
    }
}

fn send_to_active(frames: Vec<String>) -> Result<(), String> {
    let lock = ACTIVE_SESSION.get_or_init(|| Mutex::new(None));
    let guard = lock.lock().map_err(|_| "实时语音会话锁异常".to_string())?;
    let Some(sess) = guard.as_ref() else {
        return Err("实时语音尚未连接".into());
    };
    for frame in frames {
        sess.tx
            .send(Some(frame))
            .map_err(|_| "实时语音连接已关闭".to_string())?;
    }
    Ok(())
}

fn handle_server_text(app: &tauri::AppHandle, text: &str) -> bool {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(text) else {
        return true;
    };
    let kind = root.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "session.created" | "session.updated" => {
            let _ = app.emit("qwen-rt-event", QwenRtEvent::Ready);
        }
        "response.audio.delta" => {
            if let Some(delta) = root.get("delta").and_then(|v| v.as_str()) {
                if !delta.is_empty() {
                    let _ = app.emit(
                        "qwen-rt-event",
                        QwenRtEvent::Audio {
                            pcm_base64: delta.to_string(),
                        },
                    );
                }
            }
        }
        "response.audio_transcript.delta" => {
            if let Some(delta) = root.get("delta").and_then(|v| v.as_str()) {
                if !delta.is_empty() {
                    let _ = app.emit(
                        "qwen-rt-event",
                        QwenRtEvent::AssistantDelta {
                            delta: delta.to_string(),
                        },
                    );
                }
            }
        }
        "conversation.item.input_audio_transcription.completed" => {
            if let Some(tr) = root.get("transcript").and_then(|v| v.as_str()) {
                let _ = app.emit(
                    "qwen-rt-event",
                    QwenRtEvent::UserText {
                        text: tr.to_string(),
                    },
                );
            }
        }
        "response.done" => {
            let status = root
                .get("response")
                .and_then(|r| r.get("status"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            let _ = app.emit(
                "qwen-rt-event",
                QwenRtEvent::TurnComplete {
                    cancelled: status == "cancelled",
                    failed: status == "failed",
                },
            );
        }
        "error" => {
            let err = root.get("error");
            let param = err.and_then(|e| e.get("param")).and_then(|v| v.as_str()).unwrap_or("");
            let message = err
                .and_then(|e| e.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if param == "response.cancel" || message.to_ascii_lowercase().contains("no active response") {
                return true;
            }
            let code = err
                .and_then(|e| e.get("code"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let friendly = if matches!(code.as_str(), "arrearage" | "insufficient_quota" | "quotaexceeded") {
                "端到端实时语音账号额度不足。"
            } else if matches!(code.as_str(), "invalidapikey" | "unauthorized") {
                "百炼 API Key 无效或未开通实时语音权限。"
            } else if matches!(code.as_str(), "throttling" | "throttling.ratequota" | "limit_exceeded") {
                "实时语音当前并发繁忙，请稍候再试。"
            } else {
                "实时语音连接异常，将自动回退标准模式。"
            };
            let _ = app.emit(
                "qwen-rt-event",
                QwenRtEvent::Error {
                    message: friendly.to_string(),
                },
            );
        }
        _ => {}
    }
    true
}

#[tauri::command]
pub async fn qwen_rt_connect(
    app: tauri::AppHandle,
    api_key: String,
    model: String,
    voice: String,
    instructions: String,
    history: Vec<QwenHistoryTurn>,
) -> Result<bool, String> {
    let key = api_key.trim().to_string();
    if key.is_empty() {
        return Err("请先配置阿里云百炼 API Key。".into());
    }
    let clean_model = if model.trim().is_empty() {
        "qwen-audio-3.1-realtime-flash".to_string()
    } else {
        model.trim().to_string()
    };
    let clean_voice = if voice.trim().is_empty() {
        "Cherry".to_string()
    } else {
        voice.trim().to_string()
    };

    close_existing_session();
    let gen = SESSION_GEN.fetch_add(1, Ordering::SeqCst);
    let (tx, rx): (Sender<Option<String>>, Receiver<Option<String>>) = mpsc::channel();
    {
        let lock = ACTIVE_SESSION.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|_| "实时语音锁异常".to_string())?;
        *guard = Some(ActiveQwenSession {
            gen,
            tx: tx.clone(),
        });
    }

    let url = format!("wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model={clean_model}");
    tauri::async_runtime::spawn_blocking(move || {
        let mut req = match url.as_str().into_client_request() {
            Ok(r) => r,
            Err(e) => {
                let _ = app.emit("qwen-rt-event", QwenRtEvent::Error { message: format!("构造连接失败：{e}") });
                return;
            }
        };
        let auth_val = match HeaderValue::from_str(&format!("Bearer {key}")) {
            Ok(v) => v,
            Err(_) => {
                let _ = app.emit("qwen-rt-event", QwenRtEvent::Error { message: "百炼 API Key 格式无效。".into() });
                return;
            }
        };
        req.headers_mut().insert("Authorization", auth_val);

        let (mut socket, _) = match connect(req) {
            Ok(pair) => pair,
            Err(e) => {
                let _ = app.emit("qwen-rt-event", QwenRtEvent::Error { message: format!("无法连接实时语音：{e}") });
                let _ = app.emit("qwen-rt-event", QwenRtEvent::Closed);
                return;
            }
        };

        set_read_timeout(socket.get_ref(), Some(Duration::from_millis(25)));

        let session_update = serde_json::json!({
            "type": "session.update",
            "session": {
                "modalities": ["text", "audio"],
                "instructions": instructions,
                "voice": clean_voice,
                "input_audio_format": "pcm16",
                "output_audio_format": "pcm16",
                "input_audio_transcription": { "model": "gummy-realtime-v1" },
                "turn_detection": serde_json::Value::Null
            }
        });
        if socket.send(Message::Text(session_update.to_string())).is_err() {
            let _ = app.emit("qwen-rt-event", QwenRtEvent::Closed);
            return;
        }

        for turn in history.into_iter().rev().take(12).collect::<Vec<_>>().into_iter().rev() {
            let role = if turn.role == "assistant" { "assistant" } else { "user" };
            let content_type = if role == "assistant" { "text" } else { "input_text" };
            let item = serde_json::json!({
                "type": "conversation.item.create",
                "item": {
                    "type": "message",
                    "role": role,
                    "content": [{ "type": content_type, "text": turn.text }]
                }
            });
            if socket.send(Message::Text(item.to_string())).is_err() {
                break;
            }
        }

        'io: loop {
            loop {
                match rx.try_recv() {
                    Ok(Some(payload)) => {
                        if socket.send(Message::Text(payload)).is_err() {
                            break 'io;
                        }
                    }
                    Ok(None) | Err(TryRecvError::Disconnected) => {
                        let _ = socket.close(None);
                        break 'io;
                    }
                    Err(TryRecvError::Empty) => break,
                }
            }

            match socket.read() {
                Ok(Message::Text(txt)) => {
                    if !handle_server_text(&app, &txt) {
                        break 'io;
                    }
                }
                Ok(Message::Close(_)) => break 'io,
                Ok(Message::Ping(p)) => {
                    let _ = socket.send(Message::Pong(p));
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break 'io,
            }
        }

        if let Some(lock) = ACTIVE_SESSION.get() {
            if let Ok(mut guard) = lock.lock() {
                if guard.as_ref().map(|s| s.gen) == Some(gen) {
                    *guard = None;
                }
            }
        }
        let _ = app.emit("qwen-rt-event", QwenRtEvent::Closed);
    });

    Ok(true)
}

#[tauri::command]
pub async fn qwen_rt_append_audio(pcm_base64: String) -> Result<(), String> {
    let payload = serde_json::json!({
        "type": "input_audio_buffer.append",
        "audio": pcm_base64
    })
    .to_string();
    send_to_active(vec![payload])
}

#[tauri::command]
pub async fn qwen_rt_commit() -> Result<(), String> {
    let commit = serde_json::json!({ "type": "input_audio_buffer.commit" }).to_string();
    let create = serde_json::json!({ "type": "response.create" }).to_string();
    send_to_active(vec![commit, create])
}

#[tauri::command]
pub async fn qwen_rt_cancel() -> Result<(), String> {
    let clear = serde_json::json!({ "type": "input_audio_buffer.clear" }).to_string();
    let cancel = serde_json::json!({ "type": "response.cancel" }).to_string();
    let _ = send_to_active(vec![clear, cancel]);
    Ok(())
}

#[tauri::command]
pub async fn qwen_rt_disconnect() -> Result<(), String> {
    close_existing_session();
    Ok(())
}
