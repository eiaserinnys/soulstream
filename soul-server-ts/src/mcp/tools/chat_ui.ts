import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResult, jsonResult, type CallToolResult } from "@soulstream/mcp-contract";
import {
  canonicalJson,
  renderText,
  validateChatUiDocument,
} from "@soulstream/chat-ui";
import { z } from "zod";
import { EventAcknowledgementTimeoutError } from "../../upstream/event_outbox_pump.js";
import { getCurrentMcpCallerSessionId } from "../request_context.js";
import type { McpRuntime } from "../runtime.js";
import { validateChatUiImages } from "./chat_ui_attachments.js";

const DOCUMENT_DESCRIPTION = `{schema_version:1, title?, body:[노드], units?, data?, fields?, computed?, sources?, assumptions?:[문자열]}. 상한: 문서 JSON UTF-8 131072바이트, 노드 200개, 노드와 식 깊이 12, computed 100개.
노드(모두 id 필수, visibleWhen?은 boolean 식). 종류는 kind에 적는다.
표시 부품: stats{label?,tiles:[{label,value,unit?,note?,tone?}] 2~4개} | badge{label,tone} | table{label?,columns:[{key,label,type?:"text"|"number"|"badge"|"link",wrap?,unit?}] 1~8개,rows:[{열 key:셀}] 0~50개} | list{label?,numbered?,items:[{id,title,note?,badge?,value?,url?}] 0~50개} | bars{label?,unit?,max?,series?:[{key,label}] 2~4개,items:[{label,value,tone?,excluded?}] 1~20개} | line{label?,unit?,series:[{label,points:[{x,y}] 2~200개}] 1~4개,baseline?:{value,label}} | steps{items:[{title,state:"done"|"current"|"pending"|"failed",note?,time?}] 1~20개} | compare{columns:[{id,title,selected?,items:[{text,mark?:"yes"|"no"|"partial"}] 1~12개}] 2~3개} | flow{nodes:[{id,title,col:1~4,row:1~4,note?,tone?}] 1~12개,edges:[{from,to,both?}] 0~24개} | image{attachment_id,alt,caption?} | html{html,height,alt}.
tone: "neutral"|"good"|"warn"|"bad"|"info". value와 text는 문자열, 수, parts의 값 객체 가운데 하나다. table 셀은 그 값이나 badge 열의 {label,tone}, link 열의 {label,url}, 또는 null이다. url은 https다. bars에 series가 있으면 value는 series 수만큼의 수 배열이다. line의 x는 오름차순 ISO 시각이다. compare는 selected를 한 열에만 둔다. flow의 nodes는 같은 칸에 둘 수 없고 edges는 자기 연결과 중복이 안 된다. image는 이 실행의 세션 산출 첨부만 쓴다. html은 UTF-8 32768바이트 이하, height는 정수 80~480이고 스크립트와 외부 자원은 막힌다.
live: list는 items 대신 live를, stats는 tiles 대신 live를 둔다. live가 있으면 items나 tiles를 두지 않는다. list.live: {source:"card",card_ids:[1~20개]} | {source:"card_list",folder_id?,statuses?:[카드 상태 1~10개],include_completed?,limit?:1~50(기본 20)} | {source:"session",session_ids:[1~20개]} | {source:"node",node_ids?:[1~20개](없으면 모든 노드)}. stats.live: {source:"node",node_id}. id는 1~256자다.
조작 부품: heading{level:1~3,parts} | text{parts,emphasis?:"strong"} | caption{parts} | group{layout:"stack"|"row"|"wrap",children} | slider{field,label} | checkbox{field,label} | form{items:[{field,label}],submitLabel,action:{type:"compose",parts?}} | button{label,action} | entity{label,details:parts,source?} | citation{source}. entity는 누르면 details가 펼쳐지는 항목이다.
parts: 문자열 또는 {value:{data|field|computed:키},format?:"plain"|"number"|"percent",digits?,unit?}의 배열.
fields: 키→ number{initial,min,max,step,unit} | text{initial,maxLength} | boolean{initial} | choice{initial,options:[{id,label}]} | selection{initial:[],options}. 종류는 type에 적는다. choice와 selection의 initial은 options의 id이고 화면에는 label이 보인다.
units: 키→{dims:{차원:지수},symbol,scale}. 예: 원 {dims:{"currency:KRW":1},symbol:"원",scale:1}, 시간 {dims:{time:1},symbol:"h",scale:3600}, 무차원 {dims:{},symbol:"",scale:1}. 숫자 값에는 unit 키가 필수다.
data: 키→{value,unit?,source?}. computed: 키→식. 식: {op:"const",value,unit?} | {op:"ref",ref:{data|field|computed:키}} | add,mul(args 둘 이상) | sub,div,eq,lt,lte(args 둘) | and,or | not | if(args:[조건,참,거짓]). 차원이 맞지 않는 식은 거부된다. computed 수를 parts에 쓸 때는 unit을 준다.
action: {type:"compose",parts?}(입력창에 글을 더한다. 전송은 사용자가 한다) | {type:"set",field,value} | {type:"reset"} | {type:"copy"} | {type:"open_source",source}.
sources: 키→{type:"assumption",label,note?} | {type:"external_link",label,url(https)}. source에는 이 키를 쓴다.
키와 id는 영문자로 시작하는 영문, 숫자, 밑줄이고 48자 이하다.`;

