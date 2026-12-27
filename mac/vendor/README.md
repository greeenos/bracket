# Lighter's signer library

`lighter-signer-darwin-arm64.dylib` signs Lighter transactions with an API key. It is Lighter's own build (from
[lighter-go](https://github.com/elliottech/lighter-go)), copied unchanged from
[lighter-python](https://github.com/elliottech/lighter-python) 1.3.2 (commit 0b35ac7, 2026-12-08), `lighter/signers/`.

SHA-256: `e2eff576ae66ce9e0cf31d15d50a8839f323dc84c8af238c2aa7ac334d90d9b0`

Bracket declares only the functions it uses in `mac/signer.h`. Licence: `LICENSE-lighter-python` (Apache 2.0).
To update: copy the new file from a newer lighter-python, compare `mac/signer.h` with its `.h`, run the self-check.
