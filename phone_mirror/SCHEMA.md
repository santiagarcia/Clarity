# Clarity phone mirror, data schema

Reader mirror.html in this folder. Writer the main Claude session, with db_write, after each narrate. Date 11 Dec 2026.
Status built and tested by the builder only. Revised after the first independent review ("publish after fixes").

The page reads two things and nothing else.

* The collection `passages`, one document per passage.
* The document `state/now`, the current status and what waits for the reader.

Paths are single slash-joined strings. An odd number of segments is a collection (`passages`), an even number a document (`passages/p0007`, `state/now`). The page opens `db.collection("passages")` and `db.doc("state/now")`, falling back to `db.collection("state").doc("now")`. It subscribes once to each, sorts passages by `seq` itself, and shows them newest first. Every value is shown as plain text. Fields the page does not know are ignored. A value over its cap is cut on screen with an ellipsis, but the writer must respect the caps, they are part of the privacy rule.

The page never relies on document ids. It links an answer to its question by `reply_to_seq`.

## passages/pNNNN

Document id `p` plus the zero padded `seq`, for example `p0007`.

```json
{
  "seq": 7,
  "title": "Where stress gathers",
  "beats": [
    {"text": "Around the round hole the pull is three times larger.", "cue": "round hole"},
    {"text": "That number comes from the formula on the board.", "cue": "formula"}
  ],
  "kind": "answer",
  "at": "2026-12-11T15:04:05Z",
  "reply_to_seq": 6
}
```

| Field | Type | Cap | Rule |
| --- | --- | --- | --- |
| seq | integer | 1 to 999999 | Strictly increasing, one per passage. Never reused. |
| title | string | 80 characters | A short place name, for example "Where stress gathers". Never a file's content. |
| beats | array | 1 to 8 items | One item per narrated beat, in spoken order. |
| beats[].text | string | 200 characters | The spoken line, plain words. No markup is ever interpreted. |
| beats[].cue | string or empty | 40 characters | The word on the line to colour. Must appear inside `text` (case is ignored). |
| kind | string | one of five | `claude` Claude explains. `you` the reader's own words, paraphrased or redacted (privacy rule P1), shown in purple. `answer` Claude answering one of the reader's messages, shown with that message quoted in purple. `question` Claude asks the reader something, shown with "Answer on your computer". `decision` a decision was proposed, shown with "Approve on your computer". Unknown values are shown as `claude`. |
| at | string | 32 characters | ISO 8601 time in UTC, for example `2026-12-11T15:04:05Z`. Never in the future. The page marks a time more than 2 minutes ahead of the phone's clock as suspect and does not use it for "Last update". |
| reply_to_seq | integer or null | | For `answer`, the `seq` of the passage it answers, which must be lower than this `seq`. Otherwise null. |

Whole document at most 4 KB as JSON.

## state/now

One document, overwritten in place.

```json
{
  "status": "explaining",
  "detail": "Plate with a hole, second stop of four",
  "at": "2026-12-11T15:04:05Z",
  "open_questions": ["Is the plate steel or aluminium?"],
  "decisions": [{"title": "Run the steel plate?", "summary": "A finer mesh, about four minutes. Nothing has started."}]
}
```

| Field | Type | Cap | Rule |
| --- | --- | --- | --- |
| status | string | 24 characters | One short word or two, for example explaining, reading, planning, editing, testing, running, waiting for you, idle. A status containing "waiting" shows a coral dot. |
| detail | string | 120 characters | One plain line on what is happening now. |
| at | string | 32 characters | ISO 8601 UTC time of this write, never in the future. |
| open_questions | array of strings | 5 items, 160 characters each | Questions Claude has asked that are still open. Read only, "Answer on your computer". |
| decisions | array of objects | 3 items | Decisions waiting. Read only, "Approve on your computer". |
| decisions[].title | string | 80 characters | The question in plain words, for example "Run the steel plate?". |
| decisions[].summary | string | 240 characters | What would happen and roughly what it costs, in words. Nothing that the privacy rule forbids. |

