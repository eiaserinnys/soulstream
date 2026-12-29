import type { DecisionAction } from './card_decision.js';
import { cardCommandEntryFailure } from './card_command_entrance.js';
import { transition } from 'xstate';
import { cardDecisionMachine } from './card_decision_machine.js';
import { CARD_ACTORS, CARD_FACT_VALUES, enumerateCardFacts, type DecisionEvent, type CardDecisionCommand } from './card_decision_facts.js';
import { rowToStateValue, stateValueToColumns, statusLeaf, type CardStateValue } from './card_state_value.js';
import { cardBoardEntries } from '../../session/card_board_entries.js';
export type DecisionSnapshot=ReturnType<typeof cardDecisionMachine.resolveState>;
export interface CardWorld {snapshot:DecisionSnapshot;owner:'live'|'ended'|'shortLimit'|'longLimit';pas:'none'|'room'|'one'|'full'}
export function worldKey(w:CardWorld){return JSON.stringify([w.snapshot.value,w.owner,w.pas]);}
export function boardEntriesOf(w:CardWorld):('question'|'card')[]{
 const v=w.snapshot.value as CardStateValue,c=stateValueToColumns(v),stamp='2000-01-01T00:00:00.000Z';
 const card={...c,id:'machine',number:1,title:'카드',blocked_detail:null,now:null,status_changed_at:stamp,updated_at:stamp};
 const questions=v.question==='open'?[{id:'question',card_id:'machine',text:'질문',options:['진행'],answer:null,withdrawn_at:null,asked_at:stamp}]:[];
 return cardBoardEntries(card as any,questions as any,w.pas!=='none'&&statusLeaf(v)!=='uncreated').map(e=>e.question_id?'question':'card');
}
/** Only contradictions between independently recorded facts are filtered here. */
export function factsConsistent(w: CardWorld, event: DecisionEvent): boolean {
  const v = w.snapshot.value as CardStateValue;
  return possible(event) && matchesState(v, statusLeaf(v), event) && matchesOwner(v, w.owner, event);
}
function possible(event: DecisionEvent) {
  const { facts: f, type: c } = event;
  if (f.evidenceMissing !== undefined && f.evidenceMissing !== 'none') return false;
  if (
    ['author', 'ownerAuthor'].includes(event.actor) &&
    !['ANSWER_QUESTION', 'WITHDRAW_QUESTION'].includes(c) &&
    !(c === 'ADD_COMMENT' && f.hasQuestion === true)
  )
    return false;
  if (f.reply === true && f.hasMode === false) return false;
  if (c === 'PATCH_CARD_CONTROL') {
    if (f.hasAssignment === false && f.assignmentChanged === true) return false;
  }
  if (c === 'REGISTER_REPLACEMENT' && f.assignmentChanged !== true) return false;
  if (f.itemExists === true && f.hasItems === false) return false;
  if (f.execution === true && !['owner', 'ownerAuthor', 'author', 'otherAgent'].includes(event.actor)) return false;
  if (f.question === 'missing' && ['author', 'ownerAuthor'].includes(event.actor)) return false;
  if (c === 'ASK_QUESTION' && f.targetQuestion !== undefined) {
    if (f.editing === false && f.targetQuestion !== 'missing') return false;
  }
  if (c === 'ADD_COMMENT' && f.hasQuestion !== undefined) {
    if (f.hasQuestion === false && f.targetQuestion !== 'missing') return false;
  }
  if (f.hasOwnerSession === false && ['owner', 'ownerAuthor'].includes(event.actor)) return false;
  if (f.hasOwnerSession === false && f.ownerState !== undefined && f.ownerState !== 'missing') return false;
  if (f.hasItem === false && f.itemExists === true) return false;
  if ((f.claim || f.supervises) && !['author', 'otherAgent'].includes(event.actor)) return false;
  return true;
}
function matchesState(v: CardStateValue, status: ReturnType<typeof statusLeaf>, event: DecisionEvent) {
  const { facts: f, type: c } = event;
  if ((status === 'uncreated') !== (c === 'CREATE')) return false;
  if (c === 'PATCH_CARD_CONTROL' && f.hasArchiveInput === false && f.nextArchived !== (v.archive === 'archived'))
    return false;
  if (['owner', 'ownerAuthor'].includes(event.actor) && v.assignee !== 'session') return false;
  if (f.claim === true && v.assignee !== 'agent') return false;
  if (
    f.supervises === true &&
    !(
      (status === 'review' && f.target === 'done') ||
      (status === 'supervisor_review' && ['review', 'done'].includes(String(f.target)))
    )
  )
    return false;
  if (c === 'PATCH_CARD_CONTROL') {
    if (f.hasAssignment === true && f.assigneeInput !== v.assignee && f.assignmentChanged !== true) return false;
    if (
      f.hasAssignment === true &&
      f.assigneeInput === v.assignee &&
      v.assignee !== 'session' &&
      f.assignmentChanged === true
    )
      return false;
  }
  if (c === 'SAVE_EXECUTION_SETTINGS' && f.assignmentChanged !== (f.assigneeInput !== v.assignee)) return false;
  if (c === 'CONFIRM_EXECUTION' && f.assignmentChanged !== (v.assignee !== 'session' || f.sessionMatch === false))
    return false;
  if (f.question !== undefined) {
    if (v.question === 'none' && (f.question === 'open' || f.otherOpen === true)) return false;
    if (v.question === 'open' && f.question !== 'open' && !f.otherOpen) return false;
  }
  if (c === 'ASK_QUESTION' || (c === 'ADD_COMMENT' && f.hasQuestion !== undefined)) {
    if (f.targetQuestion === 'open' && v.question !== 'open') return false;
  }
  if (f.hasOwnerSession === true && v.assignee !== 'session') return false;
  return true;
}
function matchesOwner(v: CardStateValue, owner: CardWorld['owner'], event: DecisionEvent) {
  const { facts: f, type: c } = event;
  if (f.ownerState !== undefined && f.hasOwnerSession !== false && v.assignee === 'session') {
    if (owner === 'live' && !['running', 'initializing'].includes(String(f.ownerState))) return false;
    if (owner !== 'live' && f.ownerState !== 'idle') return false;
  }
  if (c === 'BLOCK_FOR_LIMIT') {
    if (f.termination !== (owner === 'shortLimit' || owner === 'longLimit')) return false;
    if (f.short !== (owner === 'shortLimit')) return false;
  }
  if (c === 'START_WORK' && owner !== 'live' && v.assignee === 'session' && f.execution === true) return false;
  return true;
}
const owners = ['live', 'ended', 'shortLimit', 'longLimit'] as const;
const commands = Object.keys(CARD_FACT_VALUES) as CardDecisionCommand[];
const variants: DecisionEvent[] = commands
  .flatMap((type) => [...enumerateCardFacts(type)].flatMap((facts) => CARD_ACTORS.map((actor) => ({ type, actor, facts }))))
  .filter(
    (event) =>
      possible(event) &&
      !cardCommandEntryFailure(
        event.type,
        { hasMode: event.facts.hasMode, requestedSpoken: event.facts.requestedSpoken },
        {
          kind:
            event.actor === 'human'
              ? 'user'
              : event.actor === 'server'
                ? 'system'
                : event.actor === 'external'
                  ? 'llm'
                  : 'agent',
          sessionId: event.actor === 'anonymousAgent' ? null : 'session',
        },
      ),
  );
