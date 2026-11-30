use std::time::{Duration, Instant};

use handy_keys::{Hotkey, HotkeyState, Key, Modifiers};

use super::{talk_edge, talk_hotkey, ChordState, TALK_HOLD, TALK_POLL, TALK_PRESS, TALK_RELEASE};

#[test]
fn the_talk_chords_parse() {
    let alt = talk_hotkey("Alt+Space").expect("alt");
    let ctrl = talk_hotkey("Ctrl+Space").expect("ctrl");

    assert_eq!(alt, Hotkey::new(Modifiers::OPT, Key::Space).expect("alt"));
    assert_eq!(
        ctrl,
        Hotkey::new(Modifiers::CTRL, Key::Space).expect("ctrl")
    );
    assert!(talk_hotkey("").is_err());
}

#[test]
fn a_talk_hold_is_press_then_release() {
    assert_eq!(talk_edge(HotkeyState::Pressed), TALK_PRESS);
    assert_eq!(talk_edge(HotkeyState::Released), TALK_RELEASE);
    assert_eq!(TALK_HOLD, Duration::from_millis(200));
}

#[test]
fn a_tap_does_not_start_and_a_hold_does() {
    let start = Instant::now();
    let mut chord = ChordState::Idle;

    chord.press(1, start);
    chord.press(2, start);
    assert!(matches!(chord, ChordState::Arming { id: 1, .. }));
    assert!(!chord.release(2));
    assert!(matches!(chord, ChordState::Arming { id: 1, .. }));
    assert!(!chord.release(1));
    assert!(matches!(chord, ChordState::Idle));

    chord.press(1, start);
    assert!(!chord.mature(start + Duration::from_millis(199), TALK_HOLD));
    assert!(matches!(chord, ChordState::Arming { id: 1, .. }));
    assert!(chord.mature(start + TALK_HOLD, TALK_HOLD));
    assert!(matches!(chord, ChordState::Held { id: 1 }));
    assert!(!chord.mature(start + TALK_HOLD, TALK_HOLD));
    assert!(chord.release(1));
    assert!(matches!(chord, ChordState::Idle));
}

#[test]
fn the_hold_wait_shrinks_as_the_chord_matures() {
    let start = Instant::now();
    let waiting = ChordState::Arming {
        id: 1u32,
        since: start,
    };
    let live = ChordState::Held { id: 1u32 };

    assert_eq!(ChordState::<u32>::Idle.poll_wait(start), TALK_POLL);
    assert_eq!(live.poll_wait(start), TALK_POLL);
    assert_eq!(
        waiting.poll_wait(start + Duration::from_millis(195)),
        Duration::from_millis(5)
    );
    assert_eq!(waiting.poll_wait(start), TALK_POLL);
}
