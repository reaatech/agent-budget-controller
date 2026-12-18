# Release Management Skills

## Description

Manage semantic versioning, changelog generation, npm publishing, pricing table updates, and GitHub releases.

## Skills

### `release-management:setup-changesets`

Configure Changesets for monorepo versioning and changelog generation.

**Parameters:**

- None

**Usage:**

```bash
agent invoke release-management:setup-changesets
```

**Creates:**

- `.changeset/config.json`
- `.changeset/README.md`
- Root devDependency on `@changesets/cli`

---

### `release-management:bump-versions`

Bump versions across all packages using semantic versioning.

**Parameters:**

- `version` (optional): Explicit version (default: auto based on changes)
- `type` (optional): Release type (`major`, `minor`, `patch`, default: auto)
- `preid` (optional): Prerelease identifier (e.g., `beta`, `rc`)

**Usage:**

```bash
agent invoke release-management:bump-versions --type minor
```

Repository versioning uses `pnpm version-packages`, which runs Changesets with automatic formatting disabled and then formats generated changelogs with Biome's `biome` binary.

**Creates/Updates:**

- All package.json versions (locked in sync for monorepo)
- Git tag: `v{version}`
- Version badge in README

---

### `release-management:create-release-notes`

Create release notes with changelog.

**Parameters:**

- `version` (optional): Version tag (default: from package.json)
- `previousVersion` (optional): Previous version to compare against

**Usage:**

```bash
agent invoke release-management:create-release-notes --version 0.1.0
```

**Creates:**

- Release notes with:
  - Summary of changes
  - Breaking changes section
  - New features
  - Bug fixes
  - Contributors
- Updates CHANGELOG.md

---

### `release-management:publish-to-npm`

Publish changed public packages to npm through `.github/workflows/release.yml`.

**Parameters:**

- `scope` (optional): npm scope (default: `@reaatech`)
- `tag` (optional): npm dist-tag (default: `latest`, or `beta` for prerelease)
- `dryRun` (optional): Check package contents and publish planning without publishing (default: `false`)

**Usage:**

```bash
agent invoke release-management:publish-to-npm --scope '@reaatech' --dryRun false
```

**Performs:**

- Runs the complete CI workflow and builds all packages
- Publishes changed packages through Changesets in dependency order
- Uses native pnpm OIDC on GitHub-hosted Actions, without npm token setup or verification
- Emits npm provenance attestations with `PNPM_CONFIG_PROVENANCE=true`
- Sets dist-tags appropriately and verifies publish success

Before publication, configure each package's trusted publisher for repository `reaatech/agent-budget-controller`, workflow `release.yml`, and a blank GitHub environment:

```bash
npm trust github @reaatech/agent-budget-types \
  --repo reaatech/agent-budget-controller \
  --file release.yml \
  --allow-publish
```

Repeat for every publishable package. Omit `--env` to leave the environment blank; `--allow-publish` grants direct publish permission. A dry-run does not validate the OIDC trusted publisher relationship.

---

### `release-management:update-pricing-tables`

Update pricing tables for all providers.

**Parameters:**

- `providers` (optional): Specific providers to update (default: `all`)

**Usage:**

```bash
agent invoke release-management:update-pricing-tables --providers '["anthropic","openai"]'
```

**Performs:**

- Fetches latest pricing from provider APIs/websites
- Validates price changes (warns on > 20% change)
- Updates pricing table files
- Creates PR with pricing changes
- Runs pricing-related tests

---

### `release-management:tag-github-release`

Create GitHub release with notes and artifacts.

**Parameters:**

- `version` (optional): Version tag
- `prerelease` (optional): Mark as prerelease (default: `false`)
- `draft` (optional): Create as draft (default: `false`)

**Usage:**

```bash
agent invoke release-management:tag-github-release --version 0.1.0 --draft false
```

**Performs:**

- Creates git tag
- Pushes tag to GitHub
- Creates GitHub release with release notes
- Attaches compiled artifacts (if any)
- Triggers npm publish workflow

---

### `release-management:handle-breaking-changes`

Handle breaking change documentation and migration guides.

**Parameters:**

- `version` (optional): Version with breaking changes

**Usage:**

```bash
agent invoke release-management:handle-breaking-changes --version 1.0.0
```

**Creates:**

- Breaking changes section in release notes
- Migration guide in `docs/migration-v1.md`
- Deprecation warnings in code
- Upgrade instructions

---

### `release-management:create-github-release-workflow`

Create automated GitHub release workflow.

**Parameters:**

- None

**Usage:**

```bash
agent invoke release-management:create-github-release-workflow
```

**Creates:**

- `.github/workflows/release.yml`
- Triggered on pushes to `main` and manual workflow dispatches
- Runs the complete CI workflow before Changesets versions or publishes packages
- Uses GitHub-hosted native pnpm OIDC and npm provenance attestations
- Creates GitHub releases for published packages

## Dependencies

- `ci-cd:setup-npm-publishing` (for per-package OIDC trusted publisher configuration)
- `documentation:generate-changelog` (for changelog generation)

## Tests

Run actionlint and Biome checks. Use package pack/publish dry-runs to verify release contents and command behavior without publishing. Dry-runs do not validate OIDC; audit each package's trusted publisher relationship separately. Verify GitHub release creation with a draft flag when exercising that separate release operation.
