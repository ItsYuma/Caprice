use std::mem;
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::Sample;

use super::limit::recording_samples;
use crate::lock;

pub(super) struct Captured {
    state: CaptureState,
}

enum CaptureState {
    Recording(Vec<f32>),
    Failed { samples: Vec<f32>, message: String },
}

impl CaptureState {
    fn push_sample(self, sample: f32, max: usize) -> (Self, bool) {
        match self {
            Self::Failed { samples, message } => (Self::Failed { samples, message }, false),
            Self::Recording(mut samples) => {
                if samples.len() >= max {
                    (
                        Self::Failed {
                            samples,
                            message: "recording is too long".to_string(),
                        },
                        false,
                    )
                } else {
                    samples.push(sample);
                    (Self::Recording(samples), true)
                }
            }
        }
    }

    fn note_failure(self, message: String) -> Self {
        match self {
            Self::Recording(samples) => Self::Failed { samples, message },
            failed @ Self::Failed { .. } => failed,
        }
    }
}

#[cfg(test)]
impl Captured {
    pub(super) fn from_samples(samples: &[f32]) -> Self {
        Self {
            state: CaptureState::Recording(samples.to_vec()),
        }
    }

    pub(super) fn replace(&mut self, samples: &[f32]) {
        let next = samples.to_vec();
        match &mut self.state {
            CaptureState::Recording(stored) => *stored = next,
            CaptureState::Failed {
                samples: stored, ..
            } => *stored = next,
        }
    }
}

pub(super) struct Recording {
    stream: cpal::Stream,
    pub(super) captured: Arc<Mutex<Captured>>,
    pub(super) sample_rate: u32,
}

impl Drop for Recording {
    fn drop(&mut self) {
        let _ = self.stream.pause();
    }
}

pub(super) fn open_input() -> Result<Recording, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "no microphone is available".to_string())?;
    let supported = device
        .default_input_config()
        .map_err(|err| err.to_string())?;
    let sample_rate = supported.sample_rate();
    let channels = usize::from(supported.channels());
    let sample_format = supported.sample_format();
    let captured = Arc::new(Mutex::new(Captured {
        state: CaptureState::Recording(Vec::new()),
    }));
    let stream = build_stream(
        &device,
        supported.config(),
        sample_format,
        channels,
        sample_rate,
        Arc::clone(&captured),
    )?;
    // cpal leaves a new stream stopped until play, including capture.
    stream.play().map_err(|err| err.to_string())?;
    Ok(Recording {
        stream,
        captured,
        sample_rate,
    })
}

pub(super) fn take_fresh(captured: &Mutex<Captured>) -> (Vec<f32>, Option<String>) {
    let mut guard = lock(captured);
    match &mut guard.state {
        CaptureState::Recording(samples) => (mem::take(samples), None),
        CaptureState::Failed { samples, message } => (mem::take(samples), Some(message.clone())),
    }
}

pub(super) fn capture_failure(captured: &Mutex<Captured>) -> Option<String> {
    match &lock(captured).state {
        CaptureState::Failed { message, .. } => Some(message.clone()),
        CaptureState::Recording(_) => None,
    }
}

pub(super) fn captured_len(captured: &Mutex<Captured>) -> usize {
    match &lock(captured).state {
        CaptureState::Recording(samples) | CaptureState::Failed { samples, .. } => samples.len(),
    }
}

pub(super) fn copy_range(captured: &Mutex<Captured>, start: usize, end: usize) -> Vec<f32> {
    let guard = lock(captured);
    let samples = match &guard.state {
        CaptureState::Recording(samples) | CaptureState::Failed { samples, .. } => samples,
    };
    let end = end.min(samples.len());
    let start = start.min(end);
    samples[start..end].to_vec()
}

fn build_stream(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    sample_format: cpal::SampleFormat,
    channels: usize,
    sample_rate: u32,
    captured: Arc<Mutex<Captured>>,
) -> Result<cpal::Stream, String> {
    match sample_format {
        cpal::SampleFormat::I8 => stream_of::<i8>(device, config, channels, sample_rate, captured),
        cpal::SampleFormat::I16 => {
            stream_of::<i16>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::I24 => {
            stream_of::<cpal::I24>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::I32 => {
            stream_of::<i32>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::I64 => {
            stream_of::<i64>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::U8 => stream_of::<u8>(device, config, channels, sample_rate, captured),
        cpal::SampleFormat::U16 => {
            stream_of::<u16>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::U24 => {
            stream_of::<cpal::U24>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::U32 => {
            stream_of::<u32>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::U64 => {
            stream_of::<u64>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::F32 => {
            stream_of::<f32>(device, config, channels, sample_rate, captured)
        }
        cpal::SampleFormat::F64 => {
            stream_of::<f64>(device, config, channels, sample_rate, captured)
        }
        other => Err(format!("unsupported microphone format: {other}")),
    }
}

fn stream_of<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    channels: usize,
    sample_rate: u32,
    captured: Arc<Mutex<Captured>>,
) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample,
    f32: cpal::FromSample<T>,
{
    let max = recording_samples(sample_rate);
    let failure = Arc::clone(&captured);
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                append_frames(&captured, data, channels, max);
            },
            move |err| {
                note_failure(&failure, format!("microphone closed: {err}"));
            },
            None,
        )
        .map_err(|err| err.to_string())
}

fn append_frames<T>(captured: &Mutex<Captured>, data: &[T], channels: usize, max: usize)
where
    T: Sample,
    f32: cpal::FromSample<T>,
{
    if channels == 0 {
        return;
    }
    for frame in data.chunks_exact(channels) {
        let mut sum = 0.0f32;
        for sample in frame.iter().copied() {
            sum += sample.to_sample::<f32>();
        }
        if !push_sample(captured, sum / channels as f32, max) {
            return;
        }
    }
}

fn push_sample(captured: &Mutex<Captured>, sample: f32, max: usize) -> bool {
    let mut guard = lock(captured);
    let state = mem::replace(&mut guard.state, CaptureState::Recording(Vec::new()));
    let (next, accepted) = state.push_sample(sample, max);
    guard.state = next;
    accepted
}

fn note_failure(captured: &Mutex<Captured>, message: String) {
    let mut guard = lock(captured);
    let state = mem::replace(&mut guard.state, CaptureState::Recording(Vec::new()));
    guard.state = state.note_failure(message);
}

#[cfg(test)]
#[path = "capture_test.rs"]
mod tests;
