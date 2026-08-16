#pragma once

#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QObject>
#include <QString>

#include <functional>

/**
 * Thin HTTP client for the local Bible Control service.
 *
 * Everything is asynchronous. The plugin runs on OBS's Qt UI thread, and a
 * blocking request there would stall the whole interface - including the
 * preview - which is exactly what spec section 22 forbids.
 */
class ApiClient : public QObject {
	Q_OBJECT

public:
	using Callback = std::function<void(bool ok, const QJsonObject &data, const QString &error)>;

	explicit ApiClient(QObject *parent = nullptr);

	void setBaseUrl(const QString &baseUrl) { m_baseUrl = baseUrl; }
	QString baseUrl() const { return m_baseUrl; }

	/** POST /api/command/<action> - the same dispatcher the dock uses. */
	void command(const QString &action, const QJsonObject &params = {}, Callback callback = nullptr);

	void get(const QString &path, Callback callback);
	void post(const QString &path, const QJsonObject &body, Callback callback = nullptr);

private:
	void send(const QString &method, const QString &path, const QJsonObject &body, Callback callback);

	QNetworkAccessManager *m_network;
	QString m_baseUrl;
};
