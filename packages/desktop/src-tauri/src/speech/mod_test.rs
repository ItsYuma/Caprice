use super::{speech_cancel, speech_listen_stop, stt_choice, SpeechState};
use crate::speech::test_support::{env_lock, EnvGuard};

#[test]
fn cancel_while_idle_can_run_twice() {
    let state = SpeechState::new();
    speech_cancel(&state).expect("cancel");
    speech_cancel(&state).expect("cancel again");
    assert_eq!(speech_listen_stop(&state).unwrap_err(), "not listening");
}

#[test]
fn an_empty_engine_is_parakeet_and_retired_names_are_rejected() {
    let _lock = env_lock();
    let _engine = EnvGuard::set("CAPRICE_STT_ENGINE", None);
    let _model = EnvGuard::set("CAPRICE_STT_MODEL", None);
    let _url = EnvGuard::set("CAPRICE_STT_URL", None);
    assert_eq!(stt_choice().unwrap_err(), "CAPRICE_STT_MODEL is not set");
    let _model = EnvGuard::set("CAPRICE_STT_MODEL", Some("/models/parakeet.gguf"));
    match stt_choice().unwrap() {
        super::SttChoice::Parakeet(path) => {
            assert_eq!(
                super::streaming_model(super::SttChoice::Parakeet(path)),
                Some("/models/parakeet.gguf".to_string())
            );
        }
        super::SttChoice::Http { .. } => panic!("http"),
    }
    let _engine = EnvGuard::set("CAPRICE_STT_ENGINE", Some(" bark-stream "));
    assert_eq!(
        stt_choice().unwrap_err(),
        "bark-stream is retired. Use parakeet or http."
    );
    let _engine = EnvGuard::set("CAPRICE_STT_ENGINE", Some("onnx"));
    assert_eq!(
        stt_choice().unwrap_err(),
        "onnx is retired. Use parakeet or http."
    );
    let _engine = EnvGuard::set("CAPRICE_STT_ENGINE", Some("http"));
    let _url = EnvGuard::set("CAPRICE_STT_URL", None);
    assert_eq!(stt_choice().unwrap_err(), "CAPRICE_STT_URL is not set");
    let _url = EnvGuard::set("CAPRICE_STT_URL", Some("http://127.0.0.1/stt"));
    let _model = EnvGuard::set("CAPRICE_STT_MODEL", Some(" remote "));
    match stt_choice().unwrap() {
        super::SttChoice::Http { url, model } => {
            assert_eq!(url, "http://127.0.0.1/stt");
            assert_eq!(model, "remote");
            assert_eq!(
                super::streaming_model(super::SttChoice::Http { url, model }),
                None
            );
        }
        super::SttChoice::Parakeet(_) => panic!("parakeet"),
    }
    let _engine = EnvGuard::set("CAPRICE_STT_ENGINE", Some("whisper"));
    assert_eq!(stt_choice().unwrap_err(), "unknown speech engine: whisper");
}
