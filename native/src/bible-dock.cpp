#include "bible-dock.hpp"
#include "api-client.hpp"
#include "service-process.hpp"
#include "obs-bridge.hpp"
#include "plugin-support.hpp"

#include <QApplication>
#include <QClipboard>
#include <QComboBox>
#include <QDesktopServices>
#include <QFrame>
#include <QHBoxLayout>
#include <QJsonArray>
#include <QLabel>
#include <QLineEdit>
#include <QMessageBox>
#include <QPushButton>
#include <QSignalBlocker>
#include <QStringList>
#include <QStyle>
#include <QTimer>
#include <QUrl>
#include <QVBoxLayout>

namespace {

/** Matches the web dock's palette so the two do not look like different tools. */
const char *kStyleSheet = R"QSS(
QWidget#bibleDock { background: #16181d; }

QLabel#reference {
  color: #ffd166;
  font-size: 15px;
  font-weight: 700;
}

QLabel#scripture {
  color: #f2f4f7;
  font-size: 14px;
  background: #0b0d11;
  border: 1px solid #333944;
  border-left: 3px solid #ffd166;
  border-radius: 5px;
  padding: 10px 12px;
}

QLabel#note  { color: #9aa2b1; font-size: 11px; }
QLabel#note[error="true"] { color: #ff9b9e; }
QLabel#status { color: #6b7382; font-size: 10px; }

QPushButton {
  background: #2b3038;
  border: 1px solid #333944;
  border-radius: 5px;
  color: #e8eaee;
  padding: 7px 10px;
  font-weight: 600;
}
QPushButton:hover:!disabled { background: #343a44; }
QPushButton:disabled { color: #5a6270; }

QPushButton#show {
  background: #2fa86a; border-color: #2fa86a; color: #06180f;
  font-size: 15px; font-weight: 800; padding: 13px;
}
QPushButton#show:hover:!disabled { background: #37c37b; }

QPushButton#hide {
  font-size: 15px; font-weight: 800; padding: 13px;
}
QPushButton#hide[live="true"] {
  background: #e5484d; border-color: #e5484d; color: #ffffff;
}

QLineEdit, QComboBox {
  background: #101216;
  border: 1px solid #333944;
  border-radius: 5px;
  color: #e8eaee;
  padding: 6px 8px;
}
QLineEdit:focus, QComboBox:focus { border-color: #4a9eff; }
)QSS";

} // namespace

