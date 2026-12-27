# 0009. Workspace, project chats and files

Accepted

## Context

SuperBot has one conversation and one memory file per Bot. Harnesses may own their session history. The browser needs to combine these resources without depending on a particular harness.

## Decision

Project membership, file shortcuts and task links live in browser storage. Removing a project leaves the underlying resources intact. Project chat sends a labeled message to each selected Bot and groups replies using the originating message ID. Each Bot sees its own chat. Sharing a reply with the others requires quoting it. The view uses the messages loaded for each Bot. Reusing the same project name can bring back earlier messages.

A branch creates a separate Bot with a fresh session. Up to 20 available messages ending at the chosen message become an editable draft, limited to 50,000 UTF-16 code units. The user reviews it before sending. The new Bot uses the same harness and starts with its own default memory and settings.

The server exposes read-only browsing under the shared workspace and per-Bot attachments. Reads reject dot paths, symbolic links, hard-linked files and non-regular files. The browser lists up to 1,000 entries per directory, reads files up to 10 MiB and previews UTF-8 text up to 1 MiB. HTML previews use a sandbox with scripts disabled, in a frame inside a page whose policy loads nothing; links to resources and frames in the file are made harmless, so opening one contacts no other site. Running its scripts is a choice of the user, where the browser allows it: ADR 0041. Keep secrets outside the workspace. A project does not limit access to the shared workspace.

Memory edits compare against the original text under the same lock as server memory appends. A stale save or undo fails. External tools that write directly to the file do not participate in this lock.

A workflow is a scheduled routine with an optional condition. Existing routines default to every scheduled run. The server evaluates the condition at the scheduled minute. A skipped trigger consumes that minute and does not enqueue a message.

## Consequences

Project organization stays on this device by default. See [ADR 0010](0010-project-copies.md) for optional server copies. Messages, tasks, files, memory and scheduled routines remain on the server. Browser speech features depend on local browser support and may use a remote speech service.
