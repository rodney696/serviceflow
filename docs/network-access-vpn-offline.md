# Network Access, VPN, and Offline Operation

## Status

Architecture proposal. This document records product requirements and deployment options; it does not install, enable, or operate a VPN. VPN remains optional.

## Goals

ServiceFlow must support:
- office users working from desktop computers over wired Ethernet; office Wi-Fi is not required;
- field employees using phones over mobile data (4G/5G);
- self-hosted installation on a company server and installation on a hosted VDS;
- controlled remote access, including an optional VPN-only deployment;
- graceful handling of temporary connectivity loss without silently losing work.

The system must not assume every employee has a computer, that every site has Wi-Fi, or that every employee is continuously online.

## Deployment modes

### 1. Company-local server

- The application and database run on the company's local server.
- Office computers access the server over the local network (Ethernet is sufficient).
- Remote phones connect through the internet and, when configured, the company's VPN gateway.
- If the WAN connection fails, users on the local network can continue working. Remote users cannot reach the office server until connectivity returns, but can use previously synchronized offline data where supported.
- Remote access requires a deliberate, secured network path; do not expose the application port directly by default.

### 2. Hosted server (VDS)

- The application and database run on the hosted server.
- Office and field devices connect over the internet.
- In VPN-only mode, the application is reachable only through the configured VPN network; the VPN endpoint itself must remain reachable to enrolled devices.
- A VDS deployment depends on internet connectivity at each client site. It cannot provide local office operation during a complete internet outage.

### 3. Hybrid connectivity

“Hybrid” initially means a company-local server with secured remote access, or a hosted server accessed from both office and mobile networks. It does **not** mean multi-master database replication between local and hosted servers. Database replication and conflict-free multi-site operation are out of scope until separately designed.

## VPN integration

### Product boundary

ServiceFlow should provide a first-class integration and administration experience for VPN connectivity, while relying on a mature, audited VPN implementation such as WireGuard. Do not invent a proprietary VPN protocol or cryptography.

The VPN integration is an optional deployment capability:
- ordinary HTTPS access remains supported;
- VPN-only access can be selected by an administrator during setup or later;
- VPN must not replace ServiceFlow authentication, authorization, session management, or audit logging;
- VPN access must not imply that a user is authorized to see every organization, workspace, object, or request.

### Administration experience

A future “Network and Security” area should provide:
- current access mode: HTTPS, VPN-only, or managed combination;
- VPN service health and last successful handshake where the provider exposes it;
- enrolled device inventory with owner, device label, creation date, last connection, and status;
- device enrollment through a short-lived, single-use invitation or QR code;
- immediate revocation of a lost, replaced, or compromised device;
- clear setup and recovery instructions, including what happens if the VPN service is unavailable;
- audit events for enrollment, revocation, policy changes, and administrative actions.

The UI must distinguish a device's network identity from a person's ServiceFlow account. Multiple devices may belong to one user; a device must be revocable without deleting the user's account.

### Security requirements

- Use standard WireGuard implementations and supported management interfaces; keep keys and private configuration material out of browser code, logs, analytics, and ordinary API responses.
- Generate and store device keys securely. Never display a private key again after initial provisioning.
- Enrollment tokens must be random, short-lived, single-use, scoped to the intended organization, and invalidated after use or revocation.
- Apply least privilege to VPN management endpoints and separate VPN administration permissions from ordinary user permissions.
- Enforce HTTPS for the application even when traffic is carried through a VPN.
- Maintain application-level authorization and organization/workspace scoping on every API request.
- Rate-limit authentication and enrollment endpoints; log security-relevant events without recording secrets.
- Provide safe defaults: VPN is not silently enabled, and an administrator must explicitly choose and configure the deployment mode.
- Do not claim that VPN makes an installation fully isolated: exposed VPN endpoints, server administration, DNS, routing, and device compromise remain security concerns.

A self-hosted management layer such as Headscale may be evaluated for fleets of devices, but should not be a mandatory dependency. The initial integration should avoid binding the core product to one VPN control plane.

## Mobile and offline operation

A VPN connection is not a substitute for offline support. Field users may lose cellular coverage, run out of data, or temporarily be unable to connect to the VPN.

Offline capability should be introduced incrementally:
1. Read-only cache of explicitly assigned and recently opened work items.
2. Local drafts for comments, checklists, and work notes.
3. A visible pending-sync queue with retry and clear per-item status.
4. Idempotency keys for queued writes to prevent duplicate requests after retries.
5. Conflict handling that preserves both versions and asks for a decision when automatic merging is unsafe.

The client must show when information was last synchronized and clearly distinguish saved locally from confirmed by the server. Never show an offline write as server-confirmed.

