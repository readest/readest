# MCP server

AI apps that speak the [Model Context Protocol](https://modelcontextprotocol.io)
can read a user's library, highlights and notes from Readest Cloud at
`https://web.readest.com/api/mcp`. It is a route of the web app, so a
self-hosted Readest serves it at its own address.

| Part | Where |
| --- | --- |
| Protocol | `src/app/api/mcp/route.ts` |
| Tools and key check | `src/libs/mcp.ts` |
| Making and deleting the key | `src/app/api/mcp/key/route.ts` |
| Settings → Integrations → MCP Server | `src/components/settings/integrations/MCPForm.tsx` |
| Key table and queries | `docker/volumes/db/migrations/041_mcp.sql` |

## Connecting an app

Make a key in Settings → Integrations → MCP Server, then give the app the
server URL and the header `Authorization: Bearer <key>`. Most apps take the
`mcp.json` the page copies. In Claude Code:

```bash
claude mcp add --transport http readest https://web.readest.com/api/mcp \
  --header "Authorization: Bearer <key>"
```

An app that can only sign in with OAuth can't connect yet.

## Tools

| Tool | Reads |
| --- | --- |
| `list_books` | Books by title, author or status, with progress and number of highlights |
| `get_book` | One book: metadata, progress, counts and the user's notebook |
| `list_highlights` | Highlights and notes of one book or all, by text or date |

- They only read, and never return the text of a book beyond what the user
  highlighted.
- Results are ready to use: a percentage, a status by name, an ISO date, a link
  that opens the place in Readest. A raw field the model has to work out is one
  it will get wrong. Links open on web.readest.com, as in the exports.
- A page has at most 50 items. `total` counts every match and `next_offset`
  gives the next page.
- "Highlight" means what the exporters mean: an annotation or excerpt with text
  or a note. Those of deleted books are left out.
- Highlights and descriptions are text from outside, so the server's
  instructions tell the model not to follow anything written in them.

The queries run in Postgres and return one JSON value, since PostgREST cuts a
result off at 1000 rows without saying so.

## What an AI app can read

Everything the tools return. The MCP Server page in Settings lists the same for
users, before they make a key. `mcp-route.test.ts` fails when a tool returns a
field that is not here; add it to both lists first.

| Data | Fields | Tools |
| --- | --- | --- |
| Book | `title`, `author`, `format`, `group` | `list_books`, `get_book` |
| The book's ID, a fingerprint (partial MD5) of its file, which tells the same file apart from other editions | `book_id` | all |
| Reading | `status`, `progress_percent`, `added_at`, `updated_at` (changes when the book is read or edited) | `list_books`, `get_book` |
| Counts | `highlight_count`; `note_count` and `bookmark_count` in `get_book` | `list_books`, `get_book` |
| Metadata | `subtitle`, `publisher`, `published`, `language`, `identifier` (such as an ISBN), `subject`, `series`, `seriesIndex`, `description` | `get_book` |
| The user's notebook for the book, in full | `notebook` | `get_book` |
| Highlights, and text saved with Copy to Notebook | `text`, `note`, `color`, `page`, `created_at`, `book_title`, `book_author` | `list_highlights` |
| A web link to the book or highlight. A highlight's link has its ID and position in the book | `link` | all |

It can't read anything else Readest Cloud stores:

- book files, covers, and the text of a book that was not highlighted or copied
- bookmarks (only how many there are), drawings, entries in PDF forms
- deleted books, highlights and notes
- reading statistics, vocabulary, settings, dictionaries, fonts, bookshelves
- the account's email, plan and payments, and catalogs and other services it is
  connected to

An app that was cut off keeps what it already read, and so does its provider.

## The key

- One per account. A new key replaces the old one, which stops working at once.
- Only its SHA-256 is stored, so it can be shown only when it is made.
- It is not a session: it opens `/api/mcp` and no other route, and can't make or
  delete keys.
- `mcp_keys` and both functions are open to the service role only. The functions
  take the user id as an argument, so granting them to `authenticated` would let
  any account read any other.

## Protocol

The server keeps no session and never streams: each `POST` gets one JSON answer,
and `GET` gets `405`. It speaks `2026-07-28`, where every request describes
itself, and `2025-11-25` and `2025-06-18`, which start with `initialize`.

An account can make 30 requests a minute, counted apart from sync. See the
[sync throttle](sync-throttle.md).
