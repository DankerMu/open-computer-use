<!-- SPDX-License-Identifier: MIT -->
<!-- Copyright (c) 2025 Open Computer Use Contributors -->

# Report kit reference

Read this file before you make a work report (工作汇报) video. A report uses the kit's report preset: every figure in it comes from the user's message or attachments, or from a computation the kit makes. In this file, `kit <command>` means `cd /home/assistant/videos/<name> && node bin/kit.mjs <command>`.

## Steps

Do these steps in this order:

0. Material checklist: see "Material checklist"; do this before writing `script.json`.
1. Run `node /opt/remotion-template/bin/kit.mjs new <name> --preset report`, then start every later call with `cd /home/assistant/videos/<name> &&`, and run `node bin/kit.mjs data "<path>"` for each table attachment. Save the user's request text exactly as written to `request.txt` in the project, with `create_file`. If several messages carry material, save them all, in order. After them, add the text of any non-table attachment under a line `附件 <name>：`.
2. Write `script.json` in the project, by "The script" and "Scene kinds" below.
3. Images, for `image-callouts` and any other scene with an `image`: generate each one, run any command, then run `node bin/kit.mjs image "<path>"` with the reported path. Skip this step when no scene has an image.
4. Voice: run `node bin/kit.mjs voice`, make one `generate_speech` call per printed line with that line's fields, then run `node bin/kit.mjs voice-import`.
5. Run `node bin/kit.mjs timeline`.
6. Run `node bin/kit.mjs check`, then run `node bin/kit.mjs status` until it no longer reports `running`.
7. `view` the contact sheet. Answer the image questions and the report questions that `status` prints, and check each derived item it lists; on any "no", fix the script and check again.
8. Run `node bin/kit.mjs render`; only if it prints `started`, run `node bin/kit.mjs status` until it reports `render succeeded`. Tell the user the MP4 path and the `<name>.figures.json` beside it.

Steps 1–8 are numbered as in `SKILL.md`, so the step numbers in `explainer-kit.md` apply to them. When a failure sends you back to step 1, rerun only `kit data` for the table it names, or save `request.txt` again, not `new`.

## Material checklist

Before you write `script.json`, list what the video needs and check each item against the user's message and attachments:

- the period, such as 2026年第三季度;
- the department or subject;
- each figure's unit and scope: what it counts, and over which period, region or group;
- the table columns to use, when a table is attached;
- any causes the user asks to explain.

Rules:

- When an item is missing or ambiguous, ask the user once, in one message that names every such item, and wait for the answer. When nothing is missing, do not ask: go on to step 1.
- Every qualitative statement, in narration or on screen, must restate or summarize the user's material. Do not add causes, plans or judgements the material does not state.
- An opening or closing slogan with no figure and no claim is allowed, such as 感谢大家的聆听.

## The project

- `node /opt/remotion-template/bin/kit.mjs new <name> [--preset report]` copies the template into `/home/assistant/videos/<name>` and prints that path. For a report, always pass `--preset report`. `<name>` starts with a-z or 0-9, then a-z, 0-9 or `-`, at most 40 characters. A directory of that name that is not empty is refused: pick another name.
- `node bin/kit.mjs data "<path>" [--sheet <name>]` imports one table into `data/<table>.json` and prints the table name, the header row and the first five rows.
  - The file must be inside `/mnt/user-data/files/`, as a `.csv` or `.xlsx` file.
  - The first row is the header, and each later row's first cell is its row label. A table holds at most 50 data rows and 12 columns.
  - Without `--sheet`, the first sheet of an `.xlsx` file is read. `--sheet` applies only to `.xlsx` files.
  - The table name always comes from the file name: lower case, whitespace as `-`, only a-z, 0-9, `-` and Chinese characters kept, at most 40 characters. So importing a second sheet of the same workbook replaces the first.
  - A refusal names the cell, row, column or range at fault. When it is about the file's content, such as a merged range, a number format or a formula with no saved value, tell the user what it names and ask for a corrected file.
  - `a formula with no saved value; open the file in Excel and save it` has two fixes, since the sandbox has no Excel. Ask the user to save the file again in Excel or WPS, or recalculate a copy: `cp` it to a new name under `/mnt/user-data/files/`, run `python3 /mnt/skills/public/xlsx/recalc.py "<copy>"`, then run `kit data` on the copy; the table name then comes from the copy's name. Do not use `soffice --convert-to xlsx`: it does not recalculate, and the file then imports wrong values.
  - A re-import replaces the table and needs a new check: redo steps 4, 5 and 6, since a changed cell can change the figures the narration speaks.
- Write only `script.json` and `request.txt`. `kit image` and `kit data` write the files under `public/images/` and `data/`. Do not edit any other file in the project, and never run `npx remotion` for a report.

## The script

