#pragma once

#include <QJsonObject>
#include <QWidget>

class ApiClient;
class ServiceProcess;

class QComboBox;
class QLabel;
class QLineEdit;
class QPushButton;
class QTimer;

/**
 * Native OBS dock: "Bible Control".
 *
 * This is the fast path - version, search, preview, PREVIOUS/NEXT, SHOW/HIDE -
 * rendered with Qt so it costs nothing while streaming and is always available
 * even if the browser dock is not set up.
 *
 * The full interface (favourites, Presentation Mode, Bible Library, templates,
 * settings) lives in the web dock. This dock links to it rather than
 * duplicating it, so there is one implementation of each feature and the two
 * can never disagree.
 */
class BibleDock : public QWidget {
	Q_OBJECT

public:
	BibleDock(ServiceProcess *service, ApiClient *api, QWidget *parent = nullptr);

	/** Called by the hotkey handlers so the dock reflects hotkey-driven changes. */
	void refreshState();

public slots:
	void doShow();
	void doHide();
	void doClear();
	void doBlank();
	void doNext();
	void doPrevious();
	void doNextChapter();
	void doPreviousChapter();

private slots:
	void onServiceReady(quint16 port);
	void onServiceStatus(const QString &status);
	void onSearch();
	void onVersionChanged(int index);
	void onOpenFullControl();
	void onAddDisplaySource();

private:
	void buildUi();
	void loadVersions();
	void applyPassage(const QJsonObject &passage);
	void applyState(const QJsonObject &state);
	void setNote(const QString &text, bool isError = false);
	void setControlsEnabled(bool enabled);

	ServiceProcess *m_service;
	ApiClient *m_api;

	QComboBox *m_versionBox = nullptr;
	QLineEdit *m_searchEdit = nullptr;
	QPushButton *m_searchButton = nullptr;

	QLabel *m_referenceLabel = nullptr;
	QLabel *m_textLabel = nullptr;
	QLabel *m_noteLabel = nullptr;
	QLabel *m_statusLabel = nullptr;

	QPushButton *m_prevButton = nullptr;
	QPushButton *m_nextButton = nullptr;
	QPushButton *m_showButton = nullptr;
	QPushButton *m_hideButton = nullptr;

	/**
	 * Polling keeps the native dock in step with the web dock and the phone
	 * remote. One small request per second is far cheaper than a second
	 * WebSocket implementation in C++, and the dock is hidden most of the time.
	 */
	QTimer *m_pollTimer = nullptr;

	bool m_isLive = false;
	QString m_currentRefKey;
};
