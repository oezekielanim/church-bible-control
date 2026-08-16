#pragma once

#include <QObject>
#include <QProcess>
#include <QString>

/**
 * Owns the Bible Control service process.
 *
 * The service is a Node.js program bundled in the plugin's data directory. The
 * plugin starts it when OBS loads and stops it when OBS quits, so the operator
 * never sees a terminal or has to remember to launch anything.
 *
 * Robustness rules, learned from the reality of a Sunday morning:
 *   - If the service dies, restart it. Up to a limit, then stop and say so
 *     rather than thrashing.
 *   - If Node is missing, fail loudly at load time with an actionable message,
 *     not silently at first use.
 *   - If a service is already listening (a second OBS, or one started by hand),
 *     attach to it instead of fighting over the port.
 */
class ServiceProcess : public QObject {
	Q_OBJECT

public:
	explicit ServiceProcess(QObject *parent = nullptr);
	~ServiceProcess() override;

	/** Start, or attach to an already-running service. */
	void start();
	void stop();

	bool isReady() const { return m_ready; }
	quint16 port() const { return m_port; }

	QString baseUrl() const { return QStringLiteral("http://127.0.0.1:%1").arg(m_port); }
	QString dockUrl() const { return baseUrl() + QStringLiteral("/dock/"); }
	QString displayUrl() const { return baseUrl() + QStringLiteral("/display/"); }

	/** Human-readable state for the dock's status line. */
	QString statusText() const { return m_status; }

signals:
	void ready(quint16 port);
	void failed(const QString &message);
	void statusChanged(const QString &status);

private slots:
	void onStdout();
	void onStderr();
	void onFinished(int exitCode, QProcess::ExitStatus status);
	void onErrorOccurred(QProcess::ProcessError error);

private:
	/** Locate `node` on PATH, or in the usual install locations. */
	static QString findNodeExecutable();
	/** Locate the bundled service directory inside the plugin's data folder. */
	static QString findServiceRoot();

	void setStatus(const QString &text);
	void launch();
	void handleReadyLine(const QString &line);

	QProcess *m_process = nullptr;
	QString m_nodePath;
	QString m_serviceRoot;
	QString m_status;
	QByteArray m_stdoutBuffer;

	quint16 m_port = 0;
	bool m_ready = false;
	bool m_stopping = false;
	bool m_attached = false; ///< true when we joined an existing service
	int m_restartCount = 0;

	static constexpr int kMaxRestarts = 5;
};