- **Start from the example.** `new --preset report` writes an example `script.json`, a sales report. Replace every data item and every scene in it with the user's material; keep none of its figures or text.
- **Example tables.** The tables in `data/` that `new` copies (`三季度销售` and `月度销售`) are the example's, not the user's. Refer only to tables you imported with `kit data`.
- **Authority.** The project's `report.schema.json` (JSON Schema) is the authority for the report format, not `script.schema.json`. When this file and it differ, it wins. Write the whole file at `/home/assistant/videos/<name>/script.json` with `create_file`.
- **What carries over.** "The script" in `explainer-kit.md` still gives the narration, caption-block and length rules: Chinese text, 1 to 4 sentences of 1 to 4 blocks of at most 16 characters, a title of at most 24 characters, `music`, `voice`, and 60 to 180 seconds. Its skeleton and its scene kinds do not apply.

```json
{
  "version": 1,
  "preset": "report",
  "title": "<at most 24 characters>",
  "music": "<a track id, or none>",
  "data": [{ "id": "sales", "label": "三季度销售额", "unit": "万元", "value": "1260", "quote": "三季度销售额1260万元" }],
  "hook": { "kind": "cover", "narration": [["<block>"]], "content": { "title": "<at most 16>", "subject": "<at most 12>", "period": "<at most 12>" } },
  "chapters": [
    { "name": "<at most 6>", "scenes": [{ "kind": "key-number", "narration": [["三季度销售额{sales}"]], "content": { "figure": "sales", "label": "三季度销售额" } }] }
  ],
  "summary": { "kind": "summary", "narration": [["<block>"]], "content": { "points": ["<at most 16>"] } },
  "endCard": { "kind": "end-card", "content": { "title": "<at most 16>" } },
  "voice": { "id": "", "instructions": "<the narrator's voice>" }
}
```

### The report skeleton

- `hook` holds one `cover` scene.
- `chapters` holds 2 to 5 chapters, each with a `name` of at most 6 characters and 1 to 4 scenes of the body kinds in "Scene kinds".
- `summary` holds one `summary` scene, and `endCard` one `end-card` scene, last. `endCard` may have no `narration`.
- A report allows no scene kind outside the table in "Scene kinds".

### Data items

`data` lists every figure of the video, 1 to 200 items. Each item has an `id` (a-z first, then a-z, 0-9 or `_`, at most 32 characters, unique), a `label` of at most 12 characters, a `unit` (possibly empty, with no digit), and exactly one source:

- `value` with `quote`. `value` is a decimal string: an optional `-`, digits, and an optional `.` and digits. `quote`, at most 200 characters, is the user's words that state the figure. After thousands separators are removed, the quote must hold the value followed by the unit, with only spaces between them. Write the value without separators: the quote `销售额1,260万元` gives `"value": "1260"` and `"unit": "万元"`.
- `from`: `{table, row, column}`, an imported table's name, a row label and a column header. The cell must hold a number. A `%` cell needs the unit `%`; a plain cell takes the unit you give, such as the `万元` its header states.
- `derive`: `{op, of}`. The kit computes the figure from the items `of` names, at most 50. A derived item may use other derived items, but not in a cycle. Its `unit` must be the unit its `op` gives.

| `op` | What it computes |
| --- | --- |
| `sum` | Two or more items of one unit, added. The unit is not `%` or `个百分点`. |
| `diff` | The first of two items minus the second, in their one unit. The unit is not `%` or `个百分点`. |
| `product` | An item times a `%` item ÷ 100, in the first item's unit. The first item is not in `%` or `个百分点`. |
| `ratio` | Part ÷ whole × 100, two items of one unit, in `%`. |
| `growth` | (Current − base) ÷ base × 100, two items of one unit, in `%`. |
| `pp-diff` | The first of two `%` items minus the second, in `个百分点`. |

Where a figure comes from:

- A `quote` is copied from `request.txt` character for character. A quote that does not occur there fails with `quote does not occur in request.txt`, and a report with a quote but no `request.txt` fails with `request.txt is missing`: save it as step 1 says.
- A figure the kit can compute from given items is a `derive`. A figure the user did not give is left out; never write a quote for a figure you computed.
- A change the user states (同比增长18%, 提高5个百分点) is its own quoted `value` item. `compare` is only for a change the kit derives from two given figures.
- Start a quote at the start of a number, not after a range dash: quote 「7-9月销售额300万元」 whole, not 「9月销售额300万元」.

A figure displays its number text followed by its unit, as supplied: never rescaled to 万 or 亿, never with thousands separators, and without counting up. A derived `%` or `个百分点` figure rounds half away from zero to one decimal, with no trailing `.0`. Another derived figure rounds to the most decimals among its operands. A display longer than 12 characters fails `kit check`; then ask the user for a larger unit.

### The percent convention

- Values are in the units shown: a `%` value of `"93"` means 93%, not 0.93.
- A `个百分点` value counts percentage points.
- The difference of two `%` items is `pp-diff`, in `个百分点`. `sum` and `diff` refuse `%` items.
- `一半` is the one word form a quote may hold, for a `%` item whose value is `"50"`, as in `其中华东区占一半`. Every other figure must appear in its quote as digits.

### Placeholders

