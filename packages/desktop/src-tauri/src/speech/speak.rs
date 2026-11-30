use base64::engine::general_purpose::STANDARD;
use base64::Engine;

use super::limit::{http_client, read_body, tts_deadline, REPLY_BYTES};
use super::reply;

fn encode_audio(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        String::new()
    } else {
        STANDARD.encode(bytes)
    }
}

#[tauri::command]
pub(crate) async fn speech_speak(
    state: tauri::State<'_, super::ReplyState>,
    text: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    let bytes = reply::perform(&state, text).await?;
    Ok(encode_audio(&bytes))
}

#[tauri::command]
pub(crate) fn speech_credit() -> Result<String, String> {
    reply::credit()
}

pub(super) async fn post(text: String) -> Result<Vec<u8>, String> {
    let url = match crate::settings::tts_url() {
        url if !url.is_empty() => url,
        _ => return Err("speech is not configured".to_string()),
    };
    let model = match crate::settings::tts_model() {
        model if !model.is_empty() => model,
        _ => return Err("CAPRICE_TTS_MODEL is not set".to_string()),
    };
    let voice = crate::settings::tts_voice();
    let api_key = crate::settings::tts_api_key();
    let mut payload = serde_json::json!({
        "model": model,
        "input": text,
    });
    if !voice.is_empty() {
        payload["voice"] = serde_json::Value::String(voice);
    }

    let deadline = tts_deadline()?;
    let client = http_client()?;
    let mut request = client
        .post(url)
        .timeout(deadline)
        .header("content-type", "application/json")
        .body(payload.to_string());
    if !api_key.is_empty() {
        request = request.header("authorization", format!("Bearer {api_key}"));
    }

    let response = request.send().await.map_err(show_http)?;
    let status = response.status();
    let bytes = read_body(response, REPLY_BYTES, show_http).await?;
    if !status.is_success() {
        return Err(format!("speech request failed: {}", status.as_u16()));
    }
    Ok(bytes)
}

fn show_http(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "speech reply timed out".to_string()
    } else {
        err.to_string()
    }
}

#[cfg(test)]
#[path = "speak_test.rs"]
mod tests;
