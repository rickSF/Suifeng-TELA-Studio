import {useState} from 'react'
import {open} from '@tauri-apps/plugin-dialog'
import {invoke} from '@tauri-apps/api/core'
import {Import, PenLine} from 'lucide-react'
import {telaApi,isTauriRuntime} from '@/shared/lib/telaBridge'
import {useStudioStore} from '@/stores/useStudioStore'

export function CardActions({source, refresh}:{source?:string;refresh:()=>Promise<void>}) {
  const [edit,setEdit]=useState(false), [name,setName]=useState(''), [file,pick]=useState(''), [saving,busy]=useState(false)
  const toast=useStudioStore(s=>s.pushToast)
  if(!source&&!isTauriRuntime())return <p>已有卡可在桌面端切回本地后导入。当前服务支持用素材制卡。</p>
  async function start(){
    try{
      if(!source){
        const f=await open({title:'选择本地 RefMod',multiple:false,filters:[{name:'RefMod',extensions:['safetensors']}]})
        if(!f)return
        pick(f);setName(f.split(/[\\/]/).pop()!.replace(/\.safetensors$/i,''))
      }else setName(source)
      setEdit(true)
    }catch(e){toast('error',String(e))}
  }
  async function save(){
    if(!name.trim()||saving)return
    busy(true)
    try{
      if(source)await telaApi.runCreativeTool({kind:'rename',sourceCard:source,name:name.trim()})
      else await invoke<string>('import_local_refmod',{path:file,name:name.trim()})
      setEdit(false);pick('');await refresh();toast('success',source?'显示名已更新，工程引用保持不变':'角色卡已导入当前模型目录')
    }catch(e){toast('error',String(e))}finally{busy(false)}
  }
  return edit?<div><input maxLength={64} aria-label="角色卡名称" value={name} onChange={e=>setName(e.target.value)}/>
    <div className="v12-row"><button disabled={!name.trim()||saving} onClick={()=>void save()}>保存</button><button disabled={saving} onClick={()=>setEdit(false)}>取消</button></div></div>:
    <button onClick={()=>void start()}>{source?<><PenLine/>修改显示名</>:<><Import/>导入已有卡</>}</button>
}
