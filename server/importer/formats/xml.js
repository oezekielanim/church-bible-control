'use strict';
/**
 * XML Bible readers: Zefania, OSIS and USX (spec section 15).
 *
 * A dependency-free pull tokenizer is used rather than a full XML library.
 * These three formats are simple and regular, and a Bible file is trusted input
 * only after validation - keeping the parser small keeps the plugin's
 * dependency surface at zero, which matters for a plugin that ships to church
 * volunteers' machines.
 */

const { resolveBook } = require('../bookMap');
const { Errors } = require('../../core/errors');

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

function parseAttrs(source) {
  const attrs = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(source))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] !== undefined ? m[3] : m[4]);
  }
  return attrs;
}

/**
 * Walk an XML string, invoking handlers. Comments, CDATA, processing
 * instructions and DOCTYPEs are skipped.
 *
 * @param {string} xml
 * @param {{onOpen?:Function, onClose?:Function, onText?:Function}} handlers
 */
function walk(xml, { onOpen, onClose, onText }) {
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (onText && i < len) onText(decodeEntities(xml.slice(i)));
      break;
    }
    if (lt > i && onText) onText(decodeEntities(xml.slice(i, lt)));

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt);
      const body = xml.slice(lt + 9, end === -1 ? len : end);
      if (onText) onText(body);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt);
      i = end === -1 ? len : end + 1;
      continue;
    }

    const gt = xml.indexOf('>', lt);
    if (gt === -1) break;
    const inner = xml.slice(lt + 1, gt);

    if (inner[0] === '/') {
      if (onClose) onClose(inner.slice(1).trim().toLowerCase());
    } else {
      const selfClosing = inner.endsWith('/');
      const body = selfClosing ? inner.slice(0, -1) : inner;
      const spaceAt = body.search(/[\s]/);
      const name = (spaceAt === -1 ? body : body.slice(0, spaceAt)).trim().toLowerCase();
      const attrs = spaceAt === -1 ? {} : parseAttrs(body.slice(spaceAt));
      if (onOpen) onOpen(name, attrs, selfClosing);
      if (selfClosing && onClose) onClose(name);
    }
    i = gt + 1;
  }
}

/** Local name without a namespace prefix. */
const local = (name) => {
  const c = name.lastIndexOf(':');
  return c === -1 ? name : name.slice(c + 1);
};

// ---------------------------------------------------------------------------
// Format detection
// ---------------------------------------------------------------------------

function detect(xml) {
  const head = xml.slice(0, 4000).toLowerCase();
  if (head.includes('<usx')) return 'usx';
  if (head.includes('<osis') || head.includes('osistext')) return 'osis';
  if (head.includes('xmlbible') || head.includes('<biblebook') || head.includes('zefania')) return 'zefania';
  // Fall back on the distinctive element names further in.
  if (xml.includes('<VERS ') || xml.includes('<vers ')) return 'zefania';
  if (xml.includes('osisID')) return 'osis';
  return null;
}

function read(xml, { hintFormat = null, filename = 'file.xml' } = {}) {
  const format = hintFormat || detect(xml);
  switch (format) {
    case 'zefania':
      return readZefania(xml);
    case 'osis':
      return readOsis(xml);
    case 'usx':
      return readUsx(xml);
    default:
      throw Errors.unsupportedFile(filename, 'not recognisable as Zefania, OSIS or USX');
  }
}

// ---------------------------------------------------------------------------
// Zefania:  <BIBLEBOOK bnumber="43" bname="John"><CHAPTER cnumber="3"><VERS vnumber="16">
// ---------------------------------------------------------------------------

