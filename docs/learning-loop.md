# A learning loop for drafts

A method for any automation that writes drafts for a person to send: emails, chat replies, applications. The drafts get closer to what the person would write, and the person does nothing extra. Lessons uses it for WhatsApp replies; the numbers below are its choices.

```mermaid
flowchart LR
  A[/Draft saved/] --> B[Pair with what was sent]
  B --> C{Classify}
  C --> D[Nightly: one AI call]
  D --> E[Code checks the edits]
  E --> F[(Two learned files)]
  E --> G[(Change log)]
  F --> A
  classDef node fill:#000,color:#fff,stroke:#fff,stroke-width:2px
  class A,B,C,D,E,F,G node
```

## 1. Archive every draft

Save each draft when it is made, with its source (which automation, or the person), time, conversation and kind of recipient. Keep the archive private, outside any shared or version-controlled folder, and delete old entries (120 days).

## 2. Pair it with what was sent

If it was sent from your own send button, link that text. If not, take the person's next message in that conversation within 24 hours. If there is none, or the draft was cleared, it was not used.

## 3. Classify

| Class | Meaning | What it teaches |
|---|---|---|
| unchanged | sent as written | the draft was right |
| edited | much the same words | the edits are the lesson |
| replaced | little overlap | the draft missed |
| not used | nothing sent | nothing about style |

The person's own drafts are what was sent, not drafts to learn from. Text written from a fixed template teaches nothing.

## 4. One call a night, with evidence

Once a night, one AI call with no tools gets the pairs, the last day's messages from conversations where the person wrote something unaided, and the two files. It answers with small edits: add, strengthen or retire a rule, or add or refine an answer. Each style rule names the pair ids that show it.

The two files are **style rules** (how to write, per kind of recipient) and **answers** (what to say about common questions).

## 5. Code decides, not the model

- **Evidence threshold.** A new rule is only "seen once". The drafter follows it after 2 different conversations show it.
- **Small steps.** A few edits per run (at most 5 to each file).
- **The person's lines are theirs.** Only lines with the loop's own id can change.
- **Leak check.** Drop any edit holding a name or number seen in the material. Rules are general: no names, numbers, dates, prices or long quotes.
- **Caps and compaction.** Each file has a size limit. Past it, ask for a shorter version and keep it only if every rule survives: none lost, invented or promoted, and the person's lines unchanged. Otherwise keep the old file.

## 6. Keep an append-only change log

For every change: date, file, text before, text after, evidence ids. This is the undo button, and nobody has to review anything.

## 7. Write only two files

The loop writes the two learned files and their log. Never the settings, the person's own voice guide, or the records the drafts are about.

## The score

The share of drafts sent unchanged, per week. If it does not rise, the loop is not helping.
