# three.js, vendored

The race's 3D view (`public/js/race/render3d.js` and the modules beside it) is drawn with
[three.js](https://threejs.org/). It is copied here so that the game needs no network but its
own, no package manager and no build step: the browser loads these files from the game's own
server like any other.

| | |
|---|---|
| Release | `three` 0.184.0 (r184), published 16 April 2026 |
| Taken from | `https://registry.npmjs.org/three/-/three-0.184.0.tgz`, files `package/build/three.module.min.js`, `package/build/three.core.min.js` and `package/LICENSE` |
| Package integrity | `sha512-wtTRjG92pM5eUg/KuUnHsqSAlPM296brTOcLgMRqEeylYTh/CdtvKUvCyyCQTzFuStieWxvZb8mVTMvdPyUpxg==` (worked out from the downloaded package; equal to `dist.integrity` in the registry's record of the release) |
| Licence | MIT: see `LICENSE` in this folder |
| Changes | None. The files are byte for byte those of the release. |

| File | Bytes | SHA-256 |
|---|---|---|
| `three.module.min.js` | 364998 | `36a60b0120335f89a80a0dab70292292b0ec414b3d05e83cd09a3ea428c6712a` |
| `three.core.min.js` | 384222 | `6486aa0d719cfa87ec88dc47223b59b1fb8417a1a407fc0e52467c943e2f8cc9` |
| `LICENSE` | 1081 | `8b378ebe60e2fe500158cb0ac71cb5e8b7d92953c2abcc63a0eb90499653b5bc` |

`tests/picture.test.js` checks the files against this table, so a changed or half-copied file
fails the tests.

Only the core is here. The game uses none of three.js's add-ons: its post-processing (bloom,
light shafts, grading), its planar reflection and its geometry merging are its own code in
`public/js/race/`.

## Why this release

0.184.0 is the newest release that ships minified ES modules (later releases ship only the
unminified build, about three times the size), and it had been published for eight months when
it was taken. To move to a newer release: download its package from the registry, check its
integrity against the registry's record, copy the same three files over these, update the two
tables, and run `npm test` (the Chrome tests draw the view and read pixels back).
