# Support

Use [GitHub Issues](https://github.com/jmloebel/yenda/issues) for installation
questions, reproducible bugs and feature requests. Search existing Issues first.
For security issues, follow [SECURITY.md](SECURITY.md).

Include the Yenda version/build from the login dialog, Docker or native install,
OS, browser/version, exact steps and a synthetic example. State what you expected
and what happened. For Docker, useful initial diagnostics are:

```sh
bin/yenda-docker doctor
docker compose --env-file .env.docker ps -a
docker compose --env-file .env.docker logs --no-color --tail=100 bootstrap setup migrations web
```

Review and redact logs before posting. Never upload `.env.local`, `.env.docker`,
Docker credential config, cookies, tokens, passwords, setup proofs, database
dumps, private images or backup keys. Browser reference IDs help correlate an
error with the private logs; they are not a substitute for the relevant error.

The project is community-maintained; support is best-effort. Be respectful and
provide enough context for another researcher or operator to reproduce a problem.
