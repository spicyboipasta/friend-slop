# Studio Peer Review Brief

- **Department Under Review:** `<department-id>`
- **Primary Author:** `<authorProvider> / <authorModel>`
- **Peer Reviewer:** `<reviewerProvider> / <reviewerModel>`

## Original Work Order Summary
<Brief summary of the task and acceptance criteria.>

## Files / Diff to Review
- `<file path>` — `<what changed>`

## Review Focus Areas
1. **Correctness & Edge Cases:** Logic bugs, race conditions, null/state-machine hazards, memory/perf issues.
2. **Architecture & Maintainability:** Clean abstractions, adherence to project conventions, no unnecessary coupling.
3. **Spec Compliance:** Does the implementation satisfy every acceptance criterion?
4. **Game-Dev Specifics:** Frame-rate/tick safety, determinism/netcode safety (if applicable), input/UX feel, asset/resource lifecycle.

## Required Output Format
1. **Verdict:** `APPROVE` | `APPROVE_WITH_NITS` | `CHANGES_REQUESTED`
2. **Findings** (ordered by severity: `[BLOCKER]`, `[MAJOR]`, `[NIT]`):
   - `<file:line>` — `<issue>` — `<concrete recommended fix>`
3. **What Looks Good:** Brief note on solid patterns to preserve.
4. **Verification Notes:** Any tests/checks run or gaps noticed.
