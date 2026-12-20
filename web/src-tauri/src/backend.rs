use std::{
    env,
    ffi::OsStr,
    fs::{self, File},
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub type SmokeSignal = Sender<Result<(), String>>;
pub fn beta() -> bool {
    option_env!("STUDY_HUB_DESKTOP_BETA") == Some("1")
}

#[derive(Clone)]
pub struct Credentials {
    pub session: String,
    pub picker: String,
}

pub struct Backend {
    data_dir: PathBuf,
    smoke: Option<SmokeSignal>,
    local: Mutex<LocalBackend>,
    closing: AtomicBool,
}

#[derive(Default)]
struct LocalBackend {
    child: Option<BackendProcess>,
    workspace_lock: Option<File>,
}

impl Backend {
    pub fn new(data_dir: PathBuf, smoke: Option<SmokeSignal>) -> Self {
        Self {
            data_dir,
            smoke,
            local: Mutex::new(LocalBackend::default()),
            closing: AtomicBool::new(false),
        }
    }

    fn open_workspace(&self, local: &mut LocalBackend) -> Result<(), String> {
        if self.closing.load(Ordering::Acquire) {
            return Err("Auleno is closing.".into());
        }
        if local.workspace_lock.is_none() {
            fs::create_dir_all(&self.data_dir)
                .map_err(|error| format!("Could not open the local workspace. {error}"))?;
            let lock = File::options()
                .write(true)
                .create(true)
                .truncate(false)
                .open(self.data_dir.join("desktop-workspace.lock"))
                .map_err(|error| error.to_string())?;
            lock.try_lock()
                .map_err(|_| "Close the other Auleno window and try again.")?;
            local.workspace_lock = Some(lock);
        }
        Ok(())
    }

    pub fn session(&self) -> Result<Credentials, String> {
        let mut local = self
            .local
            .lock()
            .map_err(|_| "Local API state is unavailable.")?;
        self.open_workspace(&mut local)?;
        if let Some(process) = local.child.as_mut() {
            if process
                .child
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_none()
            {
                return Ok(process.credentials.clone());
            }
        }
        match BackendProcess::start(&self.data_dir, self.smoke.clone()) {
            Ok(process) => {
                let credentials = process.credentials.clone();
                local.child = Some(process);
                Ok(credentials)
            }
            Err(error) => {
                if let Some(signal) = &self.smoke {
                    let _ = signal.send(Err(error.clone()));
                }
                Err(error)
            }
        }
    }

    pub fn change_workspace(&self, operation: &str, value: &OsStr) -> Result<(), String> {
        let mut local = self
            .local
            .lock()
            .map_err(|_| "Local API state is unavailable.")?;
        self.open_workspace(&mut local)?;
        if let Some(mut process) = local.child.take() {
            process.stop()?;
        }
        let output = backend_command()?
            .arg("--data-dir")
            .arg(&self.data_dir)
            .arg(operation)
            .arg(value)
            .stdin(Stdio::null())
            .output()
            .map_err(|error| format!("Could not update the workspace. {error}"))?;
        if !output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            return Err(stdout
                .lines()
                .find_map(|line| line.strip_prefix("ERROR "))
                .unwrap_or("The workspace could not be updated.")
                .to_owned());
        }
        Ok(())
    }

    pub fn shutdown(&self) -> Result<(), String> {
        self.closing.store(true, Ordering::Release);
        if let Some(mut process) = self
            .local
            .lock()
            .map_err(|_| "Local API state is unavailable.")?
            .child
            .take()
        {
            process.stop()?;
        }
        Ok(())
    }
}

fn backend_command() -> Result<Command, String> {
    let executable = env::current_exe().map_err(|error| error.to_string())?;
    let backend_name = format!("studyhub-backend{}", env::consts::EXE_SUFFIX);
    let mut command = Command::new(executable.with_file_name(backend_name));
    if let Some(client_id) = option_env!("AULENO_GOOGLE_DESKTOP_CLIENT_ID") {
        command.env("AULENO_GOOGLE_DESKTOP_CLIENT_ID", client_id);
        if let Some(secret) = option_env!("AULENO_GOOGLE_DESKTOP_CLIENT_SECRET") {
            command.env("AULENO_GOOGLE_DESKTOP_CLIENT_SECRET", secret);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

struct BackendProcess {
    child: Child,
    credentials: Credentials,
}

impl BackendProcess {
    fn start(data_dir: &std::path::Path, smoke: Option<SmokeSignal>) -> Result<Self, String> {
        let mut token_bytes = [0; 64];
        getrandom::fill(&mut token_bytes).map_err(|error| error.to_string())?;
        let token: String = token_bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let (session, picker) = token.split_at(64);
        let credentials = Credentials {
            session: session.to_owned(),
            picker: picker.to_owned(),
        };

        let mut command = backend_command()?;
        command
            .arg("--data-dir")
            .arg(data_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        if smoke.is_some() {
            command.arg("--smoke");
        } else {
            command.arg("--managed");
            if beta() {
                command.arg("--beta");
            }
        }
        let child = command
            .spawn()
            .map_err(|error| format!("Could not open the bundled backend. {error}"))?;
        let mut process = Self { child, credentials };

        let stdout = process
            .child
            .stdout
            .take()
            .ok_or("Could not read the backend status.")?;
        let (ready, startup) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line == "READY" {
                    let _ = ready.send(Ok(()));
                } else if line == "SNAPSHOT" {
                    if let Some(signal) = &smoke {
                        let _ = signal.send(Ok(()));
                    }
                } else if let Some(error) = line.strip_prefix("ERROR ") {
                    let _ = ready.send(Err(error.to_owned()));
                }
            }
        });
        let input = process
            .child
            .stdin
            .as_mut()
            .ok_or("Could not open the backend session.")?;
        writeln!(
            input,
            "{}\n{}",
            process.credentials.session, process.credentials.picker
        )
        .and_then(|()| input.flush())
        .map_err(|error| format!("Could not open the backend session. {error}"))?;

        match startup.recv_timeout(Duration::from_secs(10)) {
            Ok(result) => result?,
            Err(RecvTimeoutError::Timeout) => {
                return Err("The local backend took too long to start.".into())
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err("The local backend stopped before it was ready.".into())
            }
        }
        Ok(process)
    }

    fn stop(&mut self) -> Result<(), String> {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            if let Some(status) = self.child.try_wait().map_err(|error| error.to_string())? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(format!("The local backend exited with {status}."))
                };
            }
            if Instant::now() >= deadline {
                self.child.kill().map_err(|error| error.to_string())?;
                self.child.wait().map_err(|error| error.to_string())?;
                return Err("The local backend did not shut down cleanly.".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for BackendProcess {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
