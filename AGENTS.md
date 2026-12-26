# AGENTS.md

Guidance for anyone (people or coding assistants) working on Speeder.

If `docs/notes/AGENTS.md` exists, read it first: it holds the maintainer's
local working notes. It is not part of this repository, so most clones won't
have it.

## What this is

Speeder is a Firefox WebExtension (Manifest V2, Firefox 140+) that adds a speed
controller and keyboard shortcuts to HTML5 video and audio on any site. It
descends from Video Speed Controller. Everything runs in the browser and the
extension has no build step: the files in `extension/` are what ships. It
doesn't use the network today. That isn't a rule, but a change that adds a
request also updates `docs/privacy.md` with what is sent and where.

## Build, run and test

```sh
npm ci                     # dev dependencies (vitest, jsdom, lucide-static, marked)
npm test                   # unit and integration tests (Vitest + jsdom)
npx --yes web-ext@10.6.0 lint --source-dir extension
```

- Run it: load `extension/` as a temporary add-on from `about:debugging`, or
  `npx web-ext run --source-dir extension`.
- `npm run build:site` builds the website into `_site/` and fails on a broken
  link, heading or picture.
- `npm run build:lucide` regenerates the bundled Lucide icons in
  `extension/options/vendor/` after a `lucide-static` upgrade.
- `npm run test:browser` is an opt-in Selenium harness that drives a real
  Firefox (see `tests/browser/README.md`). It needs Python, Firefox and ffmpeg,
  takes several minutes, and doesn't run in CI. Use it for changes to
  fullscreen, playback, shadow DOM or challenge-page handling.

CI (`.github/workflows/deploy.yml`) runs `npm test` and `web-ext lint` on every
pull request and on pushes to `dev`. Both must pass.

## Layout

```
extension/
  manifest.json        content-script order, permissions, gecko id
  content/inject.js    the content script: finds media, mounts the controller,
                       handles shortcuts, site rules and fullscreen (largest file)
  content/shadow-bridge.js  page-world helper for closed shadow roots
  content/*.css        controller styles (inject.css on the page, shadow.css
                       inside the controller's shadow root)
  shared/              plain scripts loaded before inject.js and by the
                       options/popup pages; they attach to globals such as
                       `SpeederShared` (no modules, no bundler)
    settings-core.js   settings schema, defaults, storage.sync chunking
    site-rules.js      per-site rule matching and overrides
    key-bindings.js    shortcut parsing and matching
    frame-stepper.js   frame-by-frame stepping
  background/          background script (toolbar icon, per-tab pause, messaging)
  options/             options page, import/export, bundled Lucide icons
  popup/               toolbar popup
scripts/               release scripts (maintainer only) and the website builder
docs/                  the guides and the privacy page, in Markdown
website/               home page, styles and pictures of the website
tests/                 Vitest specs; helpers/ loads extension files into jsdom
tests/browser/         opt-in real-Firefox harness and fixtures
```

Shared scripts load in the order listed under `content_scripts` in
`manifest.json`. A new shared file must be added there and to the matching
`evaluateScript` calls in the tests (see `bootInject` in
`tests/inject.spec.js`).

## Code conventions

- Plain browser JavaScript in IIFEs or top-level functions, mostly `var`, with
  no transpiler. Keep it loadable as a classic script in Firefox 140.
- Prettier settings are in `.prettierrc` (2 spaces, 80 columns, double quotes,
  no trailing commas). `.pre-commit-config.yaml` runs Prettier and whitespace
  checks if you use pre-commit.
- Speeder runs on every page, so the page comes first. Don't change a site's
  layout or page-visible APIs unless you need to, restore anything you change,
  and keep work in key and scroll handlers cheap. Many fixes in the history
  exist because a site broke when an ancestor's `position`, `isolation` or
  stacking context changed.
- Comments explain why something is done, especially site-specific workarounds:
  name the site and describe the layout or behaviour that needs the workaround.
- Every bug fix comes with a regression test. jsdom has no layout, so tests
  stub `getBoundingClientRect`, `offsetWidth`, `offsetParent` and similar on
  the elements involved, and set inline styles where a computed value matters
  (jsdom reports an empty computed `position` unless one is set). Check that a
  new test fails without the fix.
- Settings live in `storage.sync`. Keep old stored data readable: migrations
  and format markers live in `settings-core.js`, and its comments explain the
  compatibility rules.

## Website and guides

- <https://projects.joshpatra.me/Speeder/> is built by
  `scripts/build-site.mjs` and published by `.github/workflows/pages.yml` from
  `dev`. The guides' only source is `docs/`; `docs/README.md` is also their
  menu, and a new guide is listed there and un-ignored in `.gitignore`.
- The guides describe the version on addons.mozilla.org. Mark anything that
  is only on `dev` as "Not released yet", and drop those notes at release.
- A change to what Speeder stores, sends or can access updates
  `docs/privacy.md` in the same pull request.

## Branches, commits and pull requests

- Work on `dev` and open pull requests against `dev`. `beta` and `main` are
  release branches written only by the release scripts: `main` gets one
  squashed commit per stable release, so its history doesn't share commits with
  `dev`.
- Every commit subject follows Conventional Commits: `type(scope): summary`,
  e.g. `fix(content): …`, `feat(options): …`, `test(browser): …`. The type is
  one of `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`,
  `chore` or `revert`; the scope is optional. A breaking change gets `!` after
  the type or scope. The body says why the change is needed.
- Releases (`scripts/deploy-beta.sh`, `scripts/deploy-amo-stable.sh`) bump
  `manifest.json`, tag, and let CI sign and publish to addons.mozilla.org. Only
  the maintainer runs them. Don't bump the version in a pull request.

## Privacy and local settings

- Never commit secrets or machine-specific values: API keys, tokens, account
  IDs, device names, local hostnames or addresses, or paths that contain a
  username. Signing keys live in GitHub Actions secrets. Anything else local
  goes in environment variables or in `local` / `temp/`, which are git-ignored.
- Tests and fixtures use reserved example values: `example.com`, `example.org`
  or `.test` domains, `192.0.2.x` / `198.51.100.x` addresses, and invented
  names. Real, released song and video titles are fine.
- Commits are dated in UTC (`TZ=UTC git commit …`).
- Don't add AI attribution, `Co-Authored-By` trailers for tools, or links to
  assistant sessions in commits, code or comments.
- Assistant settings (`.claude/`, editor-local files) stay out of the repo.
  Ignore them through `.git/info/exclude` or your global gitignore.
