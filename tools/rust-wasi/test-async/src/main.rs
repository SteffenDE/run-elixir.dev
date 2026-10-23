//! The patched crates (tools/rust-wasi/crates) on the playground's std:
//! tokio's networking, reqwest, native-tls, tar and filetime. Each check a
//! line: `ok NAME` or `FAILED NAME: why` (app/test/e2e/wasi-sockets.spec.ts).
//!
//!     async-check            a tokio server and client of its own, reqwest to it
//!                            over HTTP, and over HTTPS (rustls, native-tls)
//!     async-check get URL [CA]
//!                            reqwest GET URL: its status and body (CA: a PEM
//!                            file to trust besides webpki-roots')

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

fn check(name: &str, result: Result<(), String>) {
    match result {
        Ok(()) => println!("ok {name}"),
        Err(why) => println!("FAILED {name}: {why}"),
    }
}

async fn serve(listener: TcpListener) {
    loop {
        let Ok((mut stream, _)) = listener.accept().await else { return };
        tokio::spawn(async move {
            let mut buf = vec![0u8; 4096];
            let mut request = Vec::new();
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut buf).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 16\r\nConnection: close\r\n\r\nhello from tokio")
                .await;
        });
    }
}

async fn checks() {
    let listener = match TcpListener::bind("127.0.0.1:0").await {
        Ok(listener) => listener,
        Err(e) => return check("tokio bind", Err(e.to_string())),
    };
    let port = listener.local_addr().unwrap().port();
    check("tokio bind", Ok(()));
    tokio::spawn(serve(listener));

    check("tokio connect", async {
        let mut stream = TcpStream::connect(("localhost", port)).await.map_err(|e| e.to_string())?;
        stream.write_all(b"GET / HTTP/1.0\r\n\r\n").await.map_err(|e| e.to_string())?;
        let mut response = String::new();
        stream.read_to_string(&mut response).await.map_err(|e| e.to_string())?;
        response.ends_with("hello from tokio").then_some(()).ok_or(response)
    }.await);

    check("tokio timer", async {
        let started = std::time::Instant::now();
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        (started.elapsed().as_millis() >= 45).then_some(()).ok_or(format!("{:?}", started.elapsed()))
    }.await);

    check("reqwest", async {
        let body = reqwest::get(format!("http://localhost:{port}/"))
            .await
            .map_err(|e| format!("{e:?}"))?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        (body == "hello from tokio").then_some(()).ok_or(body)
    }.await);

    tls_checks().await;
    check("tar", tar_check());
}

/// A directory (a file, a directory, a symbolic link) archived by tar's
/// Builder and unpacked by its Archive elsewhere, as it was; filetime's
/// times from the metadata.
fn tar_check() -> Result<(), String> {
    let e = |e: std::io::Error| e.to_string();
    let root = std::env::temp_dir().join(format!("tar-check-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let source = root.join("source");
    std::fs::create_dir_all(source.join("dir")).map_err(e)?;
    std::fs::write(source.join("dir/file.txt"), "hello from tar").map_err(e)?;
    #[allow(deprecated)]
    std::fs::soft_link("dir/file.txt", source.join("link")).map_err(e)?;

    let mut builder = tar::Builder::new(Vec::new());
    builder.follow_symlinks(false);
    builder.append_dir_all("project", &source).map_err(e)?;
    let bytes = builder.into_inner().map_err(e)?;

    let target = root.join("target");
    tar::Archive::new(bytes.as_slice()).unpack(&target).map_err(e)?;
    let file = std::fs::read_to_string(target.join("project/dir/file.txt")).map_err(e)?;
    let link = std::fs::read_link(target.join("project/link")).map_err(e)?;
    let meta = std::fs::metadata(target.join("project/dir/file.txt")).map_err(e)?;
    let mtime = filetime::FileTime::from_last_modification_time(&meta);
    let _ = std::fs::remove_dir_all(&root);
    if file != "hello from tar" {
        return Err(format!("file: {file:?}"));
    }
    if link != std::path::Path::new("dir/file.txt") {
        return Err(format!("link: {link:?}"));
    }
    if mtime.unix_seconds() < 0 {
        return Err(format!("mtime: {mtime}"));
    }
    Ok(())
}

/// A TLS server of its own (rustls over ring, a certificate for localhost
/// rcgen makes): its port and its certificate's PEM.
async fn tls_server() -> Result<(u16, String), String> {
    let certified = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).map_err(|e| e.to_string())?;
    let der = certified.cert.der().clone();
    let key = tokio_rustls::rustls::pki_types::PrivateKeyDer::try_from(certified.key_pair.serialize_der())?;
    let config = tokio_rustls::rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![der], key)
        .map_err(|e| e.to_string())?;
    let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(mut stream) = acceptor.accept(stream).await else { return };
                let mut buf = vec![0u8; 4096];
                let mut request = Vec::new();
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => request.extend_from_slice(&buf[..n]),
                    }
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 14\r\nConnection: close\r\n\r\nhello over tls")
                    .await;
                let _ = stream.shutdown().await;
            });
        }
    });
    Ok((port, certified.cert.pem()))
}

