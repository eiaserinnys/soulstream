import AppIntents
import SwiftUI
import WidgetKit

struct WeeklySegmentBar: View {
    static let segmentCount = 7
    private static let segmentGap: CGFloat = 1
    private static let barHeight: CGFloat = 4
    private static let cursorWidth: CGFloat = 2
    private static let cursorHeight: CGFloat = 10

    let usedPercent: Double
    let elapsed: Double?

    private var fillColor: Color {
        let used = usedPercent
        return used >= 95 ? .red : used >= 80 ? .orange : .accentColor
    }

    private func segmentFill(_ index: Int) -> CGFloat {
        let filled = usedPercent / 100 * Double(Self.segmentCount) - Double(index)
        return CGFloat(min(1, max(0, filled)))
    }

    var body: some View {
        GeometryReader { proxy in
            let gaps = Self.segmentGap * CGFloat(Self.segmentCount - 1)
            let segmentWidth = max(0, (proxy.size.width - gaps) / CGFloat(Self.segmentCount))
            ZStack(alignment: .leading) {
                HStack(spacing: Self.segmentGap) {
                    ForEach(0..<WeeklySegmentBar.segmentCount, id: \.self) { index in
                        ZStack(alignment: .leading) {
                            Color.primary.opacity(0.16)
                            Rectangle()
                                .fill(fillColor)
                                .frame(width: segmentWidth * segmentFill(index))
                        }
                        .frame(width: segmentWidth, height: Self.barHeight)
                        .clipShape(Capsule())
                    }
                }
                if let elapsed {
                    Capsule()
                        .fill(Color.primary)
                        .frame(width: Self.cursorWidth, height: Self.cursorHeight)
                        .offset(x: min(max(0, proxy.size.width * CGFloat(elapsed) - Self.cursorWidth / 2), proxy.size.width - Self.cursorWidth))
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .leading)
        }
        .frame(height: Self.barHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityValue(Text("\(Int(usedPercent.rounded()))%"))
    }
}

struct UsageWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: UsageWidgetEntry

    private var strings: UsageWidgetStrings {
        .current
    }

    var body: some View {
        Group {
            switch entry.state {
            case .credentialsMissing:
                statusView(
                    title: strings.signInTitle,
                    detail: strings.signInDetail,
                    icon: "person.crop.circle.badge.exclamationmark"
                )
            case .serverPending:
                statusView(
                    title: strings.serverPendingTitle,
                    detail: strings.serverPendingDetail,
                    icon: "clock.badge.exclamationmark"
                )
            case .connectionError:
                if let node = entry.node {
                    content(node, connectionError: true)
                } else {
                    statusView(
                        title: strings.connectionErrorTitle,
                        detail: strings.connectionErrorDetail,
                        icon: "wifi.exclamationmark"
                    )
                }
            case .ready:
                if let node = entry.node {
                    content(node, connectionError: false)
                } else {
                    statusView(
                        title: strings.serverPendingTitle,
                        detail: strings.firstCollectionDetail,
                        icon: "clock"
                    )
                }
            }
        }
        .containerBackground(for: .widget) {
            Color("$widgetBackground")
        }
        .widgetURL(URL(string: "soulstream://usage"))
    }

    private func statusView(title: String, detail: String, icon: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(strings.title, systemImage: icon)
                .font(.headline)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Spacer()
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text(detail)
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func content(_ node: UsageSummaryNode, connectionError: Bool) -> some View {
        if family == .systemSmall && node.gauges.count > 3 {
            ViewThatFits(in: .vertical) {
                smallContent(node, connectionError: connectionError, showBars: true, showUpdated: true)
                smallContent(node, connectionError: connectionError, showBars: true, showUpdated: false)
                smallContent(node, connectionError: connectionError, showBars: false, showUpdated: false)
            }
            .frame(maxHeight: .infinity, alignment: .top)
        } else {
            regularContent(node, connectionError: connectionError)
        }
    }

    private func header(_ node: UsageSummaryNode) -> some View {
        HStack(spacing: 8) {
            if family == .systemMedium {
                Button(intent: PreviousUsageNodeIntent(currentNodeID: node.nodeId)) {
                    Image(systemName: "chevron.left")
                }
                .buttonStyle(.plain)
            }
            Text(node.nodeId)
                .font(.headline)
                .lineLimit(1)
            Spacer(minLength: 4)
            if family == .systemMedium {
                Button(intent: NextUsageNodeIntent(currentNodeID: node.nodeId)) {
                    Image(systemName: "chevron.right")
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func updatedText(_ node: UsageSummaryNode, connectionError: Bool) -> some View {
        Text(updatedLabel(node.fetchedAt, stale: node.stale, connectionError: connectionError))
        .font(.caption2)
        .foregroundStyle(.tertiary)
        .lineLimit(1)
    }

    private func smallContent(_ node: UsageSummaryNode, connectionError: Bool, showBars: Bool, showUpdated: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            header(node)
            ForEach(node.gauges) { gauge in
                gaugeRow(gauge, compact: true, showBar: showBars)
            }
            if showUpdated {
                Spacer(minLength: 0)
                updatedText(node, connectionError: connectionError)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func mediumGrid(_ gauges: [UsageGauge]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(0..<2) { row in
                HStack(alignment: .top, spacing: 16) {
                    ForEach(0..<2) { column in
                        gaugeRow(gauges[row * 2 + column], compact: true, showBar: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }

    private func regularContent(_ node: UsageSummaryNode, connectionError: Bool) -> some View {
        VStack(alignment: .leading, spacing: family == .systemSmall ? 6 : 8) {
            header(node)

            if node.gauges.isEmpty {
                Spacer()
                Text(strings.noLimits)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            } else if family == .systemMedium && node.gauges.count > 3 {
                mediumGrid(node.gauges)
            } else {
                ForEach(node.gauges) { gauge in
                    gaugeRow(gauge, compact: family == .systemSmall, showBar: true)
                }
            }

            Spacer(minLength: 0)
            updatedText(node, connectionError: connectionError)
        }
    }

    private func gaugeRow(_ gauge: UsageGauge, compact: Bool, showBar: Bool) -> some View {
        let blockedClaude = gauge.id == "claude" && gauge.remainingPercent == 0
        return VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(gauge.label)
                    .font(.caption)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let resetCountdown = gauge.resetLabel ?? gauge.resetCountdown(at: entry.date, compact: compact) {
                    Text(resetCountdown)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                Text("\(Int(gauge.usedPercent.rounded()))%")
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(blockedClaude ? .red : .primary)
                    .fixedSize(horizontal: true, vertical: false)
            }
            if showBar {
                WeeklySegmentBar(
                    usedPercent: gauge.usedPercent,
                    elapsed: gauge.elapsedFraction(at: entry.date)
                )
            }
        }
    }

    private func updatedLabel(_ value: String?, stale: Bool, connectionError: Bool) -> String {
        let language = UsageWidgetLanguage.current
        let waiting = connectionError ? language.strings.offlineWaiting : language.strings.waitingForUpdate
        guard let value else {
            return waiting
        }
        let preciseISO = ISO8601DateFormatter()
        preciseISO.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = preciseISO.date(from: value) ?? ISO8601DateFormatter().date(from: value) else {
            return waiting
        }
        let template = connectionError
            ? language.strings.offline
            : stale ? language.strings.lastUpdated : language.strings.updated
        return template.filling(["time": language.updateTime(from: date)])
    }
}

struct UsageWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: UsageWidgetShared.kind,
            intent: UsageWidgetConfigurationIntent.self,
            provider: UsageWidgetProvider()
        ) { entry in
            UsageWidgetView(entry: entry)
        }
        .configurationDisplayName("Weekly usage")
        .description("Shows weekly Claude·Fable·Codex·Antigravity usage by node.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct UsageWidgetBundle: WidgetBundle {
    var body: some Widget {
        UsageWidget()
    }
}