export function worldEnvironmentEdges(w:CardWorld){
 const result:{event:string;next:CardWorld}[]=[];
 if((w.snapshot.value as CardStateValue).assignee==='session'&&w.owner==='live')for(const owner of ['ended','shortLimit','longLimit'] as const)result.push({event:`OWNER_END.${owner}`,next:{...w,owner}});
 if(w.pas==='none')result.push({event:'PAS_APPEARS',next:{...w,pas:'room'}});
 else for(const [event,pas] of [['BOARD_ONE','one'],['BOARD_FULL','full'],['BOARD_ROOM','room'],['BOARD_OTHER_REMOVED','one']] as const)result.push({event,next:{...w,pas}});
 return result;
}
let cached:ReturnType<typeof explore>|undefined;
export function exploreCardWorld(){return cached??=explore();}
function explore(){
 const initial:CardWorld={snapshot:cardDecisionMachine.resolveState({value:rowToStateValue(null,[]),context:{}}),owner:'live',pas:'none'};
 const worlds=[initial],seen=new Map([[worldKey(initial),0]]),paths:string[][]=[[]];
 const permissions:Record<string,{apply:number;reject:number;guards:Set<string>}>= {};
 const commandCache=new Map<string,Map<CardWorld['owner'],{next:{value:CardStateValue;owner:CardWorld['owner'];event:string}[];permissions:typeof permissions}>>();
  const counted = new Set<string>();
  const snapshots = new Map<string, DecisionSnapshot>();
  type Variant = { event: DecisionEvent; applicable: readonly CardWorld['owner'][]; key: string; root: string };
  const applicableCache = new Map<string, Variant[]>();
  function resolve(value: CardStateValue) {
    const key = JSON.stringify(value);
    let snapshot = snapshots.get(key);
    if (!snapshot) {
      snapshot = cardDecisionMachine.resolveState({ value, context: {} });
      snapshots.set(key, snapshot);
    }
    return snapshot;
  }
  function applicableVariants(before: CardStateValue) {
    const status = statusLeaf(before);
    // matchesState only distinguishes these statuses. Owner restrictions
    // additionally depend on the assignee, already included here.
    const stateKey = [
      before.assignee,
      before.question,
      before.archive,
      ['review', 'supervisor_review', 'uncreated'].includes(status) ? status : 'other',
    ].join(':');
    let events = applicableCache.get(stateKey);
    if (!events) {
      events = [];
      for (const event of variants) {
        if (!matchesState(before, status, event)) continue;
        const applicable = owners.filter((owner) => matchesOwner(before, owner, event));
        if (!applicable.length) continue;
        const key = event.type + ':' + event.actor + (event.type === 'ADD_COMMENT' ? ':' + event.facts.entrance : '');
        // These dimensions affect reporting and owner changes outside the guards.
        const root = [key, event.facts.assignmentChanged, ...applicable].join(':');
        events.push({ event, key, root, applicable });
      }
      applicableCache.set(stateKey, events);
    }
    return events;
  }
  function summarize(w: CardWorld) {
    // All actions in this machine have static symbolic params, no entry/exit,
    // eventless transitions or context writes. For one snapshot, identical
    // selected definition branches therefore have identical pure results.
    // The inventory contract asserts this restriction; no policy is reimplemented.
    const branches = new Map<object, number>();
    const transitions = new Map<string, ReturnType<typeof transition<typeof cardDecisionMachine>>>();
    const results = new Map(
      owners.map((owner) => [
        owner,
        {
          next: new Map<string, { value: CardStateValue; owner: CardWorld['owner']; event: string }>(),
          permissions: {} as typeof permissions,
        },
      ]),
    );

    // Project the enumeration lazily. For a fixed snapshot, command and actor,
    // equal reads follow the same short-circuit guard path. Keep every original
    // event for permission multiplicities and the first BFS witness.
    const before = w.snapshot.value as CardStateValue;
    type Group = Omit<Variant, 'root'> & { verdict: DecisionAction; value: CardStateValue; valueKey: string; count: number };
    type Projection = { key?: keyof DecisionEvent['facts']; children?: Map<unknown, Projection>; outcome?: Group };
    const groups: Group[] = [];
    const roots = new Map<string, Projection>();
    function select(event: DecisionEvent, node: Projection, key: string, applicable: readonly CardWorld['owner'][]) {
      const read = new Set<keyof DecisionEvent['facts']>();
      const tracked = {
        ...event,
        facts: new Proxy(event.facts, {
          get(facts, key: keyof DecisionEvent['facts']) {
            const value = facts[key];
            if (read.has(key)) return value;
            read.add(key);
            if (node.key === undefined) {
              node.key = key;
              node.children = new Map();
            }
            if (node.key !== key) throw new Error('Non-deterministic guard reads');
            if (!node.children!.has(value)) node.children!.set(value, {});
            node = node.children!.get(value)!;
            return value;
          },
        }),
      };
      const chosen = cardDecisionMachine.getTransitionData(w.snapshot, tracked);
      // A rejected event contributes only its static verdict to permissions.
      for (const branch of chosen) {
        const action = branch.actions[0] as DecisionAction | undefined;
        if (action?.type === 'reject') return record(action, before);
      }
      const signature = chosen
        .map((t) => {
          if (!branches.has(t)) branches.set(t, branches.size);
          return branches.get(t);
        })
        .join(',');
      let outcome = transitions.get(signature);
      if (!outcome) {
        outcome = transition(cardDecisionMachine, w.snapshot, event);
        transitions.set(signature, outcome);
      }
      const [snapshot, actions] = outcome;
      const verdict = (actions as unknown as DecisionAction[]).find((a) => ['apply', 'noop', 'reject'].includes(a.type))!;
      return record(verdict, snapshot.value as CardStateValue);
      function record(verdict: DecisionAction, value: CardStateValue) {
        const group = {
          verdict,
          value,
          valueKey: verdict.type === 'reject' ? '' : JSON.stringify(value),
          event,
          key,
          applicable,
          count: 0,
        };
        groups.push(group);
        node.outcome = group;
        return group;
      }
    }
    for (const { event, key, root, applicable } of applicableVariants(before)) {
      if (!roots.has(root)) roots.set(root, {});
      let node = roots.get(root)!;
      while (node.key !== undefined) {
        const child = node.children!.get(event.facts[node.key]);
        if (!child) break;
        node = child;
      }
      const group = node.outcome ?? select(event, roots.get(root)!, key, applicable);
      group.count++;
    }
    for (const { verdict, value, valueKey, event, key, applicable, count } of groups) {
      for (const owner of applicable) {
        const result = results.get(owner)!,
          p = (result.permissions[key] ??= { apply: 0, reject: 0, guards: new Set<string>() });
        if (verdict.type === 'reject') {
          p.reject += count;
          p.guards.add(`${(verdict.params as any)?.guard}: ${(verdict.params as any)?.failure}`);
          continue;
        }
        p.apply += count;
        const nextOwner =
          value.assignee === 'session' &&
          (before.assignee !== 'session' || event.facts.assignmentChanged === true || event.type === 'REGISTER_REPLACEMENT')
            ? 'live'
            : owner;
        const k = valueKey + nextOwner;
        if (!result.next.has(k)) result.next.set(k, { value, owner: nextOwner, event: JSON.stringify(event) });
      }
    }
    return new Map([...results].map(([owner, r]) => [owner, { next: [...r.next.values()], permissions: r.permissions }]));
  }
 for(let index=0;index<worlds.length;index++){
 const w=worlds[index]!;
 const key=JSON.stringify(w.snapshot.value);
 let summary=commandCache.get(key);if(!summary){summary=summarize(w);commandCache.set(key,summary);}
 const current=summary.get(w.owner)!,countKey=`${key}:${w.owner}`;
 if(!counted.has(countKey)){
 counted.add(countKey);
 for(const [name,p] of Object.entries(current.permissions)){const target=permissions[name]??={apply:0,reject:0,guards:new Set<string>()};target.apply+=p.apply;target.reject+=p.reject;p.guards.forEach(g=>target.guards.add(g));}
 }
 const candidates=[...worldEnvironmentEdges(w),...current.next.map(s=>({event:s.event,next:{...w,snapshot:resolve(s.value),owner:s.owner}}))];
 for(const {event,next} of candidates){const k=worldKey(next);if(!seen.has(k)){seen.set(k,worlds.length);worlds.push(next);paths.push([...paths[index]!,event]);}}
 }
 return {worlds,paths,permissions};
}
