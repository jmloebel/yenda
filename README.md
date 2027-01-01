# Yenda

Yenda is a web workspace for image-based research and scholarly annotation.
Organize research material, describe objects in multiple languages, draw and
link regions of images, and share selected results as web publications.

Yenda is the successor of the HyperImage virtual research environment and
retains full backwards compatibility.
The browser editor and Symfony service preserve the HyperImage/Yenda data model
and legacy API. No Java installation is needed for the web client.

## Quick start with Docker

Install and start Docker Desktop on macOS/Windows, or Docker Engine on Linux.
The supported baseline is Engine **29.7.2+**, Compose **5.4+** and Buildx
**0.36.1+**. Allow at least 4 GiB RAM and 10 GiB free disk, plus space for your
research data and backups. Both Docker CLI plugins are required.

```sh
git clone https://github.com/jmloebel/yenda.git
cd yenda
bin/yenda-docker doctor
test -f .env.docker || cp .env.docker.example .env.docker
bin/yenda-docker start
```

Open **[http://localhost:8080](http://localhost:8080)**. The setup wizard creates
your `sysop` account and first Project. There is **no default password**. You
can upload an image, import PeTAL data, or explicitly install the included demo.
System administration is at **[http://localhost:8080/sysop/](http://localhost:8080/sysop/)**.

Research data lives in `./yenda-data`, not in the containers. Never delete this
directory to fix an update. The defaults listen only on your own computer;
[configure HTTPS](docs/docker.md#hosting-on-a-server) before exposing Yenda to
other people. The first build downloads pinned dependencies; installed research
assistance runs locally, without calling Google or another model service.

For a fresh non-Docker installation, use the guarded
**[native server installation guide](docs/native-install.md)**. Do not run a
fresh-install command against an existing research database.

## What you can do

- Organize Objects, Views, Layers, Groups, Texts, URLs, Tags and Light Tables.
- Edit multilingual structured and rich-text metadata, including legacy literal content.
- Draw, move and link polygons; use browser-local polygon suggestions.
- Search and navigate research material; preserve your per-project window layout.
- Exchange existing research through PeTAL and export web publications that
  also open from a local drive using `offline.html`.
- Review local OCR and evidence-based metadata suggestions before saving.
- Prepare private IIIF representations and deliberately publish reviewed,
  immutable revisions when separately enabled by the operator.

Optional capabilities are off by default. Installing their schema does not
enable a feature or publish research data.

## Documentation

- [Docker installation and troubleshooting](docs/docker.md)
- [Native server installation](docs/native-install.md)
- [Researcher quick guide](docs/user-guide.md)
- [Configuration and optional features](docs/configuration.md)
- [Backup, update and recovery](docs/operations.md)
- [Architecture and interoperability](docs/architecture.md)
- [Development and testing](CONTRIBUTING.md)
- [Support](SUPPORT.md) · [Security reporting](SECURITY.md) · [Release notes](CHANGELOG.md)

## Authors and maintainers

**Jens-Martin Loebel** ([@jmloebel](https://github.com/jmloebel)) and
**Heinz-Günter Kuper** ([@hgkuper](https://github.com/hgkuper)) are the authors
and maintainers of Yenda. See [AUTHORS.md](AUTHORS.md).

Yenda is licensed under [Apache License 2.0](LICENSE). Bundled third-party
components retain their own licenses; see [NOTICE](NOTICE) and
[third-party acknowledgements](docs/third-party.md). Your research content is
not relicensed by using Yenda.
