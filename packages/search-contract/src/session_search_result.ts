export type SessionSearchResult = {
  readonly session_id: string;
  readonly card_id: string | null;
  readonly card_number: number | null;
  readonly card_title: string | null;
  readonly card_status: string | null;
  readonly folder_id: string | null;
  readonly node_id: string | null;
  readonly status: string | null;
  readonly created_at: string | null;
  readonly backend: string | null;
  readonly agent_name: string | null;
  readonly review_required: boolean;
  readonly title: string;
  readonly excerpt: string;
  readonly updated_at: string | null;
  readonly folder_name: string | null;
  readonly parent_session_id: string | null;
  readonly best_match: {
    readonly event_id: number | null;
    readonly match_source: string;
    readonly excerpt: string;
    readonly event_type: string | null;
  };
  readonly evidence: readonly {
    readonly source: string;
    readonly event_id: number | null;
    readonly excerpt: string;
    readonly event_type: string | null;
  }[];
  readonly session_url: string;
};
