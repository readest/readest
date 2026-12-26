use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TTSVoice {
    pub id: String,
    pub name: String,
    pub lang: String,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TTSMessageEvent {
    pub code: String, // 'boundary' | 'error' | 'end'
    pub message: Option<String>,
    pub mark: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitResponse {
    pub success: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakArgs {
    pub text: String,
    #[serde(default)]
    pub preload: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakResponse {
    pub utterance_id: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopArgs {
    pub utterance_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetRateArgs {
    pub rate: f32,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPitchArgs {
    pub pitch: f32,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetVoiceArgs {
    pub voice: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetVoicesResponse {
    pub voices: Vec<TTSVoice>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetMediaSessionActiveRequest {
    pub active: bool,
    pub session_id: Option<String>,
    // Android: whether the media service should hold the app's audio focus for
    // this session. False when the session's audio plays through a WebView
    // media element, which Chromium already requests focus for (see
    // MediaPlaybackService.ownsAudioFocus). Defaults to true when absent.
    pub owns_audio_focus: Option<bool>,
    pub notification_title: Option<String>,
    pub notification_text: Option<String>,
    pub foreground_service_title: Option<String>,
    pub foreground_service_text: Option<String>,
    // Identity of the book being read, persisted so the Android Auto browse
    // tree can offer a "Resume last book" entry after the process is cold.
    pub book_hash: Option<String>,
    pub book_title: Option<String>,
    pub book_author: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMediaSessionStateRequest {
    pub playing: bool,
    pub session_id: Option<String>,
    pub position: Option<f64>,
    pub duration: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playback_rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_backward_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_forward_sec: Option<f64>,
    pub can_highlight_passage: Option<bool>,
    // Android: Play and Pause may act on the native playout player directly.
    pub native_playout: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMediaSessionMetadataRequest {
    pub session_id: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub artwork: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMediaLibraryRequest {
    pub books_json: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCarPlayStateRequest {
    pub active: bool,
    pub title: Option<String>,
    pub author: Option<String>,
}

// iOS: the book CarPlay started reading natively while the WebView was
// suspended, handed to the reader once the app is back on screen (#7566).
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeColdPlaybackResponse {
    pub book_hash: Option<String>,
    pub playing: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutEnqueueRequest {
    pub session: i32,
    pub index: i32,
    pub data: String,
    pub gap_ms: Option<f64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutEnqueueResponse {
    pub duration_ms: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutControlRequest {
    pub action: String,
    pub rate: Option<f64>,
    // Absolute file path for action "load" (Media Overlay continuous playout).
    pub path: Option<String>,
    // Seek target for actions "load" and "seek", in milliseconds.
    pub position_ms: Option<f64>,
    // Byte window [start, end) of `path` to play as the whole track: a stored
    // audio entry inside the book's zip. iOS also needs its MIME type, since
    // the file's own extension names the book.
    pub start: Option<u64>,
    pub end: Option<u64>,
    pub content_type: Option<String>,
    // Linux reads compressed narration directly from this ZIP entry.
    pub entry: Option<String>,
    // Android "set-loop": the A-B span to repeat, in ms of `path`.
    pub loop_start_ms: Option<f64>,
    pub loop_end_ms: Option<f64>,
    // iOS "set-stream-auth": headers to send with every request for a
    // streamed track whose URL starts with `path`, whether that server may
    // present a self-signed certificate, and the sign-in (a JSON POST
    // answering `accessToken`) that renews an expired bearer.
    pub headers: Option<HashMap<String, String>>,
    pub allow_self_signed_cert: Option<bool>,
    pub login_url: Option<String>,
    pub login_body: Option<String>,
    // iOS "set-next": the files to play in turn once `path`, the one playing,
    // ends (audiobook tracks, #8686); on Android always empty, to take back the
    // file queued. iOS "set-self-signed-streams": the URL prefixes whose streams
    // may present a self-signed certificate (#8998).
    pub paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutControlResponse {
    pub session: Option<i32>,
    // Android "set-loop": whether the span was set on the file now playing.
    // "set-next": whether `path` was still playing, so the files were set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armed: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutPositionResponse {
    pub session: i32,
    pub index: i32,
    pub position_ms: f64,
    pub playing: bool,
    // Android and iOS: the item the playlist ended on, once nothing is current.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_index: Option<i32>,
    // iOS: the item that failed, once nothing is current.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_index: Option<i32>,
    // iOS: it failed because it can't be decoded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undecodable: Option<bool>,
    // iOS: the bytes that have come in for the item, while it waits for data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub received_bytes: Option<i64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    // The plugin's Kotlin and Swift sides read the payload re-serialized from
    // these structs, so a field missing here never reaches them.
    #[test]
    fn playout_control_keeps_the_a_b_loop_fields() {
        let request: PlayoutControlRequest = serde_json::from_value(serde_json::json!({
            "action": "set-loop",
            "path": "/cache/ch1.mp3",
            "loopStartMs": 65000.0,
            "loopEndMs": 80000.0,
        }))
        .unwrap();
        let forwarded = serde_json::to_value(&request).unwrap();
        assert_eq!(forwarded["loopStartMs"], 65000.0);
        assert_eq!(forwarded["loopEndMs"], 80000.0);

        let response: PlayoutControlResponse =
            serde_json::from_value(serde_json::json!({ "session": 3, "armed": true })).unwrap();
        assert_eq!(serde_json::to_value(&response).unwrap()["armed"], true);
    }

    #[test]
    fn playout_control_keeps_the_set_next_paths() {
        let request: PlayoutControlRequest = serde_json::from_value(serde_json::json!({
            "action": "set-next",
            "path": "https://abs.example/api/items/1/file/1?token=t",
            "paths": [
                "https://abs.example/api/items/1/file/2?token=t",
                "https://abs.example/api/items/1/file/3?token=t",
            ],
        }))
        .unwrap();
        let forwarded = serde_json::to_value(&request).unwrap();
        assert_eq!(
            forwarded["paths"],
            serde_json::json!([
                "https://abs.example/api/items/1/file/2?token=t",
                "https://abs.example/api/items/1/file/3?token=t",
            ])
        );
    }

    #[test]
    fn playout_position_keeps_the_failed_index() {
        let position: PlayoutPositionResponse = serde_json::from_value(serde_json::json!({
            "session": 5,
            "index": -1,
            "positionMs": 4000.0,
            "playing": false,
            "failedIndex": 2,
            "undecodable": true,
        }))
        .unwrap();
        let forwarded = serde_json::to_value(&position).unwrap();
        assert_eq!(forwarded["failedIndex"], 2);
        assert_eq!(forwarded["undecodable"], true);
    }

    #[test]
    fn playout_position_keeps_the_received_bytes() {
        let position: PlayoutPositionResponse = serde_json::from_value(serde_json::json!({
            "session": 5,
            "index": 0,
            "positionMs": 42000.0,
            "playing": false,
            "receivedBytes": 680000,
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&position).unwrap()["receivedBytes"],
            680000
        );
    }

    #[test]
    fn playout_control_keeps_the_stream_auth_fields() {
        let request: PlayoutControlRequest = serde_json::from_value(serde_json::json!({
            "action": "set-stream-auth",
            "path": "https://home.example/bookorbit/",
            "headers": { "Authorization": "Bearer t1" },
            "allowSelfSignedCert": true,
            "loginUrl": "https://home.example/bookorbit/api/v1/auth/login",
            "loginBody": "{}",
        }))
        .unwrap();
        let forwarded = serde_json::to_value(&request).unwrap();
        assert_eq!(forwarded["headers"]["Authorization"], "Bearer t1");
        assert_eq!(forwarded["allowSelfSignedCert"], true);
        assert_eq!(
            forwarded["loginUrl"],
            "https://home.example/bookorbit/api/v1/auth/login"
        );
        assert_eq!(forwarded["loginBody"], "{}");
    }

    #[test]
    fn media_session_state_keeps_playback_rate_and_skip_intervals() {
        let request: UpdateMediaSessionStateRequest = serde_json::from_value(serde_json::json!({
            "playing": true,
            "position": 12000.0,
            "duration": 60000.0,
            "playbackRate": 1.5,
            "skipBackwardSec": 15.0,
            "skipForwardSec": 30.0,
        }))
        .unwrap();
        let forwarded = serde_json::to_value(&request).unwrap();
        assert_eq!(forwarded["playbackRate"], 1.5);
        assert_eq!(forwarded["skipBackwardSec"], 15.0);
        assert_eq!(forwarded["skipForwardSec"], 30.0);

        let minimal: UpdateMediaSessionStateRequest = serde_json::from_value(serde_json::json!({
            "playing": false,
        }))
        .unwrap();
        let minimal_json = serde_json::to_value(&minimal).unwrap();
        assert!(minimal_json.get("playbackRate").is_none());
        assert!(minimal_json.get("skipBackwardSec").is_none());
        assert!(minimal_json.get("skipForwardSec").is_none());
    }
}
