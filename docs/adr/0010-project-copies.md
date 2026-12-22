# 0010. Project copies across devices

Superseded by 0023

## Context

People using the same SuperBot server on multiple devices need a way to move project organization between browsers. Existing local projects can contain private names and file paths.

## Decision

Use an explicit save and load flow in Workspace → Projects → Server copies. Only a signed-in user can access this feature. Saving includes the name, project notes, Bot IDs, task IDs and file shortcuts. It leaves file contents and messages in their existing locations. Local changes stay on the device until the user saves again.

The server keeps one SQLite row per project name. Creation requires an unused name. Updates and deletion compare the revision shown in the dialog in the same SQL statement as the change. A stale operation returns HTTP 409. Refresh to see the current copy. Loading over a local project requires confirmation and offers undo.

## Consequences

Deleting a local project leaves its server copy intact and vice versa. A server copy is a snapshot, with no background synchronization or new access permissions. The same signed-in server account can manage all copies. The feature is unavailable on passwordless installations.