Initial synchronization can be user-triggered or occur when connectivity returns while the app is active. Do not promise reliable background synchronization on iOS; operating-system scheduling and battery/network policies limit it.

Sensitive data should not be cached indiscriminately. Define cache scope, retention, local device protection, and remote sign-out/revocation behavior before enabling offline access broadly.

## Notifications

Push notifications on phones require the relevant platform push service and internet connectivity. If the application is VPN-only, notification delivery and subsequent content retrieval need an explicit design:
- send minimal notification payloads without sensitive request details;
- decide whether the push gateway is separately reachable or whether the device must maintain/on-demand establish VPN connectivity;
- require normal authenticated application access before displaying protected details;
- document that a push may arrive while the user cannot open the application until VPN connectivity is restored.

Do not expose the entire application publicly merely to make push notifications work.

## Setup and recovery

The installer should eventually offer plain-language choices:
- local network only;
- HTTPS access;
- VPN-only remote access;
- HTTPS plus optional VPN.

Before applying a network policy, validate that the administrator has a recovery path. Avoid locking the administrator out by applying firewall or VPN-only rules before the VPN endpoint and at least one device have been verified. Provide a documented local-console recovery procedure.

Network changes should be auditable and reversible. A configuration test should verify reachability from the intended network before the new policy becomes active.

## Product boundaries and phased delivery

### Phase A — architecture and deployment contract
- Document the supported network modes, threat boundaries, and offline behavior.
- Keep existing installation behavior unchanged.
- No VPN packages, firewall changes, public-port changes, or server modifications.

### Phase B — VPN provider adapter and administration API
- Define a provider-neutral interface for device enrollment, listing, status, and revocation.
- Implement one supported provider only after selecting its operational model.
- Protect secrets and administrative endpoints; add tests for authorization, enrollment expiry, replay, and revocation.

### Phase C — administrator UI and installer integration
- Add the “Network and Security” area and guided setup.
- Show clear diagnostics and recovery instructions.
- Keep HTTPS-only mode available.

### Phase D — mobile offline foundations
- Add scoped local cache, drafts, sync queue, idempotency, and conflict handling.
- Test airplane mode, intermittent connectivity, duplicate retries, app termination, and device revocation.

### Phase E — production hardening
- Review firewall rules, proxy headers, TLS, backups, key rotation, logging, upgrade/rollback, and recovery.
- Test on real iOS and Android devices and on both local-server and VDS deployments.

## Acceptance criteria

- A desktop user can use the system over wired office LAN without Wi-Fi.
- A field user can use the system over mobile data without an office computer.
- An administrator can choose HTTPS-only or VPN-only access without changing application authorization semantics.
- A lost device can be revoked independently of the user account.
- VPN outage and internet outage are reported distinctly.
- Offline changes are visibly pending until the server confirms synchronization.
- Retried offline writes do not create duplicate requests or comments.
- Push notifications do not disclose protected data to unauthenticated recipients.
- The default installer does not unexpectedly expose new ports or force VPN configuration.


## Multiple connection technologies and provider adapters

ServiceFlow should support a choice of connection technologies rather than hard-code one VPN protocol. This is a management and compatibility feature for legitimate, authorized corporate remote access; it is not a promise that any protocol will work on every operator or network, and it must not be marketed as guaranteed bypass of network restrictions.

### Technology categories

| Technology | Category | Intended role | Product position |
|---|---|---|---|
| WireGuard | Layer-3 VPN | Lightweight site/device tunnel | First candidate for the initial VPN adapter |
| OpenVPN | Layer-3 VPN | Compatibility with existing corporate infrastructure | Optional adapter after operational and security review |
| IKEv2/IPsec | Layer-3 VPN | Native or managed enterprise device connectivity | Optional adapter; integration depends on server/control-plane support |
| AmneziaWG | WireGuard-derived VPN implementation | Compatibility where an organization already operates it | Separate implementation profile, not assumed to be interchangeable with standard WireGuard |
| Xray-based transports (for example VLESS or Trojan) | Proxy transports, not a general-purpose Layer-3 VPN by themselves | Optional managed application/proxy gateway where the organization has a lawful, documented use case | Separate gateway integration; never label as a standard VPN tunnel |
| Hysteria2 | Proxy transport over QUIC/UDP | Optional gateway transport where supported and appropriate | Separate gateway integration; not a replacement for a general corporate VPN |

Protocol names in this table are candidates, not a commitment to ship all of them. Availability, maintenance status, client support, licensing, security posture, platform compatibility, and local legal requirements must be checked before implementation. No protocol is guaranteed to remain reachable under every ISP policy, filtering regime, or network outage.