BibleDock::BibleDock(ServiceProcess *service, ApiClient *api, QWidget *parent)
	: QWidget(parent), m_service(service), m_api(api)
{
	setObjectName(QStringLiteral("bibleDock"));
	setStyleSheet(QString::fromUtf8(kStyleSheet));
	buildUi();

	connect(m_service, &ServiceProcess::ready, this, &BibleDock::onServiceReady);
	connect(m_service, &ServiceProcess::statusChanged, this, &BibleDock::onServiceStatus);
	connect(m_service, &ServiceProcess::failed, this, [this](const QString &message) {
		setNote(message, true);
		setControlsEnabled(false);
	});

	m_pollTimer = new QTimer(this);
	m_pollTimer->setInterval(1000);
	connect(m_pollTimer, &QTimer::timeout, this, [this]() {
		// Only poll when the dock is actually on screen. A hidden dock costs
		// nothing during a stream.
		if (isVisible())
			refreshState();
	});

	setControlsEnabled(false);
	if (m_service->isReady())
		onServiceReady(m_service->port());
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

void BibleDock::buildUi()
{
	auto *root = new QVBoxLayout(this);
	root->setContentsMargins(8, 8, 8, 8);
	root->setSpacing(7);

	// -- version -------------------------------------------------------
	m_versionBox = new QComboBox(this);
	m_versionBox->setToolTip(tr("Bible version"));
	connect(m_versionBox, &QComboBox::currentIndexChanged, this, &BibleDock::onVersionChanged);
	root->addWidget(m_versionBox);

	// -- search --------------------------------------------------------
	auto *searchRow = new QHBoxLayout();
	searchRow->setSpacing(5);

	m_searchEdit = new QLineEdit(this);
	m_searchEdit->setPlaceholderText(tr("John 3:16    ·    Yohane 3:16"));
	m_searchEdit->setClearButtonEnabled(true);
	connect(m_searchEdit, &QLineEdit::returnPressed, this, &BibleDock::onSearch);
	searchRow->addWidget(m_searchEdit, 1);

	m_searchButton = new QPushButton(tr("Search"), this);
	connect(m_searchButton, &QPushButton::clicked, this, &BibleDock::onSearch);
	searchRow->addWidget(m_searchButton);

	root->addLayout(searchRow);

	// -- preview -------------------------------------------------------
	m_referenceLabel = new QLabel(QString(), this);
	m_referenceLabel->setObjectName(QStringLiteral("reference"));
	root->addWidget(m_referenceLabel);

	m_textLabel = new QLabel(tr("Type a reference and press Enter."), this);
	m_textLabel->setObjectName(QStringLiteral("scripture"));
	m_textLabel->setWordWrap(true);
	m_textLabel->setMinimumHeight(96);
	m_textLabel->setAlignment(Qt::AlignTop | Qt::AlignLeft);
	// Scripture is plain text, always. Qt would otherwise auto-detect rich
	// text and interpret stray angle brackets as markup.
	m_textLabel->setTextFormat(Qt::PlainText);
	m_textLabel->setTextInteractionFlags(Qt::TextSelectableByMouse);
	root->addWidget(m_textLabel, 1);

	// -- navigation ----------------------------------------------------
	auto *navRow = new QHBoxLayout();
	navRow->setSpacing(5);

	m_prevButton = new QPushButton(tr("◀ Previous"), this);
	connect(m_prevButton, &QPushButton::clicked, this, &BibleDock::doPrevious);
	navRow->addWidget(m_prevButton);

	m_nextButton = new QPushButton(tr("Next ▶"), this);
	connect(m_nextButton, &QPushButton::clicked, this, &BibleDock::doNext);
	navRow->addWidget(m_nextButton);

	root->addLayout(navRow);

	// -- live ----------------------------------------------------------
	auto *liveRow = new QHBoxLayout();
	liveRow->setSpacing(6);

	m_showButton = new QPushButton(tr("SHOW"), this);
	m_showButton->setObjectName(QStringLiteral("show"));
	connect(m_showButton, &QPushButton::clicked, this, &BibleDock::doShow);
	liveRow->addWidget(m_showButton);

	m_hideButton = new QPushButton(tr("HIDE"), this);
	m_hideButton->setObjectName(QStringLiteral("hide"));
	connect(m_hideButton, &QPushButton::clicked, this, &BibleDock::doHide);
	liveRow->addWidget(m_hideButton);

	root->addLayout(liveRow);

	m_noteLabel = new QLabel(QString(), this);
	m_noteLabel->setObjectName(QStringLiteral("note"));
	m_noteLabel->setWordWrap(true);
	root->addWidget(m_noteLabel);

	// -- links ---------------------------------------------------------
	auto *divider = new QFrame(this);
	divider->setFrameShape(QFrame::HLine);
	divider->setStyleSheet(QStringLiteral("color: #282d35;"));
	root->addWidget(divider);

	auto *linkRow = new QHBoxLayout();
	linkRow->setSpacing(5);

	auto *fullButton = new QPushButton(tr("Full controls…"), this);
	fullButton->setToolTip(tr("Open the complete Bible Control interface: favourites, sermon lists, "
				  "Bible Library, templates and settings."));
	connect(fullButton, &QPushButton::clicked, this, &BibleDock::onOpenFullControl);
	linkRow->addWidget(fullButton);

	auto *addSourceButton = new QPushButton(tr("Add display source"), this);
	addSourceButton->setToolTip(tr("Add the Church Bible Display browser source to the current scene."));
	connect(addSourceButton, &QPushButton::clicked, this, &BibleDock::onAddDisplaySource);
	linkRow->addWidget(addSourceButton);

	root->addLayout(linkRow);

	m_statusLabel = new QLabel(tr("Starting…"), this);
	m_statusLabel->setObjectName(QStringLiteral("status"));
	m_statusLabel->setWordWrap(true);
	root->addWidget(m_statusLabel);
}

void BibleDock::setControlsEnabled(bool enabled)
{
	for (QWidget *widget : {static_cast<QWidget *>(m_versionBox), m_searchEdit, m_searchButton,
				m_prevButton, m_nextButton, m_showButton, m_hideButton}) {
		if (widget)
			widget->setEnabled(enabled);
	}
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

void BibleDock::onServiceReady(quint16 port)
{
	m_api->setBaseUrl(QStringLiteral("http://127.0.0.1:%1").arg(port));
	setControlsEnabled(true);
	loadVersions();
	refreshState();
	m_pollTimer->start();
}

void BibleDock::onServiceStatus(const QString &status)
{
	if (m_statusLabel)
		m_statusLabel->setText(status);
}

void BibleDock::loadVersions()
{
	m_api->get(QStringLiteral("/api/versions"), [this](bool ok, const QJsonObject &data, const QString &error) {
		if (!ok) {
			setNote(error, true);
			return;
		}

		const QJsonArray versions = data.value(QStringLiteral("versions")).toArray();
		const QString current = data.value(QStringLiteral("current")).toString();

		QSignalBlocker blocker(m_versionBox);
		m_versionBox->clear();
		for (const QJsonValue &value : versions) {
			const QJsonObject version = value.toObject();
			m_versionBox->addItem(version.value(QStringLiteral("name")).toString(),
					      version.value(QStringLiteral("id")).toString());
		}

		const int index = m_versionBox->findData(current);
		if (index >= 0)
			m_versionBox->setCurrentIndex(index);

		if (versions.isEmpty())
			setNote(tr("No Bible is installed. Open Full controls → Library to import one."), true);
	});
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

void BibleDock::onSearch()
{
	const QString query = m_searchEdit->text().trimmed();
	if (query.isEmpty())
		return;

	QJsonObject params;
	params.insert(QStringLiteral("query"), query);
	params.insert(QStringLiteral("versionId"), m_versionBox->currentData().toString());

	m_api->command(QStringLiteral("search"), params,
		       [this](bool ok, const QJsonObject &data, const QString &error) {
			       if (!ok) {
				       setNote(error, true);
				       return;
			       }
			       if (data.value(QStringLiteral("kind")).toString() == QLatin1String("search")) {
				       const int count = data.value(QStringLiteral("results")).toArray().size();
				       setNote(tr("%1 verses matched. Use Full controls to pick one.").arg(count));
				       return;
			       }
			       setNote(QString());
			       applyPassage(data.value(QStringLiteral("passage")).toObject());
		       });
}

void BibleDock::onVersionChanged(int index)
{
	if (index < 0)
		return;
	QJsonObject params;
	params.insert(QStringLiteral("versionId"), m_versionBox->itemData(index).toString());
	m_api->command(QStringLiteral("switchVersion"), params,
		       [this](bool ok, const QJsonObject &data, const QString &error) {
			       if (!ok) {
				       setNote(error, true);
				       return;
			       }
			       const QJsonObject passage = data.value(QStringLiteral("passage")).toObject();
			       if (!passage.isEmpty())
				       applyPassage(passage);
		       });
}

void BibleDock::doShow()
{
	m_api->command(QStringLiteral("show"), {}, [this](bool ok, const QJsonObject &, const QString &error) {
		if (!ok)
			setNote(error, true);
		else
			refreshState();
	});
}

void BibleDock::doHide()
{
	m_api->command(QStringLiteral("hide"), {}, [this](bool, const QJsonObject &, const QString &) {
		refreshState();
	});
}

void BibleDock::doClear()
{
	m_api->command(QStringLiteral("clear"), {}, [this](bool, const QJsonObject &, const QString &) {
		m_referenceLabel->clear();
		m_textLabel->setText(tr("Type a reference and press Enter."));
		refreshState();
	});
}

void BibleDock::doBlank()
{
	m_api->command(QStringLiteral("blank"), {}, [this](bool, const QJsonObject &, const QString &) {
		refreshState();
	});
}

void BibleDock::doNext()
{
	QJsonObject params;
	params.insert(QStringLiteral("direction"), QStringLiteral("next"));
	params.insert(QStringLiteral("unit"), QStringLiteral("verse"));
	m_api->command(QStringLiteral("navigate"), params,
		       [this](bool ok, const QJsonObject &data, const QString &error) {
			       if (!ok)
				       return setNote(error, true);
			       if (data.value(QStringLiteral("atBoundary")).toBool())
				       return setNote(tr("End of the Bible."));
			       applyPassage(data.value(QStringLiteral("passage")).toObject());
		       });
}

void BibleDock::doPrevious()
{
	QJsonObject params;
	params.insert(QStringLiteral("direction"), QStringLiteral("prev"));
	params.insert(QStringLiteral("unit"), QStringLiteral("verse"));
	m_api->command(QStringLiteral("navigate"), params,
		       [this](bool ok, const QJsonObject &data, const QString &error) {
			       if (!ok)
				       return setNote(error, true);
			       if (data.value(QStringLiteral("atBoundary")).toBool())
				       return setNote(tr("Start of the Bible."));
			       applyPassage(data.value(QStringLiteral("passage")).toObject());
		       });
}

void BibleDock::doNextChapter()
{
	QJsonObject params;
	params.insert(QStringLiteral("direction"), QStringLiteral("next"));
	params.insert(QStringLiteral("unit"), QStringLiteral("chapter"));
	m_api->command(QStringLiteral("navigate"), params,
		       [this](bool ok, const QJsonObject &data, const QString &) {
			       if (ok)
				       applyPassage(data.value(QStringLiteral("passage")).toObject());
		       });
}

void BibleDock::doPreviousChapter()
{
	QJsonObject params;
	params.insert(QStringLiteral("direction"), QStringLiteral("prev"));
	params.insert(QStringLiteral("unit"), QStringLiteral("chapter"));
	m_api->command(QStringLiteral("navigate"), params,
		       [this](bool ok, const QJsonObject &data, const QString &) {
			       if (ok)
				       applyPassage(data.value(QStringLiteral("passage")).toObject());
		       });
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

void BibleDock::refreshState()
{
	m_api->get(QStringLiteral("/api/state"), [this](bool ok, const QJsonObject &data, const QString &) {
		if (ok)
			applyState(data);
	});
}

void BibleDock::applyState(const QJsonObject &state)
{
	const bool blanked = state.value(QStringLiteral("blanked")).toBool();
	const bool live = state.value(QStringLiteral("visible")).toBool() && !blanked;

	if (live != m_isLive) {
		m_isLive = live;
		m_hideButton->setProperty("live", live);
		// A dynamic property change needs an explicit restyle in Qt.
		m_hideButton->style()->unpolish(m_hideButton);
		m_hideButton->style()->polish(m_hideButton);
	}

	QJsonObject passage = state.value(QStringLiteral("preview")).toObject();
	if (passage.isEmpty())
		passage = state.value(QStringLiteral("live")).toObject();

	if (!passage.isEmpty()) {
		const QString refKey = passage.value(QStringLiteral("refKey")).toString();
		if (refKey != m_currentRefKey)
			applyPassage(passage);
	}

	const QString versionId = state.value(QStringLiteral("versionId")).toString();
	if (!versionId.isEmpty() && m_versionBox->currentData().toString() != versionId) {
		const int index = m_versionBox->findData(versionId);
		if (index >= 0) {
			QSignalBlocker blocker(m_versionBox);
			m_versionBox->setCurrentIndex(index);
		}
	}
}

void BibleDock::applyPassage(const QJsonObject &passage)
{
	if (passage.isEmpty())
		return;

	m_currentRefKey = passage.value(QStringLiteral("refKey")).toString();

	m_referenceLabel->setText(QStringLiteral("%1   ·   %2")
					  .arg(passage.value(QStringLiteral("reference")).toString(),
					       passage.value(QStringLiteral("versionAbbrev")).toString()));

	const QJsonArray verses = passage.value(QStringLiteral("verses")).toArray();
	const bool numbered = verses.size() > 1;

	QStringList parts;
	parts.reserve(verses.size());
	for (const QJsonValue &value : verses) {
		const QJsonObject verse = value.toObject();
		const QString text = verse.value(QStringLiteral("text")).toString();
		parts << (numbered ? QStringLiteral("%1  %2").arg(verse.value(QStringLiteral("verse")).toInt()).arg(text)
				   : text);
	}
	m_textLabel->setText(parts.join(QStringLiteral("  ")));
}

void BibleDock::setNote(const QString &text, bool isError)
{
	m_noteLabel->setText(text);
	m_noteLabel->setProperty("error", isError);
	m_noteLabel->style()->unpolish(m_noteLabel);
	m_noteLabel->style()->polish(m_noteLabel);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

void BibleDock::onOpenFullControl()
{
	if (!m_service->isReady()) {
		setNote(tr("The service is not running yet."), true);
		return;
	}

	const QString url = m_service->dockUrl();
	QApplication::clipboard()->setText(url);

	QMessageBox box(this);
	box.setWindowTitle(tr("Full Bible Control"));
	box.setTextFormat(Qt::PlainText);
	box.setText(tr("The full interface runs as an OBS browser dock.\n\n"
		       "In OBS choose:\n"
		       "  View → Docks → Custom Browser Docks…\n\n"
		       "Dock name:  Bible Control\n"
		       "URL:        %1\n\n"
		       "The URL has been copied to your clipboard.")
			    .arg(url));
	box.addButton(tr("Open in browser"), QMessageBox::AcceptRole);
	box.addButton(tr("Close"), QMessageBox::RejectRole);

	if (box.exec() == 0)
		QDesktopServices::openUrl(QUrl(url));
}

void BibleDock::onAddDisplaySource()
{
	if (!m_service->isReady()) {
		setNote(tr("The service is not running yet."), true);
		return;
	}

	const ObsBridge::AddResult result = ObsBridge::addDisplaySourceToCurrentScene(m_service->displayUrl());

	switch (result.status) {
	case ObsBridge::AddResult::Created:
		setNote(tr("Added “%1” to the current scene.").arg(QString::fromUtf8(BC_DISPLAY_SOURCE_NAME)));
		break;
	case ObsBridge::AddResult::AlreadyPresent:
		setNote(tr("“%1” is already in this scene.").arg(QString::fromUtf8(BC_DISPLAY_SOURCE_NAME)));
		break;
	case ObsBridge::AddResult::Failed:
		setNote(result.message, true);
		break;
	}
}