- In narration and in every on-screen text field, write each figure as `{<id>}`. It expands to the item's display, number and unit: `销售额{sales}` reads `销售额1260万元`. Do not write the unit again after it.
- Every length limit, the 16-character block included, counts the expanded text.
- The only digits allowed bare are the period tokens: a four-digit year followed by `年` or `年度` (`2026年`), a one- or two-digit month followed by `月` or `月份` (`9月`), `Q1` to `Q4`, `H1`, `H2`, and `第1季度` to `第4季度`. Labels shown as written from an imported table are also allowed: its header and row labels that hold a letter or a Chinese character. Any other digit fails `kit check`; the reason names the item whose display matches it, if there is one.
- Dates and ordinals follow the same rule. Write a year as `2026年`, not `2026`, and a day or an ordinal in Chinese numerals, as in `九月十五日` and `第一步`. Do not add a data item for them: a data item is a figure from the material, with its quote. Never write a quantity in Chinese numerals to avoid a placeholder.
- Put words or punctuation between a placeholder and another figure, and write `{` and `}` only in placeholders.

### A share's parts

Give a `share`'s parts as absolute figures in the whole's unit, such as each region's 万元, summing to at most the whole. Do not use percents rounded from `ratio` items: their displayed sum can exceed the whole (16.7% + 16.7% + 66.7% = 100.1% of 100%), and `kit check` refuses that.

## Scene kinds

Each row is a kind and what it shows, then its `content` fields with their limits. `?` marks an optional field. A text limit counts characters after every placeholder expands. A figure field (`figure`, `actual`, `target`, `whole`, a part, `compare`) names a data item's `id`.

A series is a list of item ids or `{table, column, rows?}`; without `rows`, it takes every row of the table, in table order. Its points share one unit. Each point's label, the item's `label` or the row label, is at most 6 characters. In a `line`, each display must also fit its column: at most 12 characters for 2 or 3 points, 10 for 4, 7 for 5, 6 for 6 and 4 for 7 or 8, where labels are also at most 4.

In a `table` scene, every header, row label and cell shows in at most 12 characters with 1 column, 10 with 2 and 7 with 3.

A table string that a `table` scene or a series shows must not hold a line break, tab or other control character. To fix one, edit the cell in the source file, then run `kit data` on it again.

| Kind | Use |
| --- | --- |
| `cover` | The opening title. In `hook` only. Content: `title` 16, `subject` 12, `period` 12. |
| `kpi-grid` | Two to four key figures side by side. Content: `items` 2 to 4 of `{figure, label 8, compare?}`, where `compare` names a `growth` or `pp-diff` item. |
| `target-progress` | A figure against its target. Content: `actual` and `target`, two figures of one unit, and `label` 12. The kit shows actual ÷ target × 100 in `%`. |
| `share` | A whole and its parts. Content: `whole`, `parts` 2 to 5 figures in the whole's unit that sum to at most the whole, `title` 12. |
| `trend` | Values over time, with the last point highlighted. Content: `type` `bar` or `line`, `series` of 2 to 8 points, `title` 12. |
| `ranking` | Values as bars, drawn in descending order. Content: `series` of 3 to 8 points, `title` 12. |
| `table` | Part of an imported table. Content: `table` (a table name), `columns` 1 to 3 column headers, `rows` 1 to 5 row labels, `title` 12. |
| `key-number` | One figure, shown at its final value. Content: `figure`, `label` 12. |
| `chart` | A bar or line chart. Content: `type` `bar` or `line`, `title` 12, `points` a series of 2 to 8 points. |
| `comparison` | Two things side by side. Content: `left` and `right`, each `{title 8, points 1 to 4 of 12}`. |
| `concept-card` | One idea with up to four points. Content: `kicker`? 8, `title` 12, `points` 1 to 4 of 16, `conclusion`? 20. |
| `process-steps` | Steps in order, with arrows. Content: `steps` 2 to 5 of `{label 8, detail? 16}`. |
| `timeline` | Dated events in order. Content: `events` 2 to 6 of `{year 8, label 12, detail? 16}`. |
| `image-callouts` | An image with numbered markers and a legend. Needs `image`. Content: `callouts` 1 to 3 of `{x, y, label 10}`. |
| `summary` | The closing points. In `summary` only. Content: `points` 1 to 4 of 16. |
| `end-card` | The closing card. In `endCard` only. Content: `title` 16, `subtitle`? 24. |

No image: `cover`, `kpi-grid`, `target-progress`, `share`, `trend`, `ranking`, `table` and `chart` take no `image` in a report.

Every other kind takes an optional `image`, and `image-callouts` needs one.

## Shared mechanics

- The sections "Images", "Music", "Voice", "Check and status", "Render" and "Failures" of `/mnt/skills/public/remotion/explainer-kit.md` apply to a report as written; read them there. Where they say explainer, read report.
- The `No image:` line above overrides "Images" for reports.
- After `check passed`, `status` also prints three report questions, to answer yes or no against the user's message and attachments, and every derived item as `<id> = <op>(<operands>) = <display>`. Check that each derived item uses the operands you meant.
- After `render succeeded`, `/mnt/user-data/files/<name>.mp4` and `/mnt/user-data/files/<name>.figures.json`, which lists every figure with its source, are in the Files tab.
