# M0 spike: Milkdown as the Markdown editor

Status: two of three pass marks pass. The IME mark fails in automated testing at a low rate and needs a manual check before M1 builds on it.

| Mark | Target | Result | Verdict |
| --- | --- | --- | --- |
| (a) Round trip | 200 files, zero unintended changes | 200 of 200 byte-identical without edits, 0 damaged with the plain serializer | PASS |
| (b) Keystroke latency | p95 under 50 ms, 1,000-line file | p95 3.3 to 5.0 ms to the next frame | PASS |
| (c) IME | Japanese and Chinese composition works | 7 of 656 synthetic compositions left stray text, 0 of 240 on a bare ProseMirror view | FAIL (needs manual check) |

Tested with `@milkdown/kit` 7.24 in Electron 45.6 on macOS 15.8 (Apple silicon, 120 Hz display), from branch `feature/m0-spike-milkdown`.

## What was built

- `packages/editor-md/src/editor.ts`: `createMarkdownEditor(host, markdown)` returns `getMarkdown`, `setMarkdown` and `destroy`. It loads the CommonMark, GFM, history and listener presets.
- `packages/editor-md/src/math.ts`: our own parser extension for `$$` math blocks and `$...$` or `$$...$$` inline math, with matching editor nodes. Mermaid blocks are ordinary fenced code with the language `mermaid`, so they need nothing extra.
- `packages/editor-md/src/code-block-meta.ts`: keeps the text after the language on a code fence (for example `ts title="a.ts"`). Without it the stock schema drops that text.
- `packages/editor-md/src/tab-kind.ts`: the `markdown` tab kind, registered in `renderer.ts`.
- `packages/editor-md/scripts/generate-corpus.mjs`: writes the 200-file corpus and the 1,000-line performance file from a fixed seed (`pnpm --filter @kentedesk/editor-md generate:corpus`). Running it again gives the same bytes.
- `packages/editor-md/src/spike/`: the round-trip test and a test-only hook that the Electron spec drives. The hook installs only when the window opens with the `#spike-milkdown` hash.
- `apps/desktop/e2e/spike-milkdown.spec.ts`: latency and IME measurements in the built app.

## (a) Round trip

### Corpus

200 files, 25 kinds of content rotated so each file leans on one kind: ATX and setext headings, emphasis, nested and ordered lists (including lists starting at other numbers), task lists, GFM tables with alignment, fenced and indented code, code fences with info strings, mermaid, math blocks and inline math, prices with `$` that are not math, block quotes with lazy lines, hard breaks (two spaces and backslash), inline and reference links, images, autolinks, raw HTML, footnotes, escapes and entities, thematic breaks in three styles, and strikethrough. Every 23rd file has triple blank lines, every 17th file has no final newline, and every 10th file uses CRLF line endings.

### What counts as an unintended change

A round trip loads a file, serializes it without any edit, and compares.

- Identical: the bytes match.
- Normalized: the bytes differ, but both versions parse to the same tree. Before comparing we drop source positions, resolve reference links to their targets, convert CRLF to LF, merge adjacent text nodes and treat a list as loose if any item is loose. Examples: a setext heading becomes ATX, `* * *` becomes `***`, a two-space hard break becomes a backslash, `[text][ref]` becomes `[text](url)`, three blank lines become one.
- Damaged: the trees differ. Any text lost, added or changed, any change in code or math content, a node changing type, or an attribute changing (link target, image title, code language).

An unintended change is any damage, or any normalization in a part of the file the user did not edit. Normalizing the block the user edited is acceptable.

### Results

`pnpm --filter @kentedesk/editor-md test` runs `src/spike/roundtrip.test.ts`. Set `SPIKE_REPORT=<file>` to get per-file JSON.

| Mode | Identical | Normalized | Damaged |
| --- | --- | --- | --- |
| Source kept for unedited blocks (default) | 200 | 0 | 0 |
| Serializer only | 9 | 191 | 0 |

The default mode turns on Milkdown's option that keeps the original text of every block the user has not touched. Only edited blocks go through the serializer.

The serializer-only row shows what happens to an edited block. Grouped by the first changed line (a rough heuristic): code fence style 25, other 24 (mostly a lazy block quote line gaining `>`), whitespace 22, blank lines 21, escaping 17, heading style 16, reference links 15, line endings 14, padding 13, list numbering 12, thematic break style 12.

Damage found and fixed during the spike: 16 files lost the text after the language on a code fence (`ts title="x"` became `ts`). `code-block-meta.ts` fixes it. An empty math block also gained a blank line. Fixed in `math.ts`.

Edit locality test: in each file, type one character at the end of a paragraph, serialize, and check that nothing outside that paragraph changed.

- 178 files: only the edited paragraph changed.
- 19 files: something outside it changed, but only by normalization, with no damage. Two causes. In the triple-blank-line files, the blank lines next to the edited block collapse to one. When the edited paragraph uses reference links, they become inline links (`[a][ref-4]` becomes `[a](https://... "Reference 4")`).
- 3 files: no suitable paragraph to edit.
- 0 files: damage.

CRLF files keep CRLF after an edit (checked on file 024: 38 CRLF, 0 bare LF).

Verdict: PASS. Saving an untouched file changes nothing, and no tested edit damages content. The two locality problems above are cosmetic and should be fixed in M1 (see Problems).

## (b) Keystroke latency

