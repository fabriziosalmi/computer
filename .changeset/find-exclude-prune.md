---
"@cloudflare/dofs": minor
"@cloudflare/computer": minor
---

Workspace `find` now accepts an `exclude` option: an array of glob patterns, matched relative to the search directory like the inclusion pattern and using the same dialect, whose matches are left out of the results. Exclusion takes precedence over inclusion, and an excluded directory is pruned rather than filtered afterward: the walk skips the entry and never descends into it, so the store is never queried for anything beneath it. Searches that skip `node_modules`, `.git`, or build output therefore cost nothing for the excluded trees instead of walking them and discarding the rows. The `find` tool exposes the same option, and the filesystem and stub surfaces thread it through unchanged.
