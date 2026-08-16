/*
 * Church Bible Control - OBS Studio plugin entry point.
 *
 * Responsibilities, in load order:
 *   1. Start the bundled Bible Control service (Node.js).
 *   2. Register the native "Bible Control" dock.
 *   3. Register OBS hotkeys so scripture can be driven while OBS is in the
 *      background or from a Stream Deck bound to OBS hotkeys.
 *   4. Report the scene/source list to the service.
 *   5. Add a Tools menu entry for setup.
 *
 * The plugin never modifies OBS itself and never touches a source while
 * scripture changes - the display pulls from the service over a WebSocket.
 */

#include "api-client.hpp"
#include "bible-dock.hpp"
#include "obs-bridge.hpp"
#include "plugin-support.hpp"
#include "service-process.hpp"

#include <obs-frontend-api.h>
#include <obs-module.h>

#include <QAction>
#include <QApplication>
#include <QClipboard>
#include <QMainWindow>
#include <QMessageBox>
#include <QPointer>

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE("church-bible-control", "en-US")

namespace {

QPointer<ServiceProcess> g_service;
QPointer<ApiClient> g_api;
QPointer<BibleDock> g_dock;

/**
 * Hotkeys (spec sections 9, 24).
 *
 * These are OBS hotkeys, so they work when OBS does not have keyboard focus and
 * can be bound to a Stream Deck through OBS's own hotkey mapping. The in-dock
 * shortcuts in the web UI are separate and only apply when the dock has focus.
 */
struct Hotkey {
	const char *name;
	const char *description;
	void (BibleDock::*slot)();
	obs_hotkey_id id = OBS_INVALID_HOTKEY_ID;
};

Hotkey g_hotkeys[] = {
	{"bible_control.show", "Bible Control: Show scripture", &BibleDock::doShow},
	{"bible_control.hide", "Bible Control: Hide scripture", &BibleDock::doHide},
	{"bible_control.next", "Bible Control: Next verse", &BibleDock::doNext},
	{"bible_control.prev", "Bible Control: Previous verse", &BibleDock::doPrevious},
	{"bible_control.next_chapter", "Bible Control: Next chapter", &BibleDock::doNextChapter},
	{"bible_control.prev_chapter", "Bible Control: Previous chapter", &BibleDock::doPreviousChapter},
	{"bible_control.clear", "Bible Control: Clear", &BibleDock::doClear},
	{"bible_control.blank", "Bible Control: Blank / unblank", &BibleDock::doBlank},
};

void hotkeyPressed(void *data, obs_hotkey_id, obs_hotkey_t *, bool pressed)
{
	if (!pressed || !g_dock)
		return;

	auto *entry = static_cast<Hotkey *>(data);

	// Hotkey callbacks arrive on OBS's hotkey thread. Every dock method issues
	// Qt network calls and touches widgets, so hop to the UI thread first -
	// doing otherwise is a crash waiting for a busy Sunday.
	QMetaObject::invokeMethod(
		g_dock, [entry]() { (g_dock->*(entry->slot))(); }, Qt::QueuedConnection);
}

void registerHotkeys()
{
	for (auto &hotkey : g_hotkeys) {
		hotkey.id = obs_hotkey_register_frontend(hotkey.name, hotkey.description, hotkeyPressed, &hotkey);
	}
	bc_info("registered %zu hotkeys", sizeof(g_hotkeys) / sizeof(g_hotkeys[0]));
}

void unregisterHotkeys()
{
	for (auto &hotkey : g_hotkeys) {
		if (hotkey.id != OBS_INVALID_HOTKEY_ID) {
			obs_hotkey_unregister(hotkey.id);
			hotkey.id = OBS_INVALID_HOTKEY_ID;
		}
	}
}

/** Tools -> Bible Control Setup */
void showSetupDialog()
{
	auto *main = static_cast<QMainWindow *>(obs_frontend_get_main_window());

	if (!g_service || !g_service->isReady()) {
		QMessageBox::warning(main, QObject::tr("Bible Control"),
				     QObject::tr("The Bible Control service is not running.\n\n%1")
					     .arg(g_service ? g_service->statusText() : QString()));
		return;
	}

	const QString dockUrl = g_service->dockUrl();
	const QString displayUrl = g_service->displayUrl();

	QMessageBox box(main);
	box.setWindowTitle(QObject::tr("Bible Control setup"));
	box.setTextFormat(Qt::PlainText);
	box.setText(QObject::tr(
			    "Bible Control is running.\n\n"
			    "1. SCRIPTURE DISPLAY\n"
			    "   Sources → + → Browser, name it \"%1\", and use:\n"
			    "   %2\n"
			    "   Leave \"Shutdown source when not visible\" and\n"
			    "   \"Refresh browser when scene becomes active\" switched OFF.\n"
			    "   (The dock's \"Add display source\" button does all of this for you.)\n\n"
			    "2. FULL CONTROL PANEL\n"
			    "   View → Docks → Custom Browser Docks…\n"
			    "   Name: Bible Control\n"
			    "   URL:  %3\n\n"
			    "3. HOTKEYS\n"
			    "   Settings → Hotkeys → search for \"Bible Control\".")
			    .arg(QString::fromUtf8(BC_DISPLAY_SOURCE_NAME), displayUrl, dockUrl));

	QPushButton *copyDock = box.addButton(QObject::tr("Copy dock URL"), QMessageBox::ActionRole);
	QPushButton *copyDisplay = box.addButton(QObject::tr("Copy display URL"), QMessageBox::ActionRole);
	box.addButton(QObject::tr("Close"), QMessageBox::RejectRole);

	box.exec();

	if (box.clickedButton() == copyDock)
		QApplication::clipboard()->setText(dockUrl);
	else if (box.clickedButton() == copyDisplay)
		QApplication::clipboard()->setText(displayUrl);
}

} // namespace

