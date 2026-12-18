# Security Policy

## Report a vulnerability privately

Use GitHub private vulnerability reporting to open a confidential security advisory:

https://github.com/reaatech/agent-budget-controller/security/advisories/new

Do not disclose suspected vulnerabilities in public issues, pull requests, discussions, or release notes. Include the affected package and version, reproduction steps, impact, and any suggested mitigation. A minimal proof of concept is helpful; do not include real credentials, personal data, or production spend data.

A maintainer will triage the report and use the private advisory to coordinate investigation, fixes, and disclosure. If private vulnerability reporting is unavailable for your account, use a private contact method published on the maintainers' GitHub profiles rather than opening a public issue.

## Supported versions

Security fixes are applied to the latest published `0.x` release while the project is in its initial development phase. Upgrade to the release containing the fix; older releases may not receive backports.

## Security considerations

- Treat budget policies, usage records, model names, and tenant identifiers as potentially sensitive operational data.
- Keep provider credentials, database URLs, and other secrets in a secrets manager or environment variables, never in source, tests, changesets, or issues.
- Protect Redis and PostgreSQL instances used for spend persistence with authentication, authorization, encryption in transit, and network restrictions appropriate to the deployment.
- Validate policy and pricing inputs at trust boundaries and apply resource limits to externally supplied data.
- Review dependency and workflow findings from pnpm audit, Trivy, and CodeQL before releasing.
