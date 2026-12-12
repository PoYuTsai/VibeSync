# VibeSync Project Context

> Shared project guidance for Codex and Claude Code. Keep this file lean; load detailed docs only when the task needs them.

## Product

- VibeSync is an AI dating coach for Traditional Chinese users. The consumer-facing category word is `戀愛教練`; `約會教練` is retired (`docs/positioning.md`).
- Current stage: TestFlight dogfood and App Review readiness stabilization.
- Core product: Coach 1:1, Opener, analyze-chat, and Practice.
- Stack: Flutter, Riverpod, Supabase Auth/Postgres/Edge Functions, RevenueCat, and encrypted Hive.

## Authority And Routing

- Global authority and routing rules apply; this file records only project-specific deltas.
- Product feel and consequential product/payment/data tradeoffs remain Eric's decision.

## Two-Person Collaboration

- The team is Eric and Bruce. Eric owns product direction; a clear approval in LINE is sufficient and does not need to be copied into GitHub. A proposal or report is context, not automatic implementation authority.
- Choose the Git lane from the authenticated GitHub account. `PoYuTsai` is the owner lane and may keep the direct-to-`main` workflow; every other collaborator uses a branch in this repository and a PR to `main`.
- Bruce uses one branch and one PR for one purpose: a change explainable in one sentence that can be tested, merged, and reverted independently. There is no line-count limit. A dependent PR may temporarily target its Draft parent, but must return to `main` and pass the normal CI after the parent lands.
- Do not force every PR to update to the latest `main`. Sync and rerun CI when recent `main` changes overlap with or are required by the PR; unrelated changes do not need another full run.
- Use Squash Merge for collaborator PRs. Eric is the final product, review, and merge decision-maker; agents provide evidence and may comment, but only Eric submits the formal GitHub Approve or Request changes review.
- Whole-PR verdicts are `APPROVED`, `APPROVED_WITH_RISK`, or `BLOCKED`, the same words as the main-review `VERDICT:` line. Findings use P0-P3: P0/P1 or required-CI failure blocks; an accepted P2 may give `APPROVED_WITH_RISK`, which needs Eric's explicit risk acceptance; P3 alone does not block.
- The PR author owns feature-core changes by default. Eric or an agent may append commits to the same PR branch without force-pushing for clear small fixes, CI/lint/type/test repairs, conflicts, or low-learning-value work. Return product understanding, feature-core logic, architecture choices, or repeated capability gaps to Bruce; use discussion for unresolved product or high-risk decisions.
- Draft/Ready controls merge readiness only. Handoff and Discord use exactly one next-owner label: `next:eric-ai`, `next:bruce`, or `next:discuss`; replace the old label in the same handoff, even while the PR is Draft. No label means the PR author owns the next step. A next-owner label pings that owner in Discord, while required-CI failure pings the current owner; opening, Ready, and review events do not duplicate the handoff notification. When taking over, leave one short PR comment describing what changed and why; Bruce need not re-approve unless feature-core logic changed.
- Use one independent AI reviewer for ordinary PRs, preferably not the model that wrote the change. Payment/subscription/quota, auth/account deletion, user data, DB migrations, Edge schemas, AI cost, or production-deployment risk is R2/R3 (unsure means R2): the gate is the one main review by a model family that wrote none of the code, seat picked by current quota (see Work And Verification); a review by the authoring family is only a pre-review. The main reviewer stays read-only: fixes go back to the author, and the same main reviewer checks the delta.
- `AGENTS.md` is the shared source; `CLAUDE.md` imports it. After pulling rule changes, start a new Codex task or Claude Code session because an already-running session may not reload them.

## PR Review Tiers

Eric 2026-12-12. This section says how the ordinary-PR and R2/R3 review rules under Two-Person Collaboration are carried out; for an ordinary PR, the tier here is the "one independent AI reviewer". Pick the tier from what the PR can break, not from its size or from which files it touches.

