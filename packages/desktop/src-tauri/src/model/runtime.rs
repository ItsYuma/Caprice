use std::mem;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Client;

const POLL: Duration = Duration::from_millis(20);
const PROBE: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    External,
    Ollama,
}

pub(super) struct Plan {
    pub(super) kind: Kind,
    pub(super) endpoint: String,
    pub(super) executable: String,
    pub(super) host: String,
    pub(super) readiness: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct SpawnSpec {
    pub(super) executable: String,
    pub(super) args: Vec<String>,
    pub(super) host: String,
}

#[derive(Debug)]
pub(super) enum Action {
    Ready,
    Wait,
    Failed(String),
}

pub(super) trait ChildProc {
    fn running(&mut self) -> bool;
    fn stop(&mut self);
}

pub(super) struct Owned<C> {
    endpoint: String,
    executable: String,
    child: C,
}

pub(super) enum RuntimeState<C> {
    Unmanaged,
    Managed(Owned<C>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EnsurePhase {
    Initial,
    Spawned,
}

pub(super) struct Gate<C> {
    state: RuntimeState<C>,
}

impl<C: ChildProc> Gate<C> {
    pub(super) fn new() -> Self {
        Self {
            state: RuntimeState::Unmanaged,
        }
    }

    pub(super) fn is_managed(&self) -> bool {
        matches!(self.state, RuntimeState::Managed(_))
    }

    fn stop_owned(&mut self) {
        if !self.is_managed() {
            return;
        }
        if let RuntimeState::Managed(mut owned) =
            mem::replace(&mut self.state, RuntimeState::Unmanaged)
        {
            owned.child.stop();
        }
    }

    fn retain(&mut self, endpoint: &str, executable: &str) {
        if !self.is_managed() {
            return;
        }
        let stale = match &mut self.state {
            RuntimeState::Managed(owned) => {
                let same = owned.endpoint == endpoint && owned.executable == executable;
                !same || !owned.child.running()
            }
            RuntimeState::Unmanaged => false,
        };
        if stale {
            self.stop_owned();
        }
    }
}

pub(super) fn advance<C, Spawn>(
    gate: &mut Gate<C>,
    plan: &Plan,
    deadline: Instant,
    endpoint_ready: bool,
    phase: &mut EnsurePhase,
    mut spawn: Spawn,
) -> Action
where
    C: ChildProc,
    Spawn: FnMut(&SpawnSpec) -> Result<C, String>,
{
    enum Step {
        Ready,
        WaitOwned,
        Exited,
        Spawn,
    }

    match plan.kind {
        Kind::External => gate.stop_owned(),
        Kind::Ollama => gate.retain(&plan.endpoint, &plan.executable),
    }

    let step = match (&plan.kind, endpoint_ready, &gate.state, *phase) {
        (Kind::External, _, _, _) | (_, true, _, _) => Step::Ready,
        (Kind::Ollama, false, RuntimeState::Managed(_), _) => Step::WaitOwned,
        (Kind::Ollama, false, RuntimeState::Unmanaged, EnsurePhase::Spawned) => Step::Exited,
        (Kind::Ollama, false, RuntimeState::Unmanaged, EnsurePhase::Initial) => Step::Spawn,
    };

    match step {
        Step::Ready => Action::Ready,
        Step::WaitOwned => {
            *phase = EnsurePhase::Spawned;
            pace(gate, deadline)
        }
        Step::Exited => Action::Failed("the model runtime exited before it was ready".to_string()),
        Step::Spawn => launch(gate, plan, deadline, phase, &mut spawn),
    }
}

fn pace<C: ChildProc>(gate: &mut Gate<C>, deadline: Instant) -> Action {
    if Instant::now() >= deadline {
        gate.stop_owned();
        Action::Failed("the model runtime timed out".to_string())
    } else {
        Action::Wait
    }
}

fn launch<C, Spawn>(
    gate: &mut Gate<C>,
    plan: &Plan,
    deadline: Instant,
    phase: &mut EnsurePhase,
    spawn: &mut Spawn,
) -> Action
where
    C: ChildProc,
    Spawn: FnMut(&SpawnSpec) -> Result<C, String>,
{
    let spec = SpawnSpec {
        executable: plan.executable.clone(),
        args: vec!["serve".to_string()],
        host: plan.host.clone(),
    };
    let mut child = match spawn(&spec) {
        Ok(child) => child,
        Err(err) => {
            return Action::Failed(format!("the model runtime failed to start: {err}"));
        }
    };
    *phase = EnsurePhase::Spawned;
    if !child.running() {
        child.stop();
        return Action::Failed("the model runtime exited before it was ready".to_string());
    }
    gate.state = RuntimeState::Managed(Owned {
        endpoint: plan.endpoint.clone(),
        executable: plan.executable.clone(),
        child,
    });
    pace(gate, deadline)
}

pub(crate) struct Brain {
    gate: Mutex<Gate<LiveChild>>,
    http: Client,
}

impl Brain {
    pub(crate) fn new(http: Client) -> Self {
        Self {
            gate: Mutex::new(Gate::new()),
            http,
        }
    }

    pub(crate) async fn ensure(&self, plan: &Plan, ready_for: Duration) -> Result<(), String> {
        if plan.kind == Kind::External {
            crate::lock(&self.gate).stop_owned();
            return Ok(());
        }

        let deadline = Instant::now() + ready_for;
        let mut phase = EnsurePhase::Initial;

        loop {
            let ready = probe_ready(&self.http, &plan.readiness).await;
            let action = {
                let mut gate = crate::lock(&self.gate);
                advance(&mut gate, plan, deadline, ready, &mut phase, spawn_ollama)
            };

            match action {
                Action::Ready => return Ok(()),
                Action::Failed(message) => return Err(message),
                Action::Wait => {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    let pause = POLL.min(remaining);

                    if pause.is_zero() {
                        continue;
                    }

                    tokio::time::sleep(pause).await;
                }
            }
        }
    }

    pub(crate) fn shutdown(&self) {
        match self.gate.try_lock() {
            Ok(mut gate) => gate.stop_owned(),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                poisoned.into_inner().stop_owned();
            }
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
    }
}

impl Drop for Brain {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Debug)]
struct LiveChild {
    child: Child,
}

impl ChildProc for LiveChild {
    fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for LiveChild {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn_ollama(spec: &SpawnSpec) -> Result<LiveChild, String> {
    let mut command = Command::new(&spec.executable);
    command
        .args(&spec.args)
        .env("OLLAMA_HOST", &spec.host)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console(&mut command);
    let child = command.spawn().map_err(|err| err.to_string())?;
    Ok(LiveChild { child })
}

#[cfg(windows)]
fn hide_console(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_command: &mut Command) {}

async fn probe_ready(client: &Client, readiness: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(readiness) else {
        return false;
    };

    let Ok(response) = client.get(url).timeout(PROBE).send().await else {
        return false;
    };

    let status = response.status();

    if response.content_length().is_none_or(|len| len <= 65_536) {
        let _ = response.bytes().await;
    }

    status.is_success()
}

#[cfg(test)]
#[path = "runtime_test.rs"]
mod tests;
