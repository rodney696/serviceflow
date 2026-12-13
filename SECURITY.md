# Security Policy

## Supported versions

Security fixes are applied to the latest code on the `main` branch. Self-hosted installations should keep up with reviewed releases and security updates.

## Reporting a vulnerability

Please do not publish exploitable vulnerabilities, credentials, personal data, or proof-of-concept payloads in public issues.

Report suspected vulnerabilities privately through GitHub's **Report a vulnerability** flow (Security Advisories) for this repository when available. If private reporting is unavailable, contact the repository owner through their GitHub profile and request a private channel.

Include the affected version or commit, impact, prerequisites, and safe reproduction steps. Allow time for investigation and a fix before public disclosure.

## Deployment guidance

- Keep `.env`, database dumps, uploaded documents, and backup archives out of Git.
- Use unique high-entropy database, JWT, and setup secrets.
- Terminate HTTPS at a trusted reverse proxy and restrict direct access to the application port.
- Keep the host, Docker Engine, images, and dependencies updated.
- Store backups separately from the application host and test restoration before relying on them.
