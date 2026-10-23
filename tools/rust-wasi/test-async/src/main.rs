//! tokio's networking and reqwest on the playground's std, each check a
//! line: `ok NAME` or `FAILED NAME: why` (app/test/e2e/wasi-sockets.spec.ts).
//!
//!     async-check            a tokio server and client of its own, reqwest to it
//!     async-check get URL    reqwest GET URL: its status and body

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
}

async fn get(url: &str) {
    match reqwest::get(url).await {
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
        Some("get") => get(&args[2]).await,
        _ => checks().await,
    }
}
