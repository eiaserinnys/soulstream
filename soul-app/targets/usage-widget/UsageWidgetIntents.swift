import AppIntents
import WidgetKit

struct UsageNodeEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Node")
    static var defaultQuery = UsageNodeQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }
}

struct UsageNodeQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [UsageNodeEntity] {
        availableNodes().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [UsageNodeEntity] {
        availableNodes()
    }

    func defaultResult() async -> UsageNodeEntity? {
        availableNodes().first
    }

    private func availableNodes() -> [UsageNodeEntity] {
        UsageWidgetShared.cachedSummary()?.nodes.map {
            UsageNodeEntity(id: $0.nodeId, name: $0.nodeId)
        } ?? []
    }
}

struct UsageWidgetConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Weekly usage"
    static var description = IntentDescription("Choose the node the widget shows first.")

    @Parameter(title: "Default node")
    var node: UsageNodeEntity?
}

struct PreviousUsageNodeIntent: AppIntent {
    static var title: LocalizedStringResource = "Previous node"

    @Parameter(title: "Current node")
    var currentNodeID: String

    init() {
        currentNodeID = ""
    }

    init(currentNodeID: String) {
        self.currentNodeID = currentNodeID
    }

    func perform() async throws -> some IntentResult {
        UsageWidgetShared.moveSelection(from: currentNodeID, direction: -1)
        WidgetCenter.shared.reloadTimelines(ofKind: UsageWidgetShared.kind)
        return .result()
    }
}

struct NextUsageNodeIntent: AppIntent {
    static var title: LocalizedStringResource = "Next node"

    @Parameter(title: "Current node")
    var currentNodeID: String

    init() {
        currentNodeID = ""
    }

    init(currentNodeID: String) {
        self.currentNodeID = currentNodeID
    }

    func perform() async throws -> some IntentResult {
        UsageWidgetShared.moveSelection(from: currentNodeID, direction: 1)
        WidgetCenter.shared.reloadTimelines(ofKind: UsageWidgetShared.kind)
        return .result()
    }
}
