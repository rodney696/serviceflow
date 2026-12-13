# ServiceFlow — agent instructions

## Product goal
Build and maintain a reliable, self-hosted, multi-organization platform for service dispatch, field work, objects, staff, documents, procurement, notifications, and optional maintenance workflows. The product must remain usable on narrow iPhone screens as well as desktop.

## Before changing code
1. Read `README.md`, this file, the relevant source files, migrations, and existing tests.
2. Check the current branch, working tree, and latest CI status. Do not overwrite or discard existing user changes.
3. Identify the smallest safe change that solves the issue. Prefer incremental fixes over broad rewrites.
4. For risky or cross-cutting changes, write a short plan and verify assumptions before implementation.

## Architecture and data safety
- Keep tenant isolation: every organization-owned read and write must be scoped by `organization_id` and applicable object/user permissions.
- Enforce authorization on the API, not only in the UI. Do not trust role names or client-supplied permission values.
- Preserve configurable role permissions and per-user overrides.
- Database migrations must be additive, safe to apply more than once where the migration framework expects it, and must preserve existing customer data.
- Never weaken authentication, authorization, password handling, upload validation, rate limits, or security headers to make tests pass.
- Uploaded documents must remain private and be accessed through authorized API routes. Keep size limits consistent between Nginx and the API.
- Do not expose secrets, tokens, passwords, private user data, or production environment files in commits, logs, screenshots, or test fixtures.
- Do not delete user data, volumes, backups, or production resources as part of tests.
- Backup and restore changes must fail safely and preserve the ability to recover data.

## Frontend and mobile quality
- Keep the interface in Russian unless a feature explicitly requires another language.
- Support narrow widths down to 320 CSS pixels, safe areas, long names, modal layouts, and bottom navigation.
- Prevent page-wide horizontal scrolling and controls overlapping fixed navigation.
- Use semantic controls, visible focus states, and accessible labels.
- Do not claim physical-device visual QA unless it was actually performed on a device.

## Verification
After each meaningful change, run the narrowest relevant tests, then the broader checks:
- Frontend: `npm run build`
- API syntax: `node --check` for files in `server/src/`
- Database: apply migrations twice against a disposable PostgreSQL database.
- API: `node server/scripts/smoke-test.js` with the CI environment variables and a disposable database.
- Installer/backup: `bash scripts/test-installer.sh` and `bash scripts/test-backup.sh`
- Containers: `docker compose config --quiet`, build both Docker images, and validate Nginx configuration.
- Add regression tests for every fixed bug. Prefer real integration tests for proxying, uploads, authorization, and persistence.

Do not report a test as passed unless its command completed successfully. Distinguish CI results from tests on a real VDS or physical iPhone. Do not claim production deployment, end-to-end backup recovery on another server, load testing, or visual device testing unless actually performed.

## Working method
- Keep changes focused and explain why each change is needed.
- Inspect diffs before committing. Do not introduce unrelated formatting churn.
- Do not modify deployment settings or point the app at an unrelated domain without explicit evidence and intent.
- Prefer a dedicated branch/worktree and pull request for substantial changes. Do not overwrite concurrent work on `main`.
- At the end, report: files changed, behavior changed, tests actually run and their outcomes, remaining risks, and the next concrete task.
