mod buffered;
mod capture;
mod feed;
mod http_stt;
mod limit;
mod pcm;
mod reply;
pub(crate) mod speak;
#[cfg(test)]
mod test_support;
mod unified;
mod vad;

pub(crate) use http_stt::post_clip;
pub(crate) use reply::speech_reply_cancel;
pub(crate) use reply::ReplyState;

use std::mem;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use capture::Recording;
use feed::Feeder;
use http_stt::SttClip;
use limit::stt_deadline;
use tauri::Emitter;
use unified::UnifiedEngine;
use vad::{frame_samples, Endpoint};

use crate::talk_keys::TALK_RELEASE;

#[derive(Clone)]
pub(crate) struct SpeechState {
    shared: Arc<SpeechShared>,
}

struct SpeechShared {
    mic: Mutex<MicState>,
    engine: Mutex<Option<LoadedModel>>,
    generation: AtomicU64,
}

struct LoadedModel {
    path: std::path::PathBuf,
    engine: Arc<UnifiedEngine>,
}

enum MicState {
    Idle,
    Cancelled,
    Live(Box<LiveListen>),
}

enum ListenMode {
    Parakeet {
        feeder: Feeder,
        engine: Arc<UnifiedEngine>,
    },
    Http {
        url: String,
        model: String,
    },
}

struct LiveListen {
    recording: Recording,
    stop: Arc<AtomicBool>,
    watch: Option<JoinHandle<()>>,
    mode: ListenMode,
    ticket: u64,
}

impl Drop for LiveListen {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(watch) = self.watch.take() {
            let _ = watch.join();
        }
    }
}

#[derive(Debug)]
pub(crate) enum ListenStop {
    Text(String),
    Http(SttClip),
}

impl SpeechState {
    pub(crate) fn new() -> Self {
        Self {
            shared: Arc::new(SpeechShared {
                mic: Mutex::new(MicState::Idle),
                engine: Mutex::new(None),
                generation: AtomicU64::new(0),
            }),
        }
    }
}

pub(crate) fn speech_listen_start(
    app: &tauri::AppHandle,
    state: &SpeechState,
) -> Result<(), String> {
    let _ = stt_deadline()?;
    let choice = stt_choice()?;
    let vad_mode = crate::settings::recording_mode() == "vad";
    let sensitivity = f32::from(crate::settings::vad_sensitivity());
    let ticket = state.shared.generation.load(Ordering::Acquire);
    let opened = capture::open_input()?;
    if state.shared.generation.load(Ordering::Acquire) != ticket {
        drop(opened);
        return Err("listening cancelled".to_string());
    }
    let mode = match choice {
        SttChoice::Parakeet(path) => {
            let engine = engine_for(state, &path)?;
            engine.reset();
            if state.shared.generation.load(Ordering::Acquire) != ticket {
                drop(opened);
                return Err("listening cancelled".to_string());
            }
            ListenMode::Parakeet {
                feeder: Feeder::start(
                    &state.shared,
                    Arc::clone(&engine),
                    Arc::clone(&opened.captured),
                    opened.sample_rate,
                    ticket,
                ),
                engine,
            }
        }
        SttChoice::Http { url, model } => ListenMode::Http { url, model },
    };
    if state.shared.generation.load(Ordering::Acquire) != ticket {
        drop(opened);
        drop(mode);
        return Err("listening cancelled".to_string());
    }
    let stop = Arc::new(AtomicBool::new(false));
    let watch = if vad_mode {
        Some(spawn_watch(
            app.clone(),
            Arc::clone(&opened.captured),
            opened.sample_rate,
            sensitivity,
            Arc::clone(&stop),
        )?)
    } else {
        None
    };
    let mut mic = crate::lock(&state.shared.mic);
    if state.shared.generation.load(Ordering::Acquire) != ticket {
        drop(mic);
        drop(LiveListen {
            recording: opened,
            stop,
            watch,
            mode,
            ticket,
        });
        return Err("listening cancelled".to_string());
    }
    match mem::replace(&mut *mic, MicState::Idle) {
        MicState::Live(existing) => {
            *mic = MicState::Live(existing);
            drop(mic);
            drop(LiveListen {
                recording: opened,
                stop,
                watch,
                mode,
                ticket,
            });
            Err("already listening".to_string())
        }
        MicState::Idle | MicState::Cancelled => {
            *mic = MicState::Live(Box::new(LiveListen {
                recording: opened,
                stop,
                watch,
                mode,
                ticket,
            }));
            Ok(())
        }
    }
}

enum Heard {
    Parakeet {
        fed: Result<(), String>,
        engine: Arc<UnifiedEngine>,
    },
    Http {
        samples: Vec<f32>,
        failure: Option<String>,
        url: String,
        model: String,
    },
}

