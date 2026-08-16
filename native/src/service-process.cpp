#include "service-process.hpp"
#include "plugin-support.hpp"

#include <QCoreApplication>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QStandardPaths>
#include <QTcpSocket>
#include <QTimer>

ServiceProcess::ServiceProcess(QObject *parent) : QObject(parent)
{
	m_process = new QProcess(this);
	m_process->setProcessChannelMode(QProcess::SeparateChannels);

	connect(m_process, &QProcess::readyReadStandardOutput, this, &ServiceProcess::onStdout);
	connect(m_process, &QProcess::readyReadStandardError, this, &ServiceProcess::onStderr);
	connect(m_process, &QProcess::finished, this, &ServiceProcess::onFinished);
	connect(m_process, &QProcess::errorOccurred, this, &ServiceProcess::onErrorOccurred);
}

ServiceProcess::~ServiceProcess()
{
	stop();
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

QString ServiceProcess::findNodeExecutable()
{
	// PATH first - respects a church's own Node installation or nvm setup.
	QString onPath = QStandardPaths::findExecutable(QStringLiteral("node"));
	if (!onPath.isEmpty())
		return onPath;

#if defined(Q_OS_WIN)
	const QStringList candidates = {
		QStringLiteral("C:/Program Files/nodejs/node.exe"),
		QStringLiteral("C:/Program Files (x86)/nodejs/node.exe"),
		QDir::homePath() + QStringLiteral("/AppData/Roaming/nvm/current/node.exe"),
	};
#elif defined(Q_OS_MAC)
	const QStringList candidates = {
		QStringLiteral("/opt/homebrew/bin/node"),
		QStringLiteral("/usr/local/bin/node"),
		QStringLiteral("/usr/bin/node"),
	};
#else
	const QStringList candidates = {
		QStringLiteral("/usr/bin/node"),
		QStringLiteral("/usr/local/bin/node"),
		QStringLiteral("/snap/bin/node"),
	};
#endif

	for (const QString &candidate : candidates) {
		if (QFileInfo::exists(candidate))
			return candidate;
	}
	return QString();
}

QString ServiceProcess::findServiceRoot()
{
	// obs_module_file resolves inside the plugin's data directory, wherever
	// OBS installed it on this platform.
	char *dataPath = obs_module_file("service");
	if (dataPath) {
		QString path = QString::fromUtf8(dataPath);
		bfree(dataPath);
		if (QFileInfo::exists(path + QStringLiteral("/server/index.js")))
			return path;
	}

	// Development fallback: running from a source checkout.
	QDir dir(QCoreApplication::applicationDirPath());
	for (int i = 0; i < 6; ++i) {
		const QString candidate = dir.absolutePath() + QStringLiteral("/server/index.js");
		if (QFileInfo::exists(candidate))
			return dir.absolutePath();
		if (!dir.cdUp())
			break;
	}
	return QString();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

void ServiceProcess::start()
{
	if (m_process->state() != QProcess::NotRunning || m_ready)
		return;

	m_stopping = false;

	// If something is already listening on the default port, assume it is a
	// Bible Control service and use it. Two OBS instances, or a developer
	// running the service by hand, should not collide.
	QTcpSocket probe;
	probe.connectToHost(QStringLiteral("127.0.0.1"), BC_DEFAULT_PORT);
	if (probe.waitForConnected(250)) {
		probe.disconnectFromHost();
		m_port = BC_DEFAULT_PORT;
		m_ready = true;
		m_attached = true;
		setStatus(QStringLiteral("Attached to a Bible Control service already running on port %1").arg(m_port));
		bc_info("attached to existing service on port %d", m_port);
		emit ready(m_port);
		return;
	}

	m_nodePath = findNodeExecutable();
	if (m_nodePath.isEmpty()) {
		const QString message =
			QStringLiteral("Node.js was not found. Install Node.js 22 or newer from nodejs.org, "
				       "then restart OBS. Bible Control needs it to run the scripture service.");
		setStatus(message);
		bc_error("node executable not found");
		emit failed(message);
		return;
	}

	m_serviceRoot = findServiceRoot();
	if (m_serviceRoot.isEmpty()) {
		const QString message =
			QStringLiteral("The Bible Control service files are missing from the plugin's data "
				       "folder. Reinstall the plugin.");
		setStatus(message);
		bc_error("service root not found");
		emit failed(message);
		return;
	}

	launch();
}

void ServiceProcess::launch()
{
	setStatus(QStringLiteral("Starting the Bible Control service…"));

	QStringList args;
	args << m_serviceRoot + QStringLiteral("/server/index.js")
	     << QStringLiteral("--port") << QString::number(BC_DEFAULT_PORT)
	     // Managed mode: closing our stdin is how we ask it to shut down,
	     // which is more reliable than signals on Windows.
	     << QStringLiteral("--managed");

	m_process->setWorkingDirectory(m_serviceRoot);
	m_process->start(m_nodePath, args);

	if (!m_process->waitForStarted(5000)) {
		const QString message = QStringLiteral("Could not start the Bible Control service: %1")
						.arg(m_process->errorString());
		setStatus(message);
		bc_error("failed to start service: %s", qUtf8Printable(m_process->errorString()));
		emit failed(message);
	}
}

void ServiceProcess::stop()
{
	m_stopping = true;
	m_ready = false;

	if (m_attached || m_process->state() == QProcess::NotRunning)
		return;

	bc_info("stopping the Bible Control service");

	// Closing stdin is the cooperative shutdown signal.
	m_process->closeWriteChannel();

	if (!m_process->waitForFinished(3000)) {
		m_process->terminate();
		if (!m_process->waitForFinished(2000))
			m_process->kill();
	}
}

// ---------------------------------------------------------------------------
// Process output
// ---------------------------------------------------------------------------

void ServiceProcess::onStdout()
{
	m_stdoutBuffer.append(m_process->readAllStandardOutput());

	// stdout carries exactly one machine-readable handshake line.
	int newline;
	while ((newline = m_stdoutBuffer.indexOf('\n')) >= 0) {
		const QString line = QString::fromUtf8(m_stdoutBuffer.left(newline)).trimmed();
		m_stdoutBuffer.remove(0, newline + 1);
		if (!line.isEmpty())
			handleReadyLine(line);
	}
}

void ServiceProcess::handleReadyLine(const QString &line)
{
	static const QString marker = QStringLiteral("BIBLE_CONTROL_READY ");
	if (!line.startsWith(marker))
		return;

	const QByteArray json = line.mid(marker.length()).toUtf8();
	const QJsonDocument doc = QJsonDocument::fromJson(json);
	if (!doc.isObject()) {
		bc_warn("malformed ready line from service");
		return;
	}

	m_port = static_cast<quint16>(doc.object().value(QStringLiteral("port")).toInt(BC_DEFAULT_PORT));
	m_ready = true;
	m_restartCount = 0;

	setStatus(QStringLiteral("Bible Control service running on port %1").arg(m_port));
	bc_info("service ready on port %d", m_port);
	emit ready(m_port);
}

void ServiceProcess::onStderr()
{
	// The service logs to stderr; forward it into the OBS log so a problem on
	// Sunday can be diagnosed from one file.
	const QByteArray chunk = m_process->readAllStandardError();
	for (const QByteArray &line : chunk.split('\n')) {
		const QString text = QString::fromUtf8(line).trimmed();
		if (text.isEmpty())
			continue;
		if (text.contains(QStringLiteral("ERROR")))
			bc_error("service: %s", qUtf8Printable(text));
		else if (text.contains(QStringLiteral("WARN")))
			bc_warn("service: %s", qUtf8Printable(text));
		else
			bc_info("service: %s", qUtf8Printable(text));
	}
}

void ServiceProcess::onFinished(int exitCode, QProcess::ExitStatus status)
{
	m_ready = false;

	if (m_stopping) {
		setStatus(QStringLiteral("Service stopped."));
		return;
	}

	bc_warn("service exited unexpectedly (code %d)", exitCode);

	if (++m_restartCount > kMaxRestarts) {
		const QString message =
			QStringLiteral("The Bible Control service stopped %1 times and will not be restarted "
				       "automatically. Check the OBS log, then restart OBS.")
				.arg(kMaxRestarts);
		setStatus(message);
		emit failed(message);
		return;
	}

	// Back off a little so a crash loop does not saturate the CPU during a
	// broadcast.
	const int delayMs = 500 * m_restartCount;
	setStatus(QStringLiteral("Service stopped; restarting in %1 ms (attempt %2 of %3)…")
			  .arg(delayMs)
			  .arg(m_restartCount)
			  .arg(kMaxRestarts));

	QTimer::singleShot(delayMs, this, [this]() {
		if (!m_stopping)
			launch();
	});

	Q_UNUSED(status);
}

void ServiceProcess::onErrorOccurred(QProcess::ProcessError error)
{
	if (m_stopping || error == QProcess::Crashed)
		return; // handled by onFinished
	bc_warn("service process error: %s", qUtf8Printable(m_process->errorString()));
}

void ServiceProcess::setStatus(const QString &text)
{
	m_status = text;
	emit statusChanged(text);
}
