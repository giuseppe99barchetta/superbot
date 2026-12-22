//! Gzip for text that is whole in memory: the app's files and the API's JSON. A stream (`/api/events`, a backup
//! download) has no known size and always goes out as it is: compressing would hold its parts back.

use axum::body::{to_bytes, Body, HttpBody};
use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use flate2::{write::GzEncoder, Compression};
use std::io::Write;

/// Below this a packet goes out anyway.
const MIN: u64 = 1024;

pub async fn gzip(req: Request, next: Next) -> Response {
    let wanted = accepts(req.headers());
    let mut res = next.run(req).await;
    let size = res.body().size_hint().exact();
    if res.status() != StatusCode::OK || size.is_none_or(|n| n < MIN) || !is_text(res.headers()) || res.headers().contains_key(header::CONTENT_ENCODING) {
        return res;
    }
    res.headers_mut().append(header::VARY, HeaderValue::from_static("accept-encoding"));
    if !wanted {
        return res;
    }
    let (mut head, body) = res.into_parts();
    let plain = to_bytes(body, usize::MAX).await.expect("a body of known size is in memory");
    let mut out = GzEncoder::new(Vec::with_capacity(plain.len() / 3), Compression::default());
    let small = out.write_all(&plain).and_then(|_| out.finish()).expect("writing to a Vec");
    head.headers.remove(header::CONTENT_LENGTH); // set again from the new body
    head.headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    Response::from_parts(head, Body::from(small))
}

fn accepts(headers: &HeaderMap) -> bool {
    headers.get_all(header::ACCEPT_ENCODING).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).any(|item| {
        let (name, q) = item.split_once(';').unwrap_or((item, ""));
        let refused = q.trim().strip_prefix("q=").is_some_and(|q| q.parse() == Ok(0.0));
        name.trim().eq_ignore_ascii_case("gzip") && !refused
    })
}

fn is_text(headers: &HeaderMap) -> bool {
    let kind = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    (kind.starts_with("text/") && !kind.starts_with("text/event-stream")) || kind.starts_with("application/json") || kind.starts_with("application/manifest+json")
}
