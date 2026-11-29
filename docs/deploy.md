---
kind: reference
status: live
last_updated: 2026-11-28
---

# Deploying

A push to the `deploy` branch deploys the site and the backend from that
commit (`.forgejo/workflows/deploy.yml`, `deploy/`). The jobs run on
git.deusch.me's fire-ci runners (label `ubuntu-24.04`), each in a new VM,
so the builds start from the actions cache.

1. **Build the site** (job `site`, `build-site.sh`): the NIF libraries,
   brush, command-line tools, Tailscale and TLS WebAssembly modules, then
   the site with the Emscripten BEAM (emsdk 6.0.2 at `~/emsdk`, Erlang
   29.1.3 and Elixir 1.20.5 from `.forgejo/actions/beam-toolchain`), with
   `PLAYGROUND_DOMAIN` and `PLAYGROUND_USERCONTENT` from the repository's
   variables. The tools, the BEAM's trees and the template come from the
   actions cache; each build script skips what its stamp says is current.
2. **Build the backend** (job `backend-image`): the Dockerfile's `final`
   stage (the release) and `sandbox` stage (the VM's kernel, root disk and
   `sandbox-netd`), pushed to the container registry as
   `run-elixir-backend:TAG` and `run-elixir-backend-sandbox:TAG`. TAG is
   the tree hash of the commit's `backend/` (`git rev-parse SHA:backend`).
   A tag that is in the registry already is not built again, so a commit
   that leaves `backend/` alone builds nothing. Buildx keeps its layer
   cache in the registry (`run-elixir-backend:cache-final`,
   `:cache-sandbox`).
