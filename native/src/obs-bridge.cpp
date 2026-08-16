#include "obs-bridge.hpp"
#include "api-client.hpp"
#include "plugin-support.hpp"

#include <obs-frontend-api.h>
#include <obs.h>

#include <QJsonArray>
#include <QTimer>

namespace ObsBridge {
namespace {

ApiClient *g_api = nullptr;
QTimer *g_debounce = nullptr;

/**
 * Collect the sources in one scene.
 *
 * obs_scene_enum_items hands us a borrowed reference per item, so nothing here
 * releases anything - matching the API's contract exactly matters, because a
 * stray release would crash OBS at scene-switch time.
 */
bool enumSceneItem(obs_scene_t *, obs_sceneitem_t *item, void *param)
{
	auto *array = static_cast<QJsonArray *>(param);

	obs_source_t *source = obs_sceneitem_get_source(item);
	if (!source)
		return true;

	QJsonObject entry;
	entry.insert(QStringLiteral("name"), QString::fromUtf8(obs_source_get_name(source)));
	entry.insert(QStringLiteral("kind"), QString::fromUtf8(obs_source_get_id(source)));
	array->append(entry);

	return true; // keep enumerating
}

} // namespace

// ---------------------------------------------------------------------------

void reportScenes(ApiClient *api)
{
	if (!api)
		return;

	QJsonArray scenes;

	obs_frontend_source_list sceneList = {};
	obs_frontend_get_scenes(&sceneList);

	for (size_t i = 0; i < sceneList.sources.num; ++i) {
		obs_source_t *sceneSource = sceneList.sources.array[i];
		obs_scene_t *scene = obs_scene_from_source(sceneSource);
		if (!scene)
			continue;

		QJsonArray sources;
		obs_scene_enum_items(scene, enumSceneItem, &sources);

		QJsonObject entry;
		entry.insert(QStringLiteral("name"), QString::fromUtf8(obs_source_get_name(sceneSource)));
		entry.insert(QStringLiteral("sources"), sources);
		scenes.append(entry);
	}
	obs_frontend_source_list_free(&sceneList);

	QString currentScene;
	if (obs_source_t *current = obs_frontend_get_current_scene()) {
		currentScene = QString::fromUtf8(obs_source_get_name(current));
		obs_source_release(current);
	}

	QJsonObject payload;
	payload.insert(QStringLiteral("scenes"), scenes);
	payload.insert(QStringLiteral("currentScene"), currentScene);
	payload.insert(QStringLiteral("obsVersion"), QString::fromUtf8(obs_get_version_string()));
	payload.insert(QStringLiteral("via"), QStringLiteral("native"));

	api->post(QStringLiteral("/api/obs/report"), payload, nullptr);
	bc_debug("reported %lld scene(s) to the service", static_cast<long long>(scenes.size()));
}

// ---------------------------------------------------------------------------

AddResult addDisplaySourceToCurrentScene(const QString &displayUrl)
{
	obs_source_t *sceneSource = obs_frontend_get_current_scene();
	if (!sceneSource)
		return {AddResult::Failed, QObject::tr("No scene is active in OBS.")};

	obs_scene_t *scene = obs_scene_from_source(sceneSource);
	if (!scene) {
		obs_source_release(sceneSource);
		return {AddResult::Failed, QObject::tr("The active item is not a scene.")};
	}

	// Already in this scene?
	if (obs_sceneitem_t *existing = obs_scene_find_source(scene, BC_DISPLAY_SOURCE_NAME)) {
		Q_UNUSED(existing);
		obs_source_release(sceneSource);
		return {AddResult::AlreadyPresent, QString()};
	}

	// A source with this name may exist in another scene; reuse it so both
	// scenes share one browser instance rather than opening two.
	obs_source_t *display = obs_get_source_by_name(BC_DISPLAY_SOURCE_NAME);
	bool created = false;

	if (!display) {
		const char *browserId = "browser_source";
#if defined(__APPLE__)
		// Historic id on macOS builds.
		if (!obs_source_get_display_name(browserId))
			browserId = "linuxbrowser-source";
#endif
		if (!obs_source_get_display_name(browserId)) {
			obs_source_release(sceneSource);
			return {AddResult::Failed,
				QObject::tr("The OBS Browser Source plugin is not available in this build of OBS.")};
		}

		obs_video_info ovi = {};
		const bool haveVideo = obs_get_video_info(&ovi);
		const int width = haveVideo ? static_cast<int>(ovi.base_width) : 1920;
		const int height = haveVideo ? static_cast<int>(ovi.base_height) : 1080;

		obs_data_t *settings = obs_data_create();
		obs_data_set_string(settings, "url", displayUrl.toUtf8().constData());
		obs_data_set_int(settings, "width", width);
		obs_data_set_int(settings, "height", height);
		// Both of these must stay off: either one tears the page down and
		// forces a reconnect, which shows as a flash on stream.
		obs_data_set_bool(settings, "shutdown", false);
		obs_data_set_bool(settings, "restart_when_active", false);
		obs_data_set_bool(settings, "reroute_audio", false);
		obs_data_set_int(settings, "fps", 30);
		obs_data_set_bool(settings, "fps_custom", false);

		display = obs_source_create(browserId, BC_DISPLAY_SOURCE_NAME, settings, nullptr);
		obs_data_release(settings);
		created = true;

		if (!display) {
			obs_source_release(sceneSource);
			return {AddResult::Failed, QObject::tr("OBS refused to create the browser source.")};
		}
		bc_info("created browser source \"%s\" -> %s", BC_DISPLAY_SOURCE_NAME,
			qUtf8Printable(displayUrl));
	}

	obs_scene_add(scene, display);

	if (created)
		obs_source_release(display);
	else
		obs_source_release(display); // obs_get_source_by_name returns a reference

	obs_source_release(sceneSource);
	return {AddResult::Created, QString()};
}

// ---------------------------------------------------------------------------

namespace {

void onFrontendEvent(enum obs_frontend_event event, void *)
{
	switch (event) {
	case OBS_FRONTEND_EVENT_SCENE_LIST_CHANGED:
	case OBS_FRONTEND_EVENT_SCENE_CHANGED:
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGED:
	case OBS_FRONTEND_EVENT_FINISHED_LOADING:
		// Coalesce bursts - loading a scene collection fires many of these,
		// and one report at the end is enough.
		if (g_debounce)
			g_debounce->start();
		break;
	default:
		break;
	}
}

} // namespace

void installFrontendCallbacks(ApiClient *api)
{
	g_api = api;

	if (!g_debounce) {
		g_debounce = new QTimer();
		g_debounce->setSingleShot(true);
		g_debounce->setInterval(600);
		QObject::connect(g_debounce, &QTimer::timeout, []() {
			if (g_api)
				reportScenes(g_api);
		});
	}

	obs_frontend_add_event_callback(onFrontendEvent, nullptr);
}

void removeFrontendCallbacks()
{
	obs_frontend_remove_event_callback(onFrontendEvent, nullptr);
	if (g_debounce) {
		g_debounce->stop();
		g_debounce->deleteLater();
		g_debounce = nullptr;
	}
	g_api = nullptr;
}

} // namespace ObsBridge