/// reqwest GET `url` with rustls, or native-tls (crates/'s rustls for
/// WASI), trusting only `ca` if given (else webpki-roots): its body.
async fn https(url: &str, native: bool, ca: Option<&str>) -> Result<String, String> {
    // default-tls (reqwest's default features) makes native-tls the default.
    let mut client = if native { reqwest::Client::builder() } else { reqwest::Client::builder().use_rustls_tls() };
    if let Some(ca) = ca {
        let ca = reqwest::Certificate::from_pem(ca.as_bytes()).map_err(|e| e.to_string())?;
        client = client.tls_built_in_root_certs(false).add_root_certificate(ca);
    }
    let client = client.build().map_err(|e| e.to_string())?;
    let response = client.get(url).send().await.map_err(|e| format!("{e:?}"))?;
    response.text().await.map_err(|e| e.to_string())
}

async fn tls_checks() {
    let (port, pem) = match tls_server().await {
        Ok(server) => server,
        Err(e) => return check("tls server", Err(e)),
    };
    let url = format!("https://localhost:{port}/");
    for (name, native) in [("reqwest https", false), ("reqwest https native-tls", true)] {
        let body = https(&url, native, Some(&pem)).await;
        check(name, body.and_then(|body| (body == "hello over tls").then_some(()).ok_or(body)));
        // Not to be trusted: a certificate no root signed, or not the name's.
        let untrusted = https(&url, native, None).await;
        check(&format!("{name} untrusted"), untrusted.err().map(|_| ()).ok_or("trusted".to_string()));
        let named = https(&format!("https://127.0.0.1:{port}/"), native, Some(&pem)).await;
        check(&format!("{name} wrong name"), named.err().map(|_| ()).ok_or("trusted".to_string()));
    }
}

async fn get(url: &str, ca: Option<&String>) {
    let mut client = reqwest::Client::builder();
    if let Some(ca) = ca {
        let pem = std::fs::read(ca).unwrap_or_default();
        match reqwest::Certificate::from_pem(&pem) {
            Ok(ca) => client = client.add_root_certificate(ca),
            Err(e) => return println!("FAILED get: {ca}: {e}"),
        }
    }
    let client = match client.build() {
        Ok(client) => client,
        Err(e) => return println!("FAILED get: {e:?}"),
    };
    match client.get(url).send().await {
        Ok(response) => {
            println!("status {}", response.status().as_u16());
            println!("body {}", response.text().await.unwrap_or_default());
        }
        Err(e) => println!("FAILED get: {e:?}"),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("get") => get(&args[2], args.get(3)).await,
        _ => checks().await,
    }
}
