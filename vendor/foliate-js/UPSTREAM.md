# Upstream

Source: https://github.com/johnfactotum/foliate-js
Commit: 78914aef4466eb960965702401634c2cb348e9b1
Imported: 2026-09-08 from the full GitHub commit archive, including vendor dependencies and licenses.

Candidate baseline, not frozen. See ../../docs/validation/m3-reader.md for actual checks and device gaps.

Local patch (2026-09-09): paginator lifecycle cleanup. Both resize observers disconnect even after
the chapter iframe is detached; destroyed views ignore late resize, font, scroll and theme
callbacks. Style callbacks are bound to their original chapter, and partial/repeated destruction
is safe. The upstream commit above is unchanged; the patched adapter is identified as
`foliate-78914aef-cubereader-4`. The content transform and public ReaderEngine contract are unchanged.
Regression coverage: `tests/e2e/reader.spec.ts`, including callbacks replayed after exit.
