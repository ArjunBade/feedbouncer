# Eval set

`posts.jsonl` — one JSON object per line: `{"id","text","labels":{"<ruleId>":true|false}}`.
`rules.json` — the four rules (1 spoiler, 1 topic, 2 mood) the labels refer to, pre-compiled by hand
so the harness runs without a cloud call.

**The 64 posts checked in here are a synthetic seed set written for development.** They are not
collected from real feeds. Before quoting an accuracy number, replace/extend them with ~150 posts
collected by humans from real feeds (text only), labelled per rule.

Run it: build the extension, open the rule editor → "Accuracy test" → Run.
