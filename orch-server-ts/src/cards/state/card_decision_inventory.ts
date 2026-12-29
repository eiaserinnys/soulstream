import type {CardDecisionCommand} from './card_decision_facts.js';
/** Actor/input-only gates run before lookup, locking and version checks. No card facts enter this table. */
export const CARD_COMMAND_ENTRY_RULES:Partial<Record<CardDecisionCommand,readonly {
 when:'always'|'hasMode'|'requestedSpoken';kinds:readonly string[];session?:true;failure:string;
}[]>>={
 ...Object.fromEntries(['BULK_SET_STATUS','MERGE_SOURCE','UPDATE_UNSTARTED'].map(command=>[command,[{when:'always' as const,kinds:['agent'],session:true as const,failure:'maintenanceSession'}]])),
 START_WORK:[{when:'always',kinds:['agent'],session:true,failure:'workOwner'}],
 ANSWER_QUESTION:[{when:'always',kinds:['user'],failure:'humanAnswer'}],
 ADD_COMMENT:[
  {when:'hasMode',kinds:['agent'],session:true,failure:'commentTrustedMode'},
  {when:'requestedSpoken',kinds:['agent','llm'],failure:'commentTrustedSpoken'},
 ],
};
const control='cards/card_control_plane_service.ts';
const clearAssignment='cards/clear_assignment.ts#clearAssignment';
const deletion='session/session_deletion_repository.ts#deleteSession';
/** Every operational command has an explicit runtime connection. */
export const CARD_RUNTIME_DECISION_CALLS={
 CREATE:[`${control}#createCard`,`${control}#createCardTx`],
 SET_STATUS:[`${control}#setCardStatus`,clearAssignment],REQUEST_REVIEW:[`${control}#requestCardReview`],
 HUMAN_INPUT:[`${control}#resumeBlockedCardOnHumanInput`],ASK_QUESTION:[`${control}#askQuestion`],
 ANSWER_QUESTION:[`${control}#answerQuestion`],WITHDRAW_QUESTION:[`${control}#withdrawQuestion`],
 ADD_COMMENT:[`${control}#addComment`,`${control}#addCommentTx`],
 START_WORK:[`${control}#startCardWork`],CONFIRM_EXECUTION:[`${control}#recordExecution`],
 DISPATCH:[`${control}#recordDispatch`],RESUME_LONG_LIMIT:[`${control}#resumeDispatchedCard`],
 BLOCK_FOR_LIMIT:[`${control}#blockCardForLimit`],RESUME_SHORT_LIMIT:[`${control}#resumeLimitedCard`],
 RESUME_VERIFICATION:[`${control}#resumeVerificationCard`],NOTE_MISSING:[`${control}#noteMissingAssignee`],
 BULK_SET_STATUS:[`${control}#applyStatusTx`],
 MERGE_SOURCE:['cards/card_maintenance_service.ts#mergeCards'],
 UPDATE_UNSTARTED:['cards/card_maintenance_service.ts#updateUnstartedCard','cards/card_maintenance_service.ts#mergeCards'],
 SAVE_EXECUTION_SETTINGS:[`${control}#saveExecutionSettings`],PATCH_CARD_CONTROL:[`${control}#patchCard`,clearAssignment],
 REGISTER_REPLACEMENT:['control_plane/repositories/session_card_replacement.ts#applySessionCardReplacement'],
 RELEASE_RESERVATION:[deletion],
} as const;
export const CARD_RUNTIME_DECISION_IMPORTERS=[control,'cards/clear_assignment.ts','cards/card_policy.ts','cards/card_server_evidence_reader.ts','cards/card_remaining_evidence_reader.ts','cards/card_maintenance_service.ts','cards/card_maintenance_tx.ts','cards/control_plane/card_patch.ts','control_plane/repositories/session_card_replacement.ts','session/session_deletion_repository.ts'] as const;
export const CARD_COMMAND_SOURCES={
 CREATE:[control,'createCardMutation'],SET_STATUS:[control,'setCardStatus'],REQUEST_REVIEW:[control,'requestCardReview'],HUMAN_INPUT:[control,'resumeBlockedCardOnHumanInput'],ASK_QUESTION:[control,'askQuestion'],ANSWER_QUESTION:[control,'answerQuestion'],WITHDRAW_QUESTION:[control,'withdrawQuestion'],ADD_COMMENT:[control,'applyAddCommentTx'],START_WORK:[control,'startCardWork'],CONFIRM_EXECUTION:[control,'recordExecution'],DISPATCH:[control,'recordDispatch'],BLOCK_FOR_LIMIT:[control,'blockCardForLimit'],RESUME_SHORT_LIMIT:[control,'resumeLimitedCard'],RESUME_LONG_LIMIT:[control,'resumeDispatchedCard'],RESUME_VERIFICATION:[control,'resumeVerificationCard'],NOTE_MISSING:[control,'noteMissingAssignee'],BULK_SET_STATUS:['cards/card_maintenance_service.ts','bulkSetCardStatus'],MERGE_SOURCE:['cards/card_maintenance_service.ts','mergeCards'],UPDATE_UNSTARTED:['cards/card_maintenance_service.ts','updateUnstartedCard'],SAVE_EXECUTION_SETTINGS:[control,'saveExecutionSettings'],PATCH_CARD_CONTROL:[control,'patchCard'],REGISTER_REPLACEMENT:['control_plane/repositories/session_card_replacement.ts','applySessionCardReplacement'],RELEASE_RESERVATION:['session/session_deletion_repository.ts','deleteSession'],
} as const satisfies Record<CardDecisionCommand,readonly [string,string]>;
export const CARD_RUNTIME_SQL_WRITERS=[
 'cards/card_control_plane_service.ts:INSERT',
 'cards/card_dispatch_runtime.ts:UPDATE',
 'cards/control_plane/card_patch.ts:UPDATE',
 'cards/control_plane/card_move.ts:UPDATE',
 'librarian/questions.ts:UPDATE',
] as const;

