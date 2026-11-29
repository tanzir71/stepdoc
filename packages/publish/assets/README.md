# Original published-view assets

Original SVGs from Figma **StepDoc - Scribe**, page **StepDoc v2**. No paths were redrawn. `src/browser-assets.ts` loads these bundled files; `src/index.ts` embeds them as raster-independent image data URLs with their intrinsic dimensions. `src/styles.ts` switches the search icon at the mobile breakpoint. No temporary Figma URL is used at runtime.

| File | Reference slot | Root / rendered size | Figma source |
|---|---|---|---|
| search.svg | P01 header / P04 library search | 14×14 | P01 27:6962; asset 159ac, exact existing UI asset |
| search-mobile.svg | P05 header | 18×18 | P05 29:7444; asset 2e665 |
| github.svg | Header source link | 18×18 | P01 27:6970; asset be5dc |
| print.svg | Print / PDF | 14×14 | P01 27:7016; asset 21774 |
| bot.svg | For agents heading | 16×16 | P01 27:7357; asset 5e0ed, exact existing UI asset |
| file.svg | Companion files / code headers | 14×14 | P01 27:7364; asset 097a7 |
| copy.svg | Code clipboard buttons | 14×14 | P01 27:7368; asset 97bce |
| prompt.svg | Copy agent prompt | 14×14 | P01 27:7395; asset f245e |
| book.svg | Collection heading | 16×16 | P04 Icon/book; asset 900e7 |
| check.svg | Saved replay passed | 14×14 | P04 Icon/check; asset f81bc |
| x.svg | Other saved replay status | 14×14 | P04 Icon/x; asset 64d2b |

Downloaded with `curl -L` from the asset URLs returned by Figma design context on 2026-11-30. The P01 assets came from `/api/mcp/asset/09d73634-d776-4a5f-9897-f115056ecca2/`, P04 from `/api/mcp/asset/cc8bbe5e-0455-44c6-8b40-198ae58573cd/`, and P05 from `/api/mcp/asset/29cbcfc8-9721-4d7d-a60a-c02399f780a3/`. Shared fonts and their original SIL license are reused from `packages/ui/assets/fonts`.

The fictional Ledgerly screenshots are guide data provided by the existing local fixture, not static product assets. Every captured guide supplies its own client-flattened and redacted images.
