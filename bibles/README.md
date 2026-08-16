# Bundled Bible data

Files here are **bundled with the plugin** and seeded into the library the first
time the service starts.

**Only public-domain translations belong in this folder.** Anything with a
rights holder is added by the church through Bible Library → Import, or through
a licensed API. See [../docs/LICENSING.md](../docs/LICENSING.md).

`.gitignore` excludes `*.db` — built databases live in the user's data
directory, not in the repository.

---

## What ships here

| File | Translation | Status |
|---|---|---|
| `kjv.json` | King James Version | Public domain (Crown copyright in the UK) |

Not in the repository until you build it:

```bash
npm run build-kjv
```

That fetches all 66 books from a public-domain source and writes `kjv.json`
(≈4 MB, 31,102 verses). Copy the file to another machine and it installs there
with no internet.

---

## The bundled format

`scripts/fetch-bible.js` writes Bible Control's compact JSON. It is the format
to use if you are converting a public-domain text yourself.

```json
{
  "id": "kjv",
  "name": "King James Version",
  "abbrev": "KJV",
  "language": "en",
  "languageName": "English",
  "licence": "public-domain",
  "copyright": "Public domain.",
  "attribution": "King James Version (1769). Public domain.",
  "books": [
    {
      "id": "JHN",
      "name": "John",
      "chapters": [
        ["In the beginning was the Word…", "The same was in the beginning…"],
        ["And the third day there was a marriage…"]
      ]
    }
  ]
}
```

* `id` — canonical book id (`GEN`…`REV`). See
  [`server/bible/books.js`](../server/bible/books.js).
* `name` — the book's name **in this translation**. A Twi Bible puts `Yohane`
  here, and it becomes the dropdown label, the on-screen reference, and a
  search alias immediately.
* `chapters` — an array per chapter, of verse strings in order. Positional, so
  index 0 is verse 1.

The importer also reads four other JSON shapes, plus SQLite, Zefania, OSIS and
USX. You do not have to convert anything to this format to import it — this is
simply what the bundled files use.

---

## Adding another public-domain translation

Add a source definition to `SOURCES` in
[`scripts/fetch-bible.js`](../scripts/fetch-bible.js), then add an entry to
`BUNDLED` in [`server/seed.js`](../server/seed.js) so it is seeded on first run.
The seeder already has entries prepared for the World English Bible (`web.json`)
and the American Standard Version (`asv.json`) — drop a correctly named file
here and it installs itself.

Genuinely public-domain candidates: ASV (1901), WEB, Young's Literal, Darby,
Douay-Rheims.

**Do not add a copyrighted translation here, even one that is easy to find
online.** Being downloadable is not the same as being licensed, and this folder
is redistributed with the plugin.

---

## Where installed Bibles actually live

Not here. Each installed translation becomes a self-contained SQLite database in
the user's data directory:

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\ChurchBibleControl\bibles\` |
| macOS | `~/Library/Application Support/ChurchBibleControl/bibles/` |
| Linux | `~/.local/share/church-bible-control/bibles/` |

One file per translation — `kjv.db`, `twi-akuapem.db` — holding the verses, the
book table, chapter bounds and a full-text index. Copy one to another machine
and it works there; delete one and the translation is gone.
