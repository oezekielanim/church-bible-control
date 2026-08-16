#pragma once

#include <QJsonObject>
#include <QString>

class ApiClient;

/**
 * OBS Integration Layer, native half (spec sections 5, 16).
 *
 * Uses only the documented frontend API:
 *   - enumerate scenes and their sources, and report them to the service so the
 *     dock, the settings screen and the phone remote all see the same list
 *   - create the Church Bible Display browser source with the right settings,
 *     so nobody has to type a URL or remember which checkboxes matter
 *
 * No OBS source is modified while scripture changes - the display pulls from
 * the local service over a WebSocket. That is deliberate: rewriting a browser
 * source's settings forces a page reload and a visible flash on stream.
 */
namespace ObsBridge {

struct AddResult {
	enum Status { Created, AlreadyPresent, Failed } status;
	QString message;
};

/** Walk the scene collection and POST it to /api/obs/report. */
void reportScenes(ApiClient *api);

/** Add (or find) the Church Bible Display browser source in the current scene. */
AddResult addDisplaySourceToCurrentScene(const QString &displayUrl);

/** Subscribe to frontend events so the scene report stays current. */
void installFrontendCallbacks(ApiClient *api);
void removeFrontendCallbacks();

} // namespace ObsBridge
