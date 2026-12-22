# 0024: A request finds its thread: the Bot places it, the user moves it, a local model names it

Date: 2026-12-22. Status: accepted. Changes ADR 0020 where it says that no model groups anything.

## Context

Most messages are sent without choosing a thread, so every "and that one?" opened a new one, named after its first words.

## Decision

- **The Bot that answers places a new request.** Before a message with a thread of its own, the prompt has one line with up to 5 threads of the same chat active in the last 7 days (id and title, about 100 tokens). `botctl thread <id>` puts the running turn in one of them. It works with every harness, because it is a shell command. The server checks that it is the Bot's own running chat message, that nobody chose a thread for it, and that the target is one of those the prompt listed and still a thread (same chat, and same project if the user gave the request one). If the Bot does nothing, the thread stays new.
- **What moves is a turn**: the user's message and all it led to, also in other Bots' chats: answers, cards and their answers, tasks, results, notes. It is worked out from the links already stored, inside the thread. What has no link goes with the turn before it. A card's answer keeps the id of its card (`reply_to`); one from before that link is a turn of its own, because finding it by its words could take another message. One transaction, `thread_id` only.
- **The user can move any turn** ("In: title · Move" in the chat), to another thread of the chat or to one of its own, or merge a whole thread into another. A merge asked for a thread that has joined another one since, from a page not updated yet, is refused. If the message that names a thread leaves it, what stays is named after the next one. Nothing old is moved by itself.
- **A first line that may hold a secret goes in no other request's prompt**: its whole text is checked, for words like "password" too, before any cut. Its thread isn't listed, so only the user can put a request there. A secret with nothing that marks it can't be recognized.
- **Cards keep the rule of ADR 0020**, which reads the threads: a question closes if the user wrote after it in its thread, so a move can close one, or open it again when taken back. The page says when a move closed a question. Approvals never close this way.
- **A project** stays with its thread. A new thread starts in the project it came from; a thread that takes in all of another one takes its project too if it had none.
- **Titles**: `THREAD_TITLE_CMD` gets what to do as its last argument and the message on stdin, and prints a title. A command and not an address: the setup keeps its own model, filter of secrets and queue. It runs without a shell, one at a time, after the message is queued; a text that looks like it holds a secret is never sent. The answer is cut to one line of 5 words, and dropped if it is empty or odd. Without the command, or without an answer, the first words stay. The title is in `messages.thread_title` of the first message.

## Rejected

- A model that groups the messages on the server: it would need the conversation, and the Bot already has it.
- A list of threads in the system prompt: it changes all the time, and every change is sent again.
- Keeping questions open through a move: it needs a second rule next to the one that reads the threads.
