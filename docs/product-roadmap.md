# ServiceFlow — product roadmap

This roadmap tracks the whole product. It is intentionally broader than
`docs/network-access-vpn-offline.md`, which covers only the network-access
workstream.

Percentages below are historical working estimates from prior planning
discussions, not a fresh audit of every feature. A percentage is not a release
or production-readiness guarantee. Where no reliable estimate is available,
the status is marked "not re-estimated" rather than inventing a number.

## Product direction

One self-hosted platform, one installation and one set of employee accounts,
with two distinct workspaces:

- **Internal work** — company structure, departments, delegated tasks and
  internal services.
- **External service** — customers, sites/objects, contracts and configurable
  service directions such as electrical, plumbing, lifts, IT, ventilation,
  access control and fire systems.

A hybrid organization may use both workspaces. Employee profession, job
position, department membership and application permissions are separate
concepts. Service directions must not be hard-coded to professions or
organizational departments.

## Main development stages

| # | Workstream | Scope | Last known estimate |
|---:|---|---|---:|
| 1 | Core platform and data integrity | API, database migrations, organization scoping, sessions, audit trail, safe transactions | Not re-estimated |
| 2 | Customers and objects | Customer groups, customer contacts, objects, object contacts, contracts and object history | 98% |
| 3 | Requests and QR intake | Request lifecycle, public QR form, requester details, spam protection, contract-aware intake | 90% |
| 4 | Employees and teams | Employee profiles, professions, teams/pairs, availability, absences and assignment | 77% |
| 5 | Internal-work workspace | Departments, hierarchy, internal tasks, delegated responsibility and workspace isolation | Data-model and API workspace scoping implemented in candidate; CI verification pending; full internal-task workflows remain incomplete |
| 6 | External-service workspace | Multiple service directions, service catalog, routing, customer/object/contract relations | Not re-estimated |
| 7 | Desktop dispatcher experience | Main navigation, request desk, tables, calendar, dashboards and operational workflows | 40% |
| 8 | Mobile experience | Dedicated compact workflows, Android/iOS layouts, PWA, touch targets and field use | 40% |
| 9 | Roles and permissions | Configurable per-role/per-user rights, object scope, delegated administration and access audit | Not re-estimated |
| 10 | Notifications and collaboration | Internal notifications, personal categories, push delivery, comments, history and feedback | Not re-estimated |
| 11 | Maintenance and procurement | Planned maintenance, purchasing requests, arrival notifications and related object workflows | Not re-estimated |
| 12 | Reports and operational analytics | Period filters, totals, completion reasons, workload and employee activity | Not re-estimated |
| 13 | Internationalization | RU/EN first, user language preference, organization default, extraction of hard-coded UI text | Architecture 30%; audit 100%; DB groundwork 20% |
| 14 | Optional AI assistance | Provider-neutral integration, local/cloud options, import and assisted data entry with review | 0% |
| 15 | Network access, VPN and offline mode | HTTPS/LAN/VPN modes, provider adapters, device enrollment, offline cache and synchronization | Separate 8-stage plan; last estimate 17% |
| 16 | Installation, updates and portability | Installer, self-hosted deployment, HTTPS, backup/restore, data transfer and upgrades | Not re-estimated |
| 17 | Quality, security and release readiness | Automated tests, CI, dependency/security review, accessibility, real-device visual tests and release checklist | Not re-estimated |

## Current implementation note — workspace data model\n\nMigration 063 adds an explicit nullable `tickets.workspace` discriminator. Existing single-mode organizations are backfilled from their configured operating mode. Existing hybrid tickets remain unclassified (`NULL`) because object/customer links are not a safe classifier. New hybrid ticket creation requires an explicit choice. The candidate branch now applies workspace scoping to ticket reads and writes, related procurement, notifications, object details, reports and analytics, with organization-mode locking to avoid unsafe mode-switch races. This is not yet release-verified: the full CI smoke suite must pass, and remaining internal-work workflows still need implementation.\n\n## Competitive review

A feature review of GLPI, MaintainX, Jira Service Management and Frappe Helpdesk is recorded in `docs/competitive-landscape.md`. The strongest candidates for future ServiceFlow work are reusable execution checklists, preventive/recurring maintenance, equipment history, approvals/escalations, duplicate merging, and optional time/material tracking. These are candidates, not implemented features.

## Cross-cutting rules

- Keep internal and external work explicitly separated in database and API
  authorization; never rely on hiding UI elements for access control.
- Preserve shared employee identities across both workspaces.
- Treat profession as descriptive information, not an automatic assignment
  restriction.
- Support assignment to an employee, a pair or a team; track each person's
  acceptance and availability.
- Keep requester details separate from the responsible contacts attached to
  an object.
- Make AI optional. It may prepare suggestions and imports, but must not write
  unreviewed changes directly into operational records.
- Keep VPN optional and separate from application authentication and
  authorization.
- Do not claim a feature is complete based only on a migration, a UI control,
  a catalog entry or a successful build. Require end-to-end tests for the
  actual workflow.
- Validate visual behavior on real desktop, iPhone and Android screens;
  automated tests do not replace device testing.

## Network-access subplan

The network workstream has its own detailed plan in
`docs/network-access-vpn-offline.md`:

1. Architecture and deployment contract.
2. Technology catalog and provider-neutral adapter contract.
3. Operational WireGuard adapter and secure key lifecycle.
4. Authenticated API for gateways, device enrollment, status and revocation.
5. Administrator UI for profiles and managed devices.
6. Installer, deployment modes, firewall validation and recovery.
7. Additional VPN and proxy gateway adapters.
8. Mobile offline cache, sync queue and conflict handling.

The current provider catalog is not a working VPN service. No VPN daemon,
client profile, key lifecycle, firewall change or production deployment is
implemented by that catalog.

## Reporting progress

For each workstream, report separately:
- implementation progress;
- automated test coverage and latest actual result;
- integration status;
- visual/device verification status;
- remaining blockers.

Do not average unrelated workstreams into one headline percentage. Update
estimates only after checking the relevant code and tests.


## Optional AI provider architecture

AI remains an optional capability and is not required for normal ServiceFlow operation. The first implementation should use a provider-neutral adapter so an organization can select a cloud service or a locally hosted model without changing request, customer, object or employee workflows.

Candidate providers:
- **Groq** — candidate cloud inference provider. Its current Chat Completions endpoint is OpenAI-compatible at `https://api.groq.com/openai/v1`; compatibility is not identical, so the adapter must send only supported fields and handle provider-specific model IDs and HTTP 429 rate limits. Do not pin a model ID as a permanent product default; discover/validate available models during provider setup.
- **OpenAI** and **Google Gemini** — optional cloud adapters.
- **Ollama** — local-model adapter for installations that must keep inference on their own infrastructure.

The provider list is a compatibility plan, not a claim that any adapter is already implemented. Keep provider credentials on the server, never in browser code. Do not send operational or personal data to a cloud provider unless the organization explicitly configures and enables that provider and its data-sharing policy.

Initial AI tasks should be assistive: import previews, extraction from uploaded documents, draft request descriptions, duplicate suggestions, summaries and natural-language search. AI must return schema-validated proposals; ServiceFlow enforces permissions and business rules, shows a preview, requires user confirmation for changes, and writes an audit event. No direct database access, silent ticket assignment, autonomous status changes or unreviewed writes.

Provider adapters should expose a small common contract for health/model discovery and structured generation, with timeouts, rate limits, per-organization usage limits, error handling and an explicit disabled state. The first release should not depend on AI availability.