Method: the built app opens the spike hook and mounts the 1,000-line file (`fixtures/perf/large-1000.md`: 27 tables, 27 math blocks, 27 mermaid blocks, plus lists and code). For each of six cursor positions (heading, paragraph, table cell, list item, code block, end of file), Playwright types 50 characters with 40 ms between keys. Latency is measured from the keydown event's timestamp to the next animation frame after the DOM changed ("frame"), and to the first task after that frame ("painted", an upper bound on paint). A second pass types 100 characters with no delay.

Three runs, 300 keystrokes each, window visible and focused, median frame gap 8.3 ms:

| Run | Frame p50 | Frame p95 | Frame max | Painted p95 | Burst painted p95 |
| --- | --- | --- | --- | --- | --- |
| 1 | 1.3 ms | 5.0 ms | 133.8 ms | 5.7 ms | 28.4 ms |
| 2 | 1.3 ms | 3.7 ms | 7.6 ms | 4.3 ms | 27.9 ms |
| 3 | 1.3 ms | 3.3 ms | 8.7 ms | 3.9 ms | 26.9 ms |

The 133.8 ms maximum in run 1 came from the first position typed (heading, p95 47.9 ms for that position). Runs 2 and 3 typed the same position with a maximum of 6.3 and 8.7 ms, so it is warm-up after mount. Mounting the 1,000-line file took 78 to 81 ms.

Verdict: PASS, about ten times under the target. This was one fast machine. A slower Windows or Linux machine should be checked in M1, but the margin is large.

## (c) IME composition

Method: Chrome DevTools Protocol, `Input.imeSetComposition` for each step of the composition and `Input.insertText` to commit. Japanese composes にほんご and commits 日本語. Chinese composes z, zh, ... zhongwen and commits 中文. Each runs at the start of a paragraph, the middle of a paragraph, inside a table cell and inside a list item. The same steps run on a bare ProseMirror view with a paragraph-only schema as a control.

| Editor | Compositions | Wrong result |
| --- | --- | --- |
| Milkdown | 656 | 7 (1.1%) |
| Bare ProseMirror control | 240 | 0 |

Failures seen: `cellにほん日本語`, `Alpha beta 日本語日本語gamma`, `zhongwe中文Alpha`, `Alpha beta zh中文gamma`, `item onezh中文`. In each, the uncommitted text from a composition step stayed in the document next to the committed text, or the commit happened twice. They are spread over all four positions and both languages, and a failure does not repeat when the same case runs again.

What we know: the control never failed, so the cause is in what Milkdown adds on top of ProseMirror, or in the test hook's teardown between cases. Milkdown's plugin that re-inserts composition text only acts when the cursor is between two inline atoms, which none of these cases are. Untested hypothesis: the previous case's asynchronous `destroy` overlaps the next composition.

Verdict: FAIL as measured. Synthetic events are not a real input method, so this may be a test artifact. A human must check before the result is final:

- macOS Japanese (Romaji) and Chinese (Pinyin) input: type in a paragraph, a table cell, a list item and a heading, including candidate selection with the arrow keys and cancelling a composition with Escape.
- Windows Microsoft IME (Japanese and Chinese) and Linux IBus or Fcitx: the same cases.
- Composition next to inline math, a link and inline code.
- Undo right after a commit: one undo step should remove the whole committed word.
- Composition while the change listener fires (type, pause about 200 ms, compose).

## Problems found

1. IME stray text, described above. The most important open item.
2. Reference links in an edited paragraph become inline links, and the definition stays in the file unused. Fix: keep the reference form in the serializer for links that came from a definition.
3. Extra blank lines next to an edited block collapse to one. Fix: record the blank-line count between blocks and write it back.
4. Without source preservation, edited blocks normalize style (heading style, list markers, escapes). With preservation this only touches the edited block, which is acceptable for M1.
5. The change listener debounces by 200 ms. The tab's dirty flag and autosave must not assume it fires on every keystroke.
6. `tab-kind.ts` imports `zod`, which `packages/editor-md/package.json` does not list. It works through the workspace install. Add `"zod": "catalog:"` to that package's dependencies.

## Recommendation

Keep Milkdown for M1. Marks (a) and (b) pass with a wide margin, and the source-preserving mode gives byte-identical saves for untouched content, which is what users notice most.

Make IME the first M1 task, before features are built on top:

1. Run the manual checks above on macOS and Windows.
2. If the stray text does not appear with real input methods, record (c) as passed with the manual results, and keep the synthetic test as a non-blocking signal.
3. If it does appear, find the responsible layer by removing Milkdown plugins one at a time against the control. If it cannot be fixed within a few days, switch to the first fallback: our own ProseMirror schema on Milkdown's lower layers (the parser and serializer stay, the presets go). The round-trip and latency work above carries over to that fallback. The CodeMirror 6 live-preview fallback would mean redoing (a) and (b).

## How to rerun

From the worktree root:

```sh
pnpm --filter @kentedesk/editor-md generate:corpus   # rewrites the fixtures, no diff expected
SPIKE_REPORT=/tmp/rt.json pnpm --filter @kentedesk/editor-md test
pnpm build
cd apps/desktop
KENTEDESK_SPIKE=1 SPIKE_RESULTS=/tmp/e2e.json pnpm exec playwright test e2e/spike-milkdown.spec.ts
```

`SPIKE_IME_REPEAT=<n>` (default 5) sets how many times each IME case runs.
