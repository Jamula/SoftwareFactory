# Chief-of-staff synthetic reconstruction

`reconstructChiefOfStaff` is an offline, deterministic, read-only reference
reconciliation experiment. It does not read GitHub, persist state, schedule work,
verify a writer or generate approvals. Its inputs are supplied by the caller;
matching digests do not prove source identity, authorization or truth. A successful
result validates only the supplied references, not their completeness or the
existence, substance, approval or acceptance of any work.

A version 1 handoff has a numeric repository ID, exact default-branch head,
creation time and a non-empty bounded array of references. Each reference has
a kind (`priority`, `milestone`, `ownership`, `dependency`, `blocker`, `decision`,
`evidence` or `approval`), numeric ID, source type, numeric source ID and SHA-256
metadata digest. A caller supplies one fresh observation per reference with the
same identity and digest, matching repository ID and a `current` or `revoked`
state. Each observation must be no older than the handoff. The caller also
supplies the trusted context and clock; the function
does not independently verify them. It returns frozen copies of references
only, with `shadow: true`, `liveDispatch: false` and `liveMerge: false`.

Missing, duplicated, stale, future, malformed, conflicting, revoked or
cross-repository inputs fail closed. Empty input does not establish an empty
backlog. Numeric references and digests avoid storing source text, but are
still repository-scoped metadata, not permission to share across repositories.
No reference is an approval, claim, forecast, verified outcome, dispatch
authority or durable receipt. This does not implement duplicate-event or lease
recovery; those remain separate queue responsibilities.

Live operation remains blocked pending independently verified supported
GitHub-hosted execution, trusted fresh metadata and writer provenance, a
repository-controlled durable store and fencing, permissions, repository owner
approval and all existing security, budget, review and release gates. #211
owns forecast history; #194 owns universal claims; #205 owns consented
cross-repository learning. This synthetic function does not implement those
contracts or complete #214.

## Historical readiness inventory

The readiness audit identifies commit
`ec438f54088f30856c2df6ff626e894dde2a0100`. Its Git tree independently
enumerates 70 top-level `.mjs` files in `tools/engineering-coordinator` and
`tools/engineering-factory`. For the offline historical test, map each path
`tools/<package>/<stem>.mjs` to `<package>.<stem>`, sort using JavaScript's
default string ordering, serialize the resulting array using `JSON.stringify`,
encode as UTF-8 and calculate SHA-256:
`0774df4bd36a7a86de900ec11f7931233804792024ea3fe6c1529c9e9a006bcd`.
The recorded receipt instead contains 71 entries, including
`engineering-factory.automode-enqueuer`, which was **not present** in that
commit's tree. The test explicitly checks this discrepancy without modifying
the historical receipt or requiring Git history or network access.

This historical check is not current-head coverage evidence. The existing
coverage reporter independently inventories Git-tracked current source files,
binds its report to the candidate head and enforces existing per-component
coverage thresholds; a new module must be tracked and covered in the candidate.
