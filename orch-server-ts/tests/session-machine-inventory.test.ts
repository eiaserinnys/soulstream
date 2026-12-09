import { readFile,readdir } from 'node:fs/promises';
import { expect,it } from 'vitest';
import {
 SESSION_DIRECT_WRITES,
 SESSION_SQL_WRITERS,
 SESSION_STATUS_LITERAL_ALLOWLIST,
 SESSION_STATUS_LITERAL_COMPARE_PATTERN,
 SESSION_STATUS_LITERAL_LIST_PATTERN,
 SESSION_STATUS_LITERAL_SQL_PATTERN,
} from '../src/session/state/session_state_writes.js';
import { findSessionWriterProblems } from '../src/session/state/session_schema_writers.js';

const machineDirectory='src/session/state/';
const FIX='Update orch-server-ts/src/session/state/session_state_writes.ts, then run `corepack pnpm -C orch-server-ts run gen:session-docs`.';

const sourceCache=new Map<string,string[]>();
async function sourceLines(file:string): Promise<string[]>{
 let lines=sourceCache.get(file);
 if(!lines){lines=(await readFile(new URL(`../${file}`,import.meta.url),'utf8')).split('\n');sourceCache.set(file,lines);}
 return lines;
}

async function sourceFiles(): Promise<string[]>{
 const files:string[]=[];
 async function walk(directory:string){
 for(const entry of await readdir(new URL(`../${directory}`,import.meta.url),{withFileTypes:true})){
 const path=`${directory}/${entry.name}`;
 if(entry.isDirectory())await walk(path);
 else if(entry.isFile()&&entry.name.endsWith('.ts')&&!path.startsWith(machineDirectory))files.push(path);
 }
 }
 await walk('src');
 return files.sort();
}

