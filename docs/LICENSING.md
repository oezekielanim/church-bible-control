# Bible translation licensing

**Read this before adding a translation.**

Bible text is copyrighted work. Most modern translations — NIV, NKJV, ESV, NLT,
and the Akuapem Twi Bible among them — are owned by publishers and Bible
societies who license their use. Putting a translation on a public livestream is
a public performance and a distribution, and it is governed by that licence.

This document is written to help your media team do the right thing. **It is not
legal advice.** When in doubt, write to the rights holder — they answer, and
churches are exactly who they expect to hear from.

---

## What this plugin does and does not ship

**Ships with the plugin:** the King James Version only, because it is public
domain.

**Never ships with the plugin:** any copyrighted translation, in any format,
under any circumstance. There is no hidden download, no bundled Twi text, no
"community" mirror. If Bible Control could fetch it for you, we would be
distributing it, and we are not entitled to.

**Your church supplies everything else**, by one of two routes:

1. **Import a file your church legally owns.**
2. **Connect an API your church is licensed to use.**

Both routes keep the licence relationship where it belongs: between your church
and the rights holder.

---

## Public domain — safe to use freely

| Translation | Status |
|---|---|
| King James Version (KJV) | Public domain worldwide, with one caveat below |
| American Standard Version (ASV), 1901 | Public domain |
| World English Bible (WEB) | Placed in the public domain |
| Young's Literal Translation | Public domain |
| Darby Bible | Public domain |

**The KJV caveat.** In the **United Kingdom** the KJV is under perpetual Crown
copyright, administered by Cambridge University Press under Letters Patent.
In practice, reproduction for worship is permitted, and CUP publishes the terms.
Everywhere else the KJV is straightforwardly public domain. A Ghanaian church
streaming the KJV is fine.

---

## Licensed translations

### NIV, NKJV, NLT and similar

Owned by publishers (Biblica, Thomas Nelson, Tyndale). Most permit a limited
quotation allowance in worship without a separate licence — commonly a few
hundred verses, not amounting to a complete book, with an attribution line
displayed. A weekly livestream showing a few verses per service is usually
comfortably inside that.

To use one in Bible Control:

* **Bible Library → Add API version**, choose the preset, enter your API key.
* Or obtain a data file under a licence that permits your church to hold a copy,
  then **Import Bible file…**.

Put the publisher's required notice in the **Copyright / attribution** field on
import. It is stored with the translation and shown in **Library → ⓘ**.

### ESV

Crossway operates a free API for many non-commercial uses, including churches.
Apply at [api.esv.org](https://api.esv.org). Bible Control has a built-in ESV
provider — choose the **Crossway ESV API** preset.

Crossway's terms require the ESV copyright notice to be displayed. Add it to the
attribution field, and consider enabling the translation label on the display
(**Settings → Display → Show the translation name**).

### API.Bible

[scripture.api.bible](https://scripture.api.bible) hosts many translations,
including a number of African-language Bibles, on behalf of their rights
holders. Access to each Bible is granted per key. Register, request the
translations your church needs, and enter the key plus the Bible id.

Requesting access is how you obtain permission. Do not assume a key that works
for one translation entitles you to another.

---

## Akuapem Twi

Covered in its own guide: **[AKUAPEM-TWI.md](AKUAPEM-TWI.md)**.

Short version: the Akuapem Twi Bible (*Twerɛ Kronkron*) is published by the
**Bible Society of Ghana**, and it is in copyright. Bible Control supports it as
a first-class translation — Twi book names, correct Unicode, ASCII-typeable
search — but your church supplies the text.

---

## A practical checklist

Before you put a translation on stream:

1. **Do we own a legal copy, or hold a licence or API key?**
   A file downloaded from an unofficial Bible-module site is not a licence.
2. **What does the licence require us to display?**
   Most want an attribution line. Bible Control can show the translation name on
   screen, and stores the full notice with the translation.
3. **How much are we showing?**
   A few verses per service is normal quotation. Streaming whole chapters, every
   week, is closer to distributing the translation.
4. **Is the stream recorded and left online?**
   Some licences treat a permanent archive differently from a live broadcast.
   Worth one email to check.
5. **Are we selling access, or is it free to view?**
   Non-commercial worship terms usually do not cover paid or monetised content.

---

## When you cannot get a licence

Use a public-domain translation for the on-screen text. Nothing stops the
preacher reading from any translation they like — the licensing question is
about what you *display and distribute*, not what is read aloud.

The KJV ships with the plugin and works offline immediately.

---

## The licence field

Every translation in the library records how you obtained it:

| Value | Meaning |
|---|---|
| **Public domain** | No restrictions |
| **Our church owns a legal copy** | Imported from a file you are entitled to hold |
| **Licensed to our church** | Covered by a licence or API agreement |
| **Not stated** | Nobody has recorded the status — resolve this |

Bible Control never guesses this for you. An import always defaults to *Not
stated* until an administrator says otherwise, deliberately: a false "public
domain" label is worse than an honest unknown.

---

## Contacts

| Rights holder | For |
|---|---|
| Bible Society of Ghana | Akuapem Twi, Asante Twi, Ga, Ewe, Fante, Dagbani |
| Biblica | NIV |
| HarperCollins Christian Publishing | NKJV, NASB |
| Crossway | ESV — [api.esv.org](https://api.esv.org) |
| Tyndale House | NLT |
| Cambridge University Press | KJV within the UK |
| American Bible Society / API.Bible | Many translations — [scripture.api.bible](https://scripture.api.bible) |

---

## The plugin's own licence

The Bible Control source code is MIT-licensed and free to use, modify and
redistribute. **That licence covers the software only.** It grants no rights
whatsoever to any Bible text you load into it.