// ---------------------------------------------------------------------------

bool obs_module_load(void)
{
	bc_info("loading Church Bible Control %s", PLUGIN_VERSION);
	return true;
}

/**
 * Frontend-dependent setup runs here, not in obs_module_load: the main window
 * and the Qt application do not exist yet at module-load time.
 */
void obs_module_post_load(void)
{
	auto *main = static_cast<QMainWindow *>(obs_frontend_get_main_window());
	if (!main) {
		bc_error("no main window - running headless? the dock will not be available");
		return;
	}

	g_api = new ApiClient(main);
	g_service = new ServiceProcess(main);
	g_dock = new BibleDock(g_service, g_api, main);
	g_dock->setObjectName(QStringLiteral("BibleControlDock"));
	g_dock->setWindowTitle(QObject::tr("Bible Control"));
	g_dock->setMinimumWidth(260);

	// obs_frontend_add_dock_by_id is the current API; it keeps OBS in charge of
	// the QDockWidget so geometry and visibility persist across restarts.
#if defined(OBS_FRONTEND_API_VERSION) && OBS_FRONTEND_API_VERSION >= 1
	obs_frontend_add_dock_by_id("bible-control-dock", "Bible Control", g_dock);
#else
	obs_frontend_add_dock(g_dock);
#endif

	registerHotkeys();

	// Report scenes once the service is up, then whenever they change.
	QObject::connect(g_service, &ServiceProcess::ready, main, [](quint16 port) {
		g_api->setBaseUrl(QStringLiteral("http://127.0.0.1:%1").arg(port));
		ObsBridge::reportScenes(g_api);
	});
	ObsBridge::installFrontendCallbacks(g_api);

	// Tools menu entry.
	if (QAction *action = static_cast<QAction *>(
		    obs_frontend_add_tools_menu_qaction(obs_module_text("BibleControl.Setup")))) {
		QObject::connect(action, &QAction::triggered, main, []() { showSetupDialog(); });
	}

	g_service->start();

	bc_info("Church Bible Control ready");
}

void obs_module_unload(void)
{
	bc_info("unloading Church Bible Control");

	unregisterHotkeys();
	ObsBridge::removeFrontendCallbacks();

	// Stop the service before Qt tears the parent window down, so the child
	// process is never orphaned when OBS exits.
	if (g_service)
		g_service->stop();
}

const char *obs_module_description(void)
{
	return "Search, preview and display Bible scripture on a live church stream.";
}

const char *obs_module_name(void)
{
	return "Church Bible Control";
}