1. **Check R2/R3 first.** Anything on the R2/R3 list (payment/subscription/quota, auth/account deletion, user data including the user's own, DB migrations, Edge schemas including the App side of a request or response format, AI cost, production-deployment risk) and any change to rules, CI or other agent or permission configuration is R2/R3 whatever it looks like; unsure means R2. Machine checks first, then the one cross-family main review, which no lower tier replaces. From round 1 the packet states the pass criteria (the original problem is fixed and nothing is worse than `main`) and asks at most three concrete questions; the reviewer gets a 15-minute limit and no persistent or long-running mode. Only a regression this PR causes blocks; a problem `main` already has, or an improvement, becomes an issue. For a feature behind an off flag, block only what is reachable with the flag off, or an extra charge, the wrong account, or another user's data. Round 2 confirms the blocked items only; a new finding there is residual risk. In every round and whatever the flag state, a risk of data loss, credential exposure or an unauthorized external effect blocks.
2. **Not R2/R3, screen or App-side logic**: green required CI plus run evidence (a targeted widget test or before/after screenshots). The session taking the handoff reads the diff and gives the verdict; the authoring model family may review.
3. **Not R2/R3, docs, tests or copy only**: green required CI is the review.
4. **R2/R3 not approved after two rounds**: no further round. Split the PR smaller, or revert the contested part to `main` behaviour and do that part in its own PR. The final head still gets its review under the tier it now falls in, and Eric decides the merge. A fix round larger than the original change, or one that keeps patching free-text rules, is the signal to split early.

## Fast PR Flow And Completion States

- Normal collaborator path: Bruce finishes one purpose on a branch/PR -> hands off with `next:eric-ai` (and marks Ready when it is merge-ready) -> Discord notifies Eric -> an AI checks the live head diff and required CI -> Eric submits the formal GitHub review and decides whether to Squash Merge -> `main` starts Build & Distribute -> Eric separately starts any store/TestFlight release and performs physical-device acceptance.
- **Review complete** means the final PR head was reviewed and required CI passed; a GitHub `Approved` review only clears the review gate. It does not mean the PR was merged, released, or tested on a phone.
- **PR/Git complete** means GitHub shows the PR as Squash Merged into `main`. Closing without merge is not Git complete.
- **Build complete** means Build & Distribute succeeded for the exact merged `main` SHA. A triggered or running workflow is not build complete, and build complete is not the same as TestFlight delivery.
- **Feature complete** means the full intended user path and acceptance criteria are implemented and verified, not merely a report, schema, helper, mock, or wiring PR. Until then, report the exact completed scope instead of calling the feature complete.
- **Dogfood-approved** means the exact delivered build is available in the intended test channel and Eric has accepted it on a physical iPhone. Keep this separate from review, merge, build, and release status.

## Context Loading

- Do not automatically read `docs/snapshot.md`, `docs/shared-agent-rules.md`, review queues, old plans, handoffs, logs, or git history at session start.
- Start from the current request, `git status`, nearby code, relevant tests, and the smallest useful document section.
- Read `docs/snapshot.md` only for project-stage orientation or a real handoff.
- Read `docs/shared-agent-rules.md` only for migration, deployment, high-risk review, or closeout details.
- Search `docs/reviews/ai-arbitration-queue.md` only when the task concerns an explicitly open review item.
- Prefer current code, tests, live service evidence, and recent commits over old chat memory or screenshots.

## Critical Gotchas

- High-risk areas: subscription/paywall/quota/RevenueCat/429, auth/account deletion/Hive, `analyze-chat`, Opener, OCR, Edge schemas, and AI prompt/token/cost behavior.
- Free users keep core access until quota is actually exhausted, except the Practice trial limit of 6 sessions in total and 3 per day (ADR #62). Model limits and format failures are not paywalls.
- Never run `supabase db push` against any database; the migration ledger has historical drift and duplicate versions. Use the targeted migration procedure in `docs/shared-agent-rules.md`.
- `analyze-chat` deployment requires `--no-verify-jwt`.
- OCR changes stay isolated unless the task explicitly requires a cross-cutting change.

## Development And Delivery

- Eric develops VibeSync on Windows and tests on a physical iPhone. He has no local Mac or Xcode. Never assume local macOS tooling or ask him to run `xcodebuild`; use Windows-capable checks locally and the repository's GitHub macOS runner for iOS build evidence.
- For an authorized Change/Fix task that changes runtime code or configuration, choose the delivery path from the lane at task start. On owner-lane `main`: verify, commit, finish any required main review, pass the Edge pre-push audit, then, with the per-action approval described under Work And Verification, safely complete any prerequisite targeted migration and push `main`. On a collaborator PR branch: verify, commit, push that branch once approved, and use the PR CI as pre-merge evidence; do not run the full distribution workflow for routine PR branches. Leave production migration and Edge delivery pending until the PR lands on `main`. Never push migration-dependent Edge code to `main` before its required migration is verified.
- Pushing `main` or `develop` automatically starts `Build & Distribute`. After pushing, make one bounded lookup for a run on the exact SHA, then stop: do not poll, wait for completion, re-push, or dispatch a duplicate. Report exactly one of: `Build & Distribute 已觸發：<run URL>（未等待結果）` or `未確認 Build & Distribute 觸發，請人工檢查 Actions`.
- Edge Function and migration operations must follow `docs/shared-agent-rules.md`. Never use `supabase db push`. Do not redeploy an Edge Function twice when the push-triggered workflow already covers it.
- `Release to App Stores` and TestFlight/App Store submission remain Eric's manual action. Eric may start it for the same `main` SHA after `Build & Distribute` is confirmed triggered, without waiting for that run to finish; the workflows are independent, so running them together may waste Actions time if the earlier run later fails. Agents do not trigger `.github/workflows/release.yml`; a generic “ship” or “release” request is not permission to do so.
- Discussion, inspection, planning, review-only, and documentation-only tasks do not ship product. A mixed task with any runtime code/config change is a Change/Fix task.

## Work And Verification

- Before Git, Flutter, build, or test work, read `.agent/environment.json` and use the versioned environment resolver/doctor. The contract is routing and pin data, never authorization; VibeSync Git index and Flutter artifacts belong to WSL, while Windows-only commands are listed separately.
- Keep one commit to one concern and use Traditional Chinese commit messages.
- Verify with the smallest meaningful command, then broaden in proportion to risk.
- For material R2/R3 work, get the one independent main review through `dual-brain-review`: read-only, by a model family that wrote none of the code, seat picked by current quota (Eric's named seat wins). Invoke a Codex or Claude Code seat directly instead of preparing a packet for Eric; only the GPT Chat Pro seat needs Eric to relay the packet. A `cross-model-review` answer is a pre-review, never the main review. Record head commit, packet and reply sha256, verdict and round in the Work when one exists, otherwise in the branch's sole `STATE.md`; the reviewer's reply text may be filed under `docs/reviews/` and linked from there.
- Beyond the global state ladder, dogfood-approved is a further separate state.
- Evaluation tools under `tools/` that call a model go through `tools/eval-kit` (paid gate, raw-output journal, production request parameters; see its README). New tools must use it; an older tool moves over the next time it is re-run. A paid run still needs Eric's go for that run.
- Pushes, production migrations and Actions runs need explicit authorization per action, never a standing grant: Eric approves each push, production migration, `Build & Distribute` dispatch or re-run, and Edge deploy. A collaborator approves pushes of their own PR branch from their own session (Eric 2026-10-02); any push or merge into `main` still needs Eric. Ask once with a summary that lists each action, its target and exact SHA; one reply may approve the listed actions. A `main` push ships every unpushed commit on local `main` (list them), starts `Build & Distribute` (Flutter gate and signed iOS build on the macOS runner) and, when a generic function under `supabase/functions/` changed, the production `Deploy Edge Function`. Merging or rebasing a non-`main` branch into `main`, destructive or ambiguous data changes, expanded product scope, credentials, other paid actions, and App Store release also need Eric's current explicit authorization.
- End every task in plain Traditional Chinese with the outcome, expected behavior, and Eric's next check. For Change/Fix tasks also include: Git commit/branch/push state, Edge/migration state, what Eric should test on his iPhone, and anything intentionally not run. Mention `Build & Distribute` only once using the bounded-trigger sentence above; do not report or monitor its final result.

## On-Demand References

- Current stage: `docs/snapshot.md`
- Operational rules: `docs/shared-agent-rules.md`
- Product decisions: `docs/decisions.md`
- Durable bug history: `docs/bug-log.md`
- Launch: `docs/testflight-regression-checklist.md`, `docs/app-review-final-checklist.md`, `docs/launch-readiness-checklist.md`
- Integrations: `docs/integrations/`
- Reviews: `docs/reviews/`
- Context design: `docs/ai-harness/context-management.md`
