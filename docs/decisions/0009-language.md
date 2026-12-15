# 0009 — Language

The frame and the admin UI ship in **Norwegian Nynorsk** (`nn`) first. All strings go through a
typed message catalog (`packages/shared/i18n`), so more languages can be added later. Dates are formatted
with `Intl` in `nn-NO`.