it('matches every SQL session writer call by file and count',async()=>{
 const schema=await readFile(new URL('../../packages/db-schema/sql/schema.sql',import.meta.url),'utf8');
 for(const writer of SESSION_SQL_WRITERS){
 const found:Array<{file:string;count:number}>=[];
 for(const file of await sourceFiles()){
 const lines=await sourceLines(file);
 const pattern=new RegExp(`(?<![A-Za-z0-9_])${writer.name}\\s*\\(`);
 const count=lines.filter(line=>pattern.test(line)).length;
 if(count)found.push({file,count});
 }
 const expected=[...writer.callSites].sort((a,b)=>a.file.localeCompare(b.file));
 expect(found.sort((a,b)=>a.file.localeCompare(b.file)),`${writer.name}: ${FIX}`).toEqual(expected);
 }
 expect(findSessionWriterProblems(schema,SESSION_SQL_WRITERS),FIX).toEqual([]);
 const updateStart=schema.search(/CREATE OR REPLACE FUNCTION session_update\s*\(/);
 expect(schema.slice(updateStart,schema.indexOf('$$;',updateStart)),FIX).toContain("'status'");
});

it('matches every direct session write in file order and checks its status flag',async()=>{
 const found=new Map<string,{line:string;statement:string}[]>();
 for(const file of await sourceFiles()){
 const lines=await sourceLines(file);
 lines.forEach((line,index)=>{
 if(!/\b(INSERT\s+INTO|UPDATE)\s+sessions\b/.test(line))return;
 const remaining=lines.slice(index).join('\n');
 const statement=remaining.slice(0,remaining.indexOf(';')+1);
 const writes=found.get(file)??[];
 writes.push({line,statement});
 found.set(file,writes);
 });
 }
 const files=[...new Set(SESSION_DIRECT_WRITES.map(write=>write.file))].sort();
 expect([...found.keys()].sort(),FIX).toEqual(files);
 for(const file of files){
 const writes=SESSION_DIRECT_WRITES.filter(write=>write.file===file);
 const actual=found.get(file)!;
 expect(actual.length,`${file}: ${FIX}`).toBe(writes.length);
 for(let index=0;index<writes.length;index+=1){
 const write=writes[index]!;
 expect(actual[index]!.line,`${file} #${index+1}: ${FIX}`).toContain(write.statement);
 expect(/\bstatus\s*=/.test(actual[index]!.statement),`${file} #${index+1}: ${FIX}`).toBe(write.writesStatus);
 }
 }
});

it('pins every session status literal to the allowlist with its meaning',async()=>{
 const compare=new RegExp(SESSION_STATUS_LITERAL_COMPARE_PATTERN);
 const list=new RegExp(SESSION_STATUS_LITERAL_LIST_PATTERN);
 const sql=new RegExp(SESSION_STATUS_LITERAL_SQL_PATTERN,'i');
 const counts=new Map<string,{comparisons:number;lists:number;sql:number}>();
 for(const file of await sourceFiles()){
 const lines=await sourceLines(file);
 for(const line of lines){
 const row=counts.get(file)??{comparisons:0,lists:0,sql:0};
 if(compare.test(line))row.comparisons+=1;
 if(list.test(line))row.lists+=1;
 if(sql.test(line))row.sql+=1;
 if(row.comparisons+row.lists+row.sql>0)counts.set(file,row);
 }
 }
 const declared=new Map(SESSION_STATUS_LITERAL_ALLOWLIST.map(entry=>[entry.file,{comparisons:entry.comparisons,lists:entry.lists,sql:entry.sql}]));
 expect([...counts.keys()].sort(),FIX).toEqual([...declared.keys()].sort());
 for(const [file,row] of counts)expect(row,`${file}: ${FIX}`).toEqual(declared.get(file));
 for(const entry of SESSION_STATUS_LITERAL_ALLOWLIST){
 expect(entry.note.length,entry.file).toBeGreaterThan(0);
 expect(entry.comparisons+entry.lists+entry.sql,entry.file).toBeGreaterThan(0);
 }
});

function schemaWith(...functions:Array<[name:string,body:string]>): string{
 return functions.map(([name,body])=>`CREATE OR REPLACE FUNCTION ${name}(p_session_id TEXT) RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n${body}\nEND;\n$$;\n`).join('\n');
}

it('flags a schema function that writes sessions but is missing from the list',()=>{
 const schema=schemaWith(['session_sneaky',"UPDATE sessions SET status = 'completed' WHERE session_id = p_session_id;"]);
 expect(findSessionWriterProblems(schema,[]).join('\n')).toContain('session_sneaky');
});

it('flags a listed function whose status flag differs from its body',()=>{
 const writesStatus=schemaWith(['session_a',"UPDATE sessions SET status = 'error' WHERE session_id = p_session_id;"]);
 const noStatus=schemaWith(['session_a',"UPDATE sessions SET display_name = 'x' WHERE session_id = p_session_id;"]);
 const listed=(flag:boolean)=>[{name:'session_a',writesStatus:flag}];
 expect(findSessionWriterProblems(writesStatus,listed(false)).join('\n')).toContain('session_a');
 expect(findSessionWriterProblems(noStatus,listed(true)).join('\n')).toContain('session_a');
 expect(findSessionWriterProblems(writesStatus,listed(true))).toEqual([]);
 expect(findSessionWriterProblems(noStatus,listed(false))).toEqual([]);
});

it('flags a function that builds its sessions write with EXECUTE unless it is marked dynamic',()=>{
 const schema=schemaWith(['session_dyn',"EXECUTE format('UPDATE sessions SET %s WHERE session_id = %L', 'status = 1', p_session_id); -- 'status'"]);
 expect(findSessionWriterProblems(schema,[{name:'session_dyn',writesStatus:true}]).join('\n')).toContain('session_dyn');
 expect(findSessionWriterProblems(schema,[{name:'session_dyn',writesStatus:true,dynamicWrite:true}])).toEqual([]);
 const plain=schemaWith(['session_dyn',"UPDATE sessions SET status = 'error' WHERE session_id = p_session_id;"]);
 expect(findSessionWriterProblems(plain,[{name:'session_dyn',writesStatus:true,dynamicWrite:true}]).join('\n')).toContain('session_dyn');
});

it('flags a listed function that no longer exists in the schema',()=>{
 expect(findSessionWriterProblems(schemaWith(),[{name:'session_gone',writesStatus:false}]).join('\n')).toContain('session_gone');
});