### Provider-neutral control plane

The ServiceFlow application should depend on a small provider adapter contract, not on protocol-specific configuration scattered through the main codebase.

The adapter contract should expose capability-based operations such as:
- provider health and version/capability discovery;
- list and inspect managed gateways;
- enroll a device or issue a time-limited enrollment invitation;
- list devices and their connection status when available;
- revoke a device or rotate its credentials;
- validate a proposed configuration before activation;
- return a safe client configuration or QR code for one-time delivery;
- report structured errors without returning private keys or secrets.

Not every provider supports every operation. The UI must show unsupported capabilities as unavailable rather than simulate success. Provider-specific options belong in isolated adapters and server-side configuration, not in the shared user/account model.

### Multi-protocol administration

A future administrator screen may show several configured connection profiles, each with:
- technology and provider name;
- gateway/server assignment;
- supported operating systems and client requirements;
- status and last health check;
- intended audience or access group;
- whether new enrollment is enabled;
- active device count and revocation controls.

A user can be assigned more than one approved connection profile when needed, but each device credential remains individually identifiable and revocable. Do not automatically expose every profile to every employee.

### Safe rollout and fallback

- Start with one VPN adapter and prove the full lifecycle: install, enroll, connect, revoke, rotate, backup, restore, upgrade, and recover from failure.
- Add a second adapter only after the provider contract and operational tests are stable.
- Switching profiles must be an administrator-controlled change with a tested recovery route; do not silently change a user's tunnel or route.
- Keep ordinary HTTPS access and local-console recovery available unless the administrator explicitly chooses and verifies a stricter policy.
- Never describe a second protocol as automatic failover unless the client, server, DNS, routing, and session behavior have all been implemented and tested for that exact combination.
- Do not place VPN private keys, proxy credentials, or reusable subscription secrets in browser storage, logs, analytics, push payloads, or public QR images.
- For any proxy gateway, define exactly which application traffic is routed through it. Do not imply that it protects all device traffic like a full-tunnel VPN.

### Legal and operational review

Before shipping any protocol adapter, review applicable law and provider terms in the countries where the customer deploys it. ServiceFlow is a corporate work-management product; its network features are intended to secure access to the customer's own systems and must not be represented as a tool that defeats government or provider controls. Provide administrators with clear documentation of the network paths and the data that traverses them.


## Implementation progress (candidate branch)

This section tracks implementation separately from the architecture proposal. Percentages are estimates of completed scope, not test or release approval.

| Stage | Scope | Progress |
|---|---|---:|
| 1 | Network, VPN, and offline architecture | 100% |
| 2 | Technology catalog and provider-neutral adapter contract | 35% |
| 3 | Operational WireGuard adapter and secure key lifecycle | 0% |
| 4 | Authenticated API for gateways, device enrollment, status, and revocation | 0% |
| 5 | Administrator UI for profiles and managed devices | 0% |
| 6 | Installer, deployment modes, firewall validation, and recovery | 0% |
| 7 | Additional VPN and proxy gateway adapters | 0% |
| 8 | Mobile offline cache, sync queue, and conflict handling | 0% |

### Work completed in stage 2

- Added `server/src/network-providers.js` with a provider-neutral technology catalog and adapter registry.
- Catalog entries distinguish Layer-3 VPN technologies from proxy transports.
- Registry validates adapter identity, duplicate registration, and required lifecycle methods.
- The registry reports whether a provider is operational; catalog presence alone is never represented as a working connection.
- Added `server/scripts/network-providers.test.js` for category separation, defensive copies, unknown IDs, operational status, and adapter validation.
- These files are committed on `release/visual-test-candidate`. The tests have been authored but have not yet been executed in a local or CI environment.
- No VPN binary, daemon, client configuration, private key, firewall rule, public port, database migration, or production server setting has been added or changed.
- The first operational adapter remains WireGuard, pending a separate security and deployment implementation.


## Long-term research: a ServiceFlow network protocol

A ServiceFlow-specific protocol is a research goal, not an implementation commitment for the first VPN release. The practical first step is a provider-neutral control plane that manages device enrollment, identity binding, access policy, key rotation, revocation and connection health while delegating the encrypted tunnel to audited implementations.

Only consider a custom transport after documented interoperability, performance, reliability and threat-model comparisons show a concrete gap that existing audited transports cannot address. Never design custom cryptography. Any future protocol must use established cryptographic primitives, have a written specification, independent security review and a migration/rollback plan before production use.

The goal is secure, manageable access to a company's own ServiceFlow installation and approved internal resources. It is not a promise of universal connectivity or a mechanism for bypassing network restrictions. Keep WireGuard and other mature providers available as fallback choices.
