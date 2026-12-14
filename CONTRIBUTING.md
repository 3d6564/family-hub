# Contributing

Family Hub is a private household application. People and coding agents follow
this guide. Read `INSTRUCTIONS.md` for project safety, approval boundaries, and
the full definition of done.

## Set up the project

Use Node.js 22 or later and npm.

If Node.js is not installed, use the Node.js 22 development container:

```bash
podman pull docker.io/library/node:22-bookworm
bash scripts/dev-node.sh ci
bash scripts/dev-node.sh run check
bash scripts/dev-node.sh test
```

Set `CONTAINER_RUNTIME=docker` to use Docker instead. Dependencies and npm's
cache live in named development volumes. The container mounts source files,
not `.env`, household data, or backups. Checks run without network access.
This environment does not start or change the deployed service.

Automated browser tests use synthetic API responses. They check browser
behavior, but do not test first-run setup or the real server. For these tests,
build the optional development image, then run the same tests with Chromium
enabled:

```bash
podman build -f scripts/dev-browser.Dockerfile -t localhost/family-hub-dev-browser:node22 scripts
FAMILY_HUB_DEV_BROWSER=1 bash scripts/dev-node.sh test
```

The image build downloads Chromium. Tests still run without network access.
Chromium is not added to the production image or application dependencies.

For a full-app local test, run the actual Family Hub server with an empty
in-memory database:

```bash
bash scripts/dev-node.sh preview
```

Open `http://127.0.0.1:3100` in your browser. Choose **Start new** and create a
sample account. This preview runs the real server and supports account creation;
it is the required check for user-facing UI, first-run, and end-to-end changes.
It publishes the port only on IPv4 loopback. Stop it with Ctrl+C to discard the
in-memory database. Do not connect live integrations. Do not use a synthetic
browser-test server as a substitute for this full-app check.

To check first launch automatically in the offline browser container, run:

```bash
FAMILY_HUB_DEV_BROWSER=1 bash scripts/dev-node.sh exec --offline --call 'bash scripts/dev-preview.sh'
```

This starts the app with an in-memory database and opens its local address in
headless Chromium. It clicks **Start new**, checks that the account form is
visible, and stops the app. Open other affected screens separately.

If you have Node.js and npm on the host, follow [Develop locally](README.md#develop-locally)
to open the app with a disposable database. Use only sample data. Do not use a
production household database, backup, calendar feed URL, API key, password,
session, or pairing code for development.

## Select work

A GitHub Issue is optional. When an issue exists, keep the change within its
stated scope and reference it in the pull request or change summary.

Keep each change focused. Preserve the existing single-service and
single-household design unless a design change is approved.

For coding agents, approval is required before creating or switching branches,
committing, pushing, opening a pull request, or changing remote issue state.
People can use their normal git workflow; this repository does not define
required branch names, labels, or a merge method.

## Issue-to-merge workflow

1. Start a focused branch from the current default branch.
2. Make only the changes required by the issue. Do not include unrelated
   worktree files.
3. Run the checks listed in [Required checks](#required-checks).
4. Commit with a short message that describes the result.
5. Open a pull request with the change summary, checks, risks, assumptions, and
   deferred work.
6. Use `Closes #123` only when the pull request meets that issue's acceptance
   criteria. Use `Refs #123` for partial or blocked work.
7. Merge only after required checks pass and review is complete.

Let the merged pull request close completed issues. Keep blocked issues open and
record the remaining dependency in the pull request or issue.

## Change rules

Ask the project owner before:

- adding, removing, or updating a dependency
- changing a public interface or major design choice
- changing the SQLite schema or adding or modifying a migration
- changing Docker, Raspberry Pi, kiosk, remote-host, or network-exposure
  behavior
- using private household data, secrets, or live provider credentials

Follow existing JavaScript, API, browser UI, error, and logging patterns. Prefer
the smallest change that fully meets the request. Update documentation when
setup, commands, public behavior, integrations, security guidance, or
deployment behavior changes.

## Security and data

- Keep every household-record query scoped to the authenticated household.
- Preserve role, session, pairing, origin, CSRF, and authorization checks.
- Never expose provider credentials, calendar feed URLs, or private settings to
  a paired wall display.
- Do not log or commit secrets, private records, databases, backups, `.env`, or
  generated local data.
- Validate user input, uploaded backups, provider responses, files, and other
  external data before use.
- Keep migrations ordered and compatible with startup migration handling.
- Keep the service private. Do not expose port 3000 directly to the internet.

## User-interface changes

Preserve usable layouts on phones, desktop browsers, and paired wall displays.
Check narrow and wide viewport behavior. Keep keyboard use, focus behavior,
labels, and visible loading and error states intact. Preserve the wall display's
lower-permission workflow.

## Required checks

Add or update focused tests for changed behavior when the test setup supports
it. Run both required checks:

```bash
npm run check
npm test
```

CI uses Node.js 22 and runs `npm ci` before the same checks. If a required check
cannot run, report the command, reason, and remaining risk. For a user-interface
change, also report the viewport classes checked and any visual check that could
not be completed.

## Before publishing an image

1. Run the required checks locally. For a UI change, also open the affected
   screen on the local app with disposable data. Record the screen, what you
   checked, and the result in the change summary.
2. Stop if a check fails, a required check is missing, or the project owner has
   not accepted the change for release. Do not create or push a version tag,
   dispatch the Release workflow, create a GitHub release, or move `stable`
   to test a change.
3. After local verification and release approval, use the existing Release
   workflow for the accepted version. The workflow runs CI and image smoke
   checks before publishing the versioned release. Prereleases do not move
   `stable`.

Do not use the live Pi, Portainer, or the production data volume for local
verification.

## Review handoff

A pull request or change summary must state:

- files changed and the behavior affected
- checks run and their results
- known risks
- assumptions made
- deferred or intentionally excluded work

Do not include secrets, private household data, or sensitive debug output in the
handoff.
