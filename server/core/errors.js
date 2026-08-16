'use strict';
/**
 * Typed application errors.
 *
 * Every failure the operator can hit during a live service gets a stable code
 * and a message written for a human standing at a sound desk - not a stack
 * trace. The dock renders `message` verbatim and uses `code` to decide styling
 * and whether to offer a retry.
 */

class AppError extends Error {
  constructor(code, message, { status = 400, detail = null, cause = null } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.detail = detail;
    if (cause) this.cause = cause;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, detail: this.detail } };
  }
}

/** Catalogue of operator-facing failures (spec section 21). */
const Errors = {
  versionUnavailable: (id) =>
    new AppError(
      'VERSION_UNAVAILABLE',
      `Bible version "${id}" is not installed or is disabled. Open Bible Library to install or enable it.`,
      { status: 404 },
    ),

  scriptureNotFound: (ref, version) =>
    new AppError(
      'SCRIPTURE_NOT_FOUND',
      `${ref} was not found in ${version}. Check the chapter and verse numbers.`,
      { status: 404 },
    ),

  invalidReference: (input) =>
    new AppError(
      'INVALID_REFERENCE',
      `"${input}" is not a Bible reference we recognise. Try a form like "John 3:16" or "John 3:16-18".`,
      { status: 400 },
    ),

  apiUnavailable: (provider, cause) =>
    new AppError(
      'API_UNAVAILABLE',
      `Could not reach the ${provider} Bible service. Check the internet connection, or switch to an offline translation.`,
      { status: 503, cause },
    ),

  apiKeyInvalid: (provider) =>
    new AppError(
      'API_KEY_INVALID',
      `The ${provider} API key was rejected. Re-enter it in Bible Library > API keys.`,
      { status: 401 },
    ),

  databaseCorrupt: (id, detail) =>
    new AppError(
      'DATABASE_CORRUPT',
      `The Bible database for "${id}" is damaged and could not be opened. Re-import the file.`,
      { status: 500, detail },
    ),

  unsupportedFile: (file, detail) =>
    new AppError(
      'UNSUPPORTED_FILE',
      `"${file}" is not a Bible file format we can read. Supported: JSON, SQLite, Zefania/OSIS XML, USX.`,
      { status: 415, detail },
    ),

  importValidationFailed: (detail) =>
    new AppError('IMPORT_INVALID', `That Bible file failed validation and was not installed.`, {
      status: 422,
      detail,
    }),

  obsSourceUnavailable: (name) =>
    new AppError(
      'OBS_SOURCE_UNAVAILABLE',
      `The OBS source "${name}" could not be found. Pick a different source in Settings > OBS.`,
      { status: 404 },
    ),

  obsDisconnected: () =>
    new AppError(
      'OBS_DISCONNECTED',
      'Not connected to OBS. Scene and source lists are unavailable; scripture display still works.',
      { status: 503 },
    ),

  displayDisconnected: () =>
    new AppError(
      'DISPLAY_DISCONNECTED',
      'The Church Bible Display source is not connected. Check the Browser Source URL and that it is active in the current scene.',
      { status: 503 },
    ),

  notFound: (what) => new AppError('NOT_FOUND', `${what} was not found.`, { status: 404 }),

  badRequest: (message, detail) => new AppError('BAD_REQUEST', message, { status: 400, detail }),

  internal: (cause) =>
    new AppError('INTERNAL', 'Something went wrong inside Bible Control. The service kept running.', {
      status: 500,
      cause,
      detail: cause && cause.message,
    }),
};

module.exports = { AppError, Errors };
