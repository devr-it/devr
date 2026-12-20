# Security policy

Devr stores AI keys and cloud credentials for whole teams, and serves apps other people sign in to. We take reports
seriously and are grateful for them.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a security problem.**

Report it privately through GitHub: go to the repository's **Security** tab and choose **Report a vulnerability**
([direct link](https://github.com/devr-it/devr/security/advisories/new)). This opens a private security advisory
that only you and the maintainers can see.

Please include:

- what an attacker can do, and what they need first (an account? a member role? nothing?);
- the steps or a small proof of concept;
- the Devr version or commit, and how it is installed (Docker install, Railway, from source, desktop app);
- which part is affected: Studio, app host, worker or desktop app.

## What to expect

- We acknowledge the report within 3 working days.
- We send an assessment and a plan within 10 working days.
- We fix confirmed issues in a release as soon as we can, publish the advisory with a CVE where it applies, and name
  you in it unless you prefer otherwise.

Please give us a reasonable time to ship a fix before disclosing publicly; 90 days is our default.

## Supported versions

Security fixes go into the latest release on `main`. Self-hosted installs should update with
`git pull && docker compose up -d --build`.

## Scope

In scope: this repository (the Studio in `app/`, the app host in `apphost/`, the worker in `worker/`, the desktop app in
`desktop/`, `install.sh` and the Docker files).

Especially interesting: anything that lets a published app read the Studio's session or call the Studio as the signed-in
person; anyone (admins included) reading a saved key back from the Studio, or a provider token reaching the browser or the AI; sign-in or invite
bypasses on the app host; one published app reading another app's data.

Out of scope: apps people build with Devr (their code is theirs), vulnerabilities in third-party providers (report
those to the provider), and findings that need an already-compromised server or `TEAM_SECRET_KEY`.
