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
