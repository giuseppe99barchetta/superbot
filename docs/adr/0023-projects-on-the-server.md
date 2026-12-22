# 0023: Projects live on the server, and a request belongs to one

Date: 2026-12-22. Status: accepted. Replaces 0010, changes 0011.

## Context

Projects were in each browser's `localStorage`: one made on the phone wasn't on the computer, and nothing entered them by itself.

## Decision

- A thread (ADR 0020) is in one project or in none. `thread_project` is the only place that says so: tasks, runs, cards and costs follow their thread. No row: never decided. A row without a project: the user chose none.
- `tasks.project` stays what it was, a label that `--continue` and the check for repeated tasks use as a border. It isn't the user's project.
- The project is chosen when a request starts, saved with its message in one transaction. Else the first task that works in a project's folder decides, the deepest folder first. The user's choice always wins, "No project" too.
- A folder is compared by its parts, and only within its area (the tasks' own folders, the workspace, the rest): a folder around the workspace doesn't take the work done in it. `tasks/<N>` stands for the repository of task N.
- Every run of a request, results apart, hears the project's name, folder and notes. The main Bot also hears whom to give work first: a preference, not a permission. The stored message stays the user's.
- Edits carry a `revision`; a stale one gets 409 and the project as it is. Projects are archived, never deleted.
- Browsers send their old projects at every start and delete nothing. The server knows a content by its hash, so a restored backup gets them back and a repeat does nothing. The same name with other notes, or another plan, becomes "Name (2)": no text is lost. The JSON is kept as it came in `project_imports`.
- The copies of ADR 0010 come in the same way at every start. `shared_projects` is no longer written.
- Projects are for the user's pages, with or without a password, and never for a Bot's token. Workflows still need the password; they take the project's id, and read its Bots and notes here.
- The Bridge can show one project, or "No project": what is in no active one, archived ones too, so that the parts make the total, the cost as well. The choice isn't saved. The left menu, the plans' limits and the budgets keep counting everything.
- The live event `projects` says only that something changed.

## Consequences

- New tables only: an older version ignores them, and what the browsers kept is still there for it.
- Full notes cost about 2000 tokens at every turn.
- A deleted Bot takes its messages with it: their costs go to "No project".

## Rejected

- The project's id on tasks, runs and cards: six copies to keep equal.
- A mark in the browser for "already sent": wrong after a backup is restored.
