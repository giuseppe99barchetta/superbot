# 0049: Local voices, chosen in Settings

**Status:** accepted.

SuperBot speaks nothing on the server, but scripts on the same machine do (phone calls, for one). The user wants to
hear the installed voices and pick one.

- **A program of the installation's own** (`TTS_CMD`), as for transcripts (ADR 0037): no engine, voice or model in the
  repository. It runs without a shell or secrets, as `TELEGRAM_STT_CMD` does.
- **The choice is a file**, `DATA_DIR/tts-voice`, one line with the voice's id: a script reads it with no API, token or
  database. It is not part of backups, since the voices are installed per machine.
- No voice replies: the chat's "Read aloud" stays the browser's own.
