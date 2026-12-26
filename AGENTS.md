# Repository Guidelines

## Project Structure

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the relevant guides in `docs/` before coding. Start with `BackendStructure.md`, `FrontendGuide.md` and `FrontendHostContract.md`. Consult `docs/CurrentState/` and `docs/API/` for feature contracts.

- `src/script.js` and `src/scripts/` contain the SillyTavern UI and extensions. Host integration lives in `src/tauri/main/`. Keep assets in `src/img/`, `src/css/` and `default/`. Rspack generates `src/dist/`.
- `src-tauri/crates/` contains the Rust workspace. Keep Tauri glue and composition in `tauritavern`. Put domain rules in `tt-domain`, use cases in `tt-application`, repository traits in `tt-ports` and concrete I/O in `tt-adapter-*`.

## Development Commands

Use stable Rust with edition 2024 support, Node.js 22.13+, pnpm 11 and the Tauri prerequisites. Run commands from the repository root.

- `pnpm install --frozen-lockfile` installs dependencies.
- `pnpm run dev` starts the desktop app. `pnpm run build` packages it.
- `pnpm run web:build` rebuilds frontend bundles.
- `pnpm run check` runs guardrails, type checks, ESLint, rustfmt, tests and Clippy. Run it after implementation.

## Coding Style and Contracts

Match nearby indentation, typically four spaces in host JavaScript and Rust. Use camelCase functions and kebab-case modules in JavaScript, snake_case functions and modules in Rust. Comment non-obvious constraints.

Keep `#[tauri::command]` in presentation. Delegate through DTOs to application services. Use async Tokio I/O and propagate contextual `Result` errors with `DomainError` internally and `CommandError` at the command boundary. Preserve upstream URLs, file formats and event semantics. Reuse existing mechanisms and review state ownership and error paths before handoff.

## Testing Guidelines

- `pnpm run test:contracts` runs Node tests in `tests/*.test.mjs`.
- `pnpm run test:dom` runs Rstest in Chromium and WebKit against `tests/webview/*.test.mjs` and colocated `*.test.ts(x)` files.
- Run focused crate tests and `pnpm run check:rust-boundaries` before `pnpm run test:rust`.

Cover observable behavior, meaningful invariants and confirmed regressions at the highest relevant boundary. Avoid source-text assertions and coverage quotas. Coordinate concurrency deterministically. Use `tempfile::tempdir()` in Rust. Keep migration and storage-format tests runnable. Remove obsolete fixtures with their tests. Run `pnpm run skills:tt-docs` after editing bundled documentation.

## Commits and Pull Requests

Follow `type(scope): summary`, e.g. `fix(ios): restore history images`. Target `dev` except for emergencies. Discuss major refactors in an issue or draft PR first. Confirm the contribution checklist. Personally write **Summary** and **What I Checked**, including platforms and gaps. Attach UI screenshots when applicable. Put AI-generated details in the template’s collapsed section with tool and model.

## Agent Instructions

Use `.agents/skills/maintain-conceptual-integrity/` for architecture, shared mechanisms, upstream sync and reviews. Reserve `.github/codex/skills/` for CI.
