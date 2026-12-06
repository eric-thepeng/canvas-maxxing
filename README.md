# AI Canvas

A local chat beside an infinite canvas. AI Canvas runs the Claude Code CLI you already installed, shows the stream in a calmer UI, and keeps the parts worth saving: links, files, code, diagrams, HTML previews, and notes.

It does not read, store, or proxy credentials. Sign in with `claude` itself.

## Install

You need Node 20+ and [Claude Code](https://code.claude.com/docs/en/setup) on your PATH. On a Mac, after Claude Code is installed and you have signed in once in a terminal:

```bash
git clone <this-repo> canvas-maxxing
cd canvas-maxxing
npm install
npx aicanvas
```

Run that last command from the project you want Claude to work in. `npx .` from this repo does the same thing. The first launch builds the UI, then opens `http://127.0.0.1:4317`.

For UI development:

```bash
npm run dev
```

That serves the app at [http://127.0.0.1:4317](http://127.0.0.1:4317) and the API at port 4318.

If `claude` is not on your PATH, the app starts in demo mode and says so. Demo mode replays a realistic stream so you can try the canvas without a login.

## Using it

The left side is the conversation. The right side is the canvas.

- Send a message. URLs and file paths in it become cards, without duplicates.
- Drag the divider between the chat and the canvas to resize the chat (from 280px up to about 70% of the window). Double-click the divider to reset it to a third. The width is remembered in this browser.
- Select text in a reply and drag the handle onto the canvas. The card keeps the markdown and remembers the message, so **Chat** on the card scrolls back to it.
- The clock on a card opens its history: who created it, when, and a timeline of later edits. A previous version of the text can be opened from that timeline. Cards saved before history existed show up as created by unknown.
- **Pin** on a message, code block, or HTML preview saves that block.
- Claude can pin too, through a local MCP server (`pin_card`, `read_canvas`, `read_selection`, `update_card`). The server listens on `127.0.0.1` with a token that lasts for this launch, and it is passed with `--mcp-config`. Your `~/.claude` settings are not modified.
- Select one or more cards. They show up as chips on the next message and are included as context.
- Drop a file, link, or note straight onto the canvas. **Add text** drops a text box you can type into. Dropped files show as a compact chip with a type icon; hover and expand to preview them in place.
- Files Claude writes or edits with Write/Edit become file cards.
- HTML and React blocks render in an iframe sandboxed with `allow-scripts` only. Local files are served by the token-checked server.
- Permission prompts show Allow / Deny. The mode picker (Ask, Accept edits, Plan, Don't ask, Bypass) is sent as `--permission-mode`. Ask mode points `--permission-prompt-tool` at `mcp__aicanvas__permission_prompt`.
- The terminal button opens an interactive `claude` session when the optional `node-pty` package is installed (`npm install node-pty`).

Chats and the canvas are stored in `.aicanvas/` inside the project (`canvas.json`, `sessions/`, `assets/`). Reopen the app in that directory and they come back. A later message in the same chat resumes the Claude session id.

## Tests

```bash
npm test
npm run test:e2e
npm run check:claude
```

`check:claude` runs only when `claude` is on your PATH. It checks that the flags this app passes are accepted. It does not start a logged-in turn.

## What was not verified against a signed-in CLI

This environment has Claude Code 2.1.337 installed, and `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode default --permission-prompt-tool mcp__aicanvas__permission_prompt --mcp-config … --append-system-prompt-file …` is accepted (the process exits cleanly when stdin is closed). A multi-turn session with a logged-in account was not run, so streaming, resume, and the live permission tool were not observed against the real CLI. The UI and canvas are covered by a mock adapter that replays the same stream-json events, including an MCP `pin_card` call.

The agent is behind `AgentAdapter` in `src/server/adapters/`. Claude Code is the first implementation. An Electron shell and other agents can be added there later.

## License

canvas-maxxing is released under the [MIT license](LICENSE). The command is still `npx aicanvas`, and project data stays in `.aicanvas/`.
