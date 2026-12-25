# ADR 0001: Event platform v1

## Decision

1. Each site runs in its own Firebase project, belongs to one client organization and is either a conference site or an organization site ([ADR 0012](0012-organization-sites.md)). One public repository holds the code for every deployment. Per-deployment values and secrets live in GitHub Environments, one per deployment, and nothing client-specific is committed.
2. Configuration has two tiers. Deploy-time environment values hold project identity, provider selection and secrets. Runtime Firestore documents under `config/` hold everything a client admin may change. Clients never write `config/` directly: validated server endpoints are the only writers, and fields mirrored from the deploy environment are read-only.
3. Logic that both the browser and Cloud Functions need lives in one CommonJS workspace package, `packages/shared`, with ESM re-export shims. Functions deploy without a transpile or bundle step. The package is packed into `functions/` before every functions deploy.
4. The site reads published content from Firestore at runtime, over a build-time snapshot used for first paint. It reads a collection only when that collection's version in `config/content_versions` is not the one the snapshot was built at; every write to published content replaces the version in the same commit. Publishing copies a draft revision, kept in a parallel `_drafts` collection, to the live document. Publishing is not a deploy.
5. Firestore and Storage rules are the authorization boundary. Shared predicates mirror the rules for the interface but grant nothing. Privileged writes and uploads go through server endpoints that verify the caller.
6. Email, ticketing and operator alerts sit behind provider interfaces chosen per deployment. Product code does not know which provider is configured.
7. The email core has no queue, scheduler or pacing; the managed provider owns retry and rate shaping. A send-once claim is written before the send and never rolled back. `ticket_sync_queue` is the only queue in the system.
8. References between documents are kept valid by transactions at the write that could break them, not by periodic reconciliation. Speakers are canonical records; sessions hold speaker ids.
9. Email templates ship as code defaults. Firestore overrides may change copy only, and a broken override falls back to the default. Tokens that carry markup take values only from config, never from user input.
10. Theme values reach the interface as CSS custom properties. Fonts come from a self-hosted allowlist in the repository.

## Why

1. Separate projects give each client its own data, billing, auth, quota and failure domain, so one client's incident or admin cannot reach another's. One repository keeps every client on the same code line. Environment secrets are not available to forks, so a public repository is safe to deploy from.
2. A deployment needs some values before Firestore exists, and secrets must never be readable by the browser. Everything else should change without a developer. Server-only writers let the platform validate shapes and protect fields that would break the deployment if edited, such as sender-domain verification, which gates sign-in mail.
3. The browser bundle is ESM and the functions runtime is CommonJS. Without a shared package, the same rules (time zones, registration status, lifecycle phase) get copied and drift. Firebase uploads only the functions directory, so a workspace symlink fails at cold start. Packing the package at predeploy makes a laptop deploy match CI, and the lockfile hash turns a stale copy into a visible mismatch.
4. Runtime reads let publish take effect without a build, credentials or a workflow run. Editing and publishing must touch different documents: a published flag on the live document would expose every saved edit at once. Firestore rules cannot hide individual fields, so drafts need their own collection. The committed snapshot also makes CI build without credentials. Deploy-time generation writes outside the working tree, so client content never sits in a public checkout. Most visits find nothing new since the build, so one small record replaces the read of every document. Versions are random and compared for equality only, so no clock or counter can put them in the wrong order.
5. Code in the browser can be bypassed with a direct SDK call, so only rules and verified server checks can enforce access. Rules tests pin the boundary.
6. Clients use different senders and ticketing setups. A deployment with manual ticketing, or none, must still have a working registration path. Keeping provider knowledge in adapters keeps product code testable and lets a provider be added without touching callers.
7. Queues, leases and pacing were built to compensate for a relay with no queue of its own. A managed provider already does that work. A rolled-back claim combined with repeated webhook deliveries sends the same message many times; a lost send is recovered by an admin resend with a new key. The ticketing queue is the one exception because provider read APIs are eventually consistent.
8. Joins on free-text names needed sync triggers in both directions, a drift detector and reconciliation scripts. A foreign key plus a query has no copied data to drift. Firestore does not enforce references, so the writes that could break one are transactional instead.
9. A fresh deployment must send a sign-in code before anything is seeded. A bad override must not stop sign-in. Template changes that add a required token ship with the code that produces it. Restricting markup tokens to config values prevents user-supplied HTML from reaching mail.
10. Custom properties let a theme change apply at runtime and keep Tailwind opacity modifiers working without hex in source. Self-hosted fonts avoid a third-party request on every page, a CSP exception and a font CDN dependency.

## Options considered

- **A private deployment repository per client** calling a reusable workflow. Not chosen: two code lines to keep in step. Revisit only if a client requires that its configuration not exist in the shared repository at all.
- **Moving `packages/shared` under `functions/`.** Rejected: the web app would then depend on the backend directory.
- **Bundling functions with esbuild.** Rejected: it adds the transpile step the project avoids.
- **Publishing by `repository_dispatch` with a personal access token.** Used by the reference implementation; rejected. It needs a long-lived write token, ties every deployment to one repository, and lets a client admin start workflow runs in the shared repository.
- **A published flag or a draft field on the live document.** Rejected: edits become public as they are saved, and rules cannot hide a field on a readable document.
- **Porting the queued email machinery** (broadcast queue, chunk leases inside the core, pacing, claim rollback heuristics). Rejected; do not reintroduce it. Bulk sends are batch calls to the provider plus one audit row per recipient.
- **Claiming a ticketing webhook delivery and enqueuing its work as two writes.** Rejected: if the process dies between them, every retry sees the claim and the order is lost. Both commit in one transaction.
- **Amazon SES as the reference email adapter.** Not chosen: each client needs its own AWS account and IAM principal, a sandbox-exit request and SNS for bounces. Postmark verifies sender domains through its API. SES remains a possible second adapter.
- **Making `users` canonical for speakers.** Rejected: a speaker often exists before an account, and sometimes never creates one.
- **Templates stored only in Firestore.** Rejected: it leaves no template for sign-in mail before seeding.
- **Fonts loaded from remote URLs.** Rejected for the privacy, CSP and availability reasons above. Adding a font set is a pull request.
