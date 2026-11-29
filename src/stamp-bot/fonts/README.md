# Fonts

Heebo and Frank Ruhl Libre, static weights (Regular / Bold / Black), Hebrew + Latin, from Google Fonts.
Rubik-Cyrillic, the Cyrillic subset of Rubik (Regular / Bold / Black = 400 / 700 / 900), copied as is from the npm
package `@fontsource/rubik` 5.3.0 (`files/rubik-cyrillic-<weight>-normal.woff`): the fallback for the letters the two
families have no glyph for. It is used in both families, so a Cyrillic word in a serif stamp is set in Rubik.
All three are licensed under the SIL Open Font License 1.1 - https://openfontlicense.org

`glyphs.ts` reads these files and draws the stamp text as outlines (opentype.js reads TTF and WOFF, not WOFF2).
To add a font: drop `<Name>-Regular.ttf`, `<Name>-Bold.ttf`, `<Name>-Black.ttf` here and add it to `FILES` in `glyphs.ts`, to `Family` in `kinds.ts` and to `font` in `spec.ts` and `prompt.ts`.
Arabic is not drawn even though Rubik has an Arabic subset: its letters join and run right to left of their own, which
the drawer does not do. `glyphs.ts` `unprintable()` reports it.
