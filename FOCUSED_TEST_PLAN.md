# Focused defect testing

Owner direction, 2026-11-30: use a rough initial inspection to guide assumptions.
Test recorded failures and changed behavior; skip broader suites and speculative
coverage. This document plans the work; it does not authorize another
implementation package or claim that the following defects are reproduced/fixed.

## Initial evidence and next checks

The progress log records intermittent failures despite later passing runs. A
quick inspection found existing reply retention, failure metadata, dropped-ACK
recovery coverage and staged-upload checks. Their presence does not establish
the cause of the earlier failures.

| Priority | Recorded symptom                                                                                 | Smallest useful check                                                                                                         | Passing behavior                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1        | Start reply closes; private-page bootstrap times out; paired review sometimes stays hidden       | One local capture flow; hold a Start reply, then cancel/retry. Observe only handshake phase, readiness and review visibility. | No false recording state after failure; retry captures one masked step and opens retained review.       |
| 2        | Large review reports a generic failure, including a committed change with a lost acknowledgement | One reorder/save on the existing large fixture; interrupt only its acknowledgement, reopen review and retry.                  | Committed order persists; retry adds no duplicate operation/guide and preserves images and later edits. |
| 3        | Worker multipart capture fails before an HTTP response                                           | One staged capture against local Wrangler, including one interrupted stage/response and retry with the same identity.         | Incomplete uploads remain private; retry commits one guide with intact masked images.                   |
| 4        | Shadow/frame input sequence stops for missing metadata/privacy masks                             | Reproduce the recorded transition around the failing step with one labelled input and its immediate action.                   | Fill precedes click, typed values are absent, pixels are masked; missing context blocks capture safely. |

Starting points: `PROGRESS_V2.md` Backlog; `apps/extension/src/background.ts`;
`apps/extension/scripts/verify-extension.mjs`, `verify-controls.mjs`,
`verify-destination.mjs`, `verify-input-order.mjs`; and
`tests/contract/capture.contract.test.ts`. These are references, not instructions
to run every scenario in those files. Add a narrowly runnable case if needed;
do not invent unsupported test-filter flags.

## Working limits

1. Read one retained failure and the nearest handler/test first. State the
   working assumption in one sentence and label it as a hypothesis.
2. Run one focused reproduction. Make a second attempt only with a specific
   reason from that result. If the symptom does not reproduce, record that and
   move on; do not change code merely to explain an old log.
3. For a reproduced failure, make the smallest supported fix and rerun that
   case. Add one adjacent check only when the change creates a concrete risk.
4. Run affected type/build checks. Shared API changes still require matching
   schema/OpenAPI/all-target implementations and narrow checks on each affected
   target. Rebuild affected downloadable packages when runtime code changes.
5. Record symptom, evidence, assumption, change and result briefly. A passing
   run alone does not prove an intermittent failure fixed.

Skip full `pnpm verify`, route-wide accessibility sweeps, full contract suites,
browser/platform matrices, repeated release-wide export runs and unrelated
performance audits. Use local fixtures/mocks; no live services or AI accounts.
Keep diagnostics to bounded IDs/phases/counts/statuses, never values, credentials
or raw pixels. Broader testing stays with the owner.

## Start/bootstrap result — 2026-11-30

The owner approved this investigation only. The focused check against the actual
delivered Chrome ZIP passes: installed-ID/private-page bootstrap fallback,
normal Start reply, a held producer acknowledgement after source navigation,
bounded failure/cancel/late-reply handling, and the real panel's retry capturing
one masked step with review retained after reload. The historical transport/
bootstrap failure did not reproduce; its cause remains unconfirmed. No runtime
fix or archive rebuild is justified by this result.

Run only this scenario from the repository root:

```powershell
pnpm --filter @stepdoc/extension exec node scripts/verify-start-smoke.mjs
```

Evidence: `test-results/capture-start-focused.log/.exit` (0). The preceding
attempt stopped at a harness URL-construction error (`chrome-extension:` has an
opaque `URL.origin`); that setup issue was corrected before exercising Start.
No broad suite ran. Ask before moving to the next defect package.

## Large-review acknowledgement result — 2026-11-30

The owner approved this investigation only. One scenario against the delivered
Chrome ZIP retains 24 real masked captures exceeding 64 MiB, then reorders them
while forcing garbage collection during the large storage write. The expected
acknowledgement arrives within the existing 20-second budget; stored order and
all retained image hashes are correct.

Deliberately discard one successful edit reply at the controls boundary to model
an unknown commit outcome. Reopening reveals the committed order; retrying the
exact old request is rejected by its revision, rather than repeating the move.
A later title edit survives another stale retry. Discarding a successful local
save reply also preserves the saved identity; the old save request is rejected
after reopening. This injected loss does not establish the cause of the earlier
spontaneous channel failures. No unsafe behavior or runtime fix was reproduced.