3. **Deploy the backend** (job `deploy`, `playground-deploy backend SHA` on
   the server): see [The backend](#the-backend). It goes first, as the
   pages of a new NIF layer need its sandbox ([backend.md](backend.md#the-only-source-of-nif-builds)).
4. **Upload the site** (`upload.sh SITE user@host`): the server seeds
   `releases/RID.partial` with the live release's files, hard-linked, and
   each package directory the build names and the live release lacks
   (`npm/@elixir-playground/NAME@VERSION+ID/`, `boot/ID/`) with the live
   one's of the same package (one the live release has already is there as
   it is); rsync then sends what differs by checksum and deletes what is
   gone, but the older packages, recordings and site manifests. A changed file is a new
   file (rsync renames it into place), so the live release is never
   written to.
5. **Activate the site** (`playground-deploy activate RID`, on the server): the
   release must hold the pages, its runtime package's `worker.js` and
   `exec.html`, its site manifest and every directory that names, a
   `playground.json` naming `DOMAIN` and `USERCONTENT`, and
   `_usercontent/` with `bridge.json` naming `USERCONTENT`. It keeps what the newest
   `KEEP_BUILDS` releases run with (their packages, recordings and site
   manifests, for pages loaded before; a release of the layout before
   packages, its `b/ID/` and `r/RID/`), then `current` is pointed at it in
   one rename. The site is checked as served (the isolation headers and
   `frame-ancestors 'self'`, the page naming this runtime, the pages
   no-cache, the site manifest and its OTP package's `beam.wasm`
   immutable, `beam.wasm` as WebAssembly with CORS, 404 for the bootstrap
   on the apex, and with a usercontent domain its `/bridge.html` and
   `/sw.js` headers and its `/bridge.json` there);
   if that fails, the previous release is live again and the deploy fails.
   Then Cloudflare drops its copies of the apex's pages (if configured), and
   releases beyond `KEEP_RELEASES` go.

`playground-deploy rollback` makes the release before the live one live
again; `status` names the live one. With a usercontent domain, it refuses
a release whose `_usercontent/bridge.json` does not name that domain,
such as one built before bridge mode: Caddy serves the domain from that
directory, so every project would fail to start. Both also work over the deploy key
(`ssh user@host rollback`), as does `backend-status`.

Deploying the site by hand from a machine with the key is the same:

```sh
PLAYGROUND_DOMAIN=run-elixir.dev PLAYGROUND_USERCONTENT=run-elixir-usercontent.org deploy/build-site.sh
deploy/upload.sh target/site deploy@server
```

### The backend

`playground-deploy backend SHA` runs `run-elixir-backend deploy SHA` as
root, through one sudoers rule. In the backend's clone on the server
(`BACKEND_DIR`) it:

1. fetches the `deploy` branch and refuses a SHA that is not on it (an
   older one is a rollback);
2. checks out SHA and installs `deploy/server/` from it, so the scripts
   are always the deployed commit's;
3. pulls `BACKEND_IMAGE:TAG` and `BACKEND_IMAGE-sandbox:TAG` with the
   registry login in `/etc/run-elixir-backend/docker`;
4. copies the sandbox image's files into `SANDBOX_DIR` (`DATA_DIR/sandbox`)
   when that image changed, all replaced together;
5. tags the release as `run-elixir-backend-app`, the compose project's own
   image, and runs `docker compose up -d --no-build` (and restarts the app
   for a new sandbox alone, as it reads the toolchain once);
6. waits up to 2 minutes for the app to answer on `127.0.0.1:PORT`. If it
   does not, the previous image runs again and the deploy fails.
   Migrations are not undone, and the sandbox stays the new one.

As the release carries the compose project's image name, `docker compose up -d`
by hand runs the deployed release; `--build` builds the checkout instead.

### Setting it up: `setup.sh`

On the production machine (Debian or Ubuntu, with KVM and Docker), from
the clone the backend is to run from:

```sh
sudo deploy/setup.sh
```

It asks for the apex, the usercontent domain, the site's directory, the
backend's image (from the clone's remote) and the public half of the CI's
deploy key; or takes them from the environment (`DOMAIN`, `USERCONTENT`,
`SITE`, `BACKEND_IMAGE`, `DEPLOY_KEY`, and `DEPLOY_FROM` to limit the key
to the runners' addresses). It installs what is missing (rsync and rrsync,
git, sudo), then:

- **The deploy side.** The user `deploy`, `SITE` (`releases/`, and
  `current` once a release is live) owned by it, `playground-deploy` at
  `/usr/local/bin`, `run-elixir-backend` at `/usr/local/sbin`, the sudoers
  rule for it, and `/etc/playground-deploy.env` (`SITE`, `DOMAIN`,
  `USERCONTENT`, `BACKEND_DIR`, `BACKEND_IMAGE`; add `CF_ZONE_ID` and
  `CF_API_TOKEN`, a token with Zone → Cache Purge only, for the purge; the
  scripts' headers list every setting).
- **The deploy key** in `deploy`'s `authorized_keys`, limited to that
  script, which lets it upload into `releases/` (through `rrsync -wo`),
  prepare, activate, roll back, deploy the backend and ask, and nothing
  else:

  ```
  from="203.0.113.7",command="/usr/local/bin/playground-deploy",restrict ssh-ed25519 AAAA… run-elixir-deploy
  ```

Run again, it keeps its settings and updates the scripts. It ends with
what is left to do by hand: the registry login (a token that can only
read packages), the backend's `.env`, Caddy's root, and the repository's
variables (`PLAYGROUND_DOMAIN`, `PLAYGROUND_USERCONTENT`, `DEPLOY_TARGET`)
and secrets (`DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `REGISTRY_TOKEN`, a
token that can write packages).

Then point Caddy's `root` at `SITE/current` (below; it resolves the link
on each request, so a release goes live at once and whole).

### Cloudflare

HTML pages, the usercontent domain's `/sw.js`, `playground.json` and public assets keep
their names across releases. Serve them with `Cache-Control: no-cache`
and configure the CDN to honor revalidation. A cache rule that overrides
these headers can leave users on an older release.

Files under `npm/`, `boot/`, `site/` and `_playground/` (and `b/` and `r/`,
of releases before the packages) have content-based names and can be
cached as immutable. The optional apex purge uses `CF_ZONE_ID` and
`CF_API_TOKEN`. Usercontent hosts also rely on revalidation: each exec
and preview host has its own cached URLs.

## What the server must do

- **Cross-origin isolation, on every response.** Nodes share memory with the
  page (SharedArrayBuffer), which needs `Cross-Origin-Opener-Policy:
  same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without
  them the page says so and starts nothing. Not `credentialless`: WebKit
  (Safari) does not take it, and its page is then not isolated. So an app
  in the preview loads another site's images, scripts or styles only when
  that site sends CORS or `Cross-Origin-Resource-Policy: cross-origin`.
  The preview's own responses come from the service worker, which adds what
  they need.
- **Hex's repository at `/hex/`.** repo.hex.pm sends no CORS headers, so
  the page fetches Hex's registry and tarballs through the site
  ([architecture.md](architecture.md#hex)). Only what Hex fetches is
  proxied. Without it, the page falls back to a public mirror that sends
  CORS headers (hexpm.upyun.com, slower).
- **The services answer the apex and the sites on their allowlist.** The
  apex's worker asks for them ([frames.md](frames.md#the-exec-frame)), so
  a request carries the page's `Origin`. One list decides,
  `PLAYGROUND_SERVICE_ORIGINS` ([backend.md](backend.md#service-origins)).
  `/api/v1/nif/`, `/relay` and `/git/` answer an origin on it, with CORS,
  and refuse (403) another origin, or another site's request without
  one. `/hex/` serves the apex's pages only: other sites use the public
  mirror ([api.md](api.md#who-may-run-projects-on-the-usercontent-domain)).
- **No other site frames the apex's pages.** They carry
  `Content-Security-Policy: frame-ancestors 'self'`; a former project
  origin's `storage.html` also lets the apex
  ([frames.md](frames.md#who-may-bridge)).
- **git clones at `/git/`.** Git dependencies are fetched by the page
  over git's smart HTTP, which GitHub, GitLab and Codeberg serve without
  CORS headers; the site proxies cloning and fetching only (no pushes).
- **The page for every route.** `/`, `/phoenix`, `/empty`, `/iex` and each
  project's `/ID/` are all `index.html`: a path that is no file gets it.
- **The usercontent domain's service worker.** `/sw.js` on each
  usercontent origin controls the scope `/`. Serve it with
  `Cache-Control: no-cache`, so that an update reaches browsers. Serve
  the file as built: it ends with a stamp line that names its own hash.
  A changed file still works, but each frame's boot then waits for the
  browser's update check, which takes about 1 s in Firefox
  ([frames.md](frames.md#service-worker-updates)). The apex has no
  service worker.
- **Compression.** `beam.wasm`, the JavaScript and the bundles (`.tar`,
  uncompressed on purpose: the node reads them synchronously) should be
  compressed in transit. The boot images (`boot/ID/*.tar.gz`) are gzipped already. Caddy does not
  compress `application/x-tar` or `application/wasm` by default.
- **Caching.**
  - `_playground/` (the IDE's Vite assets) is content-hashed; the packages
    (`npm/`), the recordings (`boot/`) and the site manifests (`site/`) are named by digests of their contents
    ([build.md](build.md#what-the-site-is)): all can be cached for good,
    and a deploy of JavaScript alone keeps the other packages' names.
  - The pages (`index.html`, `preview.html`, `storage.html`),
    the usercontent domain's `sw.js`, `playground.json` and `app/public`'s files
    (`favicon.ico`, `icons/`, `manifest.webmanifest`, `og.png`) keep their
    names, so they are served `Cache-Control: no-cache`: they revalidate
    (ETag or Last-Modified, which Caddy's file_server sends) at the
    browser and at Cloudflare. A page names its runtime package and site
    manifest, so it never mixes an older build's files with a newer one's.
  - Keep the previous builds' packages for a while after a deploy: a tab
    opened before it keeps loading from them.
- **Projects outlive deploys.** They are kept in the browser, over the
  template of the site that made them; a build whose fs layers' files
  differ (the template's, OTP's, Elixir's: their `version`s in the site
  manifest) changes what they were made over, and a project's next start
  drops its template build records
  ([projects.md](projects.md#what-is-kept)).

## The two domains

The site has two (`PLAYGROUND_DOMAIN` and `PLAYGROUND_USERCONTENT` when
building, written to `playground.json`; [frames.md](frames.md)):

- **The apex** (run-elixir.dev): every page, cross-origin isolated (COOP
  `same-origin`, COEP `require-corp`), each response with
  `Cross-Origin-Resource-Policy: same-site`, except the packages and the
  recordings (`/npm/`, `/boot/`), which the frames' workers read from the
  usercontent domain: `Access-Control-Allow-Origin: *` and
  `Cross-Origin-Resource-Policy: cross-origin`. Its pages carry
  `frame-ancestors 'self'`. Its subdomains stay served for the former
  layout's addresses (`p-ID`, `l-ID`), which send their visitors to the
  apex, and whose `storage.html` moves a project's stores to it
  ([frames.md](frames.md#moving-the-former-layouts-stores)); they can go
  once those have moved.
- **The usercontent domain** (run-elixir-usercontent.org), another
  registrable domain (so another site: none of the apex's cookies, its
  own processes), shared: any site's page may run projects on it, and
  supplies its frames' files ([frames.md](frames.md#bridge-mode)). It
  serves the release's `_usercontent/` on every subdomain and nothing
  else: `/bridge.html`, `/sw.js` and `/bridge.json`, with COEP
  `require-corp`, CORP `cross-origin` and `Cache-Control: no-cache`. Other
  paths answer 404. The backend's services (`/api/v1/nif/`, `/relay`, the
  git proxy) are the apex's: the page's worker asks for them. Live
  sessions use `/socket` on the apex.

`_usercontent/bridge.json` names the domain (`{"bridge":
"run-elixir-usercontent.org"}`; `build.py` writes it from
`PLAYGROUND_USERCONTENT`). Without it, or with another domain in it, the
bootstrap and `sw.js` refuse to bridge ([frames.md](frames.md#who-may-bridge)).
The apex answers 404 for `/_usercontent/` and for any bootstrap: there,
any site could frame it and run its own code on the apex. The two files
are the runtime's, from the same release, so they change together:
`sw.js` must keep speaking every protocol in its support window
([packages.md](packages.md#the-preview-origins-service-worker)).

Both need wildcard certificates, and so DNS challenges: a Caddy built
with its DNS provider's module (`xcaddy build --with
github.com/caddy-dns/PROVIDER`). A site without the usercontent domain
starts no project.

**Switching run-elixir-usercontent.org** from serving the site's files to
bridge mode (this branch, not deployed as of 2026-10-30): its Caddy root
becomes `current/_usercontent`, the backend drops
`PLAYGROUND_RELAY_ORIGINS` (any site's code runs on that domain now, so
none of its origins may open the relay), and the apex sends its packages
with CORS. Kept projects keep their files: their stores' key does not
change ([api.md](api.md#project-keys)). Their origins' names do, so what
the old origins kept (preview cookies, the claude frame's cache) starts
anew, and a preview origin's older `sw.js` routes `/bridge.html` into the
app once, until it updates
([frames.md](frames.md#browser-behavior-found-while-building-it)).

Deploy the site first, then the backend. The backend refuses `/relay`
from usercontent origins, and the old site's exec frames open it from
there: with the backend first, live projects lose their TCP connections
until the site is deployed.

## Caddy

```caddy
# The apex's headers, and the usercontent domain's (frames.md). No other
# site frames the apex's pages (frames.md, Who may bridge); a former
# project origin's storage.html is framed by the apex ({args[0]}).
# Each header below has a matcher of its own, none overlapping: Caddy
# runs a directive without a matcher after those with one, so a general
# value would replace the exceptions'.
(apex) {
	header {
		Cross-Origin-Opener-Policy same-origin
		Cross-Origin-Embedder-Policy require-corp
	}
	@page not path /storage.html
	header @page Content-Security-Policy "frame-ancestors 'self'"
	@storage path /storage.html
	header @storage Content-Security-Policy "frame-ancestors 'self' https://{args[0]}"
	# The packages and the recordings: the frames' workers on the
	# usercontent domain read them, from one origin per project.
	@public path /npm/* /boot/*
	header @public {
		Access-Control-Allow-Origin *
		Cross-Origin-Resource-Policy cross-origin
	}
	@private not path /npm/* /boot/*
	header @private Cross-Origin-Resource-Policy same-site
}
# The bridge's bootstrap is the usercontent domain's alone (frames.md,
# Who may bridge): the apex serves neither its directory nor a package's
# copy.
(nobootstrap) {
	@bootstrap path_regexp ^(/bridge\.(html|json)|/_usercontent/.*|/npm/@elixir-playground/runtime@[^/]+/root/bridge\.html)$
	handle @bootstrap {
		respond 404
	}
}

# The services answer the apex's pages and the origins on the allowlist
# (the apex's worker asks for them, with the page's Origin), and refuse
# another site's (api.md: no boundary for other clients). One list,
# PLAYGROUND_SERVICE_ORIGINS, the backend's (backend.md): it refuses
# another origin itself on /api/v1/nif/ and /relay, and Caddy asks it
# (forward_auth, /api/v1/origin) before its own git proxy, then echoes
# the origin it let. /hex/ is the apex's alone: any cross-site request is
# refused. Imported first: handle blocks are tried in the order they
# appear (and a bare respond would run after them all).
(services) {
	@crosshex {
		header Sec-Fetch-Site cross-site
		path /hex/*
	}
	handle @crosshex {
		respond 403
	}
	@gitorigin {
		path /git/*
		header Origin *
	}
	handle @gitorigin {
		# In order: the backend's verdict first (a 403 ends here).
		route {
			forward_auth 127.0.0.1:4000 {
				uri /api/v1/origin
			}
			header Access-Control-Allow-Origin {http.request.header.Origin}
			header Vary Origin
			@preflight method OPTIONS
			handle @preflight {
				header Access-Control-Allow-Methods "GET, POST"
				header Access-Control-Allow-Headers "Content-Type, Accept, Git-Protocol"
				header Access-Control-Max-Age 600
				respond 204
			}
			import gitproxy
		}
	}
}

# git's smart HTTP, for cloning and fetching only (GitHub, GitLab and
# Codeberg send no CORS headers): /git/HOST/OWNER/REPO/...
(gitproxy) {
	@git path_regexp git ^/git/(github\.com|gitlab\.com|codeberg\.org)(/[\w.-]+/[\w.-]+/(info/refs|git-upload-pack))$
	handle @git {
		@clone expression `({method} == "GET" && {re.git.3} == "info/refs" && {query} == "service=git-upload-pack") || ({method} == "POST" && {re.git.3} == "git-upload-pack")`
		handle @clone {
			rewrite * {re.git.2}?{query}
			# A placeholder upstream takes no scheme: TLS by transport.
			reverse_proxy {re.git.1}:443 {
				header_up Host {re.git.1}
				transport http {
					tls
					tls_server_name {re.git.1}
				}
			}
		}
		respond 403
	}
	respond 403
}

(playground) {
	# New names when their contents change: for good. Everything else (the
	# pages, sw.js, playground.json, every route's index.html) keeps its
	# name: revalidated each time, at the browser and at Cloudflare, so a
	# deploy needs no purge.
	@versioned path /_playground/* /npm/* /boot/* /site/* /b/* /r/*
	header @versioned Cache-Control "public, max-age=31536000, immutable"
	@named not path /_playground/* /npm/* /boot/* /site/* /b/* /r/*
	header @named Cache-Control no-cache
	# Never application/gzip: PGlite takes a gzip Content-Encoding for its
	# extension archives' own gzip and does not unpack them ("File is
	# corrupted"), and a cache keeps such a response until purged.
	encode zstd gzip {
		match {
			header Content-Type text/*
			header Content-Type application/javascript*
			header Content-Type application/json*
			header Content-Type application/wasm
			header Content-Type application/x-tar
		}
	}
	# Hex's repository, for the page (repo.hex.pm sends no CORS headers).
	@hex path_regexp hex ^/hex/(names|versions|public_key|(packages|tarballs)/[A-Za-z0-9_.+-]+)$
	handle @hex {
		uri strip_prefix /hex
		reverse_proxy https://repo.hex.pm {
			header_up Host repo.hex.pm
		}
	}
	# git's smart HTTP without an Origin (the apex's own GET; services
	# took the requests with one, and another site's without one is
	# refused there).
	@gitcrosssite {
		path /git/*
		header Sec-Fetch-Site cross-site
	}
	handle @gitcrosssite {
		respond 403
	}
	handle /git/* {
		import gitproxy
	}
	# Everything else: files, a directory's index.html (/licenses/), and
	# the page for every route. (In a handle of its own: try_files, a
	# rewrite, would otherwise run before @hex.)
	handle {
		try_files {path} {path}/index.html /index.html
		file_server
	}
}

# Without a usercontent domain it starts no project (frames.md).
elixir-playground.steffend.me {
	root * /srv/playground/elixir-playground/current
	import nobootstrap
	import services
	import apex elixir-playground.steffend.me
	import playground
}

# The apex (PLAYGROUND_DOMAIN=run-elixir.dev), and the former layout's
# subdomains (p-ID, l-ID), one wildcard certificate.
run-elixir.dev, *.run-elixir.dev {
	tls {
		dns PROVIDER {env.DNS_API_TOKEN}
	}
	root * /srv/playground/run-elixir/current
	import nobootstrap
	import services
	# The backend (backend.md): NIF builds, the TCP relay, and /socket for
	# live sessions. It refuses another origin on the first two itself.
	@backend path /api/v1/nif/* /relay /socket /socket/*
	handle @backend {
		reverse_proxy 127.0.0.1:4000
	}
	import apex run-elixir.dev
	import playground
}

# The shared usercontent domain (PLAYGROUND_USERCONTENT=run-elixir-usercontent.org):
# the bridge's bootstrap, the service worker and bridge.json, from the
# live release; the page that frames it supplies everything else
# (frames.md). No services: the page's worker asks for those.
*.run-elixir-usercontent.org {
	tls {
		dns PROVIDER {env.DNS_API_TOKEN}
	}
	root * /srv/playground/run-elixir/current/_usercontent
	header {
		Cross-Origin-Embedder-Policy require-corp
		Cross-Origin-Resource-Policy cross-origin
		Cache-Control no-cache
	}
	@own path /bridge.html /sw.js /bridge.json
	handle @own {
		file_server
	}
	respond 404
}

# The backend's admin.
run-elixir.steffend.me {
	reverse_proxy 127.0.0.1:4000
	log {
		output file /var/log/caddy/run-elixir-admin.log
	}
}

# The former Phoenix playground: a new Phoenix project.
phoenix-playground.steffend.me {
	redir https://elixir-playground.steffend.me/phoenix
}
```

The `services` snippet and the usercontent domain's 404s were written on
2026-10-29; `forward_auth`, the `frame-ancestors` headers and
`nobootstrap` on 2026-10-30. They went live on 2026-11-01. In that first
version, `(apex)` set `frame-ancestors 'self'` and CORP `same-site` without
a matcher. Caddy applied them after the `/storage.html` and `/npm/`
exceptions, so the exceptions were lost: every project waited 5 seconds
for its former origin's storage frame (`migrate.ts`). The snippet above
gives each header its own matcher. `serve.py` implements the same rules
and is what the tests check.

**Which layer enforces what:**

| Service | Who checks the origin | With which list |
| --- | --- | --- |
| `/api/v1/nif/`, `/relay` | the backend (`PlaygroundWeb.ServiceOrigins`) | `PLAYGROUND_SERVICE_ORIGINS` |
| `/git/` | Caddy, asking the backend (`/api/v1/origin`) | the same |
| `/hex/` | Caddy: refuses any cross-site request | none: the apex only |
| all of them, locally | `serve.py`, as the backend does | the apex and `--embedders` |

A request without an `Origin` that is not marked `Sec-Fetch-Site:
cross-site` goes on everywhere: a non-browser client, or the apex's own
same-origin GET. Such a client can send any `Origin` it likes, so the
list is no boundary for it. The `elixir-playground.steffend.me` block
asks the same backend (`127.0.0.1:4000`) for its git proxy.

## Locally

For a local build, run:

```sh
python3 -I runtime/serve.py 8081 \
  --domain playground.localhost:8081 --usercontent usercontent.localhost:8081
```

Open `http://playground.localhost:8081`. The server serves
`target/site` with the isolation headers, `no-cache` and the
`index.html` fallback, and proxies `/hex/` as above, and `/api/v1/nif/` to
the backend: production's (run-elixir.dev), or the one `--api URL`
names (`--api http://localhost:4000` for a local `mix phx.server`). It
does not compress. With `--domain playground.localhost:PORT --usercontent
usercontent.localhost:PORT` it answers `playground.json` with the two
domains, whatever the build says, and the usercontent domain's hosts as
production does (`/bridge.html` and `/sw.js` from `target/site/_usercontent/`,
`/bridge.json` naming the domain, nothing else): browsers resolve
`*.localhost` to this machine, and with two labels each is a site of its
own (Chromium takes `localhost` for a top-level domain). `--bridge DOMAIN`
serves a second usercontent domain the same way. `--https-bridge DOMAIN`
serves a third one over https on DOMAIN's port, with a self-signed
certificate that openssl makes in `target/serve-tls/`. `--embedders "ORIGIN
…"` names the origins the services answer besides the apex (the
backend's allowlist's stand-in), and `--embedder-host HOST
--embedder-root DIR` serves a test embedder's page there, cross-origin
isolated, with the site's packages as its install and at their published
paths ([api.md](api.md#tests)). The services answer the apex's host and
the embedder's origin (CORS), and never a usercontent host, and
`--immutable` sends the packages' files `immutable`, as production does
(for measuring with a warm cache).