export function registerChatUiTools(server: McpServer, runtime: McpRuntime): void {
  server.registerTool(
    "publish_chat_ui",
    {
      description: `답변에 표, 수치, 도표, 진행 단계, 비교, 흐름, 그림, 작은 보고가 글보다 잘 전할 때 채팅 답 안에 화면을 조립해 한 번 내보낸다. 조작할 것이 없어도 쓴다.
부품 고르기: 수치 몇 개는 stats, 행과 열은 table, 항목 나열은 list, 크기 비교는 bars, 시간에 따른 값은 line, 진행은 steps, 안 견주기는 compare, 순서와 연결은 flow, 이 실행에서 만든 그림 첨부는 image, 그 밖의 작은 보고는 html(스크립트와 외부 자원은 막힌다), 짧은 상태 표시는 badge.
실시간: 카드, 카드 목록, 세션, 노드의 지금 값은 list.live와 stats.live로 묶는다. 화면이 보는 사람의 권한으로 읽고 저절로 갱신하니 값을 문서에 옮겨 적지 않는다.
조작: 값을 바꿔 보거나 고르게 할 때 fields와 조작 부품(slider, checkbox, form, button 등)을 쓴다. 조작은 사용자 화면에서만 계산되며 모델을 다시 부르지 않는다.
화면에 낸 내용을 글 답변에서 되풀이하지 않는다. 화면은 대화에 완성된 상태로 표시되고 고칠 수 없다(고치려면 새 publication_key로 다시 낸다). 화면을 그리지 못하는 곳에서는 같은 내용이 글로 보인다. title은 맨 위에 제목으로 표시되니 body의 heading으로 되풀이하지 않는다. 검증에 실패하면 결과의 path와 reason을 보고 고쳐 같은 publication_key로 다시 부른다.
부품별 키와 상한은 document 인자 설명에 있다.`,
      inputSchema: z.object({
        publication_key: z.string().min(1).max(64),
        document: z.record(z.string(), z.unknown()).describe(DOCUMENT_DESCRIPTION),
      }).strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ publication_key, document }, extra) => {
      const sessionId = getCurrentMcpCallerSessionId();
      if (!sessionId) return errorResult("호출 세션 정보를 찾을 수 없습니다.");

      const task = runtime.taskManager.getTask(sessionId);
      if (!task?.executionRegistration || task.orchestrationPurpose) {
        return errorResult("실행 중인 세션에서만 사용할 수 있습니다.");
      }

      const validation = validateChatUiDocument(document);
      if (!validation.ok) {
        const message = validation.errors
          .map((issue) => `${issue.path}: ${issue.reason}`)
          .join("\n");
        return errorResultWithContent(message, {
          code: "INVALID_CHAT_UI",
          errors: validation.errors,
        });
      }

      const doc = validation.document;
      const registrationId = task.executionRegistration.registrationId;
      const outputCommandId = task.runner?.dispatcher.activeExecutionCommandId?.();
      const images = await validateChatUiImages(doc.body, runtime, sessionId, outputCommandId, extra.signal);
      if (images.errors.length) return errorResultWithContent(images.errors.map(issue => `${issue.path}: ${issue.reason}`).join("\n"), { code: "INVALID_CHAT_UI", errors: images.errors });
      if (images.ids.length && (task.runner?.dispatcher.activeExecutionCommandId?.() !== outputCommandId || runtime.taskManager.getTask(sessionId)?.executionRegistration?.registrationId !== registrationId)) {
        return errorResultWithContent("첨부 검증 중 실행이 바뀌었습니다.", { code: "PUBLISH_FAILED" });
      }
      const canonical = canonicalJson(doc);
      const hash = createHash("sha256").update(canonical).digest("hex");
      const uiId = `ui_${createHash("sha256")
        .update(`${sessionId}\n${publication_key}\n${hash}`)
        .digest("hex")
        .slice(0, 32)}`;
      const content = renderText(doc);
      const text = previewText(content);
      const publisher = runtime.chatUiPublisher;
      if (!publisher) {
        return errorResultWithContent("chat UI event publisher is unavailable", {
          code: "PUBLISH_FAILED",
          reason: "chat UI event publisher is unavailable",
        });
      }

      const event = {
        type: "assistant_message",
        content,
        ...(images.ids.length ? { attachment_ids: images.ids } : {}),
        ...(outputCommandId ? { output_command_id: outputCommandId } : {}),
        ui: {
          schema_version: 1,
          ui_id: uiId,
          hash,
          revision: 1,
          document: doc,
        },
        timestamp: Date.now() / 1000,
        _dedupe_key: `chat-ui:${uiId}`,
      } as const;

      try {
        const { eventId } = await publisher.publish(
          sessionId,
          event,
          registrationId,
        );
        return jsonResult({
          status: "committed",
          ui_id: uiId,
          hash,
          revision: 1,
          event_id: eventId,
          text,
        });
      } catch (error) {
        if (error instanceof EventAcknowledgementTimeoutError) {
          return jsonResult({
            status: "delivery_unconfirmed",
            ui_id: uiId,
            hash,
            text: "저장 확인 응답을 기다리지 못했습니다. 화면에는 이미 도착했을 수 있습니다. 같은 publication_key와 같은 문서로 다시 부르면 중복되지 않습니다.",
          });
        }
        const reason = error instanceof Error ? error.message : String(error);
        return errorResultWithContent(reason, { code: "PUBLISH_FAILED", reason });
      }
    },
  );
}

function previewText(content: string): string {
  const codePoints = Array.from(content);
  const truncated = codePoints.length > 400;
  return `${codePoints.slice(0, 400).join("")}${truncated ? "…" : ""}`;
}

function errorResultWithContent(
  message: string,
  structuredContent: Record<string, unknown>,
): CallToolResult {
  return {
    ...errorResult(message),
    structuredContent,
  };
}
