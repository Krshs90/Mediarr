# Security Policy

## Supported versions

Mediarr is pre-1.0. Security fixes apply to the latest release (and the latest
`main` until the first stable tag). Older versions are not patched — upgrade.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Use GitHub's private vulnerability reporting instead:

1. Open the [Security tab](https://github.com/brandenk514/Mediarr/security/advisories) of this repository.
2. Click **"Report a vulnerability"** (private vulnerability reporting).

If that option is not available yet, email the repository owner via the contact
address on their GitHub profile instead, and say that it is a security report.

### What to include

- A description of the issue and its impact
- Reproduction steps (PoC code, config, or traffic captures)
- Affected version/commit and deployment method (Docker Compose, source, …)
- Anything you think we should know about exposure in the wild

### What to expect

- Acknowledgement within **3 business days**
- A status update within **7 days**
- Credit in the release notes when the fix ships, unless you prefer otherwise

## Scope notes

- Mediarr stores credentials for your media servers and download clients.
  They are encrypted at rest (AES-256-GCM, key from `CREDENTIAL_KEY`). Reports
  about key handling, session management, or auth bypass are high priority.
- The `CREDENTIAL_KEY` format and the session-cookie contract are part of the
  [stability contract](RELEASE.md#stability-contract): from 1.0 they change
  only in a MAJOR release, so stored credentials and sessions keep working
  across upgrades.
- Mediarr is **not designed to be exposed directly to the internet**. It should
  run behind a reverse proxy with TLS on a trusted network.
- Request access logs redact the `cookie` and `authorization` headers, so
  session tokens never reach `docker logs` or a log aggregator. Tokens logged
  by deployments updated before this fix expire with the session TTL (7 days).

## AI assistance disclosure

This project is built with AI assistance. All security-relevant code paths
(auth, sessions, credential encryption) are covered by automated tests and
scanned by CodeQL (`security-extended`) and dependency audits in CI.