// Query the installed Agent without starting a user turn or saving a conversation.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {terminateProcessTree} from './workshop-builtins.mjs';

export function modelChoice(value, agent) {
  if (value == null) return null;
  const identifier = s => typeof s === 'string' && s.length <= 512 && /^[^-\s\x00-\x1f][^\s\x00-\x1f]*$/u.test(s);
  if (!identifier(value.id) || (agent === 'pi' && !identifier(value.provider))) throw new Error('Invalid Agent model.');
  const label = typeof value.label === 'string' && value.label.trim() ? value.label.slice(0,512) : value.id;
  return {id:value.id,label,...(agent === 'pi' && {provider:value.provider})};
}

export function catalogArgs(agent) {
  if (agent === 'pi') return ['--mode','rpc','--no-session','--no-extensions','--no-mcp','--no-skills','-e',fileURLToPath(new URL('./workshop-pi-model-scope.mjs',import.meta.url))];
  if (agent === 'claude-code') return ['--print','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence','--strict-mcp-config','--mcp-config','{"mcpServers":{}}'];
  return ['app-server'];
}

export async function modelCatalog(agent, launch, options) {
  const child = spawn(launch.command,launch.args,{...options,windowsHide:true,detached:process.platform!=='win32'});
  const lines = createInterface({input:child.stdout});
  const send = msg => child.stdin.write(JSON.stringify(msg)+'\n');
  const rows = [];
  let scopedPiModels;
  try {
    return await new Promise((resolve,reject) => {
      const timer = setTimeout(()=>reject(new Error('Model list timed out.')),15000);
      child.once('close',()=>{clearTimeout(timer);reject(new Error('The Agent closed before returning its model list.'));});
      child.once('error',reject);
      child.stdin.on('error',reject);
      child.stderr.resume();
      const finish = list => {clearTimeout(timer);resolve(list);};
      lines.on('line',line=>{
        try {
          const event=JSON.parse(line);
          if (agent==='pi') {
            if(event.type==='extension_ui_request' && event.method==='setStatus' && event.statusKey==='skills-space-model-scope') {
              scopedPiModels = JSON.parse(event.statusText);
              return;
            }
            if(event.command!=='get_available_models')return;
            if(!event.success)throw new Error(event.error);
            const models = scopedPiModels?.length ? scopedPiModels : event.data.models;
            finish(models.map(m=>modelChoice({id:m.id,provider:m.provider,label:m.name},agent)));
          } else if(agent==='claude-code') {
            if(event.type!=='control_response')return;
            const result=event.response;
            if(result.subtype!=='success')throw new Error(result.error);
            finish(result.response.models.filter(m=>m.value!=='default').map(m=>modelChoice({id:m.value,label:m.displayName},agent)));
          } else if(event.id===1 && !event.method) {
            if(event.error)throw new Error(event.error.message);
            if(agent==='codex')send({method:'initialized'});
            send({id:2,method:'model/list',params:{}});
          } else if(event.id===2 && !event.method) {
            if(event.error)throw new Error(event.error.message);
            rows.push(...event.result.data.filter(m=>!m.hidden).map(m=>modelChoice({id:m.model||m.id,label:m.displayName},agent)));
            if(event.result.nextCursor)send({id:2,method:'model/list',params:{cursor:event.result.nextCursor}});
            else finish(rows);
          }
        } catch(error) {clearTimeout(timer);reject(error);}
      });
      if(agent==='pi')send({id:'models',type:'get_available_models'});
      else if(agent==='claude-code')send({type:'control_request',request_id:'models',request:{subtype:'initialize'}});
      else send({id:1,method:'initialize',params:{clientInfo:{name:'skills_space',version:'0.1.0'},capabilities:{experimentalApi:true}}});
    });
  } finally {
    lines.close();
    child.stdin.end();
    if(child.exitCode===null && child.signalCode===null)await terminateProcessTree(child);
  }
}
