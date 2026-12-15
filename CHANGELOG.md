# Changelog

Notable user-facing and operational changes are recorded here. Entries are grouped by release or unreleased commit range; dates are added when a release is tagged.

## Unreleased

### Security and operations
- Install from the latest stable GitHub Release by default; keep the hardened production Compose configuration enabled unless demo mode is explicitly requested.
- Add a release-based updater that verifies a database/uploads backup, checks API readiness, and rolls application code back if the new release fails.
- Validate required runtime configuration and restrict production CORS origins.
- Expose separate liveness and PostgreSQL readiness endpoints.
- Harden API and frontend containers with non-root execution and restricted runtime filesystems.
- Add CI coverage for CORS allowlist behavior and the restricted frontend runtime.
- Record ticket claims, status transitions, and assignee changes in the activity history.
- Add security reporting, contribution, issue, and pull request templates.

### Documentation
- Document upgrade and rollback procedures, backup handling, and RPO/RTO planning.

## Versioning policy

ServiceFlow has not yet established a stable public release cadence. Until the first tagged stable release, Git commit IDs identify deployable revisions. Once stable releases begin, use Semantic Versioning (MAJOR.MINOR.PATCH): MAJOR for incompatible API or data changes, MINOR for backward-compatible functionality, and PATCH for backward-compatible fixes. Database migrations must be documented in the release notes; database rollback is performed by restoring a pre-upgrade backup, not by assuming an application code rollback reverses schema changes.
