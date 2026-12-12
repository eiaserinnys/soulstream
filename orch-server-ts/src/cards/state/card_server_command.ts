import type { CardWorkExecution } from '../card_work_lifecycle.js';

export type ServerCardCommand =
 | {type:'START_WORK';execution:CardWorkExecution}
 | {type:'CONFIRM_EXECUTION';requestId:string;sessionId:string;execution?:CardWorkExecution}
 | {type:'DISPATCH';sessionId:string;nodeId:string;expectedVersion:number}
 | {type:'RESUME_LONG_LIMIT';sessionId:string;nodeId?:string;expectedVersion:number}
 | {type:'BLOCK_FOR_LIMIT';sessionId:string;terminationEventId:number|null}
 | {type:'RESUME_SHORT_LIMIT';sessionId:string;resumeAt:string;now:number}
 | {type:'RESUME_VERIFICATION';sessionId:string;wakeAt:string;generation?:string|null}
 | {type:'NOTE_MISSING'};

/** Ordered SQL boundaries; the verdict transitions decide whether each is needed. */
export const CARD_SERVER_EVIDENCE_STAGES = {
 START_WORK:['execution','claim'],
 CONFIRM_EXECUTION:['executionSession','executionStatus'],
 DISPATCH:['pending'],
 RESUME_LONG_LIMIT:['pending'],
 BLOCK_FOR_LIMIT:['termination','limitReset'],
 RESUME_SHORT_LIMIT:['pending'],
 RESUME_VERIFICATION:[],NOTE_MISSING:[],
} as const;
export type ServerEvidenceStage = 'ownerState' | typeof CARD_SERVER_EVIDENCE_STAGES[keyof typeof CARD_SERVER_EVIDENCE_STAGES][number];
export const SERVER_EVIDENCE_LABELS:Record<ServerEvidenceStage,string>={
 ownerState:'담당 세션 상태',execution:'실행 등록',claim:'담당 후보',executionSession:'실행 세션',executionStatus:'실행 뒤 상태 변경',
 pending:'미확인 실행 요청',termination:'현재 한도 종료',limitReset:'한도 해제 시각',
};