function readZefania(xml) {
  const rows = [];
  const bookNames = {};
  const meta = {};

  let bookId = null;
  let chapter = null;
  let verse = null;
  let buffer = '';
  let capturing = false;
  const infoStack = [];

  walk(xml, {
    onOpen(rawName, attrs, selfClosing) {
      const name = local(rawName);
      switch (name) {
        case 'xmlbible':
        case 'xmlbible2':
          if (attrs.biblename) meta.name = attrs.biblename;
          if (attrs.type) meta.type = attrs.type;
          break;
        case 'biblebook': {
          bookId = resolveBook(attrs.bnumber ?? attrs.bname ?? attrs.bsname, 'canonical');
          if (bookId && attrs.bname) bookNames[bookId] = attrs.bname.trim();
          chapter = null;
          break;
        }
        case 'chapter':
          chapter = Number(attrs.cnumber);
          break;
        case 'vers':
        case 'verse':
          verse = Number(attrs.vnumber ?? attrs.n ?? attrs.number);
          buffer = '';
          capturing = !selfClosing;
          break;
        // Footnote and study-note elements: their text must not join the verse.
        case 'note':
        case 'ns':
        case 'gram':
          capturing = false;
          break;
        case 'information':
          infoStack.push(name);
          break;
        default:
          if (infoStack.length) infoStack.push(name);
          break;
      }
    },
    onText(text) {
      if (infoStack.length > 1) {
        const key = infoStack[infoStack.length - 1];
        if (text.trim()) meta[key] = (meta[key] || '') + text.trim();
        return;
      }
      if (capturing) buffer += text;
    },
    onClose(rawName) {
      const name = local(rawName);
      if (name === 'vers' || name === 'verse') {
        if (bookId && Number.isInteger(chapter) && Number.isInteger(verse) && buffer.trim()) {
          rows.push({ bookId, chapter, verse, text: buffer });
        }
        capturing = false;
        buffer = '';
      } else if (name === 'note' || name === 'ns' || name === 'gram') {
        capturing = verse !== null;
      } else if (infoStack.length) {
        infoStack.pop();
      }
    },
  });

  return {
    rows,
    bookNames,
    meta: {
      name: meta.name || meta.title,
      abbrev: meta.identifier,
      language: meta.language,
      copyright: meta.rights || meta.publisher,
      description: meta.description,
      raw: meta,
    },
  };
}

// ---------------------------------------------------------------------------
// OSIS:  <verse osisID="John.3.16">  or milestones <verse sID="..."/>text<verse eID="..."/>
// ---------------------------------------------------------------------------

function readOsis(xml) {
  const rows = [];
  const bookNames = {};
  const meta = {};

  let current = null; // {bookId, chapter, verse, text}
  let suppress = 0; // depth of note/reference elements whose text we discard
  let inHeader = false;
  let headerKey = null;
  /**
   * OSIS has two verse encodings and they close differently:
   *   container  <verse osisID="John.3.16">text</verse>   - close ends the verse
   *   milestone  <verse sID="John.3.16"/>text<verse eID="John.3.16"/>
   *              - the opening tag is self-closing, and its synthetic close
   *                must NOT end the verse, or the text that follows is lost.
   */
  let verseIsMilestone = false;

  const flush = () => {
    if (current && current.text.trim()) {
      rows.push({ ...current, text: current.text });
    }
    current = null;
  };

  const startVerse = (osisId) => {
    // "John.3.16" or "John.3.16 John.3.17" (a verse spanning an original range)
    const first = String(osisId).trim().split(/\s+/)[0];
    const parts = first.split('.');
    if (parts.length < 3) return;
    const bookId = resolveBook(parts[0]);
    const chapter = Number(parts[1]);
    const verse = Number(parts[2]);
    if (!bookId || !Number.isInteger(chapter) || !Number.isInteger(verse)) return;
    current = { bookId, chapter, verse, text: '' };
  };

  walk(xml, {
    onOpen(rawName, attrs, selfClosing) {
      const name = local(rawName);

      if (name === 'header' || name === 'work') {
        inHeader = true;
        return;
      }
      if (inHeader) {
        headerKey = name;
        return;
      }

      if (name === 'note' || name === 'reference' || name === 'rdg' || name === 'catchword') {
        if (!selfClosing) suppress++;
        return;
      }

      if (name === 'div' && attrs.type === 'book' && attrs.osisid) {
        const id = resolveBook(attrs.osisid);
        if (id && attrs.n) bookNames[id] = attrs.n;
        return;
      }

      if (name === 'verse') {
        if (attrs.eid) {
          flush();
          verseIsMilestone = false;
          return;
        }
        flush();
        verseIsMilestone = selfClosing;
        startVerse(attrs.osisid || attrs.sid || '');
      }
    },
    onText(text) {
      if (inHeader) {
        if (headerKey && text.trim()) meta[headerKey] = (meta[headerKey] || '') + text.trim();
        return;
      }
      if (suppress > 0 || !current) return;
      current.text += text;
    },
    onClose(rawName) {
      const name = local(rawName);
      if (name === 'header' || name === 'work') {
        inHeader = false;
        headerKey = null;
        return;
      }
      if (inHeader) {
        headerKey = null;
        return;
      }
      if (name === 'note' || name === 'reference' || name === 'rdg' || name === 'catchword') {
        if (suppress > 0) suppress--;
        return;
      }
      // Container form only. A milestone's synthetic close is ignored so the
      // text that follows it still lands in the open verse.
      if (name === 'verse') {
        if (verseIsMilestone) verseIsMilestone = false;
        else flush();
        return;
      }
      // A chapter or book boundary always ends whatever verse is open.
      if (name === 'chapter' || name === 'div') {
        flush();
        verseIsMilestone = false;
      }
    },
  });
  flush();

  return {
    rows,
    bookNames,
    meta: {
      name: meta.title,
      abbrev: meta.identifier,
      language: meta.language,
      copyright: meta.rights,
      description: meta.description,
      raw: meta,
    },
  };
}

