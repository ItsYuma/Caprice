use std::sync::OnceLock;
use std::time::Duration;

pub(super) const STT_DEADLINE_MS: u64 = 180_000;
pub(super) const TTS_DEADLINE_MS: u64 = 60_000;
pub(super) const MAX_RECORDING_SECS: u64 = 180;
pub(super) const REPLY_BYTES: usize = 8 * 1024 * 1024;
pub(super) const TRANSCRIPT_BYTES: usize = 1024 * 1024;

pub(super) fn recording_samples(rate: u32) -> usize {
    usize::try_from(u64::from(rate).saturating_mul(MAX_RECORDING_SECS)).unwrap_or(usize::MAX)
}

pub(super) fn stream_samples() -> usize {
    usize::try_from(16_000u64.saturating_mul(MAX_RECORDING_SECS)).unwrap_or(usize::MAX)
}

pub(super) fn stt_deadline() -> Result<Duration, String> {
    duration_ms("CAPRICE_STT_DEADLINE_MS", STT_DEADLINE_MS)
}

pub(super) fn tts_deadline() -> Result<Duration, String> {
    duration_ms("CAPRICE_TTS_DEADLINE_MS", TTS_DEADLINE_MS)
}

pub(super) fn duration_ms(name: &str, default_ms: u64) -> Result<Duration, String> {
    crate::settings::duration_ms(name, default_ms).map(|(deadline, _)| deadline)
}

pub(super) fn http_client() -> Result<reqwest::Client, String> {
    static SHARED: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    SHARED
        .get_or_init(|| {
            reqwest::Client::builder()
                .build()
                .map_err(|err| err.to_string())
        })
        .clone()
}

pub(super) async fn read_body(
    mut response: reqwest::Response,
    limit: usize,
    show: impl Fn(reqwest::Error) -> String,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err("speech reply is too large".to_string());
    }

    let mut body = Vec::new();

    while let Some(chunk) = response.chunk().await.map_err(&show)? {
        if body.len().saturating_add(chunk.len()) > limit {
            return Err("speech reply is too large".to_string());
        }

        body.extend_from_slice(&chunk);
    }

    Ok(body)
}

#[cfg(test)]
#[path = "limit_test.rs"]
mod tests;
