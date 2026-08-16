# Akuapem Twi

The Akuapem Twi Bible — *Twerɛ Kronkron* — is a first-class translation in Bible
Control. Everything works the same as it does for English: search, autocomplete,
book and chapter dropdowns, previous/next, templates, history, sermon lists.

What is different is that **the text is copyrighted**, so your church supplies
it. This guide covers how, and what Bible Control does to make Twi work
properly once it is installed.

---

## Licensing, plainly

The Akuapem Twi Bible is published by the **Bible Society of Ghana**, and it is
in copyright. It is not public domain and it is not bundled with this plugin.

That is not a technical limitation we are working around — it is the correct
outcome. Shipping it would be redistributing someone else's work.

**Three legitimate routes:**

1. **A Bible module your church legally owns.** If your church has purchased or
   been granted a digital Akuapem Twi Bible, import the file.
2. **An API your church is licensed for.** If your API.Bible account has been
   granted an Akuapem Twi Bible, connect it with your key.
3. **Ask the Bible Society of Ghana.** They license text for church use,
   including broadcast, and churches are exactly who they expect to hear from.
   Explain that it is for projecting scripture during services and on a
   livestream, and ask what they need from you.

If none of those is available yet, use the bundled KJV on screen while the
preacher reads in Twi. That is lawful, and it is what many churches already do.

See [LICENSING.md](LICENSING.md) for the wider picture.

---

## Importing a Twi Bible

**Bible Library → Import Bible file…**

Bible Control reads every format Ghanaian-language Bibles normally ship in:

| Format | Typical extension | Notes |
|---|---|---|
| MySword | `.bbl.mybible` | SQLite; `Bible` table, books numbered 1–66 |
| MyBible.zone | `.SQLite3`, `.db` | SQLite; `verses` table, MyBible numbering |
| e-Sword | `.bblx` | SQLite, same shape as MySword |
| Zefania | `.xml` | Book names carried in `bname` |
| OSIS | `.xml` | Container or milestone verses both handled |
| USX | `.usx` | A single file, or a folder of one file per book |
| JSON | `.json` | Five different shapes recognised automatically |

You get a report before anything is installed:

```
File check
┌──────────┬──────────┬────────────┬────────┐
│  31,102  │    66    │   1,189    │ SQLITE │
│  Verses  │  Books   │  Chapters  │ Format │
└──────────┴──────────┴────────────┴────────┘
✓ Twi characters (ɛ, ɔ) detected and will be indexed for ASCII search.
✓ No problems found.
```

Then fill in the details. Suggested values are pre-filled from the file:

| Field | Suggested |
|---|---|
| Name | `Akuapem Twi Bible` |
| Abbreviation | `TWI` |
| Identifier | `twi-akuapem` |
| Language code | `tw` |
| Language name | `Akuapem Twi` |
| Licence | *Our church owns a legal copy* |
| Copyright | e.g. `© Bible Society of Ghana. Used by permission.` |

Bible Control detects Twi automatically — if the text contains `ɛ` or `ɔ`, or
the file's metadata mentions Twi, Akuapem, Asante, Akan or Fante, the language
fields are filled in for you.

Press **Install**. A full Bible imports in about a second and works offline
from then on.

---

## What Bible Control does for Twi

### Correct Unicode, end to end

Twi uses two letters that are **not** in ASCII and are **not** accented
variants of anything: `ɛ` (U+025B, open e) and `ɔ` (U+0254, open o).

Every verse is normalised to **NFC** on import, so text stored as `ɛ́` in
decomposed form and text stored precomposed compare and render identically. The
display, the dock, the preview and the phone remote all carry `lang="tw"`, and
scripture is written to the DOM as text, never as markup.

### Search by typing plain ASCII

This is the part that matters on a Sunday. Nobody is hunting for `ɔ` on a UK
keyboard mid-service.

Bible Control indexes a **folded** copy of every verse alongside the original:

| Stored and displayed | Indexed for search |
|---|---|
| `Onyankopɔn` | `onyankopon` |
| `Mmebusɛm` | `mmebusem` |
| `Ɔdɔ` | `odo` |
| `ɛ́yɛ` | `eye` |

Type `onyankopon` and you match `Onyankopɔn`. Type `Onyankopɔn` and you match it
too. The folded copy exists only inside the search index — what you see and
what goes on stream is always the true Twi text.

SQLite's own `remove_diacritics` option cannot do this, because `ɛ` and `ɔ` are
distinct letters rather than accented ones. Hence the second column.

### Twi book names, both directions

Once a Twi module is installed, its own book names take over the dropdowns and
the on-screen reference:

```
Bible Version:  Akuapem Twi
Book:           Yohane ▼
Chapter:        3 ▼
Verse:          16
```

and the display reads **Yohane 3:16**.

Meanwhile the **search box accepts either language**. All of these find the same
verse:

