# Releasing

Releases are maintained through Changesets and `.github/workflows/release.yml`. Do not manually edit package versions, generate package changelogs, create release tags, or publish workspace packages from a developer workstation.

## Prepare changes

Contributors add a changeset with `pnpm changeset` for every user-facing package change. The changeset records the affected packages, semantic-version bump, and release-note text. Review these entries during code review and check them with:

```bash
pnpm changeset status --since=origin/main
```

## Automated workflow

The release workflow runs on pushes to `main` and through manual **Run workflow** dispatches. For either trigger it:

1. Calls the CI workflow and requires build, typecheck, lint, tests on Node.js 22.18.0/24/26, coverage, dependency and filesystem scans, CodeQL, and changeset validation to pass.
2. Installs with pnpm 12.29.0 and a frozen lockfile, then prints the active pnpm version.
3. Verifies GitHub authentication with `gh auth status`.
4. Runs `changesets/action@v2` with the built-in GitHub token passed through its `github-token` input.

`pnpm version-packages` disables Changesets' automatic formatter and formats generated changelogs with Biome's `biome` binary. This avoids `@changesets/format` incorrectly asking pnpm to execute the `@biomejs/biome` package name as a binary.

The changeset-status step is skipped on the generated `changeset-release/main` PR because versioning intentionally consumes its changesets. Every other CI and release gate still applies.

When unreleased changesets are present, the action creates or updates the `chore(release): version packages` pull request. Review and merge that pull request to apply version and changelog updates. On a later release run with versions ready to publish, `pnpm release` builds the workspace and publishes the changed public packages.

Publication runs on a GitHub-hosted runner with `id-token: write`. pnpm uses its native OpenID Connect (OIDC) support to authenticate with npm through each package's trusted publisher relationship; the workflow does not install the npm CLI or use a long-lived npm access token. `PNPM_CONFIG_PROVENANCE=true` enables npm provenance attestations for published packages.

## Repository prerequisites

A maintainer must configure trusted publishing separately for every publishable `@reaatech/agent-budget-*` package. Using an npm CLI that supports `npm trust`, run the following for each package, substituting its package name:

```bash
npm trust github @reaatech/agent-budget-types \
  --repo reaatech/agent-budget-controller \
  --file release.yml \
  --allow-publish
```

Every package's trusted publisher must identify repository `reaatech/agent-budget-controller` and workflow `release.yml`. Leave the GitHub environment blank by omitting `--env`; `--allow-publish` grants direct publish permission. The npm account needs package write access and must satisfy npm's trusted-publishing authentication requirements.

Actions permissions must also allow the workflow to create release pull requests and push version commits. The built-in GitHub token creates release pull requests and tags, while pnpm OIDC handles npm authentication.

Package pack/publish dry-runs check release contents and command behavior; they do not validate npm's OIDC trusted publisher configuration. Audit each package's trust relationship before the first trusted-publishing release.

## Failed releases

Read the workflow job logs before retrying. Fix the underlying check or authentication failure on `main`, then rerun the workflow. If npm accepted some packages before a failure, compare registry versions with workspace versions before retrying; Changesets skips versions that already exist. Do not bypass required checks or publish individual packages manually as a shortcut.
