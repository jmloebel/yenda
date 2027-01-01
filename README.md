# Yenda

**Pictures are not endpoints. They are connections.**

Yenda is an open-source web workspace for image-based research. Mark regions
in your images, describe them in several languages, link them to other regions,
images and texts, and publish the result as a website that also works offline.
It is made for the digital humanities, art history, archives, museums and anyone
else whose research starts with looking closely.

Yenda is the successor of the HyperImage virtual research environment and is
backwards compatible with **HyperImage 3**. It runs in the browser; no Java
installation is needed.

![Yenda workspace: the Group browser behind the Layer Editor, with four colored regions marked on a photograph and an annotation for the selected one](docs/images/yenda-workspace.jpg)

*The editing workspace. Each colored region has its own title and annotation, and can link to other material.*

**Start here:**
[New to Yenda](#new-to-yenda) ·
[Ways to use it](#ways-to-use-yenda) ·
[Quick start](#quick-start-with-docker) ·
[Your first project](#your-first-project) ·
[Coming from HyperImage 3](#coming-from-hyperimage-3) ·
[Documentation](#documentation)

## New to Yenda

What hypertext does for text, Yenda does for images: any part of a picture can
carry a description and lead somewhere else. These are the words you will meet:

| Term | What it is |
|---|---|
| **Project** | Your workspace, with its own members, languages and content |
| **Object** | The thing you study, such as a painting, a building or a manuscript |
| **View** | One image of an Object. An Object can have several |
| **Layer** | One or more marked regions on a View, with an annotation and an optional link |
| **Group** | A collection you arrange yourself, like a folder or a chapter |
| **Tag** | A keyword for finding related material across the Project |
| **Text, URL** | Your own notes and links to websites, connected like everything else |
| **Light Table** | A free surface for placing images next to each other and comparing them |

## Ways to use Yenda

| | Good for | How |
|---|---|---|
| **Docker** | Trying Yenda on your own computer, or hosting it yourself | [Quick start](#quick-start-with-docker) below |
| **Native server** | Institutions with their own PHP and database servers | [Native installation guide](docs/native-install.md) |
| **Hosted** | Research projects that don't want to run a server | Apply for access to [app.yenda.eu](https://app.yenda.eu) |

The hosted Yenda at [app.yenda.eu](https://app.yenda.eu) is run by the
maintainers, [@jmloebel](https://github.com/jmloebel) and
[@hgkuper](https://github.com/hgkuper). Researchers and projects can apply for
access by [contacting one of them](https://yenda.eu/#maintainers).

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

## Your first project

After the setup wizard, Yenda asks how you would like to begin. You can start
with your own images, import HyperImage or Yenda data, or install a small demo
into an empty Project. To start with your own images:

1. **Add an image.** In the Group browser, select the Import group and use the
   upload button below the contents. Each image becomes an Object with one View.
2. **Open it.** Double-click the Object, then open the Layer Editor with the
   button below the image.
3. **Mark a region.** Draw around a detail, give it a title and an annotation,
   and save.
4. **Link it.** Connect the region to another image, region or text.
5. **Look at the result.** The eye icon in the sidebar shows your Project the
   way readers will see it.

The globe switches the interface between English and German. Every window has a
**?** with help. The [researcher quick guide](docs/user-guide.md) explains each
step in more detail.

![Publication view: hovering over a marked photograph shows its title and annotation](docs/images/yenda-publication.jpg)

*The publication view. Readers see an annotation when they point at a region.*

## Coming from HyperImage 3

Yenda continues HyperImage's research model in the browser. Objects, Views,
Layers, Inscriptions, Groups, Tags, Texts, URLs and Light Tables work the way
you know them, and links between them are kept.

| In HyperImage 3 | In Yenda |
|---|---|
| Editor started through Java | Any current browser, nothing to install for researchers |
| Group Browser, Object, Layer and Text Editor | The same editors, as windows in one workspace |
| Publication PreViewer and Reader | Preview in the sidebar, and a web package with `offline.html` |
| Project export as PeTAL | **Settings → Export / backup / import** |
| System administration | The separate administration page at `/sysop/` |

### Move a project to Yenda

1. In HyperImage 3, choose **Export…**. Keep **PeTAL 3.0** and **Export binary
   data for views** selected. You get a `PeTAL` folder containing `project.xml`
   and an `img` folder.
2. In Yenda, open an empty Project in which you are a Project Admin.
3. Go to **Settings → Export / backup / import**. Under **XML import**, choose
   `project.xml` as the XML file and the `img` folder as the media folder.
4. Select **Check XML**. When the check has passed, select **Import PeTAL 3.0**.
5. Look through the imported Project, then give your team access under
   **Settings → Users**. Accounts and passwords are not part of an export.

Nothing changes in HyperImage while you do this. Keep the exported folder as an
archive copy.

If you run a HyperImage 3 server with many projects, or need help with the move,
[contact the maintainers](https://yenda.eu/#maintainers) or open an
[Issue](SUPPORT.md). The manuals and the history of HyperImage remain available
at [hyperimage.ws](https://hyperimage.ws/en/).

## What you can do

- Organize Objects, Views, Layers, Groups, Texts, URLs, Tags and Light Tables.
- Work together in a Project with Admin, User and Guest roles.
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
