use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use std::{net::Ipv4Addr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::Url;

const CLIENT: &str = "soul-desktop";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn nonce() -> Result<String> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "randomness unavailable")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

struct Login {
    listener: TcpListener,
    redirect: String,
    state: String,
    verifier: String,
}

impl Login {
    async fn bind() -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let redirect = format!("http://{}/callback", listener.local_addr()?);
        Ok(Self {
            listener,
            redirect,
            state: nonce()?,
            verifier: nonce()?,
        })
    }

    fn authorize(&self, origin: &Url) -> Result<Url> {
        let challenge =
            URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, self.verifier.as_bytes()));
        let mut url = origin.join("/api/oauth/authorize")?;
        url.query_pairs_mut().extend_pairs([
            ("client_id", CLIENT),
            ("response_type", "code"),
            ("scope", "desktop"),
            ("redirect_uri", self.redirect.as_str()),
            ("state", &self.state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ]);
        Ok(url)
    }

    async fn callback(self) -> Result<(String, String, String)> {
        loop {
            let (mut stream, _) = self.listener.accept().await?;
            let result = timeout(Duration::from_secs(3), read_code(&mut stream, &self.state)).await;
            if let Ok(Ok(code)) = result {
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nReturn to Soulstream Desktop to finish signing in.").await;
                return Ok((code, self.redirect, self.verifier));
            }
            let _ = stream
                .write_all(
                    b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
                )
                .await;
        }
    }
}

async fn read_code(stream: &mut TcpStream, state: &str) -> Result<String> {
    let mut bytes = [0; 8192];
    let mut n = 0;
    while !bytes[..n].windows(4).any(|w| w == b"\r\n\r\n") {
        let count = stream.read(&mut bytes[n..]).await?;
        if count == 0 {
            return Err("incomplete callback".into());
        }
        n += count;
    }
    let line = std::str::from_utf8(&bytes[..n])?
        .lines()
        .next()
        .ok_or("missing request")?;
    let query = line
        .strip_prefix("GET /callback?")
        .and_then(|s| s.split_once(' '))
        .ok_or("invalid path")?
        .0;
    let params = url::form_urlencoded::parse(query.as_bytes());
    if !params.clone().any(|(k, v)| k == "state" && v == state) {
        return Err("invalid state".into());
    }
    Ok(params
        .into_owned()
        .find(|(k, v)| k == "code" && !v.is_empty())
        .ok_or("missing code")?
        .1)
}

pub async fn sign_in(origin: Url) -> Result<Url> {
    let login = Login::bind().await?;
    open::that_detached(login.authorize(&origin)?.as_str())?;
    let (code, redirect, verifier) = timeout(Duration::from_secs(300), login.callback()).await??;
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()?;
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("client_id", CLIENT),
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
        ])
        .finish();
    let token = client
        .post(origin.join("/api/oauth/token")?)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    #[derive(serde::Deserialize)]
    struct Token {
        access_token: String,
    }
    let ticket = client
        .post(origin.join("/api/oauth/desktop/ticket")?)
        .bearer_auth(serde_json::from_slice::<Token>(&token)?.access_token)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    #[derive(serde::Deserialize)]
    struct Ticket {
        ticket: String,
    }
    let mut redeem = origin.join("/api/oauth/desktop/redeem")?;
    redeem
        .query_pairs_mut()
        .append_pair("ticket", &serde_json::from_slice::<Ticket>(&ticket)?.ticket);
    Ok(redeem)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_one_shot_callback_and_pkce() {
        tauri::async_runtime::block_on(async {
            let mut login = Login::bind().await.unwrap();
            let addr = login.listener.local_addr().unwrap();
            assert_eq!(addr.ip(), Ipv4Addr::LOCALHOST);
            assert_ne!(addr.port(), 0);
            login.verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into();
            let auth = login
                .authorize(&Url::parse("https://soul.test").unwrap())
                .unwrap();
            let params: std::collections::HashMap<_, _> = auth.query_pairs().into_owned().collect();
            assert_eq!(params["code_challenge_method"], "S256");
            assert_eq!(
                params["code_challenge"],
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
            );
            assert_eq!(params["redirect_uri"], format!("http://{addr}/callback"));
            let task = tauri::async_runtime::spawn(login.callback());
            for (state, status) in [("wrong", "400"), (params["state"].as_str(), "200")] {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                stream.write_all(format!("GET /callback?state={state}&code={status} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes()).await.unwrap();
                let mut response = String::new();
                stream.read_to_string(&mut response).await.unwrap();
                assert!(response.starts_with(&format!("HTTP/1.1 {status}")));
            }
            assert_eq!(task.await.unwrap().unwrap().0, "200");
            assert!(TcpStream::connect(addr).await.is_err());
        });
    }
}
