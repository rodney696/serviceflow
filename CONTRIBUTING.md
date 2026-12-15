# Contributing to ServiceFlow

## Before making changes

1. Check existing issues and pull requests to avoid duplicate work.
2. Keep changes focused and explain the operational or user-facing reason.
3. Never commit `.env`, credentials, production data, uploaded documents, or backup archives.

## Local verification

- Frontend: `npm install` and `npm run build`.
- API: `cd server && npm install`.
- Syntax and configuration checks: `node --check server/src/index.js` and `node server/scripts/test-config.js`.
- Database-backed integration checks require PostgreSQL and the environment variables documented in `.env.example`.
- Container checks: `docker compose config` with the required secrets supplied, then build the web and API images.
- Installer/updater/backup safety: `bash scripts/test-installer.sh`, `bash scripts/test-update.sh`, and `bash scripts/test-backup.sh`.

## Pull requests

- Describe the problem and the intended behavior.
- List database migrations and configuration changes.
- Include tests and their results; clearly identify checks that could not be run.
- For UI changes, include screenshots at desktop and narrow mobile widths.
- Call out backup, restore, permissions, and deployment implications.

All changes must pass the repository CI checks before merge.
