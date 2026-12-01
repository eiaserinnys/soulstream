import Foundation

enum UsageWidgetLanguage: String {
    case ko, en, ja
    case zhHans = "zh-Hans"

    static var current: UsageWidgetLanguage {
        resolve(
            stored: UsageWidgetShared.defaults?.string(forKey: UsageWidgetShared.languageKey),
            preferred: Locale.preferredLanguages
        )
    }

    static func resolve(stored: String?, preferred: [String]) -> UsageWidgetLanguage {
        if let stored, let language = UsageWidgetLanguage(rawValue: stored) {
            return language
        }
        for tag in preferred.map({ $0.lowercased() }) {
            if let language = UsageWidgetLanguage(rawValue: String(tag.prefix(while: { $0 != "-" }))) {
                return language
            }
            if ["zh", "zh-cn", "zh-sg", "zh-hans"].contains(tag) || tag.hasPrefix("zh-hans-") {
                return .zhHans
            }
        }
        return .en
    }

    var strings: UsageWidgetStrings {
        switch self {
        case .ko: return .ko
        case .en: return .en
        case .ja: return .ja
        case .zhHans: return .zhHans
        }
    }

    private var locale: Locale {
        switch self {
        case .ko: return Locale(identifier: "ko_KR")
        case .en: return Locale(identifier: "en_US")
        case .ja: return Locale(identifier: "ja_JP")
        case .zhHans: return Locale(identifier: "zh_Hans_CN")
        }
    }

    func updateTime(from date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        if self == .ko {
            formatter.dateFormat = "M/d HH:mm"
        } else {
            formatter.setLocalizedDateFormatFromTemplate("MdHHmm")
        }
        return formatter.string(from: date)
    }

    func releaseTime(from date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = self == .ko ? .autoupdatingCurrent : locale
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }
}

struct UsageWidgetStrings {
    let title: String
    let signInTitle: String
    let signInDetail: String
    let serverPendingTitle: String
    let serverPendingDetail: String
    let connectionErrorTitle: String
    let connectionErrorDetail: String
    let firstCollectionDetail: String
    let noLimits: String
    let waitingForUpdate: String
    let updated: String
    let lastUpdated: String
    let offline: String
    let offlineWaiting: String
    let days: String
    let daysHours: String
    let hours: String
    let minutes: String
    let release: String

    static var current: UsageWidgetStrings {
        UsageWidgetLanguage.current.strings
    }

    static let ko = UsageWidgetStrings(
        title: "주간 사용량", // i18n-ko
        signInTitle: "앱에서 로그인 필요", // i18n-ko
        signInDetail: "앱을 열고 로그인하면 위젯에 연결됩니다.", // i18n-ko
        serverPendingTitle: "서버 대기 중", // i18n-ko
        serverPendingDetail: "사용량 서버가 준비되면 자동으로 갱신됩니다.", // i18n-ko
        connectionErrorTitle: "연결 오류", // i18n-ko
        connectionErrorDetail: "마지막 성공 데이터가 아직 없습니다.", // i18n-ko
        firstCollectionDetail: "첫 사용량 수집을 기다리고 있습니다.", // i18n-ko
        noLimits: "표시할 주간 한도가 없습니다.", // i18n-ko
        waitingForUpdate: "갱신 대기 중", // i18n-ko
        updated: "{time} 갱신", // i18n-ko
        lastUpdated: "마지막 {time} 갱신", // i18n-ko
        offline: "연결 오류 · 마지막 {time} 갱신", // i18n-ko
        offlineWaiting: "연결 오류 · 갱신 대기 중", // i18n-ko
        days: "{days}일", // i18n-ko
        daysHours: "{days}일 {hours}시간", // i18n-ko
        hours: "{hours}시간", // i18n-ko
        minutes: "{minutes}분", // i18n-ko
        release: "{time} 해제 예정" // i18n-ko
    )

    static let en = UsageWidgetStrings(
        title: "Weekly usage",
        signInTitle: "Sign-in required",
        signInDetail: "Open the app and sign in to connect the widget.",
        serverPendingTitle: "Awaiting server",
        serverPendingDetail: "Updates automatically when the server is ready.",
        connectionErrorTitle: "Connection error",
        connectionErrorDetail: "No data received yet.",
        firstCollectionDetail: "Waiting for the first usage data.",
        noLimits: "No weekly limits to show.",
        waitingForUpdate: "Waiting for update",
        updated: "Updated {time}",
        lastUpdated: "As of {time}",
        offline: "Offline · {time}",
        offlineWaiting: "Offline · Waiting",
        days: "{days} d",
        daysHours: "{days} d {hours} h",
        hours: "{hours} h",
        minutes: "{minutes} min",
        release: "{time} reset"
    )

    static let ja = UsageWidgetStrings(
        title: "週間使用量",
        signInTitle: "ログインが必要",
        signInDetail: "アプリを開いてログインすると、ウィジェットが接続されます。",
        serverPendingTitle: "サーバー待ち",
        serverPendingDetail: "使用量サーバーの準備ができると自動で更新します。",
        connectionErrorTitle: "接続エラー",
        connectionErrorDetail: "取得できたデータはまだありません。",
        firstCollectionDetail: "最初の使用量データを待っています。",
        noLimits: "表示できる週間上限はありません。",
        waitingForUpdate: "更新待ち",
        updated: "{time} 更新",
        lastUpdated: "最終更新 {time}",
        offline: "接続エラー · {time}",
        offlineWaiting: "接続エラー · 更新待ち",
        days: "{days}日",
        daysHours: "{days}日 {hours}時間",
        hours: "{hours}時間",
        minutes: "{minutes}分",
        release: "{time}解除"
    )

    static let zhHans = UsageWidgetStrings(
        title: "每周用量",
        signInTitle: "需要在应用中登录",
        signInDetail: "打开应用并登录后，即可连接小组件。",
        serverPendingTitle: "等待服务器",
        serverPendingDetail: "用量服务器就绪后会自动更新。",
        connectionErrorTitle: "连接错误",
        connectionErrorDetail: "尚未成功获取过数据。",
        firstCollectionDetail: "正在等待首次采集用量。",
        noLimits: "没有可显示的每周上限。",
        waitingForUpdate: "等待更新",
        updated: "{time} 更新",
        lastUpdated: "上次更新 {time}",
        offline: "连接错误 · {time}",
        offlineWaiting: "连接错误 · 等待更新",
        days: "{days}天",
        daysHours: "{days}天 {hours}小时",
        hours: "{hours}小时",
        minutes: "{minutes}分钟",
        release: "{time} 恢复"
    )
}

extension String {
    func filling(_ values: [String: String]) -> String {
        values.reduce(self) { $0.replacingOccurrences(of: "{\($1.key)}", with: $1.value) }
    }
}
