pub(super) fn threshold(sensitivity: f32) -> f32 {
    let clamped = if sensitivity.is_finite() {
        sensitivity.clamp(0.0, 100.0)
    } else {
        0.0
    };
    0.08 - (clamped / 100.0) * 0.07
}

pub(super) fn voiced(samples: &[f32], sensitivity: f32) -> bool {
    if samples.is_empty() {
        return false;
    }
    let mut sum = 0.0f32;
    for sample in samples {
        sum += sample * sample;
    }
    let rms = (sum / samples.len() as f32).sqrt();
    rms >= threshold(sensitivity)
}

#[derive(Clone, Copy)]
enum EndpointState {
    WaitingForSpeech,
    Speaking,
    TrailingSilence { quiet_samples: u64 },
    Ended,
}

pub(super) struct Endpoint {
    rate: u32,
    state: EndpointState,
}

impl Endpoint {
    pub(super) fn new(rate: u32) -> Self {
        Self {
            rate,
            state: EndpointState::WaitingForSpeech,
        }
    }

    pub(super) fn push(&mut self, frame: &[f32], sensitivity: f32) -> bool {
        if voiced(frame, sensitivity) {
            self.state = EndpointState::Speaking;
            return false;
        }
        if frame.is_empty() {
            return false;
        }
        let added = frame.len() as u64;
        let limit = quiet_samples(self.rate);
        match self.state {
            EndpointState::WaitingForSpeech => false,
            EndpointState::Speaking => {
                if added >= limit {
                    self.state = EndpointState::Ended;
                    true
                } else {
                    self.state = EndpointState::TrailingSilence {
                        quiet_samples: added,
                    };
                    false
                }
            }
            EndpointState::TrailingSilence { quiet_samples } => {
                let quiet = quiet_samples.saturating_add(added);
                if quiet >= limit {
                    self.state = EndpointState::Ended;
                    true
                } else {
                    self.state = EndpointState::TrailingSilence {
                        quiet_samples: quiet,
                    };
                    false
                }
            }
            EndpointState::Ended => true,
        }
    }
}

pub(super) fn frame_samples(rate: u32) -> usize {
    let len = usize::try_from(u64::from(rate).saturating_mul(20) / 1_000).unwrap_or(1);
    if len == 0 {
        1
    } else {
        len
    }
}

fn quiet_samples(rate: u32) -> u64 {
    u64::from(rate).saturating_mul(800) / 1_000
}

#[cfg(test)]
#[path = "vad_test.rs"]
mod tests;
