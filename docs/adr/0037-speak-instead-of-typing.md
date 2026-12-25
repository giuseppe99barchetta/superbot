# 0037: Speak instead of typing

Date: 2026-12-26. Status: proposed.

## Context

The chat had the browser's own dictation: not in every browser, and in some the audio goes to its maker. The server can already write down Telegram's voice messages with a program of the user's own. The user wants to speak also in the Office and in a note to a job at work.

## Decision

- **The same program writes it down** (`TELEGRAM_STT_CMD`, `stt.rs`), on this server. The audio goes nowhere else and is deleted at once. Without the program the chat keeps the browser's dictation, and the Office has no microphone.
- **Never sent by itself.** The words go after what is already written, and you read them and press Send. For 0.4 s after the buttons change, Send takes no tap: it may have been for the button that was there.
- **Hold and speak, or tap and tap Done.** Holding alone isn't enough: the first question about the microphone breaks it, and not everybody can hold.
- **The place is fixed when you begin**, and the state is the store's, not a component's. Going elsewhere halfway ends the recording, and the words go to the Bot you were speaking to. So do they when the app goes to the background, and at 90 seconds.
- **What was said is kept until it is written down.** No answer, a busy server or a timeout leave the recording in the page's memory, with Try again and Discard. No words heard: speak again.
- **One at a time**, in the page and on the server, because it takes every core. Telegram waits, the page is told.

## Limits

- The recording is only in memory: a reload loses it. An update of the page waits for it.
- A program that hears nothing and one that fails look the same.
- A note whose job ended while the recording couldn't be written down goes on in the Bot's chat.
- Over plain HTTP from another machine browsers give no microphone: the button isn't there.
- Tried in Chromium with a fake microphone, not on a real iPhone or Firefox: holding the button, the microphone's question at each start of the installed app, a call coming in.
