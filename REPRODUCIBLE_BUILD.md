# Reproducible build

You can build `takara-hako-public.html` from source and get exactly the same bytes as the published file. If the SHA-256 matches, the file came from this source code. You do not have to trust the author or the download site.

## Expected result

Release `v1.0.1`:

```text
1f64b4eb9174a58d17f2253f625a083ba1308609fafe614d47446f16c3cbaa0a  takara-hako-public.html
8b07a2dc0b07b9cd0cfac2c563fd7084a64a4f66b000ad3535b9d83167e9f8fc  takara-hako.html
```

`takara-hako-public.html` is the app for general use. `takara-hako.html` is the developer interface, in Japanese only, built from the same engine.

## Steps

You need Git and Node.js 26.14.0, which includes npm.

```sh
git clone https://github.com/Ra1cho/Takara-Hako.git
cd Takara-Hako
git checkout v1.0.1
npm ci
npm run build:public
npm run build
```

The files are written to `dist/`, and each build prints the SHA-256. To check it separately:

| System | Command |
|---|---|
| Windows (PowerShell) | `Get-FileHash dist\takara-hako-public.html -Algorithm SHA256` |
| macOS | `shasum -a 256 dist/takara-hako-public.html` |
| Linux | `sha256sum dist/takara-hako-public.html` |

`npm run build:public` also creates `takara-hako-public.test.html`. It is for automated tests, shows "TEST BUILD" at the top, and is not part of the release.

## Why the result is the same everywhere

- **Dependencies are locked.** `package-lock.json` records the version and hash of every package. Use `npm ci`, not `npm install`, which may change them.
- **Line endings are fixed.** `.gitattributes` makes Git use LF on every system. The page templates are copied into the output, so a CRLF checkout would change the hash.
- **Nothing variable is embedded.** The build script adds no date, path or machine name.

The build is [`scripts/build-single-html.mjs`](scripts/build-single-html.mjs). It bundles the TypeScript with esbuild and inserts the result into an HTML template. The output is minified. To review the behavior, read `src/`, then confirm that it builds to the same hash.

## If the hash does not match

1. Check that `git status` shows no changes and that you are on the tag `v1.0.1`.
2. Check that the templates use LF. `git ls-files --eol src` should show `w/lf` on every line.
3. Delete `node_modules` and run `npm ci` again.
4. Try the Node.js version listed above.

If it still differs, please [open an issue](https://github.com/Ra1cho/Takara-Hako/issues) with your operating system, your Node.js version and both hashes. If a **downloaded** file does not match the published hash, do not enter your 24 words into it, and report it as described in [SECURITY.md](SECURITY.md).