pub(crate) fn speech_listen_stop(state: &SpeechState) -> Result<ListenStop, String> {
    let mut live = {
        let mut mic = crate::lock(&state.shared.mic);
        match mem::replace(&mut *mic, MicState::Idle) {
            MicState::Live(live) => live,
            MicState::Cancelled => return Err("listening cancelled".to_string()),
            MicState::Idle => return Err("not listening".to_string()),
        }
    };
    let ticket = live.ticket;
    let sample_rate = live.recording.sample_rate;
    let captured = Arc::clone(&live.recording.captured);
    let heard = match &mut live.mode {
        ListenMode::Parakeet { feeder, engine } => {
            let fed = feeder.stop();
            let engine = Arc::clone(engine);
            Heard::Parakeet { fed, engine }
        }
        ListenMode::Http { url, model } => {
            let (samples, failure) = capture::take_fresh(&captured);
            Heard::Http {
                samples,
                failure,
                url: mem::take(url),
                model: mem::take(model),
            }
        }
    };
    drop(live);
    if state.shared.generation.load(Ordering::Acquire) != ticket {
        return Err("listening cancelled".to_string());
    }
    match heard {
        Heard::Parakeet { fed, engine } => {
            fed?;
            if state.shared.generation.load(Ordering::Acquire) != ticket {
                engine.cancel();
                return Err("listening cancelled".to_string());
            }
            let text = engine.finish()?;
            if state.shared.generation.load(Ordering::Acquire) != ticket {
                return Err("listening cancelled".to_string());
            }
            Ok(ListenStop::Text(text))
        }
        Heard::Http {
            samples,
            failure,
            url,
            model,
        } => {
            if let Some(failure) = failure {
                return Err(failure);
            }
            Ok(ListenStop::Http(SttClip {
                samples,
                rate: sample_rate,
                url,
                model,
            }))
        }
    }
}

pub(crate) fn speech_cancel(state: &SpeechState) -> Result<(), String> {
    state.shared.generation.fetch_add(1, Ordering::AcqRel);
    let engine = crate::lock(&state.shared.engine)
        .as_ref()
        .map(|loaded| Arc::clone(&loaded.engine));
    if let Some(engine) = engine {
        engine.cancel();
    }
    let stopped = {
        let mut mic = crate::lock(&state.shared.mic);
        match mem::replace(&mut *mic, MicState::Idle) {
            MicState::Live(live) => {
                *mic = MicState::Cancelled;
                Some(live)
            }
            kept @ (MicState::Idle | MicState::Cancelled) => {
                *mic = kept;
                None
            }
        }
    };
    if let Some(live) = stopped {
        drop(live);
    }
    Ok(())
}

#[derive(Debug)]
enum SttChoice {
    Parakeet(String),
    Http { url: String, model: String },
}

#[cfg(test)]
fn streaming_model(choice: SttChoice) -> Option<String> {
    match choice {
        SttChoice::Parakeet(path) => Some(path),
        SttChoice::Http { .. } => None,
    }
}

fn stt_choice() -> Result<SttChoice, String> {
    let configured = crate::settings::stt_engine();
    let name = configured.trim();
    match name {
        "" | "parakeet" => {
            let model = crate::settings::stt_model();
            if model.trim().is_empty() {
                return Err("CAPRICE_STT_MODEL is not set".to_string());
            }
            Ok(SttChoice::Parakeet(model.trim().to_string()))
        }
        "http" => {
            let url = crate::settings::stt_url();
            let model = crate::settings::stt_model();
            if url.trim().is_empty() {
                return Err("CAPRICE_STT_URL is not set".to_string());
            }
            if model.trim().is_empty() {
                return Err("CAPRICE_STT_MODEL is not set".to_string());
            }
            Ok(SttChoice::Http {
                url: url.trim().to_string(),
                model: model.trim().to_string(),
            })
        }
        "bark" | "bark-stream" | "onnx" => Err(format!("{name} is retired. Use parakeet or http.")),
        other => Err(format!("unknown speech engine: {other}")),
    }
}

fn engine_for(state: &SpeechState, path: &str) -> Result<Arc<UnifiedEngine>, String> {
    let mut slot = crate::lock(&state.shared.engine);
    if let Some(loaded) = slot.as_ref() {
        if loaded.path == Path::new(path) {
            return Ok(Arc::clone(&loaded.engine));
        }
    }
    let engine = Arc::new(unified::load_at(Path::new(path))?);
    *slot = Some(LoadedModel {
        path: Path::new(path).to_path_buf(),
        engine: Arc::clone(&engine),
    });
    Ok(engine)
}

fn spawn_watch(
    app: tauri::AppHandle,
    captured: Arc<Mutex<capture::Captured>>,
    rate: u32,
    sensitivity: f32,
    stop: Arc<AtomicBool>,
) -> Result<JoinHandle<()>, String> {
    std::thread::Builder::new()
        .name("speech-vad".to_string())
        .spawn(move || watch(app, captured, rate, sensitivity, stop))
        .map_err(|err| err.to_string())
}

fn watch(
    app: tauri::AppHandle,
    captured: Arc<Mutex<capture::Captured>>,
    rate: u32,
    sensitivity: f32,
    stop: Arc<AtomicBool>,
) {
    let mut endpoint = Endpoint::new(rate);
    let frame = frame_samples(rate);
    let mut seen = 0usize;
    while !stop.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(20));
        if stop.load(Ordering::Acquire) {
            return;
        }
        let total = capture::captured_len(&captured);
        while seen + frame <= total {
            let samples = capture::copy_range(&captured, seen, seen + frame);
            seen += frame;
            if endpoint.push(&samples, sensitivity) {
                let _ = app.emit(TALK_RELEASE, ());
                return;
            }
        }
    }
}

#[cfg(test)]
#[path = "mod_test.rs"]
mod tests;
