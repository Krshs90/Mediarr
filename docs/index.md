---
layout: home

hero:
  name: Mediarr
  text: Self-hosted media management
  tagline: TV, movies, music, and books — one modular app instead of five, backed by Postgres and Redis, with a UI in the spirit of Seerr.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: View on GitHub
      link: https://github.com/brandenk514/Mediarr

features:
  - icon: 🧩
    title: Modular by design
    details: Every media type is a module implementing a shared module API — TV (Sonarr parity), movies (Radarr), music (Lidarr), and books (Readarr) — mounted by one server and one UI.
  - icon: 🐳
    title: Self-hosted in one command
    details: Postgres 18, Redis 8, the API server, and the web UI run from a single Docker Compose file. Your library and your data stay on your hardware.
  - icon: 🔐
    title: Verifiable releases
    details: Multi-arch Docker images signed keylessly with cosign, an SPDX SBOM attached to every release, and verification commands any third party can run.
  - icon: 🧪
    title: Gated like production code
    details: Built with AI assistance under human review — lint, types, tests, CodeQL, dependency audits, and upgrade-path testing run on every change, before and after merge.
---