/** Public entry families, independent of the state-dependent permission result. */
export const CARD_COMMAND_ENTRANCES:Record<CardDecisionCommand,readonly ('human'|'agent'|'server')[]>={
 CREATE:['human','agent'],SET_STATUS:['human','agent','server'],REQUEST_REVIEW:['human','agent'],HUMAN_INPUT:['server'],
 ASK_QUESTION:['human','agent','server'],ANSWER_QUESTION:CARD_COMMAND_ENTRY_RULES.ANSWER_QUESTION![0]!.kinds.map(kind=>({user:'human',agent:'agent',system:'server'} as const)[kind as 'user'|'agent'|'system']),WITHDRAW_QUESTION:['human','agent'],ADD_COMMENT:['human','agent'],
 START_WORK:['agent'],CONFIRM_EXECUTION:['human','agent','server'],DISPATCH:['server'],BLOCK_FOR_LIMIT:['server'],RESUME_SHORT_LIMIT:['server'],RESUME_LONG_LIMIT:['server'],RESUME_VERIFICATION:['server'],NOTE_MISSING:['server'],
 BULK_SET_STATUS:['agent'],MERGE_SOURCE:['agent'],UPDATE_UNSTARTED:['agent'],SAVE_EXECUTION_SETTINGS:['human','agent'],PATCH_CARD_CONTROL:['human','agent','server'],REGISTER_REPLACEMENT:['agent'],RELEASE_RESERVATION:['server'],
};

export const CARD_COMMAND_CALLERS:Record<CardDecisionCommand,readonly string[]>={
 ...Object.fromEntries(Object.entries(CARD_COMMAND_SOURCES).map(([command,source])=>[command,[source.join('#')]])) as unknown as Record<CardDecisionCommand,readonly string[]>,
 CREATE:[`${control}#createCard`,`${control}#createCardTx`,`${control}#createCardMutation`],
 SET_STATUS:[`${control}#setCardStatus`,clearAssignment],
 PATCH_CARD_CONTROL:[`${control}#patchCard`,clearAssignment],
 ADD_COMMENT:[`${control}#addComment`,`${control}#addCommentTx`,`${control}#applyAddCommentTx`,'cards/card_work_dispatch_service.ts#accept'],
 CONFIRM_EXECUTION:['cards/card_execution_service.ts#observe','cards/card_execution_service.ts#observeOnce','cards/card_execution_service.ts#observePendingForNode','cards/card_execution_service.ts#sendAndObserve'],
 BULK_SET_STATUS:['cards/card_maintenance_service.ts#bulkSetCardStatus',`${control}#applyStatusTx`],
 UPDATE_UNSTARTED:['cards/card_maintenance_service.ts#updateUnstartedCard','cards/card_maintenance_service.ts#mergeCards'],
 REGISTER_REPLACEMENT:['control_plane/repositories/session_card_replacement.ts#applySessionCardReplacement'],
};

export const CARD_COMMENT_ENTRY_ACTORS={direct:['human','agent'],followup:['agent']} as const;
