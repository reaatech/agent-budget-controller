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
2. Installs with pnpm 12.29.0 and a frozen lockfile.
3. Verifies GitHub authentication with `gh auth status` and npm authentication with `npm whoami`.
4. Runs `changesets/action@v2`.

When unreleased changesets are present, the action creates or updates the `chore(release): version packages` pull request. Review and merge that pull request to apply version and changelog updates. On a later release run with versions ready to publish, `pnpm release` builds the workspace and publishes the changed public packages. The workflow has `id-token: write` and sets `NPM_CONFIG_PROVENANCE=true`, so npm publishes include provenance attestations.

## Repository prerequisites

A maintainer must configure:

- An `NPM_TOKEN` Actions secret whose npm account or automation token can publish every `@reaatech/agent-budget-*` package.
- Actions permissions that allow the workflow to create release pull requests and push version commits.
- npm trusted publishing/provenance support for the repository and workflow when required by the npm account policy.

The built-in `GITHUB_TOKEN` creates release pull requests and tags. Keep npm credentials in Actions secrets and rotate them according to the npm account's security policy.

## Failed releases

Read the workflow job logs before retrying. Fix the underlying check or authentication failure on `main`, then rerun the workflow. If npm accepted some packages before a failure, compare registry versions with workspace versions before retrying; Changesets skips versions that already exist. Do not bypass required checks or publish individual packages manually as a shortcut.