Whole document at most 4 KB as JSON. Write `open_questions: []` and `decisions: []` when nothing waits, so stale items disappear.

## What the page shows when data is missing

| Situation | Shown |
| --- | --- |
| `use("db")` still pending after 10 s | "Still connecting, this can take a minute" (it can take over 60 s) |
| `use("db")` resolves to null or fails | "The session's data cannot be reached right now" |
| `passages` gives nothing in 10 s, or errors | "Cannot read the session" |
| `state/now` gives nothing in 10 s, or errors | Status "Status unavailable", grey dot. A passages snapshot never clears this. |
| Newest trusted time 15 minutes or more ago | Grey dot, banner "No update for N minutes, the session may have stopped" |
| The latest snapshot of either listener has `metadata.fromCache` true | Banner "Offline, showing a saved copy" |

## Privacy rule, what must never be written

The page is private, but its data still leaves this computer and sits in claude.ai. The documents carry only what a narrated sentence would say aloud, never the material behind it.

Never write any of these, in any field.

1. File contents. No code lines, no input decks, no result numbers copied from files. A title of at most 80 characters naming a file or a place is allowed.
2. Email addresses, email text, names of correspondents, or anything read from mail.
3. Paths outside the project. No drive letters, user folders, home directories, network shares, HPC paths or hostnames. A short relative path inside the project, for example `src/solver.f`, is allowed in a title or beat.
4. Material constants, property arrays or fitted parameters, from any model.
5. Collaborators' private data, code or numbers, or anything under an access agreement. Name it in general words, do not quote it.
6. Secrets. No tokens, pairing codes, bridge URLs, ports, cookies, passwords, API keys, session ids.
7. Approvals or anything that looks like one. The phone never approves. Do not write "approved" for a decision that is still open, and remove a decision from `state/now` once it is settled on the computer.
8. Another person's words or opinions, except the reader's own messages paraphrased under P1. Advisors, coauthors, colleagues and invitees are named only as a role and never quoted.

And these four rules on top.

* **P1. The reader's own words.** A `you` passage is paraphrased or redacted under rules 1 to 6, like everything else. His message is not copied verbatim if it carries a path, a number, a name or anything else on the list.
* **P2. Narrated is not cleared.** Private numbers stay out even when they were said aloud in the narration on the computer. Write "the fitted constants" rather than their values.
* **P3. The checker is a net, not the read.** `python -I -B mirror_test.py --check FILE.json` checks shape and caps, rejects future times, and flags what it can see: emails, drive or absolute paths, URLs and local addresses, secret words, long opaque strings, digit-dense strings, and a short denylist of names of collaborators and partner institutions, sponsors and materials. The public copy ships placeholder entries only; the real list lives in a local, git-ignored `denylist.local.txt` beside `mirror_test.py`, one name per line. Passing it does not prove a document is private. The writer still reads every document once as if a stranger saw it.
* **P4. Never shared, cleared each session.** The artifact must never be shared or published to the web. Clearing the whole `passages` collection and `state/now` at the end of each session is the default; keep them only when the reader asks.

## Retention

Keep at most the newest 300 passages; the page shows at most that many. Clear everything at the end of the session (P4).

## Writer checklist, before each db_write

* `seq` is one more than the last, the id is `p` plus the zero padded `seq`, `reply_to_seq` points to an earlier passage.
* `at` is the current UTC time, never ahead.
* Every string is under its cap, every array under its item cap, the JSON under 4 KB.
* Each cue appears in its beat's text.
* Nothing from the privacy list, including P1 and P2. Run the checker, then read the document once.
* `state/now.at` is updated on every write, so "Last update" tells the truth.

Name the checked file after its id, `p0007.json` or `now.json`, or pass `--kind passage` or `--kind state`.
