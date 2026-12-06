# LocalSend core (vendored)

An unmodified copy of `packages/core` from
[localsend/localsend](https://github.com/localsend/localsend) at
`2da80e7877490586e5352262a3d96b59279b2c2a`, licensed under Apache-2.0
(`LICENSE`). Readest's `src-tauri` and the koplugin's `localsend-bin` use it as
a path dependency.

It is vendored rather than used as a git dependency because cargo updates every
submodule of a git dependency, and upstream's only submodule is the whole
Flutter SDK (552 MB checked out, past MAX_PATH on Windows). Cargo skips a
submodule only when the dependency's own `.gitmodules` says `update = none`;
git config and environment variables don't change that.

To move to a newer upstream commit, replace everything here except this README:

```sh
rev=<upstream commit>
find packages/localsend-core -mindepth 1 ! -name README.md -delete
curl -sSL "https://codeload.github.com/localsend/localsend/tar.gz/$rev" |
  tar xz -C packages/localsend-core --strip-components=3 "localsend-$rev/packages/core"
curl -sSL "https://raw.githubusercontent.com/localsend/localsend/$rev/LICENSE" \
  -o packages/localsend-core/LICENSE
```

Then update the commit above and run `cargo update -p localsend` at the repo
root and in `apps/readest.koplugin/native/localsend-bin`. If that changed
`Cargo.lock`, make the same change in `Cargo.cef.lock` and refresh `cargoHash`
in `nix/package.nix`.