// ---------------------------------------------------------------------------
// USX:  <book code="JHN"/><chapter number="3" sid="JHN 3"/>
//       <para style="p"><verse number="16" sid="JHN 3:16"/>text<verse eid="JHN 3:16"/></para>
// ---------------------------------------------------------------------------

/** USX styles whose content is apparatus, not scripture. */
const USX_SKIP_STYLES = new Set(['f', 'fe', 'x', 'ef', 'ex', 'rq', 'ior', 'r', 'sr']);

function readUsx(xml) {
  const rows = [];
  const bookNames = {};
  const meta = {};

  let bookId = null;
  let chapter = null;
  let current = null;
  let suppress = 0;

  const flush = () => {
    if (current && current.text.trim()) rows.push(current);
    current = null;
  };

  walk(xml, {
    onOpen(rawName, attrs, selfClosing) {
      const name = local(rawName);

      if (name === 'book') {
        bookId = resolveBook(attrs.code);
        return;
      }
      if (name === 'chapter') {
        flush();
        if (attrs.eid) return;
        chapter = Number(attrs.number);
        return;
      }
      if (name === 'verse') {
        if (attrs.eid) {
          flush();
          return;
        }
        flush();
        // `number` can be "16" or "16-17" for a merged verse.
        const verse = Number(String(attrs.number || '').split(/[-–]/)[0]);
        if (bookId && Number.isInteger(chapter) && Number.isInteger(verse)) {
          current = { bookId, chapter, verse, text: '' };
        }
        return;
      }
      if ((name === 'note' || name === 'char' || name === 'para') && USX_SKIP_STYLES.has(attrs.style)) {
        if (!selfClosing) suppress++;
        return;
      }
      if (name === 'note') {
        if (!selfClosing) suppress++;
        return;
      }
      if (name === 'para' && attrs.style && /^(h|toc\d?|mt\d?|ms\d?|s\d?|d|cl|imt\d?)$/.test(attrs.style)) {
        // Headings and running titles. `h`/`toc1` give us the local book name.
        suppress++;
        if (bookId && (attrs.style === 'h' || attrs.style === 'toc1' || attrs.style === 'toc2')) {
          meta.__pendingNameFor = bookId;
          meta.__pendingNameStyle = attrs.style;
        }
      }
    },
    onText(text) {
      if (meta.__pendingNameFor && text.trim()) {
        // toc1 (long name) beats h (short header) when both are present.
        const id = meta.__pendingNameFor;
        if (!bookNames[id] || meta.__pendingNameStyle === 'toc1') bookNames[id] = text.trim();
        return;
      }
      if (suppress > 0 || !current) return;
      current.text += text;
    },
    onClose(rawName) {
      const name = local(rawName);
      if (meta.__pendingNameFor && (name === 'para' || name === 'char')) {
        delete meta.__pendingNameFor;
        delete meta.__pendingNameStyle;
        if (suppress > 0) suppress--;
        return;
      }
      if (name === 'note' || name === 'char' || name === 'para') {
        if (suppress > 0) suppress--;
      }
      if (name === 'usx') flush();
    },
  });
  flush();

  delete meta.__pendingNameFor;
  delete meta.__pendingNameStyle;

  return { rows, bookNames, meta: { raw: meta } };
}

module.exports = { read, detect, walk, decodeEntities };
