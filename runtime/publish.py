"""Publish the site's packages to npm (docs/packages.md, Publishing):

    python3 -I runtime/publish.py             # what it would publish
    python3 -I runtime/publish.py --publish   # publish (npm's credentials)
    python3 -I runtime/publish.py --publish --stage   # stage them; publish on approval (CI)
    python3 -I runtime/publish.py --publish --provenance   # with an OIDC token (GitHub Actions)

It reads the packages a build laid out (target/site/npm/@elixir-playground/
NAME@VERSION+ID/, runtime/build.py) and leaves out the playground's own
("private": phoenix-template, tailscale). For each, in dependency order:

- its digest: the package's files that npm publishes (its `files`) with
  its version set aside (package.json and a descriptor's index.js name it),
  so the same files make the same digest whatever version they are
  published at;
- the registry's latest version, and the digest that version recorded
  (package.json's playgroundDigest);
- unpublished: its own version (the repository's, 1.0.0); the same digest:
  nothing; another: the next patch after the latest, or the repository's
  version if its major or minor is newer.

Each one to publish is staged in target/publish/NAME/ with that version (in
package.json, and in a descriptor's index.js, whose base names it too) and
published from there with `npm publish --access public`. Its dependencies
name ranges of majors (^1.0.0), so a patch of one needs no new version of
another.
"""
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "target", "site", "npm", "@elixir-playground")
STAGE = os.path.join(ROOT, "target", "publish")
SCOPE = "@elixir-playground"
# Set aside while digesting: no published version is this one.
PLACEHOLDER = "0.0.0-digest"
# Where a descriptor's index.js has its descriptor, a JSON object
# (build.py descriptor_module): after `export default `, or after
# `const descriptor = ` when it exports the package's plugin beside it.
DESCRIPTOR = re.compile(r"^(?:export default|const descriptor =) (?=\{)", re.M)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build import tree_digest  # noqa: E402


def laid():
    """The site's packages to publish, by name: their directories."""
    out = {}
    for entry in sorted(os.listdir(SITE)):
        directory = os.path.join(SITE, entry)
        with open(os.path.join(directory, "package.json")) as f:
            package = json.load(f)
        if not package.get("private"):
            out[package["name"]] = (directory, package)
    return out


def order(packages):
    """Dependencies first: a package after those it depends or peer-depends on."""
    done, out = set(), []

    def visit(name):
        if name in done or name not in packages:
            return
        done.add(name)
        package = packages[name][1]
        for dependency in {**package.get("dependencies", {}), **package.get("peerDependencies", {})}:
            visit(dependency)
        out.append(name)

    for name in sorted(packages):
        visit(name)
    return out


def descriptor(text):
    """The descriptor in an index.js build.py wrote, and where its JSON
    starts and ends; None when it has none, or more than one."""
    found = list(DESCRIPTOR.finditer(text))
    if len(found) != 1:
        return None
    try:
        value, end = json.JSONDecoder().raw_decode(text, found[0].end())
    except ValueError:
        return None
    if not isinstance(value, dict):
        return None
    return value, found[0].end(), end


def set_version(directory, package, version):
    """The staged package at `version`: package.json, and a descriptor's
    index.js (its version and base). A package with a `playground` field
    and an index.js is a descriptor: one whose descriptor is not found
    stops the publishing, as it would name another version's files."""
    with open(os.path.join(directory, "package.json"), "w") as f:
        json.dump({**package, "version": version}, f, indent=2)
        f.write("\n")
    index = os.path.join(directory, "index.js")
    if "playground" not in package or not os.path.exists(index):
        return
    with open(index) as f:
        text = f.read()
    found = descriptor(text)
    if not found:
        sys.exit(f"{package['name']}: no descriptor in its index.js to set the version of "
                 "(runtime/build.py descriptor_module writes it)")
    described, start, end = found
    described = {**described, "version": version, "base": f"/npm/{package['name']}@{version}/"}
    with open(index, "w") as f:
        f.write(text[:start] + json.dumps(described, indent=1) + text[end:])


def stage(name, directory, package):
    """A copy of the package to publish from, and its digest: what npm
    publishes of it, package.json and what its `files` names (not the
    elixir package's versions/, the layer the site's build made)."""
    target = os.path.join(STAGE, name.split("/")[1])
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(directory, target)
    if "files" in package:
        for entry in os.listdir(target):
            if entry != "package.json" and entry not in package["files"]:
                path = os.path.join(target, entry)
                shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    package = {key: value for key, value in package.items() if key != "playgroundDigest"}
    set_version(target, package, PLACEHOLDER)
    return target, package, tree_digest(target)


def registry(name):
    """The registry's latest version of `name` and the digest it recorded,
    or (None, None) when it has none."""
    found = subprocess.run(["npm", "view", f"{name}@latest", "version", "playgroundDigest", "--json"],
                           capture_output=True, text=True)
    if found.returncode != 0:
        if "E404" in found.stderr or "404" in found.stderr:
            return None, None
        sys.exit(f"npm view {name}: {found.stderr.strip()}")
    return viewed(json.loads(found.stdout or "{}"))


def viewed(data):
    """`npm view NAME@latest version playgroundDigest --json`'s answer:
    npm 11 gives the fields as an object (or the version alone, when the
    digest is missing), npm 12 a list of them, one per version matched."""
    if isinstance(data, list):
        data = data[-1] if data else {}
    if isinstance(data, str):
        return data, None
    return data.get("version"), data.get("playgroundDigest")


def parse(version):
    return tuple(int(part) for part in version.split("-")[0].split(".")[:3])


def next_version(ours, latest):
    """The version to publish at: ours unless the registry has it or a newer
    one of the same major and minor, then the next patch after the latest."""
    if latest is None or parse(ours)[:2] > parse(latest)[:2]:
        return ours
    major, minor, patch = parse(latest)
    return f"{major}.{minor}.{patch + 1}"


def main():
    publish = "--publish" in sys.argv[1:]
    # npm's provenance statement, from CI's OIDC token (trusted publishing).
    provenance = ["--provenance"] if "--provenance" in sys.argv[1:] else []
    # npm's staged publishing: a version waits on the registry until a
    # maintainer approves it with 2FA (`npm stage approve`, or npmjs.com).
    staged = "--stage" in sys.argv[1:]
    command = ["npm", "stage", "publish", "."] if staged else ["npm", "publish"]
    packages = laid()
    plan = []
    for name in order(packages):
        directory, package = packages[name]
        target, package, digest = stage(name, directory, package)
        latest, recorded = registry(name)
        if recorded == digest:
            print(f"{name}: {latest}, unchanged")
            shutil.rmtree(target)
            continue
        version = next_version(package["version"], latest)
        set_version(target, {**package, "playgroundDigest": digest}, version)
        plan.append((name, version, target))
        print(f"{name}: {latest or 'unpublished'} → {version} ({digest})")
    if not publish:
        print(f"{len(plan)} to publish; staged in {STAGE} (--publish to publish them)")
        return
    for name, version, target in plan:
        subprocess.run([*command, "--access", "public", *provenance], cwd=target, check=True)
        print(f"{name}@{version}: {'staged, awaiting approval' if staged else 'published'}")


if __name__ == "__main__":
    main()
