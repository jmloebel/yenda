# Security

Please **do not report vulnerabilities or private research data in public Issues**.
Use [GitHub's private vulnerability reporting](https://github.com/jmloebel/yenda/security/advisories/new).
If that form is unavailable, do not post exploit details publicly; ask a
maintainer through GitHub for a private reporting channel.

Include the affected version/build, deployment type, a minimal synthetic
reproduction, impact and any mitigation. Remove credentials, tokens, personal
information and research content. The maintainers are Jens-Martin Loebel
(@jmloebel) and Heinz-Günter Kuper (@hgkuper).

We currently maintain the latest released version. There is no promised
long-term support branch or guaranteed response time. Fixes and affected
versions will be documented in security advisories and release notes.

Operators should use HTTPS, a private database, least-privileged runtime
credentials, independent verified backups and current release dependencies.
Do not expose the project root, media/CAS directories, secrets, setup proofs,
database ports or diagnostic artifacts through the web server. Treat downloaded
publications and exported literal HTML as research material from their author;
use the supported viewer's sanitization boundary.