```powershell
pnpm --filter @stepdoc/extension exec node scripts/verify-review-ack-smoke.mjs
```

Evidence: `test-results/review-ack-first.log/.exit` (0). No broad controls suite,
export matrix, backend suite or repeated reproduction was run. Runtime and
compiled ZIPs stay unchanged. Ask before the Worker multipart investigation.

## Worker multipart result — 2026-11-30

The owner approved this investigation only. A single native local Wrangler/
workerd scenario sends the existing contract's prepared 9 MiB image through
capture-scoped multipart. The test destroys a real local HTTP response at its
header boundary after observing `201`, modeling a staged write with a lost
reply. The client reports a transport failure, no guide/history is created, and
the pending blob is inaccessible through the normal blob API.

Retrying with the same UUID commits one private guide, one version and both
byte-identical prepared images; staging rows are cleared. After an editor creates
version 2, another retry performs no image read/upload, creates no extra guide or
version, and preserves that edit. The injected socket cut is deliberate; it does
not explain the earlier spontaneous pre-response failure. No runtime defect
reproduced and no product fix is justified by this result.

```powershell
pnpm --filter @stepdoc/web exec tsx ../../tests/contract/worker-multipart.smoke.ts
```

Evidence: `test-results/worker-multipart-first.log/.exit` (0). Contract TypeScript
and unchanged release integrity pass. No full contract/backend matrix or live
Cloudflare service was used. Ask before the shadow/frame privacy investigation.

## Shadow/frame privacy result — 2026-11-30

The owner approved this investigation only. Against the delivered Chrome ZIP,
the focused case reproduces the recorded transition from a contenteditable field
into an open shadow root, including replaying actual stopped/retired recorder
states to all three source frames. Every stale delivery is rejected. The shadow
field and one cross-origin shadow field both retain fill-before-click order,
variable/secret references, frame/shadow paths, aligned images and applied masks
covering the actual field in the top-level image. Typed fixture values are absent
from retained metadata. Injecting invalid top-frame snapshot metadata blocks
Start with zero captured steps.

The first check and diagnostic follow-up exposed a harness assumption: four
decoded masked pixels were required to have identical RGB. Capture encodes lossy
WebP, so that is not guaranteed. Keep the geometry/reference/data assertions and
check removal of the fixture's sharp alternating black/white edges instead of
exact color equality. The corrected scenario passes; no production defect or
historical metadata-unavailable failure reproduces.

```powershell
pnpm --filter @stepdoc/extension exec node scripts/verify-shadow-privacy-smoke.mjs
```

Evidence: `test-results/shadow-privacy-focused.log/.exit` (0); retain the preceding
`shadow-privacy-first` and `shadow-privacy-diagnostic` logs as harness failures.
No full input-order/frame/privacy matrix ran. Runtime/ZIPs are unchanged. All four
planned investigations now have focused results; ask before another package.


## Three-hour release extension — 2026-11-30

The owner's subsequent instruction permits extending high-value work within the original combined three-hour cap. The current focused scope adds collection rename/combine/ungroup and create-in-collection, independent private duplication, and reversible archive/restore to content recovery/basic grouping. Source smoke checks cover these changed flows and collection partial-failure/cancellation semantics. The exact compiled kit repeats only the essential recovery/organization/copy/history-JSON flows on Chrome and the optional browser app, plus the existing Start-retry smoke. Rebuild all target archives and check the actual downloadable payloads/checksums. Skip broad contracts, browser/accessibility/export matrices and speculative audits. The full v2 backlog remains deferred.


## Continued single-user batch — 0.2.6

The owner explicitly says continue till the original three-hour cap. Extend focused checks to the changed private import/confirmation, batch metadata/selected-backup, restore-preview, step-copy and launcher flows. Preserve earlier non-reproduced capture observations. Three concrete failures reproduce here: published JSON retaining published state, private hosted archive/recovery violating the existing publication guard, and a conflict copy uploading bytes before a pending mask. Each has a narrow before/after receipt in PROGRESS_V2.md. The incomplete browser-app startup also has a local fixture reproducer/fix.

The final selected-site addition uses the existing static builder/redaction gate. The native batch case checks subset inclusion and rejection of an open redaction; the extracted-kit flow checks an image-bearing selected site ZIP. Refresh and requalify every client/deployment archive after this runtime change.

Use native local browser/image fixtures; mocked persistence grant/decline and injected browser opener; one actual local PHP metadata/image-reference scenario; rebuilt Chrome/Edge/Firefox and actual extracted kit/client ZIPs. Test the essential flow with a prepared safe image, not a broad export/browser/backend matrix. Never call billed providers, deploy, run full verify or request owner testing during implementation.
