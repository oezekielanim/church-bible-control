#include "api-client.hpp"
#include "plugin-support.hpp"

#include <QJsonDocument>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QTimer>
#include <QUrl>

namespace {
constexpr int kTimeoutMs = 8000;
}

ApiClient::ApiClient(QObject *parent) : QObject(parent)
{
	m_network = new QNetworkAccessManager(this);
	// The service is always on loopback; a proxy would break it and leak
	// scripture requests to whatever the machine's proxy is.
	m_network->setProxy(QNetworkProxy(QNetworkProxy::NoProxy));
}

void ApiClient::command(const QString &action, const QJsonObject &params, Callback callback)
{
	send(QStringLiteral("POST"), QStringLiteral("/api/command/") + action, params, std::move(callback));
}

void ApiClient::get(const QString &path, Callback callback)
{
	send(QStringLiteral("GET"), path, {}, std::move(callback));
}

void ApiClient::post(const QString &path, const QJsonObject &body, Callback callback)
{
	send(QStringLiteral("POST"), path, body, std::move(callback));
}

void ApiClient::send(const QString &method, const QString &path, const QJsonObject &body, Callback callback)
{
	if (m_baseUrl.isEmpty()) {
		if (callback)
			callback(false, {}, QStringLiteral("The Bible Control service is not running yet."));
		return;
	}

	QNetworkRequest request{QUrl(m_baseUrl + path)};
	request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
	request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);

	QNetworkReply *reply = nullptr;
	if (method == QLatin1String("GET")) {
		reply = m_network->get(request);
	} else {
		reply = m_network->post(request, QJsonDocument(body).toJson(QJsonDocument::Compact));
	}

	// Never let a hung request keep a callback (and its captures) alive.
	auto *timer = new QTimer(reply);
	timer->setSingleShot(true);
	connect(timer, &QTimer::timeout, reply, [reply]() {
		if (reply->isRunning())
			reply->abort();
	});
	timer->start(kTimeoutMs);

	connect(reply, &QNetworkReply::finished, this, [reply, callback = std::move(callback)]() {
		reply->deleteLater();

		const QByteArray payload = reply->readAll();
		QJsonObject object = QJsonDocument::fromJson(payload).object();

		if (reply->error() != QNetworkReply::NoError) {
			// Prefer the service's own worded error over Qt's generic one -
			// it is written for the operator.
			QString message = object.value(QStringLiteral("error"))
						  .toObject()
						  .value(QStringLiteral("message"))
						  .toString();
			if (message.isEmpty())
				message = reply->errorString();

			bc_debug("request failed: %s", qUtf8Printable(message));
			if (callback)
				callback(false, object, message);
			return;
		}

		if (callback)
			callback(true, object, QString());
	});
}
