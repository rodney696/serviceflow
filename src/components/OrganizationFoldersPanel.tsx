import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import "./OrganizationFoldersPanel.css";
import { ChevronDown, ChevronRight, Folder, FolderPlus, Pencil, Archive, Users } from "lucide-react";

type Employee = { id:string; full_name:string; is_active?:boolean };
type FolderItem = {
  id:string; parentId?:string|null; parent_id?:string|null; name:string; description?:string;
  managerId?:string|null; manager_id?:string|null; managerName?:string|null; manager_name?:string|null;
  members:{id:string;fullName:string}[]; isActive?:boolean; is_active?:boolean; sortOrder?:number;
};
type Props = { token:string; employees:Employee[]; canManage:boolean };

async function api<T>(token:string,path:string,options:RequestInit={}):Promise<T>{
  const response=await fetch("/api"+path,{...options,headers:{Authorization:"Bearer "+token,...(options.body?{"Content-Type":"application/json"}:{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||"Не удалось выполнить операцию");
  return data as T;
}
function parentOf(item:FolderItem){return item.parentId??item.parent_id??null;}
function activeOf(item:FolderItem){return item.isActive??item.is_active??true;}
function managerOf(item:FolderItem){return item.managerId??item.manager_id??"";}
function isDescendant(items:FolderItem[],candidateId:string,ancestorId:string){
  const byId=new Map(items.map(item=>[item.id,item]));
  let current=byId.get(candidateId);
  const visited=new Set<string>();
  while(current){
    const parentId=parentOf(current);
    if(!parentId)return false;
    if(parentId===ancestorId)return true;
    if(visited.has(parentId))return true;
    visited.add(parentId);
    current=byId.get(parentId);
  }
  return false;
}

export default function OrganizationFoldersPanel({token,employees,canManage}:Props){
  const [items,setItems]=useState<FolderItem[]>([]);
  const [includeInactive,setIncludeInactive]=useState(false);
  const [expanded,setExpanded]=useState<Record<string,boolean>>({});
  const [selected,setSelected]=useState<string|null>(null);
  const [editing,setEditing]=useState<FolderItem|null>(null);
  const [formOpen,setFormOpen]=useState(false);
  const [name,setName]=useState("");
  const [description,setDescription]=useState("");
  const [parentId,setParentId]=useState("");
  const [managerId,setManagerId]=useState("");
  const [memberIds,setMemberIds]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");

  async function load(){
    setLoading(true);setError("");
    try{const result=await api<{items:FolderItem[]}>(token,"/organization/folders"+(includeInactive&&canManage?"?includeInactive=1":""));setItems(result.items);setExpanded(current=>{const next={...current};for(const item of result.items)if(next[item.id]===undefined)next[item.id]=true;return next;});}
    catch(reason){setError(reason instanceof Error?reason.message:"Не удалось загрузить структуру");}
    finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[token,includeInactive,canManage]);
  const activeItems=useMemo(()=>items.filter(item=>includeInactive||activeOf(item)),[items,includeInactive]);
  const roots=activeItems.filter(item=>!parentOf(item));
  const childrenOf=(id:string)=>activeItems.filter(item=>parentOf(item)===id);
  function openCreate(parent:string|null){
    setFormOpen(true);setEditing(null);setName("");setDescription("");setParentId(parent||"");setManagerId("");setMemberIds([]);setError("");
  }
  function openEdit(item:FolderItem){
    setFormOpen(true);setEditing(item);setName(item.name);setDescription(item.description||"");setParentId(parentOf(item)||"");setManagerId(managerOf(item));
    setMemberIds(item.members.map(member=>member.id));setError("");
  }
  async function save(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");
    try{
      const body={name,description,parentId:parentId||null,managerId:managerId||null,memberIds};
      await api(token,editing?"/organization/folders/"+editing.id:"/organization/folders",{method:editing?"PATCH":"POST",body:JSON.stringify(body)});
      setFormOpen(false);setEditing(null);await load();
    }catch(reason){setError(reason instanceof Error?reason.message:"Не удалось сохранить папку");}
    finally{setBusy(false);}
  }
  async function archive(item:FolderItem){
    if(!window.confirm("Архивировать подразделение «"+item.name+"»? Сотрудники и история заявок сохранятся."))return;
    setError("");
    try{await api(token,"/organization/folders/"+item.id,{method:"DELETE"});await load();}
    catch(reason){setError(reason instanceof Error?reason.message:"Не удалось архивировать подразделение");}
  }
  function renderTree(item:FolderItem,depth=0){
    const children=childrenOf(item.id),isOpen=expanded[item.id]!==false;
    return <div className="org-folder-node" key={item.id}>
      <div className={"org-folder-row"+(selected===item.id?" selected":"")} style={{"--folder-depth":depth} as CSSProperties}>
        <button type="button" className="org-folder-toggle" onClick={()=>setExpanded(current=>({...current,[item.id]:!isOpen}))} aria-label={isOpen?"Свернуть":"Развернуть"}>
          {children.length?(isOpen?<ChevronDown size={16}/>:<ChevronRight size={16}/>):<span className="org-folder-toggle-spacer"/>}
        </button>
        <Folder size={18} className="org-folder-icon"/>
        <button type="button" className="org-folder-name" onClick={()=>setSelected(item.id)}>
          <b>{item.name}</b><small>{item.members.length} сотрудников{(item.managerName||item.manager_name)?" · Руководитель: "+(item.managerName||item.manager_name):""}</small>
        </button>
        {!activeOf(item)&&<span className="status gray">Архив</span>}
        {canManage&&activeOf(item)&&<div className="org-folder-actions">
          <button type="button" className="claim-button" title="Добавить вложенную папку" onClick={()=>openCreate(item.id)}><FolderPlus size={15}/></button>
          <button type="button" className="claim-button" title="Изменить" onClick={()=>openEdit(item)}><Pencil size={15}/></button>
          <button type="button" className="claim-button" title="В архив" onClick={()=>void archive(item)}><Archive size={15}/></button>
        </div>}
      </div>
      {isOpen&&children.length>0&&<div className="org-folder-children">{children.map(child=>renderTree(child,depth+1))}</div>}
    </div>;
  }
  const availableParents=activeItems.filter(item=>!editing||(item.id!==editing.id&&!isDescendant(activeItems,item.id,editing.id)));
  return <section className="panel organization-folders-panel">
    <div className="panel-head"><div className="panel-title"><Folder/><h2>Структура организации</h2></div>
      <div className="panel-actions">{canManage&&<label className="team-archive-toggle"><input type="checkbox" checked={includeInactive} onChange={event=>setIncludeInactive(event.target.checked)}/> Архив</label>}{canManage&&<button className="primary-action compact" type="button" onClick={()=>openCreate(null)}><FolderPlus size={16}/> Новая папка</button>}</div>
    </div>
    <p className="calendar-caption">Создавайте подразделения и вложенные папки, назначайте руководителей и добавляйте сотрудников. Один сотрудник может состоять в нескольких подразделениях.</p>
    {error&&<p className="form-error">{error}</p>}
    {loading?<p className="calendar-caption">Загрузка структуры…</p>:roots.length?<div className="org-folder-tree">{roots.map(item=>renderTree(item))}</div>:<div className="org-folder-empty"><Folder size={28}/><b>Подразделений пока нет</b><span>Создайте первую папку — например, «Техническая служба» или «IT».</span></div>}
    {selected&&<div className="org-folder-details"><div><b>{items.find(item=>item.id===selected)?.name}</b><span><Users size={14}/> {items.find(item=>item.id===selected)?.members.map(member=>member.fullName).join(", ")||"Участники не добавлены"}</span></div></div>}
    {canManage&&formOpen&&<form className="org-folder-editor" onSubmit={save}>
      <div className="panel-head"><h3>{editing?"Изменить подразделение":"Новая папка подразделения"}</h3><button type="button" className="text-button" onClick={()=>{setFormOpen(false);setEditing(null);}}>Закрыть</button></div>
      <div className="form-two">
        <label>Название<input required minLength={2} maxLength={100} value={name} onChange={event=>setName(event.target.value)} placeholder="Например, Электротехническая служба"/></label>
        <label>Родительская папка<select value={parentId} onChange={event=>setParentId(event.target.value)}><option value="">Верхний уровень</option>{availableParents.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Руководитель подразделения<select value={managerId} onChange={event=>setManagerId(event.target.value)}><option value="">Не назначен</option>{employees.filter(employee=>memberIds.includes(employee.id)&&employee.is_active!==false).map(employee=><option key={employee.id} value={employee.id}>{employee.full_name}</option>)}</select></label>
        <label>Описание<input maxLength={500} value={description} onChange={event=>setDescription(event.target.value)} placeholder="Необязательно"/></label>
      </div>
      <fieldset className="team-member-picker"><legend>Сотрудники подразделения</legend>
        {employees.filter(employee=>employee.is_active!==false).map(employee=><label key={employee.id}><input type="checkbox" checked={memberIds.includes(employee.id)} onChange={event=>{if(event.target.checked)setMemberIds(current=>current.includes(employee.id)?current:[...current,employee.id]);else{setMemberIds(current=>current.filter(id=>id!==employee.id));if(managerId===employee.id)setManagerId("");}}}/>{employee.full_name}</label>)}
        {employees.filter(employee=>employee.is_active!==false).length===0&&<small>Сначала добавьте сотрудников.</small>}
      </fieldset>
      {error&&<p className="form-error">{error}</p>}
      <div className="team-editor-actions"><button type="submit" className="primary-action compact" disabled={busy||name.trim().length<2}>{busy?"Сохранение…":editing?"Сохранить изменения":"Создать папку"}</button></div>
    </form>}
  </section>;
}