| You type | Resolves to |
|---|---|
| `John 3:16` | Yohane 3:16 |
| `Yohane 3:16` | Yohane 3:16 |
| `yohane 3:16` | Yohane 3:16 |
| `Joh 3:16` | Yohane 3:16 |
| `Yoh 3:16` | Yohane 3:16 |

That works because book identity is stored canonically (`JHN`), never as a name.
Switching an English passage to Twi — or back — keeps the passage and changes
only the words.

The built-in mapping:

| English | Twi | English | Twi |
|---|---|---|---|
| Genesis | Genesis | Matthew | Mateo |
| Exodus | Exodus | Mark | Marko |
| Numbers | Numeri | Luke | Luka |
| Deuteronomy | Deuteronomium | John | Yohane |
| Joshua | Yosua | Acts | Asomafo Nnwuma |
| Judges | Atemmufo | Romans | Romafo |
| 1/2 Samuel | Samuel I / II | 1/2 Corinthians | Korintofo I / II |
| 1/2 Kings | Ahene I / II | Galatians | Galatifo |
| 1/2 Chronicles | Beresosɛm I / II | Ephesians | Efesofo |
| Job | Hiob | Philippians | Filipifo |
| Psalms | Nnwom | Colossians | Kolosefo |
| Proverbs | Mmebusɛm | 1/2 Thessalonians | Tesalonikafo I / II |
| Ecclesiastes | Ɔsɛnkafo | 1/2 Timothy | Timoteo I / II |
| Isaiah | Yesaia | Hebrews | Hebrifo |
| Jeremiah | Yeremia | James | Yakobo |
| Lamentations | Kwadwom | 1/2 Peter | Petro I / II |
| Ezekiel | Hesekiel | 1/2/3 John | Yohane I / II / III |
| Zechariah | Sakaria | Jude | Yuda |
| Malachi | Malaki | Revelation | Adiyisɛm |

Editions differ. **Names carried inside your imported file always win** — if
your module says `Yohane`, that is what is used, whatever this table says. The
built-in names are a fallback and a set of search aliases.

Every name is also matched in ASCII-folded form, so `Mmebusem`, `Adiyisem` and
`Osenkafo` all resolve.

---

## Choosing a font

The single most common problem: `ɛ` and `ɔ` render as boxes because the chosen
font has no glyph for them. They live in Latin Extended-B / IPA Extensions,
which many display fonts skip.

**Fonts that cover Twi well:**

| Font | Where from |
|---|---|
| Noto Sans / Noto Serif | Google Fonts, free |
| Charis SIL | SIL, free, designed for African orthographies |
| Gentium Plus | SIL, free |
| Andika | SIL, free, very legible on screen |
| Segoe UI | Built into Windows |
| Arial, Times New Roman | Built into Windows and macOS |
| DejaVu Sans | Built into most Linux systems |

Set it in **Settings → Display → Edit style → Font family**. The default stack
already lists Noto Sans, so installing Noto is often enough.

To use a font the machine does not have, upload the file:
**Settings → Display → Edit style → Custom font file**, then set **Custom font
name** to the family name inside it. The display loads it with the Font Loading
API and re-fits the text once it is ready, so the panel does not reflow on air.

**Check it before Sunday.** Put `Yohane 3:16` on screen and look at the
`ɔ` in `Onyankopɔn`.

---

## Line wrapping

Twi builds long compound words, and a long word in a narrow lower third can
overflow. Bible Control handles this in three ways:

* Words break rather than overflow the safe area.
* **Hyphenation is off** — there is no Twi hyphenation dictionary, and a wrong
  break reads as a spelling mistake on screen.
* **Auto-fit** shrinks the type until the passage fits, down to a floor you set
  (**Smallest allowed size**, default 22px).

For Twi, the Full Screen template usually reads better than a lower third for
anything longer than a single verse.

---

## Running an English/Twi service

Three approaches that work well:

**Switch translation live.** Load the passage, press the **⇄** button beside the
version selector. The same verse re-renders in the other translation
instantly — the passage is kept, only the words change. This works while
scripture is on air.

**Prepare a bilingual sermon list.** In the Sermon tab each entry can carry its
own translation, so you can queue:

```
1. John 3:16          KJV
2. Yohane 3:16        TWI
3. Romans 8:28        KJV
4. Romafo 8:28        TWI
```

Click down the list as the preacher moves between languages.

**Two outputs.** Enable the projector output with its own template
(**Settings → Outputs**) and point it at a Twi-styled full-screen display for
the hall, while the stream carries the English lower third.

---

## Other Ghanaian languages

The same machinery covers them. The folding table already handles the extra
letters used by Ewe, Ga, Dagbani and Fante — `ŋ`, `ɖ`, `ƒ`, `ɣ`, `ʋ`, `ɩ`, `ʊ` —
so ASCII search works for those too.

Book-name mapping is built in for Twi only. For another language, the names in
your imported file are used automatically and become searchable as soon as it
is installed, which is usually all you need.

If you would like a language's names built in, the table is
[`server/bible/books.js`](../server/bible/books.js) — one `twi:` field per book,
plus a `twiAbbr` list of alternate spellings.
