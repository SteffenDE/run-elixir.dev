---
kind: design
status: proposal
last_updated: 2026-11-03
---

# Distributing the playground as npm packages

This document proposes publishing the playground as a set of npm packages
under `@elixir-playground/`. An embedder installs the OTP it wants, the
elixir package, and the tools it needs. npm's version ranges choose the
newest builds that fit together:

```sh
npm install @elixir-playground/api @elixir-playground/otp-29.1.3 \
  @elixir-playground/elixir @elixir-playground/standard \
  @elixir-playground/claude
```

Each package's module exports what `create()` takes ([api.md](api.md)),
and the embedder's page runs projects with them:

```js
import { create } from '@elixir-playground/api';
import otp from '@elixir-playground/otp-29.1.3';
import { elixir } from '@elixir-playground/elixir';
import standard from '@elixir-playground/standard';
import claude from '@elixir-playground/claude';

const sandbox = await create({
  plugins: [otp, elixir('1.20.5-otp-29'), standard, claude],
  project: { id: 'my-project', template: 'empty', persist: true },
});
```

The elixir package holds no Elixir. `elixir(BUILD)` names a precompiled
Elixir release from builds.hex.pm. The site's build downloads it and
installs Hex and rebar3 for it on the site's own OTP ([Elixir
builds](#elixir-builds)).

The playground's IDE runs its projects through the same `create()`.
Tidewave's `/web` is the first other site this is for.

The site is laid out as these packages, the runtime runs from them, and
`create()` takes them: [What is implemented](#what-is-implemented) has
the details. They are on npm ([Publishing](#publishing)). Projects run on
a shared usercontent domain that serves no packages (bridge mode, the
only mode since 2026-10-30); the hosted mirror is a superseded proposal
([below](#usercontent-bridged)).

## Packages

Each artifact package's `package.json` has a `playground` field
([below](#the-playground-field)), and its `index.js` exports its
descriptor: its name, version, files, peer dependencies, `playground`
field, and `base`, where a site serves its files
(`/npm/@elixir-playground/NAME@VERSION/`). Every artifact package
peer-depends on `@elixir-playground/runtime`. Sizes are of the
2026-10-27 build, on disk.

| Package | Contents | Peer dependencies | Size |
| --- | --- | --- | --- |
| `runtime` | The runtime's workers (`worker.js`, `files.js`, `git.js`, `chunks/`); the usercontent domain's frames (`exec.html`, `relay.html`, `frames/`, the exec frame's worker among them); `root/` (`sw.js`, the bridge's bootstrap `bridge.html`); `node/`, the Node harness, which it exports as `./harness` ([below](#the-node-harness)) | none | 0.6 MB |
| `api` | `index.js`: `create()` and its sandbox, one ES module | `runtime` | 93 KB |
| `pglite` | `index.js`: the pglite plugin (Postgres on port 5432); depends on `@electric-sql/pglite` | `api` | 7 KB |
| `standard` | `index.js`: the preset `[shell, git, gnu-tools, ripgrep, tls, nodejs, esbuild, tailwind, inotify-tools, pglite()]`, which it depends on | none | 1 KB |
| `otp-X` | `beam.mjs`, `beam.emu.mjs`, `beam.wasm` (the Emscripten build and its glue); OTP's applications (an fs layer, 831 files); `node.js` (`erl()` for Node.js, as `./node`) and `erl.js`, its `erl` command | `runtime ^2.2` | 39 MB |
| `elixir` | `index.js`: `elixir(BUILD)`, and the Hex cache (`hex.js`); `prepare.js`, which makes a build's fs layer, and `cli.js`, its command. No Elixir: the site's build prepares the layer below `versions/BUILD/` ([Elixir builds](#elixir-builds)) | `runtime ^2.2`, `shell` | 0.3 MB (a prepared build: 14 MB) |
| `phoenix-template` (not published) | The phx.new app at `/work/playground`, with `deps/` and its `_build`, compiled for one OTP and Elixir pair (an fs layer, 4,640 files) | `runtime`, `otp-X ^N`, `elixir ^N` | 47 MB |
| `shell` | `brush.wasm` (the shell), `coreutils.wasm` (78 tools); the terminfo entry (an fs layer) | `runtime` | 11 MB |
| `git` | `git.wasm`; its shell-script commands (an fs layer, 13 files) | `runtime` | 3.8 MB |
| `ripgrep` | `rg.wasm` | `runtime` | 2.9 MB |
| `gnu-tools` | GNU `sed`, `grep`, `diff`, `cmp`, `diff3`, `sdiff`, `gawk`, `find` | `runtime` | 5.3 MB |
| `tls` | `tls.wasm` (a Node.js process's TLS client), `roots.pem`; the nodes' CA bundle (an fs layer) | `runtime` | 1.1 MB |
| `tailscale` (not published) | `tailscale.wasm` (the apex's Tailscale node) and `wasm_exec.js`, the glue of the Go that built it | `runtime` | 28 MB |
| `esbuild` | The page program `esbuild` (`program.js`) and `esbuild.js`, esbuild-wasm for another package's code; its WebAssembly in `files/` | `runtime ^2` | 12 MB |
| `tailwind` | The page program `tailwind` (`program.js`, Tailwind CSS 4.3.3's compiler) | `runtime ^2` | 0.4 MB |
| `inotify-tools` | The page program `inotifywait` (`program.js`), for `file_system` | `runtime ^2` | 64 KB |
| `nodejs` | The worker program `node` (`workers/nodejs.js`, `workers/chunks/`: Node's modules, the Bun stand-in for Claude Code) and the page programs `npm` and `npx` (`npm.js`, `npx.js`) | `runtime ^2` | 1.2 MB |
| `claude` | The page program `claude` (`program.js`) and the shared frame that prepares Claude Code (`claude.html`, `frames/`); the range they were tested with; no Claude Code | `runtime ^2`, `nodejs`, `esbuild` | 0.1 MB |
| `vite` | `index.js`: the Vite plugin that lays the packages out in a site's own output ([api.md](api.md#a-site-of-your-own-the-vite-plugin)) | `vite` | 7 KB |

**Not published:** `phoenix-template` and `tailscale` are the
playground's own (`"private": true`, `PACKAGES`' `publish` in
`build.py`). A site that wants a precompiled app brings its own template
package or an archive ([api.md](api.md#templates)). Only the
playground's apex runs a Tailscale node; its worker is part of the
app's build, not the runtime package's, and the IDE adds the tailnet as
a plugin of its own (`tailscale/plugin.ts`).

## Versioning

- **OTP's version is in the package name.** The package's own semver is
  our build of it: `@elixir-playground/otp-29.1.3@3.1.4`. We compile OTP
  to WebAssembly with our patches, so each OTP release is a package of
  its own.
- **Elixir's version is an argument.** One `elixir` package serves every
  Elixir: `elixir('1.20.5-otp-29')` names a build from builds.hex.pm, and
  the package's semver is only our code's. `builds.ts` lists the builds
  the package was tested with. Up to elixir-X 2.0.0 the Elixir version
  was in the name (`@elixir-playground/elixir-1.20.4`): a runtime ABI
  break then needed a new version of every Elixir package, and each new
  Elixir release a new package.
- **Major:** an ABI break. **Minor:** a new capability. **Patch:** a
  rebuild or a fix.
- **An embedder pins OTP and Elixir and lets the build float.** Prereleases
  such as `29.1.2-3` don't work for this. They sort before `29.1.2`, and
  ranges don't match them unless they name the prerelease.
- **`runtime`'s major is the host ABI.** Every artifact peer-depends on it
  with the minimum minor it needs: git `"@elixir-playground/runtime": "^3.2"`.
- **The template peer-depends on its own OTP package and the elixir
  package** (`^N` of each). Because OTP's version is in the name, npm
  installs it only next to that OTP. Its Elixir version is in its
  `template` field, which the load-time check compares with the
  installed build's.
- **Elixir does not peer-depend on OTP.** A build such as `1.20.4-otp-29`
  runs on any OTP 29, but `otp-29.1.2` and `otp-29.1.3` are different
  packages, and a peer dependency names one. `elixir(BUILD)` gives its
  descriptor `"requires": { "otp": "^29.0.0" }` instead, and only the
  load-time check enforces it.

The packages' versions are in `PACKAGES` in `build.py`, each JavaScript
package's `package.json`, and `packages/runtime/src/packages/host.json`
for the runtime. On 2026-10-31 (unpublished): runtime 2.0.0 (the
`pagePrograms`, `frames` and `workers` seams; the `claude` seam and the
`/relay.html` bootstrap removed; Node.js, npm and npx moved to the
nodejs package, and esbuild, tailwind and inotifywait to theirs;
Elixir's commands are its package's scripts). It is a major version
because a site on runtime 1's packages loses its tools and frames with
it. Every package now peer-depends on `runtime ^2.0.0`, so
`publish.py` publishes the next patch of each already-published package
(OTP, shell, git, ripgrep, gnu-tools, tls). Also: claude 2.0.0 (now needs
nodejs and esbuild), elixir-X 2.0.0 (Elixir's scripts; needs the
shell package), nodejs, esbuild, tailwind and inotify-tools 1.0.0
(new), standard 1.1.0 (adds them), api 2.0.0 (`create()`'s
`usercontent` changed, `EACCES` gone), vite 2.0.0 (its options changed) and pglite 1.1.0 (its peer range on api). The
api 2.1.0 (2026-11-01) adds `usercontent.packagePath`, sets package
files' `Content-Type` by extension, and exports `./apexWorker.js`.
Also on 2026-11-01: runtime 2.1.0, api 2.2.0 and vite 2.1.0 give the
usercontent origins a scheme of their own, never the page's
([frames.md](frames.md#schemes)), and add `usercontent.scheme`. An http
page with https frames needs runtime 2.1.0 (runtime 2.0's frames refuse
its messages); other pages still work with runtime 2.0. On 2026-11-02
(unpublished, branch `sd-elixir-package`): runtime 2.2.0 exports the Node
harness (`./harness`); otp-X 1.1.0 adds `node.js` and `erl.js` (it needs
runtime 2.2); the elixir package 3.0.0 replaces elixir-X ([Elixir
builds](#elixir-builds)); api 2.3.0's `create()` reads a package's
`layer`; vite 2.2.0 prepares the site's Elixir builds. Mix's archives
(Hex's, phx_new) are layers of their own below the project's MIX_HOME,
where the project keeps what it installs (runtime 2.2.0's `files.js`
serves layers below `/home`). The
site build names each package's directory `NAME@VERSION+ID`, ID a digest
of what is in it: unpublished, the same version may be another build,
and the path must still be immutable. A published package would be
`NAME@VERSION`, which is the `base` its descriptor names.

### Publishing

`runtime/publish.py` publishes a build's packages, but the playground's
own (`"private"`), in dependency order. Without `--publish` it only
stages them and prints what it would publish. For each package:

- **Its digest** is of what npm publishes of it (`package.json` and what
  its `files` names: not the elixir package's `versions/`, the site's
  prepared builds), with its version set aside (in
  `package.json`, and in a descriptor's `index.js`, whose `base` names it
  too), so the same files make the same digest at any version. A
  published version records it in `package.json`'s `playgroundDigest`.
- **Its version:** unpublished, the repository's own (`1.0.0`); the same
  digest as the registry's latest, nothing; another, the next patch after
  the latest, or the repository's version when its major or minor is
  newer.
- **Staged** in `target/publish/NAME/` at that version, the same files,
  and published from there (`npm publish --access public`, with npm's
  credentials).

A package with a `playground` field and an `index.js` is a descriptor.
`publish.py` finds its descriptor in either form `build.py`
(`descriptor_module`) writes: `export default {…}`, or
`const descriptor = {…}` beside a plugin (the elixir package's Hex, and
its `elixir(BUILD)`). When
it finds none, publishing stops. Up to 2026-11-01 it skipped the second
form without a word, so `elixir-1.20.4@2.0.1`'s `index.js` names 2.0.0's
`version` and `base`.

Dependencies name ranges of majors (`^1.0.0`), so a patch of one package
needs no new version of another. The 13 packages were published at
1.0.0 on 2026-10-28 (the largest, `otp-29.1.2`, is 25 MB packed, 40 MB
unpacked).

**In CI:** `site.yml`'s `publish` job runs on pushes to `main`, after the
site, the NIF layer test and the Playwright suite passed, one run at a
time: `publish.py --publish --stage`. It authenticates with the
repository's `NPM_DEPLOY_TOKEN` secret on git.deusch.me and stages each
version with `npm stage publish`. A staged version goes live only after a
maintainer approves it with 2FA, with `npm stage approve ID` or on
npmjs.com. Until then the registry's latest version is the previous one,
so a later run tries to stage the same version again: approve or reject
a staged version before the next merge to `main`. The packages carry no
provenance statement: npm's trusted publishing and `--provenance` need
an OIDC token from GitHub Actions or GitLab CI, and Forgejo issues none.
`publish.py` still accepts `--provenance` for a run on one of those.

## The site's layout

```
npm/@elixir-playground/NAME@VERSION+ID/   a package: package.json, its files, its fs layer (fs/);
                                          the elixir package's prepared build in versions/BUILD/
boot/ID/                                  the boot recordings: boot.tar.gz, boot-phoenix.tar.gz
site/ID.json                              the site manifest
```

Each of these is immutable. The pages (`index.html`, `preview.html`,
`storage.html`), `playground.json` and the usercontent domain's
`_usercontent/` (`bridge.html`, `sw.js`, `bridge.json`) keep their names. Each page names the runtime package's path and the
site manifest's (`<meta name="playground-runtime">`, `<meta
name="playground-site">`); the runtime finds everything else through the
manifest. [build.md](build.md#what-the-site-is) has the whole tree.

### fs layers (fs format 3)

A package with files in the nodes' tree has an fs layer, and says where
it goes: `fs.root`, an absolute path. `fs/manifest.json` lists the files
below it (`[path, size, mtime, bundle]`, `path` relative to the root) and
`fs/bundles/N.tar` holds them (uncompressed tars of up to 512 KB of one
directory's files, each named by its path in the tree: the root without
its leading slash, then the file's path). The runtime merges the layers into one tree at their
roots, and numbers the layers' bundles one after another in the
manifest's order (`Site.tree`, `Site.bundle`), so a lazy file is
`(source, bundle)` as before.

- **OTP and Elixir carry their version in the path:** `/opt/otp/29.1.3`,
  `/opt/elixir/1.20.5`, so that a project may one day install two side
  by side. The tools go where their programs expect them: git's scripts
  at `/usr/libexec/git-core` (git.wasm's exec path), the CA bundle under
  `/etc/ssl`, the terminfo entry under `/usr/share/terminfo`; the
  template at `/work/playground`.
- **The runtime finds OTP and Elixir by their packages' roots**
  (`Site.otp`, `Site.elixir`): erl's `-root`, `-bindir` and `-boot`, and
  escript's boot script. Elixir's scripts find Elixir's root themselves.
  The runtime has no path of its own.
- **A package's commands are its `bin`:** files of its layer, which the
  runtime links from `/usr/bin/NAME`. Each runs as its `#!` line says
  (see "Scripts and direct programs" below). The programs the runtime
  itself runs (OTP's `erl` and `escript`; the page's `node`, `claude`, …;
  the WebAssembly programs) keep empty stand-ins there.
- **A package's variables are its `env`:** each a path of its layer,
  which every node gets: OTP's `ROOTDIR`, Elixir's `MIX_REBAR3`.
- **Layers overlap where their roots do.** The tree is the union of
  every layer's files, so several layers can fill one directory: each
  Mix archive is a layer rooted at `/home/user/.mix/archives`.
  `files.js` serves the layers below `/tmp` and `/home` (and the
  template's below `/work`), and keeps a project's changes below `/work`
  and `/home` over them: an archive the project installs or removes
  stays so. Two layers with the same file: the later one's.

- **Every file's mtime is 2000-01-01** (`MTIME` in `build.py`), in the
  layer manifests, the bundles and the boot images, whose tar headers
  also carry no owner and only the executable bit of a mode. The same
  files then make the same bytes, and a package keeps its `+ID` across
  builds, though `beam/build.sh` installs OTP anew and the recording run
  compiles the template anew. Mix compares mtimes with `>` alone, and
  the recording run sees the same mtime, so the template's compile
  manifests record what a node finds and nothing is stale at boot.
- **A layer's `version`** is a digest of its files' paths and bytes,
  without Mix's records of the recording run's compile
  (`_build/ENV/lib/APP/.mix/`). A kept project
  notes the layers' versions it was made over (`Site.fsVersion`); when
  they change, `files.js` drops the template's `_build` from the kept
  records, and the project recompiles over the new one.
- **The boot recordings are not a package.** They are what IEx and the
  Phoenix server read first, recorded for an installed set: the site
  manifest's `boot`, with the packages (and versions) they were recorded
  with. Without them every file comes lazily, and boot is slower. Browser
  startup loads only the requested images present in the manifest, so a
  site can omit all recordings or provide only some of them.
- **The template's build is made by a recording.** Mix records absolute
  paths, so `build.py` compiles the template again at `/work/playground`
  in the node, under the Node harness, and lays out the template package
  with that build. A template package can only be built by running the
  `runtime`, `otp-X` and Elixir build it is for.

## The `playground` field

Every key is optional. A package sets the keys that describe it.

| Key | In | Meaning |
| --- | --- | --- |
| `abi` | artifacts | `{ seam: version }`: the host ABI seams its files use ([below](#abi-seams)). |
| `programs` | `shell`, `git`, `ripgrep`, `gnu-tools` | `{ name: { module, multicall? } }`: programs the shell and nodes find by name, run with `name` as `argv[0]`. A `multicall` module (`coreutils.wasm`) serves several names; the exec frame compiles it once for every node, and it runs on its caller's thread. Others run as processes of the worker's table. |
| `shell` | `shell` | The shell's module (`brush.wasm`). |
| `otp`, `beamAbi`, `nifAbi`, `beam` | `otp-X` | OTP's version, the build's id, the NIF ABI it loads, and `{ loader, wasm }`. |
| `elixir`, `requires.otp` | `elixir` (its descriptor) | Elixir's version, and the OTP range it runs on. `elixir(BUILD)` sets them; the package's `package.json` has neither. |
| `template` | `phoenix-template` | `{ kind, id, label, otp, elixir, boot?, port? }`: the id is a digest of its files without its build; `boot` the recording its project unpacks beside the site's first (`boot-phoenix`), `port` the one its preview shows first (4000); `otp` and `elixir` are the pair it was compiled with. Its files are its fs layer's, at the layer's root. |
| `fs` | packages with files in the nodes' tree | `{ format, root, manifest, bundles, count, version }`: its fs layer, and where it goes ([above](#fs-layers-fs-format-3)). |
| `layer` | `elixir` (its descriptor) | The path of a layer's JSON below the package (`versions/1.20.5-otp-29/fs.json`): an `fs` field whose `manifest` and `bundles` are relative to that file. The site's build makes the layer. `create()` and the Node harness read it into `fs` (`packages/layer.ts`); a site manifest has `fs` only. |
| `bin` | `elixir` | `{ name: file }`: its commands, files of its layer (relative to the root), linked from `/usr/bin/NAME`, each run as its `#!` line says ([below](#scripts-and-direct-programs)). |
| `env` | `otp-X`, `elixir` | `{ NAME: file }`: variables every node gets, each a path of its layer (`"."` the root). |
| `variables` | any | `{ NAME: value }`: variables every node gets with a value of their own: a string (the first package's), or `{ append }` (every package's, space-separated in the packages' order). |
| `workerPrograms` | any (`nodejs`) | `{ NAME: script }`: commands that each run in a worker of their own, from a script below the package's `workers/` ([below](#worker-programs)). |
| `tls` | `tls` | `{ module, roots }`. |
| `tailscale` | `tailscale` | `{ module, glue }`. |
| `pagePrograms` | any | `{ NAME: module }`: commands that run on the page ([below](#page-programs-and-shared-frames)). |
| `frames` | any | `{ NAME: page }`: shared frames, one per page ([below](#page-programs-and-shared-frames)). |
| `provides` | `runtime` | `{ seam: [versions] }`: what the runtime speaks. |

From today's build:

```json
"playground": {
  "abi": { "wasi": 1, "processes": 1 },
  "programs": { "git": { "module": "git.wasm" } },
  "fs": { "format": 3, "root": "/usr/libexec/git-core", "manifest": "fs/manifest.json", "bundles": "fs/bundles/", "count": 1, "version": "…" }
}
```

```json
"playground": {
  "abi": { "beam": 1 },
  "otp": "29.1.3",
  "beamAbi": "a51ebfdb010b7d3e",
  "nifAbi": "1-2.18",
  "beam": { "loader": "beam.mjs", "wasm": "beam.wasm" },
  "env": { "ROOTDIR": "." },
  "fs": { "format": 3, "root": "/opt/otp/29.1.3", "manifest": "fs/manifest.json", "bundles": "fs/bundles/", "count": 101, "version": "…" }
}
```

### The site manifest

The runtime does not read `node_modules`. It reads a site manifest
(manifest version 2): `create()` makes it from its plugins and hands it
to the exec frame. The playground's own site has one at `site/ID.json`,
which `build.py` writes and the IDE turns into plugins
(`shared/lib/build.ts` `sitePackages`). Its bases are relative to it:

```json
{
  "manifest": 2,
  "packages": {
    "@elixir-playground/git": {
      "version": "1.0.0",
      "base": "../npm/@elixir-playground/git@1.0.0+05f3ba702001/",
      "files": { "git.wasm": { "size": 3845749, "sha256": "…" } },
      "peerDependencies": { "@elixir-playground/runtime": "^1.0.0" },
      "playground": { "abi": { "wasi": 1, "processes": 1 }, "programs": { "git": { "module": "git.wasm" } }, "fs": { … } }
    }
  },
  "boot": {
    "base": "../boot/8736843503d5/",
    "images": ["boot", "boot-phoenix"],
    "packages": { "@elixir-playground/otp-29.1.3": "1.0.0", "…": "…" },
    "layers": { "@elixir-playground/otp-29.1.3": "4c1a…", "…": "…" }
  }
}
```

- **`base`** is relative to the manifest's URL. `create()`'s manifest
  takes each package's `base` below the usercontent domain's root.
- **`boot`** names the recordings, and the exact versions they were made
  with: the packages' (`packages`) and their fs layers' (`layers`).

The site has no NIF libraries: `make` asks the backend for each, naming
OTP's `nifAbi` ([nif.md](nif.md)).

The `runtime` package is not in the manifest. The running JavaScript is
the runtime, and it knows its own version and seams (`host.json`).
`build.py app` rebuilds the JavaScript over the packages a full build
made; a JavaScript build that breaks an ABI meets older artifacts, and
the check catches it.

## The load-time check

npm's peer dependencies choose a compatible set at install time. A
lockfile can still hold a set that does not fit, for example after
`--force` or `--legacy-peer-deps`, or with a hand-written descriptor.
So `create()` checks the manifest before any frame starts, and the exec
frame checks it again as it starts (`packages/runtime/src/packages/check.ts`).
A mismatch fails with `ERUNTIME`. Both check against the runtime the page
serves: `create()` reads its version and seams from the runtime package's
own `package.json` (`playground.provides`; api `runtimeHost`, since
2026-10-31), not from the api's build, which may be of an older minor. It
checks:

- the manifest version is one the runtime reads (`provides.manifest`);
- each package's peer dependencies are present and in range. That
  includes `runtime`, whose version is the running JavaScript's;
- each `abi` seam is at a version the runtime `provides`;
- each fs layer's format (`provides.fs`);
- one OTP package and one Elixir package at most;
- Elixir's `requires.otp` against OTP's version. OTP's four-part versions
  such as `26.2.5.3` are compared on their first three parts;
- the template's `otp` and `elixir` against the installed ones;
- the boot recordings' packages at exactly the installed versions, and
  their fs layers at exactly the installed layers' versions (`layers`: a
  package's version may stay while its files change);
- OTP's NIF ABI against the layers the runtime loads (`provides.nif`).

`build.py` checks each module's imports when it lays out a package. Every
import module must belong to a seam the package's `abi` names:
`wasi_snapshot_preview1` → `wasi`, `processes` → `processes`, `crossterm`
→ `crossterm`, `gojs` → `tailscale`. `beam.wasm`'s imports (`env`,
`wasi_snapshot_preview1`) are its own glue's (`beam.mjs`), so the `otp-X`
package names them as its own.

## ABI seams

These are the interfaces between packages, and what forces a new version
of each.

| Seam | Between | Today | A break | Bumps |
| --- | --- | --- | --- | --- |
| `manifest` | the build step and the runtime | 2 | the site manifest's schema, the `playground` keys, how `programs` run | `runtime` major |
| `fs` | fs layers and `files.js`, the node workers and the Node harness | 3 | layer manifests' entries (paths below `root`), bundles as uncompressed USTAR, boot images as gzipped USTAR | `runtime` major; every package with an fs layer |
| `wasi` | a WASI module and the runtime's shim (`wasi/`) | 1 | a call the shim stops answering, a changed meaning | `runtime` major |
| `processes` | `brush.wasm`, `git.wasm`, the GNU tools, and `processes.ts` | 1 | `pipe`, `spawn` (its NUL-separated request), `wait`, `kill`, `dup`, `dup2`; git's task export (`wasi_run_async`, `__stack_pointer`) | `runtime` major, and the minor of each artifact that needs a new call |
| `crossterm` | `brush.wasm` and `worker/brush.ts` | 1 | `raw_mode`, `size`, `read` | `runtime` major, `shell` |
| `tls` | `tls.wasm`'s exports and the nodejs package's `tls.ts` | 1 | its 19 exports (`tls_client`, `tls_alpn`, …) | `tls` major or `runtime` major |
| `tailscale` | `tailscale.wasm` with its `wasm_exec.js`, and the Tailscale worker | 1 | the worker's calls into the node | `tailscale` major or `runtime` major |
| `beam` | `beam.mjs` and the runtime's `beam/run.ts`, `worker/beam.ts` | 1 | the `Module` hooks the runtime fills: `beamSpawn`, PROXYFS mounts, sockets, the tty, `nifs.js` | `otp-X` major or `runtime` major |
| `pagePrograms` | a package's page program and the exec frame's worker (`runtime/src/pageProgram.ts`), since runtime 2.0 | 1 | the default export's arguments: the process, its context, the host (`programs()`, `frame(name)`, `watch(changed)`) | `runtime` major |
| `workers` | a package's worker program and the runtime's `programs/workerProgram.ts`, since runtime 2.0 | 1 | the start message (args, cwd, env, the files channel, tty, `tls`, `options`), the net, child, stdin, resize and `changed` messages; the files channel's calls and lock (`sdk/files`); the policy below `workers/` | `runtime` major |
| `frames` | a package's shared frame and the page (`runtime/src/lib/sharedFrame.ts`, the api's `sharedFrame.ts`), since runtime 2.0 | 1 | `playground-frame-loaded`, `playground-frame` with a port and its package's peers' paths (`packages`); the origin's name | `runtime` major |
| `beamAbi` | an OTP build and what is made for it | an id | any change to emsdk, the patch stack, or `beam.wasm`'s imports or exports | a new id; recordings follow |
| `nifAbi` | a NIF library and `nif.ts` plus patch 0021 | `1-2.18` | the layer: `beamos_nif_abi`/`input`/`run`/`output`, the request and answer terms; OTP's `erl_nif.h` | `BEAMOS_NIF_ABI` (and `provides.nif`), or OTP's NIF version |
| template pair | `phoenix-template` and OTP plus Elixir | exact versions | another OTP or Elixir | a new template build |
| recordings | the boot images and the installed set | exact versions | a package with an fs layer changing | a new recording |
| API | `api`'s `create()` and its callers | `api`'s semver | [api.md](api.md) | `api` major |
| process API | `api` (on the page) and the runtime's exec frame | not numbered | `exec/host.ts` `start`, `spawn`, `input`, `closeInput`, `resize`, `signal`, `stopForeground`; `processOutput`, `processStatus`, `processExit` | `runtime` major (`api` peer-depends on it) |

`beamAbi` is computed by `build.py`: a digest of OTP's tag and the patch
stack (`beam/build.sh`'s `.stamp-patched`), the output of `emcc --version`,
and `beam.wasm`'s imports and exports. The runtime cannot range-check a
digest, so the runtime-facing interface is the numbered `beam` seam.

**The NIF ABI is not the BEAM's.** A NIF library is a WASI reactor in an
instance of its own ([nif.md](nif.md#the-nif-abi)). It does not link
against `beam.wasm`. It depends on the erl_nif layer's protocol and on the
`erl_nif.h` of the OTP it was compiled against, so its ABI is `nifAbi`:
`LAYER-MAJOR.MINOR`, such as `1-2.18`. An emsdk or patch change makes a
new `beamAbi` and keeps every NIF library built so far.

## The build step

The embedder's own bundler takes the JavaScript (`api`, `pglite`, the
descriptors) like any npm dependency. The `vite` package's plugin writes
what a bundler does not ([api.md](api.md#a-site-of-your-own-the-vite-plugin)):
the runtime and every installed package in the site's own output, under
`npm/@elixir-playground/NAME@VERSION/` below Vite's `base`; the Elixir
builds the site runs, below the elixir package's directory
([Elixir builds](#elixir-builds)); and the pages'
`<meta name="playground-runtime">`, `playground-content` and
`playground-usercontent`.

Proposed beyond it:

- **Boot recordings,** recorded with the Node harness for the installed
  set. They are optional.
- **A CLI** that lays out every package for sites that don't use Vite
  (the elixir package's `cli.js` prepares Elixir builds only), and header
  configurations for Caddy, nginx, Netlify and Cloudflare Pages.

## Elixir builds

The elixir package holds no Elixir. Its descriptor names a precompiled
release from builds.hex.pm by its build name (`1.20.5-otp-29`: Elixir
1.20.5, compiled for OTP 29), and the site's build makes its fs layer.
Elixir has no native code, so the release that runs on any OTP 29 runs
on the playground's.

```js
import { elixir } from '@elixir-playground/elixir';
create({ plugins: [otp, elixir('1.20.5-otp-29'), standard], … });
```

`elixir(BUILD)` returns the descriptor and the Hex cache's plugin. The
descriptor has `elixir`, `requires.otp` and `layer`
(`versions/BUILD/fs.json`). Its default export is `elixir()`, the
package's default build (the first in `builds.ts`).

**Preparing a build** (`packages/elixir/src/prepare.ts`) needs Node.js,
an installed otp package of the build's OTP major, and the network. No
OTP or Elixir on the machine. It:

1. downloads `v{BUILD}.zip` from builds.hex.pm and checks its SHA-256:
   against `builds.ts` for a build the package was tested with, or
   against builds.hex.pm's `builds.txt` for another, which it prepares
   only when asked to (`untested`);
2. runs Mix's `local.hex` and `local.rebar` on the otp package, under
   Node through the runtime's harness ([below](#the-node-harness)), with
   `HEX_BUILDS_URL` on a port of the harness that Node's `fetch` answers
   from builds.hex.pm. Mix picks the Hex and rebar3 for that Elixir and
   OTP, and checks their SHA-512 itself. Then `archive.install hex NAME
   VERSION` for each archive asked for (`archives`: `{ phx_new: '1.8.16'
   }`), Hex fetching from repo.hex.pm through another port
   (`HEX_MIRROR`; it checks the registry's signature and the tarball's
   checksum). Mix compiles each with this Elixir, so an archive belongs to
   a build;
3. writes `versions/BUILD/` below the directory it is given: `fs.json`
   and `fs/` (Elixir's applications, its scripts, `mix/rebar3`);
   `archives/hex/` and `archives/NAME-VERSION/`, a layer each, rooted at
   `/home/user/.mix/archives`, where Mix looks by default (MIX_HOME's);
   `licenses/`; and `prepared.json`, what it was made of. The same build
   with the same archives on the same otp package is not made again.

`elixir(BUILD, { archives })` returns a descriptor for Elixir and one for
each archive, Hex's always: `@elixir-playground/elixir/archives/NAME`, at
the elixir package's base, its `layer` the archive's.

On 2026-11-02 it made `1.20.4-otp-29` with phx_new 1.8.16 (Elixir 458
files; Hex 2.6.0, rebar3 3.28.0) in about 8 s, with the release already
downloaded. Three places run it:

- **The vite package's plugin**, for the builds the site names
  (`elixirPlayground({ elixir: { builds, archives } })`, by default the
  package's default), on the installed otp package of each one's OTP major. It
  keeps them in `node_modules/.cache/elixir-playground/`, serves them in
  dev, and writes them below the elixir package in the output.
- **The package's command**, for a site without the plugin:
  `npx @elixir-playground/elixir prepare BUILD --otp DIR --into DIR
  [--archive NAME@VERSION]`, `--into` the elixir package's directory as
  the site serves it.
- **`build.py`**, for the playground's site: `ELIXIR_BUILD`,
  `builds.ts`'s default, with `ELIXIR_ARCHIVES` (phx_new 1.8.16), on the
  otp package it laid, in Docker. The host's Elixir only makes the
  template, and must be that version.

A prepared build is the site's, not the package's: `publish.py`
publishes only what the package's `files` names. A site that serves the
packages from a public npm CDN therefore has no Elixir layer there; it
needs the package below its own `content` (not solved yet).

The playground's projects have phx_new 1.8.16 as an archive, for `mix
phx.new`. The template is still made with the host's phx_new.

## The Node harness

The runtime package exports `start()` as
`@elixir-playground/runtime/harness` (`src/harness.ts`, the bundle in
`node/`, its declarations `harness.d.ts`): one node of the Emscripten BEAM
under Node, as the browser's worker runs it. It takes installed package
directories (or descriptors, or a site manifest), erl's arguments,
`mounts` (host directories, read lazily; writes stay in memory and
`snapshot` copies them out), the boot images, a terminal, and `http`:
plain HTTP on the node's ports that Node's `fetch` answers. OTP finds
Node's root certificates when no package gives any. `node.mjs` (the
recording runs, `tests/nif/layer.py`) is its command line.

Each otp package builds on it (`packages/otp`):

- `node.js` exports `erl(args, options)`: erl on that OTP, with more
  packages after it.
- `erl.js` is its `bin`: `npx @elixir-playground/otp-29.1.3 -noshell
  -eval '…'`, or an Erlang shell in the terminal (raw mode as the shell
  asks; Ctrl+C is the node's SIGINT). `MOUNT=VFSDIR:HOSTDIR` puts host
  directories in its tree.

The elixir package's command runs Elixir's commands the same way
(`packages/elixir/src/run.ts`):

```sh
npx -p @elixir-playground/otp-29.1.3 -p @elixir-playground/elixir \
  elixir-playground-elixir --version 1.20.5-otp29 iex
```

- **The build:** `--version BUILD` (`1.20.5-otp-29` or `1.20.5-otp29`;
  default the package's default), with `--archive NAME@VERSION` for Mix
  archives besides Hex. It prepares the build once, into
  `~/.cache/elixir-playground/elixir/` (`XDG_CACHE_HOME`). A build that
  `builds.ts` does not list runs too, with a warning, checked against
  builds.hex.pm's `builds.txt`.
- **The commands:** `iex`, `elixir`, `mix` and `elixirc`, each started
  as Elixir's script starts erl. Everything after the command is its own.
  The exit status is the node's.
- **OTP** is an installed otp package of the build's OTP major, the newest
  below `node_modules` here or beside the package (npx's install), or
  `--otp DIR`. The elixir package does not depend on one, so npx needs it
  named (`-p`).
- **The node's tree is its own:** `/work` is empty, and what the node
  writes stays in memory. `MOUNT=VFSDIR:HOSTDIR` adds host directories.

Tested 2026-11-03 from a local install that npx would make (not from the
registry): IEx 1.20.4 and 1.20.5 in a pseudo-terminal and over a pipe,
`elixir -e` with its exit status, and `mix phx.new --version` with
`--archive phx_new@1.8.16`. Preparing 1.20.5 with phx_new took about
10 s the first time.

`runtime/build.py` does the same for run-elixir.dev from the repository's
own builds ([build.md](build.md)).

## Packages of other scopes

A package need not be `@elixir-playground`'s (since 2026-10-31). Any
installed package with a `playground` object is the site's: the Vite
plugin lays it out at `npm/NAME@VERSION/` (with its scope, if any), the
api bridges it by its name, and the service worker gives any package's
`workers/` the worker programs' policy. A third-party package builds
against `@elixir-playground/runtime/sdk/` as the playground's own do.
Not yet: a registry of seams beyond the runtime's own, and a way to
trust some packages' page programs less than others (they all run in the
exec frame's worker).

## The packages' surface

A package's code imports the runtime only from
`@elixir-playground/runtime/sdk/` (since 2026-10-31). A package bundles
what it imports when it is built. So each module there is tied to the
seam that numbers its protocol, and a package's `abi` names those seams:

| Module | What | Seam |
| --- | --- | --- |
| `sdk/program` | A program's process and context, a page program's host (`programs()`, `frame(name)`, `watch(changed)`), the files' types | `pagePrograms`, `workers` |
| `sdk/frame` | `serveFrame` for a shared frame's page; `Rpc` over its ports | `frames` (the messages over a port are the package's own) |
| `sdk/files` | A worker program's channel to the project's files, and its process lock | `workers` |
| `sdk/wasi` | The runtime's WASI implementation, tar and gzip, errno values: code a package bundles, no protocol | none |
| `sdk/modules` | POSIX paths, synchronous reads over the files, directories made as needed, a CommonJS module's evaluation: a tool's helpers, no protocol | none |

`test/unit/sdk-boundary.test.ts` fails when the claude or nodejs package
imports anything else (but the claude package's `programs/esbuild`, until
esbuild is a package of its own). The api is not held to it: it bundles about 20
runtime modules (the exec frame's RPC, the store, the relay), and its
peer range is the runtime's major (the process API row above).

## Usercontent: bridged

An embedder's project code runs on a second registrable domain
([frames.md](frames.md)), a shared one. It serves only `/bridge.html`,
`/sw.js` and `/bridge.json` (which names it;
[frames.md](frames.md#who-may-bridge)). The embedder serves the packages
itself at their descriptors' `base`s
(`/npm/@elixir-playground/NAME@VERSION/`, as npm installs them), and the
api's worker answers its frames over MessagePorts
([frames.md](frames.md#bridge-mode), [api.md](api.md#the-usercontent-domain-and-where-the-page-serves-the-packages)).
Published descriptors work as they are: their `base` is resolved against
the embedder's page, not the usercontent domain, so `NAME@VERSION` paths
need no mirror. The shared domain runs no embedder's code of its own: what
runs in an embedder's frames is what that embedder served.
run-elixir-usercontent.org becomes such a domain with this branch (not
deployed as of 2026-10-30).

Whoever controls the shared domain controls `bridge.html` and `sw.js`,
which see every file and request that pass through them. An embedder that
does not accept that serves the same three files from a wildcard domain
of its own (`_usercontent/` of a site build, with its `bridge.json`) and
names it in `create({ usercontent })`.

Two other ways were described before and are gone:

- **Self-hosted (removed 2026-10-30).** The embedder served the packages
  from its own second domain, laid out by the Vite plugin's former
  `usercontent` option (`dist-usercontent/`, `_headers`).
- **Hosted npm-backed mirror (proposal, superseded by bridge mode).** A
  mirror would have fetched each package from the published tarball,
  checked it against its `integrity`, and served it. Bridge mode removes
  its reasons: an embedder needs no mirror to use published descriptors,
  and the shared domain's operator does not choose what code runs in an
  embedder's frames.

## Scripts and direct programs

A package provides a command in one of two ways, as a real system does
(implemented 2026-10-30):

| Kind | What the package ships | How it runs |
| --- | --- | --- |
| Script | A file of its layer, listed in `bin` | As its `#!` line says (`runtime/src/shebang.ts`): `#!/bin/sh` through the shell (brush); `#!/usr/bin/env NAME` or `#!/path/NAME` by that program directly, with the script's path as an argument |
| Direct program | A WebAssembly module (`programs`), a JavaScript module (`pagePrograms`, `workerPrograms`), or the BEAM (the `beam` seam) | By its name, without a shell |

The difference matches `System.shell` and `System.cmd`: a script for sh
needs the shell package and a worker to run it, a direct program does not.

The elixir package (2.0.0) ships Elixir's own scripts, unchanged:

- `bin/elixir` and `bin/iex` are sh scripts. They read Elixir's options
  (`--sname`, `--erl`, `-S mix`, …) and end in `exec erl …`.
- `bin/mix` is `#!/usr/bin/env elixir`, so `elixir` runs it.
- Mix's `mix/rebar3` (`MIX_REBAR3`) is `#!/usr/bin/env escript`.

OTP's two native programs, `erl` and `escript` (`erlexec` and
`escript.c` on a real system), are the runtime's: they start a BEAM over
the otp package's files (`worker/index.ts` `command`). Every Elixir
command ends in `erl`.

Both the shell (`worker/index.ts` `find`) and a node's ports
(`beam/run.ts` `spawn`, for `System.cmd`) follow the `#!` lines.
`System.cmd("mix", …)` thus runs `sh /usr/bin/elixir /usr/bin/mix …` in a
new worker, whose shell runs `erl` in its own worker. A file with a `#!`
line runs as one even when its name is a direct program's.

The esbuild and tailwind packages pass their flags to `bin/elixir` in
`ELIXIR_ERL_OPTIONS` (the Hex `esbuild` and `tailwind` packages' `:path`;
their `variables`, appended). An elixir package
without `bin/elixir` (before 2.0.0) fails the load-time check.

**Cost** (2026-10-30, one aarch64 Linux machine, warm, medians of 7, a
benchmark script outside the repository): the scripts take 7–29 ms for
`bin/elixir` and 13–62 ms for `bin/iex` through `bin/elixir`, before the
BEAM starts. WebKit was the slowest each time. A whole
`elixir -e "IO.puts(42)"` took 0.57–0.73 s, and `System.cmd` of it
1.2–1.45 s, within −20 to +36 ms of the earlier TypeScript copy of the
scripts. Not measured: the `mix` chain (one hop more), Phoenix's boot, a
compile.

## Page programs and shared frames

A package can add a command, and keep state that every project of a page
shares, without the api or the runtime naming it (implemented
2026-10-30; the runtime's `pagePrograms` and `frames` seams, 1 since
runtime 2.0). The claude package is the first.

```json
"playground": {
  "abi": { "pagePrograms": 1, "frames": 1 },
  "pagePrograms": { "claude": "program.js" },
  "frames": { "claude": "claude.html" }
}
```

**A page program** is a JavaScript module of the package's, an ES module
whose default export is the program:

```ts
import type { PackageProgram } from '@elixir-playground/runtime/sdk/program';

const program: PackageProgram = async (process, context, host) => {
  const port = await host.frame('claude');          // this package's shared frame
  const node = host.programs().node;                // another page program
  return node(process, { ...context, args: ['/opt/x/cli.js', ...context.args] });
};
export default program;
```

- The runtime puts its name on PATH (`/usr/bin/NAME`) and imports the
  module in the exec frame's worker the first time the command runs,
  below the bridge (`npm/NAME@VERSION/MODULE`). A runtime program of the
  same name (`sh`, `bash`, `erl`, `escript`) stays the runtime's.
- `process` and `context` are what the runtime's own page programs get
  (`runtime/src/pageProgram.ts`): output, input, exit, kill; the
  arguments, working directory, environment and the project's files.
  A worker program's `context.options` are its own (`node`'s `bun` adds
  Bun's globals, which Claude Code needs).
- `host.watch(changed)` hears each change to the project's files, from
  the nodes and the editor, until the function it returns is called (a
  tool's watch mode).
- The module is the package's own file, so a site serves it with the
  package. It runs with the exec frame's worker's reach: the project's
  files and processes, no network but HTTPS by fetch and the services the
  site's backend allows.

**A shared frame** is a page of the package's. The page frames it once,
when a program first asks for it, on its own origin of the usercontent
domain, `NAME-HASH`. `HASH` is salted with the page's secret and covers
the package's name ([frames.md](frames.md#packages-page-programs-and-shared-frames)),
so it has storage of its own, which every project of the page shares,
and no other frame can tell its origin. Its page calls `serveFrame(take)`
(`runtime/src/lib/sharedFrame.ts`), which bridges its files and gives
`take` a port for each `host.frame(name)` of the package's programs,
with `packageUrl(name)`: where a peer dependency's files are below the
frame's own bridge (the claude frame loads the esbuild package's that
way), or null for a package the site lacks or that is no peer. What the
program and the frame say over that port is the package's (the claude
package's `protocol.ts`).

`NAME` is 2 to 16 letters and digits, starting with a letter. A program
reaches only its own package's frames.

## Worker programs

A package can add a command that runs in a worker of its own, confined
by a policy, rather than in the exec frame's worker (implemented
2026-10-31; the runtime's `workers` seam, 1 since runtime 2.0). The
nodejs package's `node` is the first.

```json
"playground": {
  "abi": { "workers": 1 },
  "workerPrograms": { "node": "workers/nodejs.js" }
}
```

| | Page program | Worker program |
| --- | --- | --- |
| Runs in | the exec frame's worker | a worker of its own, nested in it |
| Reaches | what the exec frame's worker reaches | its messages to the runtime, and the package's and the playground's files |
| For | the playground's own glue (`npm`, `claude`) | code a project brings (`node`'s scripts) |

- **The script** is below the package's `workers/`, with everything it
  imports. The runtime starts it below the bridge, on the frame's own
  origin (a worker's script is same-origin), and puts its name on PATH.
- **The policy:** the frame's service worker answers every script below
  any package's `workers/` with the worker programs' policy
  (`swBridge.ts` `workerPolicy`; [nodejs.md](nodejs.md#a-process-workersnodejsjs-programsworkerprogramts)
  shows it). It lets the worker load only its own package's `workers/`,
  and read the packages' files, so the worker reaches no network but its
  messages.
- **The messages** (`runtime/src/programs/workerProgram.ts`): the runtime
  sends `start` (arguments, working directory, environment, a channel to
  the shared files, the terminal, the tls package's files, and the
  caller's `options`, which only the worker reads: node's `bun`), stdin,
  the terminal's size and changed files. The worker sends output, its
  exit, and net and child messages: the runtime routes its ports and
  connections as a node's, and runs its children with `sh`.
- **A program's own options:** a page program that hands its process to
  a worker program passes `options` in its context (the claude program
  asks `node` for Bun's globals with `{ bun: true }`).

## The preview origin's service worker

A Phoenix app owns `/` on its preview origin (`v-ID-PORT.USERCONTENT`).
So that origin's `sw.js` must be root-scoped, and one worker serves every
version of the host on it. It is the one shared, unversioned piece.

- It is a router. It passes a preview's requests and WebSockets to its host
  page, the runtime package's `relay.html`, which the page loads below a
  bridge ([bridge messages](#bridge-messages)).
- The bridge's bootstrap (`/bridge.html`) registers and updates it
  before it loads the relay. The worker leaves `/bridge.html` and the
  bridge's paths (`/_bridge/KEY/`) to the network, and gives every other
  path to the app. Until 2026-10-30 a `/relay.html` bootstrap at the
  domain's root did the bootstrap's work; until 2026-10-31 the worker
  also left that path and `/npm/@elixir-playground/` to the network. No
  host on the shared domain loads either.
- Its protocol is numbered. The host announces `{ kind: 'host', protocol:
  N }`, and the worker answers in that protocol.
- Changes within a protocol are additive only. A new `sw.js` keeps
  speaking every protocol in its support window: at least 12 months after
  the next protocol's release.
- A real break moves to a new host level, `v-ID-PORT.r4.<usercontent>`.
  Each major needs one wildcard certificate. That level has its own
  storage: the worker's routing table, the preview's cookie jar, and the
  claude frame's cache. Projects are stored on the apex, so a move loses
  no project data.

### Protocol 1

What `runtime/sw.ts`, its host (`frames/relay.ts` with `runtime/bridge.ts`)
and the preview's documents exchange (`runtime/swProtocol.ts`, as of
2026-10-27).

**Host → worker** (to `navigator.serviceWorker.controller`, or to the
active worker):

| Message | Meaning |
| --- | --- |
| `'claim'` (a string) | The page is uncontrolled (a forced reload). The worker calls `clients.claim()`. |
| `{ kind: 'host', protocol }` | The page hosts the origin. Sent on registration and again on every `controllerchange`. A host that names no protocol is refused. |

**Worker → host:**

| Message | Meaning |
| --- | --- |
| `{ kind: 'hosted', protocol, protocols }` | The answer to an announce: the protocol it will speak, or `null` with the protocols it does speak. On `null`, the host calls `registration.update()` and announces again when the new worker takes over. The relay is ready (and its preview loads) once it has an answer in a protocol, or after 5 s without one. |
| `{ kind: 'http', method, path, headers, body, destination, port? }` + a reply port | A preview request (`HttpRequest`). `headers` is `[name, value][]`; `body` is an `ArrayBuffer` or `null` (GET, HEAD); `destination` is the request's; `port` only for a sibling origin (below). The reply on the port is `{ status, reason, headers, body, cookies? }` (`PreviewResponse`). |
| `{ kind: 'websocket', protocol, path, subprotocols }` + a port | A preview document's WebSocket, passed on as the document sent it. |

**Preview document → worker:** `{ kind: 'websocket', protocol, path,
subprotocols }` (`WebSocketRequest`) with a port, from the WebSocket shim
the bridge injects, which the host gives its protocol. The worker passes
it to its host when the host speaks that protocol; else it closes the
port with `{ close: { code: 1006, reason: '', clean: false } }`. After
the handoff, the port carries the shim's and the bridge's messages
(`{ send }`, `{ close }` in; `{ open }`, `{ message }`, `{ close }` out).
Both ends are the host's version, so the worker never reads them.

**What the worker does:**

- **Navigations:** it answers iframe navigations only. The site's own
  pages go to the network: every path under `/npm/@elixir-playground/`
  (the runtime package's `relay.html`), and `/bridge.html`. What is below
  `/_bridge/KEY/` is a bridge's ([below](#bridge-messages)). It remembers
  each preview document it answered.
- **Requests:** it sends to the host the requests from the documents it
  answered. Before its routes are loaded, it loads them first. Everything
  else goes to the network without passing through it.
- **Sibling origins:** a preview document's request to another of the
  project's preview origins (same ID, same domain) goes to its own host
  with that origin's `port`.
- **One host:** the origin's host is the last page to announce itself.
- **Responses:** for a non-navigation, it turns a 3xx with `location` into
  `Response.redirect`. It drops `connection`, `keep-alive`,
  `transfer-encoding`, `content-length` and `set-cookie`, and sends no body
  for HEAD, 101, 204, 205 and 304. It adds COEP `require-corp` and CORP
  `cross-origin` to every answer, its own 503 included.
- **No host:** a request that finds no host page waits up to 3 s for
  one to announce itself (its message and the request come to the worker
  in either order), then answers 503: "The project is not running. If
  the playground was updated since you opened this page, reload it." A
  page older than protocol 1 announces without a protocol and is
  refused, so its previews get this answer until it reloads.
- **State:** IndexedDB `playground-sw` version 1, store `clients`, record
  `routes-1` (`Routes`): `{ host, protocol, previews }`. Every version of
  the worker reads and writes it, so fields are only added; another
  protocol's record has another key. A new host is written at once, in
  the announce's `waitUntil` (a worker stopped before a later write would
  start again without it); the previews, a moment after they come.
- It never calls `clients.get()` for a request's client, because of a
  Firefox deadlock with a node's synchronous bundle fetch
  ([runtime.md](runtime.md#the-preview-swjs-bridgets)).
- **Lifecycle:** `skipWaiting()` on install, `clients.claim()` on activate.

**What stays in the worker, and why.** The response shaping (redirects,
dropped headers, empty bodies) is what the Fetch standard requires of a
constructed `Response`, not app policy. The isolation headers are a
property of the origin, and the worker needs them for its own 503, when
there is no host to ask. Cookies already live in the host (`cookies.ts`,
the relay's local storage). The rest is routing.

**What makes a frozen protocol harder:**

- **The shim posts to whatever worker controls the document.** That is
  the shared worker, so the shim's message is part of the protocol, even
  though the host injects the shim.
- **Version skew on update.** A new relay registers `sw.js`, and the old
  worker controls the page until the new one activates. A new host must
  keep working with the previous worker for that moment, so it must speak
  every protocol the previous worker might, until it gets a `hosted`
  answer.
- **The routing record is shared** by every version of the worker (above).
- **Each embedder has its own copy of the worker.** Storage is partitioned
  by top-level site, and self-hosters deploy their own `sw.js`. A support
  window is a promise about what our `sw.js` keeps speaking. We cannot
  update every copy.

### Bridge messages

Added to protocol 1 on 2026-10-29 (additive: a host that never sends
them sees no change). On 2026-10-30, before any shared domain was
deployed, `bridge` became stricter: a new key is taken only on an origin
below the domain `/bridge.json` names. A host that never sends `bridge`
still sees no change. What `sw.ts` with `swBridge.ts`, the bootstrap
(`root/bridge.html`) and a bridged page (`lib/bridgeClient.ts`) exchange
in bridge mode ([frames.md](frames.md#bridge-mode)). The
bridge has its own numbers, `BRIDGE_PROTOCOLS` (`[1]`), in
`swProtocol.ts`.

**Page → worker**, with a port to the apex's worker:

| Message | Meaning |
| --- | --- |
| `{ kind: 'bridge', protocol, bridge }` | Serve `/_bridge/KEY/` (`bridge`: the key, 16 to 64 characters of `[A-Za-z0-9_-]`) from this port. Taken from `/bridge.html` for a key the worker does not know, only on an origin below the domain its `/bridge.json` names (`{ "bridge": "DOMAIN" }`, read once and kept while yes), and from a page below `/_bridge/KEY/` for that key. |

**Worker → page:**

| Message | Meaning |
| --- | --- |
| `{ kind: 'bridged', bridge, protocol, protocols, script? }` | The answer to `bridge`: the protocol it speaks, or `null` (refused: another key's page, a key taken, a protocol it does not speak, no port, an origin outside the shared domain), with the protocols it does speak. `script` (added 2026-11-02): the SHA-256 that its `sw.js` stamp names, if it has one. The bootstrap compares it with the served `sw.js` ([frames.md](frames.md#service-worker-updates)). |
| `{ kind: 'bridge-lost', protocol, bridge }` | The worker has no port for the key (it was stopped). Sent to the window clients below `/_bridge/KEY/` only; one answers with `bridge`. |

**Worker → the apex's worker**, on that port, with a reply port: a
`LinkRequest` (`lib/apexLink.ts`): `{ kind: 'get', path, method, headers,
body }`, `path` below the bridge with its query. The reply is
`{ status, headers, body }` (`LinkResponse`), `body` an `ArrayBuffer`.

**Frame ↔ parent** (window messages, not the worker's):

| Message | From | Meaning |
| --- | --- | --- |
| `{ kind: 'playground-bridge-loaded', protocols }` | the bootstrap, to any parent | It loaded, on a shared domain's origin (its `/bridge.json`); nothing else in it. |
| `{ kind: 'playground-bridge', protocol, entry }` + a port | the parent | The page to load below the bridge (a package's `.html`), and a port to the apex's worker. The bootstrap sends `{ kind: 'serve' }` with a new port over it once the service worker took that port's other end under a new key; a refused or silent worker's port is closed instead. |
| `{ kind: 'playground-bridge-failed', message }` | the bootstrap, to that parent | Registering or bridging failed. |
| `{ kind: 'playground-bridge-client', protocol }` | a bridged page, to any parent | It asks for a port of its own. |
| `{ kind: 'playground-bridge-control' }` + a port | the parent | That port. The page sends `{ kind: 'serve' }` with a new port over it for each `bridge-lost`. |

**What the worker does with them:**

- Requests below `/_bridge/KEY/` go to that key's port, whatever their
  client: a navigation, a worker's script, an import, a fetch. Paths
  below `/_bridge/KEY/_services/` answer 404: the services are the exec
  frame's link's alone.
- Without a port for the key it sends `bridge-lost` and waits up to 5 s,
  then answers 503. Without an answer from the apex in 120 s it answers
  504 and forgets the port.
- It drops the apex server's caching, cookie and isolation headers, and
  adds COEP `require-corp`, CORP `cross-origin`, the Node.js worker's
  worker programs' policy on any package's `workers/` scripts
  (`npm/NAME@VERSION/workers/`), and the documents'
  `sandbox` policy. It refuses `Content-Disposition: attachment` (403).
- The apex's answer may carry `x-playground-connect` (space-separated
  URLs: where the page serves the packages' files, which the frame's
  workers read there). The worker adds the plain `http(s)` ones to the
  Node.js worker's `connect-src`, and drops the header.
- It keeps the ports in memory only, and no files: no Cache Storage, no
  IndexedDB.

## Claude Code

The browser always fetches Claude Code from npm. We never republish it.

- `@elixir-playground/claude` holds the `claude` command (a page
  program), the preparer (a shared frame) and the range it was tested
  with, a field of its own package.json (not the `playground` field):
  `"claudeCode": ">=2.1.300 <=2.1.306"`
  ([above](#page-programs-and-shared-frames)). Its frame compiles Claude
  Code's modules with its peer esbuild package's `esbuild.js`, which it
  loads from below its own bridge.
  The upper bound is inclusive and is the newest version tested.
- **Planned:** the claude frame takes the highest version on the
  registry within the range, keys its cache by `(Claude Code version,
  preparer version)`, and `create({ claude: { version } })` may pin a
  version inside the range (a pin outside it is refused).
- **Planned:** a nightly CI job that tests new Claude Code releases. On a
  pass, it publishes a patch of the claude package with a wider range.

Today the app pins one version with its integrity (`CLAUDE_CODE` in
`packages/claude/src/build.ts`), and the claude package's range
is `">=2.1.306 <=2.1.306"`. The range is not read yet.

## Backend services

These stay servers: the TCP relay (`/relay`, [relay.md](relay.md)), NIF
builds ([nif.md](nif.md)), the `/hex/` and `/git/` proxies, and live
sessions (`/socket`). Since 2026-10-29 the page's worker reaches them on
the apex side, in every mode ([frames.md](frames.md#the-exec-frame)), and
`create({ services })` names where.

- **Use run-elixir.dev's (implemented).** One allowlist of origins,
  `PLAYGROUND_SERVICE_ORIGINS` ([backend.md](backend.md#service-origins)),
  for NIF builds, the relay and (in Caddy) the git proxy. `/hex/` is not
  offered to other sites: they use the public mirror.
- **Self-host or reverse proxy them (implemented).** `services` takes a
  backend's origin or each service's URL.
- **Mount them (proposal).** The backend could become a Hex package an embedder adds
  to its own Phoenix app.
- **Versioned endpoints.** An embedder's lockfile can hold an `api` for
  months. NIF builds are at `/api/v1/nif/NAME/VERSION?abi=NIF_ABI`
  ([backend.md](backend.md#building-a-nif-library)): the backend builds
  for one NIF ABI and refuses others (409).

## Open questions

- **CDN limits for using the packages without installing them.** An
  import-without-install mode would load packages straight from a public
  npm CDN (jsDelivr, unpkg, esm.sh). `tailscale.wasm` is 29 MB. jsDelivr's
  acceptable-use policy says it limits single-file size, file count and
  package size, but it gives no numbers. A third-party listing says 100 MB
  per npm package. None of this is verified, and these CDNs also don't send
  COEP-compatible CORP headers for every file, the Node.js worker's CSP,
  or our `frame-ancestors`. Bridge mode would take these files through the
  apex's worker, which needs only CORS from the CDN (not verified with a
  public npm CDN).
- **npm package size.** `phoenix-template` is 47 MB on disk (570
  bundles) and `otp-29.1.2` 39 MB. npm documents no tarball limit that I
  found. Large tarballs slow every `npm install`. Rarely used OTP
  applications (`mnesia`, `os_mon`, `xmerl`) could be packages of their
  own.
- **Recordings for embedders:** the plugin could record for the
  installed set; without one, every file comes lazily.
- **Elixir from a public npm CDN.** The elixir package's prepared builds
  are the site's, so a site that takes every package from a CDN has no
  Elixir layer. It could serve the elixir package itself, or `layer`
  could name a URL of its own.
- **The process API's version.** It is not numbered. `api` peer-depends
  on `runtime`'s major, so a break between them is a `runtime` major.
- **Support window length** for `sw.js` protocols, and whether a major also
  needs a new usercontent host level for the claude frame's cache.

## What is implemented

As of 2026-10-28:

- **The site is laid out as the packages** (`runtime/build.py`): each in
  `npm/@elixir-playground/NAME@VERSION+ID/` with its package.json (each
  `"private": true`, its `license`, `NOTICE.md` and `licenses/`:
  [licenses.md](licenses.md)), the recordings in `boot/ID/`, the site manifest in
  `site/ID.json`. The site ships no NIF libraries (2026-10-28): the
  backend builds them all. `b/ID/` and `r/RID/` are
  gone. `build.py app` lays every package out again over a full build's
  fs layers and recordings; with nothing changed, the same names. A full
  build (checked twice in a row, 2026-10-28) gives every package the same
  name but `phoenix-template` and the recordings. Mix's records of the
  recording run's compile (`_build/dev/lib/playground/.mix/`) hold the
  time of that compile. The template's layer version leaves them out, so
  it stays the same, and kept projects keep their builds. The template
  compiles with `ERL_COMPILER_OPTIONS=deterministic` on the host and in
  the recording run, so its modules are the same bytes each build.
- **fs format 3:** a layer per package at the root the package names,
  merged by the runtime, with the package's commands (`bin`) and
  variables (`env`); the layers' versions are what kept projects were
  made over. The runtime names no path of OTP's or Elixir's itself.
- **The runtime reads the manifest.** The exec frame, the node workers,
  `files.js`, the IDE's git, Node.js's TLS, the Tailscale worker (and Go's
  glue), the template list, `create()` and the Node harness all find
  their files through it
  (`packages/runtime/src/packages/manifest.ts`). The program registry
  (`coreutils.ts` `REGISTRY`) is the packages' `programs`.
- **The frames are the runtime package's** (`vite.frames.config.ts`):
  their own build, with a relative base, sharing nothing with the IDE.
- **The load-time check** (`check.ts`), run by `create()` and again by
  the exec frame's `start`, and `build.py`'s import check.
- **The NIF ABI** (`nifAbi`): the layer numbers its protocol, `nif.ts`
  refuses a library of another, and the backend's `/api/v1/nif/` builds
  for one ([nif.md](nif.md#the-nif-abi)).
- **Protocol 1 of the service worker** (`runtime/swProtocol.ts`): one host
  per origin, the `hosted` answer, the shim's protocol, the
  `/npm/@elixir-playground/` pass-through, the `routes-1` record.
- **`create()` on the calling page** ([api.md](api.md), 2026-10-28):
  `embed.html` and `embed.js` are gone. The IDE starts every project
  through it, with the site's packages, `pglite()` and its own
  `tailscale` plugin. The usercontent domain's frames take the page that
  bridged them as their only parent.
- **Descriptors and the JavaScript packages:** every published artifact
  package's `index.js`; `api`, `pglite` and `standard`
  (`packages/api`, `packages/pglite`, `build.py` `lay_runtime`).
  `phoenix-template` and `tailscale` are `"private"`; the Tailscale
  worker is the app's.
- **The deploy** (`deploy/upload.sh`, `deploy/server/playground-deploy`):
  a new package's directory is seeded from the live one's, and the
  newest releases' packages, recordings and manifests are kept. Tested
  against a local `SITE` (2026-10-27), not against the server.

**Deploying it** needs, besides the release:

- Caddy's matchers ([deploy.md](deploy.md#caddy)): the immutable paths
  (`/npm/*`, `/boot/*`, `/site/*`) with CORS on the first two, the
  usercontent domain's root (`current/_usercontent`), and the proxies'
  `/api/v1/nif/*`;
- the backend deployed with `/api/v1/nif/` and a root disk built anew
  (`sandbox/build`), whose `manifest.json` has `nif_abi`;
- Tidewave's `/web` moved to `create()` (`embed.html` is gone).

- **Bridge mode** (2026-10-29; the only mode since 2026-10-30): the
  bootstrap, the service worker's bridge messages, the apex's worker, the
  runtime's data seam (`lib/apexLink.ts`), and the Vite plugin. The
  backend's services moved to the apex, with the origin allowlist.
- **Page programs and shared frames** (2026-10-30): the runtime's
  `pagePrograms` and `frames` seams (runtime 2.0); the claude package
  (2.0) moved onto them.
- **The nodejs package** (2026-10-30): Node.js's modules, npm and npx
  moved out of the runtime; `node` is the package's worker program (the
  `workers` seam, 1, runtime 2.0; 2026-10-31). Tested 2026-10-31: the
  unit tests; in Chromium the e2e specs for Node.js, npm, child
  processes, the node policy, Node.js networking, Claude Code, Vite,
  bridge, the api and rebar3 (33 passed, 2 skipped); in Firefox and
  WebKit those for the node policy, bridge, child processes, Node.js,
  npm and Claude Code (30 passed, 2 skipped).
- **The tools as packages** (2026-10-31): esbuild, tailwind and
  inotifywait are the esbuild, tailwind and inotify-tools packages' page
  programs, no longer the runtime's (0.4 MB, from 13 MB); their
  `ELIXIR_ERL_OPTIONS` flags are theirs. Tested 2026-10-31 in Chromium:
  the e2e specs for esbuild, live reload (edit, brush, isolation), the
  template, the terminal, Claude Code, the api and the preview (42
  passed; one live-session test failed once and passed on its own). The
  claude frame loads the esbuild package's `esbuild.js` (the claude
  package 12 MB to 0.1 MB): its tools and ACP specs passed in Chromium,
  Firefox and WebKit (6; the interactive one, which needs Headscale, was
  skipped).
- **Plugins name their ports; Hex is the elixir package's** (2026-10-31):
  an apex plugin's `ports` and `env` replace the runtime's 5432 and Hex
  port; Hex's cache is the elixir package's `hex.js`. Tested 2026-10-31
  in Chromium: Hex (`mix deps.get`), Postgres, the api and bridge specs
  and the Vite plugin's site.
- **A template names its recording and port** (2026-10-31): `boot` and
  `port`; the IDE's look for each kind is the IDE's. Tested 2026-10-31 in
  Chromium: the template, preview, ports, domains, terminal, api,
  projects and tabs specs (37 passed, 1 skipped).
- **The whole Chromium e2e suite after these** (2026-10-31, without
  `@slow`): 151 passed, 5 skipped, 5 failed. `phone.spec` (3) writes its
  screenshots to `/repo/target/tests`, which this machine lacks; the
  tree and live-session tests passed twice each when run again. Firefox
  and WebKit ran only the specs named above.
- **Scripts by their `#!` lines** (2026-10-30): the elixir package (2.0)
  ships Elixir's own scripts; the runtime's TypeScript copy of them is
  gone.
- **Tested** (2026-10-30, both changes): the unit tests; in Chromium the
  e2e specs for the terminal, shells, distribution, rebar3, esbuild, Hex,
  the api, bridge, template, preview, NIFs, persistence, Claude Code,
  Node.js, npm, child processes, the node policy and Vite; in Firefox and
  WebKit the node policy, bridge, child, Node.js, npm, terminal and rebar3
  specs. In one combined Firefox and WebKit run, two WebKit tests timed
  out (a Phoenix server start, `System.cmd("mix", …)`); both passed in
  two runs on their own and in a full WebKit rerun. `@slow` specs
  (Livebook among them) were not run.

- **The elixir package, prepared on the site's OTP** (2026-11-02, branch
  `sd-elixir-package`, unpublished): the runtime's harness as a library
  (`./harness`), `erl` in each otp package, the elixir package (3.0.0)
  with `prepare` and its command, `create()` reading `layer`, the Vite
  plugin's `elixir` option, and `build.py` preparing the site's build in
  Docker; phx_new out of the packages. Tested 2026-11-02: the unit tests
  of the runtime, api, elixir and vite packages; `tests/build.py`,
  `tests/publish.py`, `tests/deploy.py`; a full `build.py` and `build.py
  app`; `tests/vite-site/run.sh` (the plugin prepared the build) and
  `plain.sh` (built and in dev); `erl` from an installed layout, over a
  pipe and in a pseudo-terminal; in Chromium the api, bridge,
  https-bridge, create, hex, rebar3, template, bundles and terminal
  specs (one api test skipped: no `tests/embed-archive.sh` archive).
  Not run: Firefox, WebKit, `@slow`, the other Chromium specs, and
  `cdn.sh`, which runs the published packages.
- **Mix archives as layers below the project's home** (2026-11-03, same
  branch): `elixir(build, { archives })`, Hex and phx_new 1.8.16 in the
  playground's site, `files.js` serving layers below `/home`. Tested
  2026-11-03: the elixir and vite packages' unit tests; a full
  `build.py`; under `node.mjs`, `mix archive` and `mix phx.new demo`; in
  Chromium the hex, rebar3, terminal, template, api, bridge and persist
  specs (33 passed, 1 skipped: no `tests/embed-archive.sh` archive),
  among them a new persist test: the archives are listed, `mix phx.new`
  runs, and an uninstalled phx_new stays uninstalled after a reload.

Not built: a CLI beside the Vite plugin, the npm-backed mirror (superseded
by bridge mode), the deployed shared domain, the `.r4.` host level, the
claude package's range in use, and the Claude CI job.
