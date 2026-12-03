import { PaperclipIcon, XIcon } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { Button } from './ui/button';
import { Hint } from './hint';
import { displayHomePath } from '@/lib/upstream';

export function pickWorkshopFiles(zh:boolean) {
  return open({multiple:true,directory:false,title:zh?'添加附件':'Add attachments'});
}

export function AttachmentChips({paths,home,zh,disabled,onRemove}:{paths:string[];home:string;zh:boolean;disabled:boolean;onRemove:(path:string)=>void}){
  if(!paths.length)return null;
  return <ul aria-label={zh?'已选附件':'Selected attachments'} className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
          {paths.map(path=>{
            const name=path.split(/[\\/]/).pop()??path;
            return <li key={path} title={displayHomePath(path,home)} className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted pl-2 text-xs">
              <span className="truncate">{name}</span>
              <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label={(zh?'移除附件':'Remove attachment')+' '+name}
                onClick={()=>onRemove(path)}><XIcon/></Button>
            </li>;
          })}
        </ul>;
}

export function AttachButton({zh,disabled,onClick}:{zh:boolean;disabled:boolean;onClick:()=>void}){
  const label=zh?'添加附件':'Add attachments';
  return <Hint text={label}><Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClick}><PaperclipIcon/></Button></Hint>;
}
