//! What the playground's std gives a WASI program, each check a line:
//! `ok NAME` or `FAILED NAME: why` (app/test/e2e/rust.spec.ts runs it).

use std::fs::{self, File};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

fn check(name: &str, result: Result<(), String>) {
    match result {
        Ok(()) => println!("ok {name}"),
        Err(why) => println!("FAILED {name}: {why}"),
    }
}

fn main() {
    check("starts in PWD", (|| {
        let here = std::env::current_dir().map_err(|e| e.to_string())?;
        let pwd = std::env::var("PWD").map_err(|e| e.to_string())?;
        (here.to_str() == Some(pwd.as_str())).then_some(()).ok_or(format!("{here:?} {pwd}"))
    })());
    check("status", (|| {
        let status = Command::new("sh").args(["-c", "exit 3"]).status().map_err(|e| e.to_string())?;
        (status.code() == Some(3)).then_some(()).ok_or(format!("{status}"))
    })());
    check("output", (|| {
        let out = Command::new("sh")
            .args(["-c", "echo out; echo err >&2"])
            .output()
            .map_err(|e| e.to_string())?;
        let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        (out.status.success() && stdout == "out\n" && stderr == "err\n")
            .then_some(())
            .ok_or(format!("{:?} {stdout:?} {stderr:?}", out.status))
    })());
    check("large output on both", (|| {
        // More than a pipe holds on each, so both are read as they come.
        let out = Command::new("sh")
            .args(["-c", "seq 1 30000; seq 1 30000 >&2"])
            .output()
            .map_err(|e| e.to_string())?;
        (out.stdout.len() == out.stderr.len() && out.stdout.len() > 150_000)
            .then_some(())
            .ok_or(format!("{} {}", out.stdout.len(), out.stderr.len()))
    })());
    check("stdin and stdout piped", (|| {
        let mut child = Command::new("sort")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child.stdin.take().unwrap().write_all(b"b\nc\na\n").map_err(|e| e.to_string())?;
        let mut sorted = String::new();
        child.stdout.take().unwrap().read_to_string(&mut sorted).map_err(|e| e.to_string())?;
        child.wait().map_err(|e| e.to_string())?;
        (sorted == "a\nb\nc\n").then_some(()).ok_or(sorted)
    })());
    check("a pipeline", (|| {
        let mut first = Command::new("echo").arg("hello").stdout(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        let second = Command::new("tr")
            .args(["a-z", "A-Z"])
            .stdin(Stdio::from(first.stdout.take().unwrap()))
            .output()
            .map_err(|e| e.to_string())?;
        first.wait().map_err(|e| e.to_string())?;
        (second.stdout == b"HELLO\n").then_some(()).ok_or(format!("{:?}", second.stdout))
    })());
    check("try_wait and kill", (|| {
        let mut child = Command::new("sleep").arg("30").spawn().map_err(|e| e.to_string())?;
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return Err("ended at once".into());
        }
        child.kill().map_err(|e| e.to_string())?;
        let status = child.wait().map_err(|e| e.to_string())?;
        (!status.success()).then_some(()).ok_or(format!("{status}"))
    })());
    check("working directory and environment", (|| {
        let out = Command::new("sh")
            .args(["-c", "pwd; echo $GREETING"])
            .current_dir("/tmp")
            .env("GREETING", "hi")
            .output()
            .map_err(|e| e.to_string())?;
        (out.stdout == b"/tmp\nhi\n").then_some(()).ok_or(String::from_utf8_lossy(&out.stdout).into())
    })());
    check("no such program", (|| match Command::new("no-such-program").status() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => Err(format!("{other:?}")),
    })());
    check("temp_dir, permissions and locks", (|| {
        let path = std::env::temp_dir().join("std-check");
        let file = File::create(&path).map_err(|e| e.to_string())?;
        file.lock().map_err(|e| format!("lock: {e}"))?;
        file.unlock().map_err(|e| format!("unlock: {e}"))?;
        let mut permissions = file.metadata().map_err(|e| e.to_string())?.permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).map_err(|e| format!("set_permissions: {e}"))?;
        fs::remove_file(&path).map_err(|e| e.to_string())
    })());
}
