import { useEffect, useState, type FormEvent } from "react";
import { FileText, Archive, RefreshCw, ShieldAlert, Trash2, Pencil, X, Download } from "lucide-react";

type CustomerOption={id:string;name:string;objects?:{id:string;name:string;address?:string}[]};
type ObjectOption={id:string;name:string;address?:string;customer_id?:string};
type ContractRow={id:string;customer_id:string;customer_name:string;contract_number:string;start_date:string;end_date:string;status:string;calculated_status:string;notes?:string;objects:{id:string;name:string;address?:string}[]};
type RequestFn=(path:string,token:string,options?:RequestInit)=>Promise<any>;
type DownloadFn=(path:string,token:string)=>Promise<Response>;

const statusLabels:Record<string,string>={pending:"Ожидает начала",active:"Действует",ending:"Скоро заканчивается",ended:"Завершён",terminated:"Расторгнут",renewed:"Продлён",draft:"Черновик"};

export function ContractsPanel({token,customers,objects,request,canManage,scopeObjectId,scopeCustomerId}:{token:string;customers:CustomerOption[];objects:ObjectOption[];request:RequestFn;canManage:boolean;scopeObjectId?:string;scopeCustomerId?:string}){
  const [items,setItems]=useState<ContractRow[]>([]);
  const [editing,setEditing]=useState<string|null>(null);
  const [form,setForm]=useState(()=>({customerId:scopeCustomerId||"",contractNumber:"",startDate:new Date().toISOString().slice(0,10),endDate:"",status:"active",notes:"",objectIds:scopeObjectId?[scopeObjectId]:[] as string[]}));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function load(){try{const data=await request("/contracts",token);setItems(data.items||[]);setError("");}catch(e){setError(e instanceof Error?e.message:"Не удалось загрузить договоры");}}
  useEffect(()=>{void load();},[token]);
  const customerObjects=objects.filter(o=>!o.customer_id||o.customer_id===form.customerId);
  const visibleItems=scopeObjectId?(scopeCustomerId?items.filter(item=>item.customer_id===scopeCustomerId&&(!(item.objects||[]).length||item.objects.some(object=>object.id===scopeObjectId))):[]):items;
  function reset(){setEditing(null);setForm({customerId:scopeCustomerId||"",contractNumber:"",startDate:new Date().toISOString().slice(0,10),endDate:"",status:"active",notes:"",objectIds:scopeObjectId?[scopeObjectId]:[]});}
  async function save(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");
    try{
      await request(editing?"/contracts/"+editing:"/contracts",token,{method:editing?"PATCH":"POST",body:JSON.stringify(form)});
      reset();await load();
    }catch(e){setError(e instanceof Error?e.message:"Не удалось сохранить договор");}
    finally{setBusy(false);}
  }
  function edit(item:ContractRow){
    setEditing(item.id);
    setForm({customerId:item.customer_id,contractNumber:item.contract_number,startDate:String(item.start_date).slice(0,10),endDate:String(item.end_date).slice(0,10),status:item.status,notes:item.notes||"",objectIds:(item.objects||[]).map(o=>o.id)});
  }
  async function terminate(item:ContractRow){
    if(!window.confirm("Расторгнуть договор "+item.contract_number+"?"))return;
    try{await request("/contracts/"+item.id+"/terminate",token,{method:"POST",body:JSON.stringify({reason:"Расторгнут администратором/руководителем"})});await load();}
    catch(e){setError(e instanceof Error?e.message:"Не удалось расторгнуть договор");}
  }
  return <section className="panel contracts-panel">
    <div className="panel-head"><div className="panel-title"><FileText/><h2>{scopeObjectId?"Договоры объекта":"Договоры"}</h2></div><button className="text-button" type="button" onClick={()=>void load()}><RefreshCw size={14}/> Обновить</button></div>
    <p className="modal-hint">{scopeObjectId?"Договоры, которые распространяются на этот объект. Договор контрагента без выбранных объектов действует на все его объекты.":"У одного контрагента может быть несколько договоров. Договор можно связать со всеми объектами или только с выбранными. После последнего завершённого договора начинается год архивного хранения."}</p>
    {error&&<div className="notice-banner is-error" role="alert">{error}</div>}
    {scopeObjectId&&!scopeCustomerId&&<p className="contract-scope-warning">Сначала укажите заказчика в настройках объекта. После этого здесь можно будет добавить договор.</p>}
    {canManage&&(!scopeObjectId||Boolean(scopeCustomerId))&&<form className="panel contracts-editor" onSubmit={save}>
      <h3>{editing?"Изменить договор":"Добавить договор"}</h3>
      <div className="form-two">
        {scopeObjectId?<div className="contract-scope-summary"><b>Объект</b><span>{objects.find(object=>object.id===scopeObjectId)?.name||"Текущий объект"}</span><small>Договор будет создан для заказчика этого объекта.</small></div>:<label>Контрагент<select required value={form.customerId} onChange={e=>setForm(v=>({...v,customerId:e.target.value,objectIds:[]}))}><option value="">Выберите организацию</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <label>Номер договора<input required maxLength={120} value={form.contractNumber} onChange={e=>setForm(v=>({...v,contractNumber:e.target.value}))} placeholder="Например, 12/2026"/></label>
        <label>Начало действия<input required type="date" value={form.startDate} onChange={e=>setForm(v=>({...v,startDate:e.target.value}))}/></label>
        <label>Окончание действия<input required type="date" min={form.startDate} value={form.endDate} onChange={e=>setForm(v=>({...v,endDate:e.target.value}))}/></label>
      </div>
      <label>Статус<select value={form.status} onChange={e=>setForm(v=>({...v,status:e.target.value}))}><option value="draft">Черновик</option><option value="active">Действует</option><option value="renewed">Продлён</option></select></label>
      {!scopeObjectId&&<><label>Объекты по договору <small>Если не выбрать ни одного, договор распространяется на организацию целиком.</small></label>{form.customerId&&<div className="object-access-list">{customerObjects.map(o=><label className="permission-option" key={o.id}><input type="checkbox" checked={form.objectIds.includes(o.id)} onChange={e=>setForm(v=>({...v,objectIds:e.target.checked?[...v.objectIds,o.id]:v.objectIds.filter(id=>id!==o.id)}))}/><span><b>{o.name}</b><small>{o.address||"Адрес не указан"}</small></span></label>)}</div>}</>}
      <label>Примечание<textarea maxLength={10000} value={form.notes} onChange={e=>setForm(v=>({...v,notes:e.target.value}))}/></label>
      <div className="form-actions"><button className="primary-action" type="submit" disabled={busy||!form.customerId||!form.endDate}>{busy?"Сохранение…":editing?"Сохранить изменения":"Создать договор"}</button>{editing&&<button className="secondary-action" type="button" onClick={reset}>Отмена</button>}</div>
    </form>}
    <div className="contracts-list">{visibleItems.map(item=><article className="contract-card" key={item.id}>
      <div className="contract-card-heading"><div><b>Договор № {item.contract_number}</b><span>{item.customer_name}</span></div><span className={"contract-status status-"+item.calculated_status}>{statusLabels[item.calculated_status]||item.calculated_status}</span></div>
      <div className="contract-dates"><span>С {new Date(item.start_date).toLocaleDateString("ru-RU")}</span><span>По {new Date(item.end_date).toLocaleDateString("ru-RU")}</span></div>
      <p>{item.objects?.length?("Объекты: "+item.objects.map(o=>o.name).join(", ")):"Действует на всю организацию"}</p>
      {item.notes&&<small>{item.notes}</small>}
      {canManage&&<div className="form-actions"><button type="button" className="secondary-action" onClick={()=>edit(item)}><Pencil size={14}/> Изменить</button>{!["terminated","renewed","ended"].includes(item.calculated_status)&&<button type="button" className="secondary-action" onClick={()=>void terminate(item)}>Расторгнуть</button>}</div>}
    </article>)}{visibleItems.length===0&&<div className="empty-state">Для этого объекта договоры пока не добавлены.</div>}</div>
  </section>;
}

export function RetentionPanel({token,request,download,canManage,canPurge,canConfigure,canViewTrash,canRestoreTrash,canPurgeTrash}:{token:string;request:RequestFn;download:DownloadFn;canManage:boolean;canPurge:boolean;canConfigure:boolean;canViewTrash:boolean;canRestoreTrash:boolean;canPurgeTrash:boolean}){
  const [items,setItems]=useState<any[]>([]);
  const [exports,setExports]=useState<any[]>([]);
  const [trashItems,setTrashItems]=useState<any[]>([]);
  const [error,setError]=useState("");
  const [selected,setSelected]=useState<any|null>(null);
  const [impact,setImpact]=useState<any|null>(null);
  const [confirmationName,setConfirmationName]=useState("");
  const [reason,setReason]=useState("");
  const [force,setForce]=useState(false);
  const [busy,setBusy]=useState(false);
  const [policy,setPolicy]=useState({contract_retention_years:1,contract_auto_purge_enabled:true,backup_retention_count:3,backup_retention_days:30,trash_retention_days:90});
  const [storage,setStorage]=useState<any>(null);
  async function load(){try{const [data,exportData]=await Promise.all([request("/retention/customers",token),request("/retention/exports",token)]);setItems(data.items||[]);setExports(exportData.items||[]);if(canViewTrash){const trashData=await request("/trash",token);setTrashItems(trashData.items||[]);}else setTrashItems([]);setError("");}catch(e){setError(e instanceof Error?e.message:"Не удалось загрузить архив");}}
  async function downloadArchive(path:string,fileName:string){try{const response=await download(path,token);if(!response.ok)throw new Error("Не удалось скачать архив");const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=fileName;document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);}catch(e){setError(e instanceof Error?e.message:"Не удалось скачать архив");}}
  async function loadPolicy(){try{const data=await request("/settings/retention",token);setPolicy(data);try{setStorage(await request("/settings/storage",token));}catch{setStorage(null);}}catch(e){setError(e instanceof Error?e.message:"Не удалось загрузить параметры хранения");}}
  async function savePolicy(){try{const data=await request("/settings/retention",token,{method:"PATCH",body:JSON.stringify({contractAutoPurgeEnabled:policy.contract_auto_purge_enabled,backupRetentionCount:policy.backup_retention_count,backupRetentionDays:policy.backup_retention_days,trashRetentionDays:policy.trash_retention_days})});setPolicy(data);setError("");}catch(e){setError(e instanceof Error?e.message:"Не удалось сохранить параметры хранения");}}
  useEffect(()=>{void load();if(canConfigure)void loadPolicy();},[token,canConfigure,canViewTrash]);
  async function restoreTrash(item:any){
    if(!window.confirm("Восстановить запись «"+item.display_name+"»?"))return;
    try{await request("/trash/"+item.id+"/restore",token,{method:"POST"});await load();}
    catch(e){setError(e instanceof Error?e.message:"Не удалось восстановить запись");}
  }
  async function purgeTrash(item:any){
    if(!canPurgeTrash)return;
    const confirmation=window.prompt("Для окончательного удаления введите точное название: "+item.display_name);
    if(confirmation!==item.display_name)return;
    try{await request("/trash/"+item.id,token,{method:"DELETE",body:JSON.stringify({confirmationName:confirmation})});await load();}
    catch(e){setError(e instanceof Error?e.message:"Не удалось очистить запись");}
  }
  async function preview(item:any){
    try{const data=await request("/retention/customers/"+item.id+"/purge-preview",token);setSelected(item);setImpact(data.impact);setConfirmationName("");setReason("");setForce(false);}
    catch(e){setError(e instanceof Error?e.message:"Не удалось подготовить предпросмотр");}
  }
  async function archiveCustomer(item:any){
    if(!window.confirm("Перевести контрагента «"+item.name+"» в архив? Отсчёт хранения составит 12 месяцев."))return;
    try{await request("/retention/customers/"+item.id+"/archive",token,{method:"POST"});await load();}
    catch(e){setError(e instanceof Error?e.message:"Не удалось архивировать контрагента");}
  }
  async function toggleHold(item:any){
    const hold=!item.hold;
    const why=hold?window.prompt("Почему нужно запретить автоматическое удаление?"):undefined;
    if(hold&&!why?.trim())return;
    try{await request("/retention/customers/"+item.id+"/hold",token,{method:"PATCH",body:JSON.stringify({hold,reason:why||undefined})});await load();}
    catch(e){setError(e instanceof Error?e.message:"Не удалось изменить запрет удаления");}
  }
  async function purge(){
    if(!selected)return;
    setBusy(true);setError("");
    try{
      await request("/retention/customers/"+selected.id+"/purge",token,{method:"POST",body:JSON.stringify({confirmationName,reason,force})});
      setSelected(null);setImpact(null);await load();
    }catch(e){setError(e instanceof Error?e.message:"Не удалось очистить данные");}
    finally{setBusy(false);}
  }
  return <section className="panel retention-panel">
    <div className="panel-head"><div className="panel-title"><Archive/><h2>Архив и очистка данных</h2></div><button className="text-button" type="button" onClick={()=>void load()}><RefreshCw size={14}/> Обновить</button></div>
    <p className="modal-hint">После завершения последнего договора данные хранятся 12 месяцев. Затем включённая автоматическая очистка удаляет данные контрагента и связанные документы. Действующие договоры и запрет удаления защищают данные от очистки.</p>
    {canConfigure&&<div className="settings-module-list"><h3>Политика хранения</h3><label className="settings-module-option"><span><b>Автоматическая очистка после года</b><small>Если выключить, данные останутся в архиве до ручного решения администратора.</small></span><input type="checkbox" checked={policy.contract_auto_purge_enabled} onChange={e=>setPolicy(v=>({...v,contract_auto_purge_enabled:e.target.checked}))}/></label><label>Срок хранения корзины, дней<input type="number" min={1} max={3650} value={policy.trash_retention_days} onChange={e=>setPolicy(v=>({...v,trash_retention_days:Number(e.target.value)}))}/></label><label>Количество резервных копий<input type="number" min={1} max={100} value={policy.backup_retention_count} onChange={e=>setPolicy(v=>({...v,backup_retention_count:Number(e.target.value)}))}/></label><label>Срок хранения резервных копий, дней<input type="number" min={1} max={365} value={policy.backup_retention_days} onChange={e=>setPolicy(v=>({...v,backup_retention_days:Number(e.target.value)}))}/></label><p className="modal-hint">Данные после окончания последнего договора хранятся {policy.contract_retention_years} год. На сервере сохраняются последние {policy.backup_retention_count} проверенные копии в любом случае, а также все копии моложе {policy.backup_retention_days} дней. Для пакетов переноса сохраняется один последний проверенный пакет и все пакеты моложе этого срока. Если в одной установке несколько организаций, применяется наиболее осторожная общая политика.</p><div className="storage-overview"><div className="storage-overview-heading"><b>Хранилище сервера</b><strong>{storage?storage.usedPercent+"%":"—"}</strong></div>{storage&&<><div className="storage-meter"><div style={{width:Math.min(100,storage.usedPercent)+"%"}}/></div><div className="storage-overview-stats"><span>Свободно: {(storage.availableBytes/1024/1024/1024).toFixed(1)} ГБ из {(storage.totalBytes/1024/1024/1024).toFixed(1)} ГБ</span><span>База: {(storage.databaseBytes/1024/1024).toFixed(1)} МБ</span><span>Документы: {(storage.documentsBytes/1024/1024).toFixed(1)} МБ</span><span>Архивы экспорта: {(storage.customerExportsBytes/1024/1024).toFixed(1)} МБ</span></div>{storage.usedPercent>=85&&<p className="storage-warning">Свободного места становится мало. Проверьте резервные копии и временные файлы.</p>}<small>Контроль диска: уведомления при 70%, 85% и 95% заполнения. Обновлено: {new Date(storage.measuredAt).toLocaleString("ru-RU")}</small></>}</div><button className="primary-action compact retention-save-action" type="button" onClick={()=>void savePolicy()}>Сохранить политику хранения</button></div>}
    {error&&<div className="notice-banner is-error" role="alert">{error}</div>}
    <div className="retention-list">{items.map(item=><article className="contract-card" key={item.id}>
      <div className="contract-card-heading"><div><b>{item.name}</b><span>{item.contracts_count} договоров · {item.objects_count} объектов</span></div><span className={"contract-status status-"+(item.status||"active")}>{item.hold?"Защищено от удаления":item.status==="purge_due"?"Ожидает очистки":item.status==="retention"?"Архив · хранение":item.is_archived?"Архив":"Активен"}</span></div>
      {item.retention_until&&<p>Удаление после: <b>{new Date(item.retention_until).toLocaleDateString("ru-RU")}</b></p>}
      {item.hold_reason&&<small>Причина запрета: {item.hold_reason}</small>}
      <div className="form-actions">{canManage&&!item.is_archived&&<button className="secondary-action" type="button" onClick={()=>void archiveCustomer(item)}>Архивировать</button>}{canManage&&item.is_archived&&<button className="secondary-action" type="button" onClick={()=>void toggleHold(item)}>{item.hold?"Снять запрет удаления":"Защитить от удаления"}</button>}<button className="secondary-action" type="button" onClick={()=>void downloadArchive("/retention/customers/"+item.id+"/export","ServiceFlow-customer-archive.tar.gz")}><Download size={14}/> Экспортировать</button><button className="secondary-action" type="button" onClick={()=>void preview(item)}>Предпросмотр очистки</button>{canPurge&&<button className="secondary-action danger-action" type="button" onClick={()=>void preview(item)}><Trash2 size={14}/> Принудительная очистка</button>}</div>
    </article>)}{items.length===0&&<div className="empty-state">Контрагенты пока не перешли в архив.</div>}</div>
    {exports.length>0&&<div className="settings-module-list"><h3>Готовые архивы для скачивания</h3>{exports.map(item=><div className="settings-module-option" key={item.id}><span><b>{item.customer_name}</b><small>{(Number(item.size_bytes)/1024/1024).toFixed(2)} МБ · SHA256: {item.sha256.slice(0,12)}… · доступен до {new Date(item.expires_at).toLocaleDateString("ru-RU")}</small></span><button className="text-button" type="button" onClick={()=>void downloadArchive("/retention/exports/"+item.id+"/download","ServiceFlow-customer-archive.tar.gz")}><Download size={14}/> Скачать</button></div>)}</div>}
    {canViewTrash&&<div className="settings-module-list recycle-bin-list"><h3>Корзина ({trashItems.length})</h3><p className="modal-hint">Удалённые папки и документы хранятся {policy.trash_retention_days} дней. До окончательной очистки их можно восстановить.</p>{trashItems.map(item=><div className="settings-module-option" key={item.id}><span><b>{item.display_name}</b><small>{item.entity_type==="customer_group"?"Папка контрагентов":item.entity_type==="object_document"?"Документ":"Запись"} · Удалил: {item.deleted_by||"Система"} · до {new Date(item.purge_after).toLocaleDateString("ru-RU")}</small></span><div className="form-actions">{canRestoreTrash&&<button className="text-button" type="button" onClick={()=>void restoreTrash(item)}>Восстановить</button>}{canPurgeTrash&&<button className="text-button danger-action" type="button" onClick={()=>void purgeTrash(item)}>Удалить навсегда</button>}</div></div>)}{trashItems.length===0&&<div className="empty-state">Корзина пуста.</div>}</div>}
    {selected&&impact&&<div className="modal-backdrop" onClick={()=>{setSelected(null);setImpact(null);}}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="purge-title" onClick={e=>e.stopPropagation()}>
      <div className="modal-head"><h2 id="purge-title">Предпросмотр окончательной очистки</h2><button type="button" aria-label="Закрыть" onClick={()=>{setSelected(null);setImpact(null);}}><X/></button></div>
      <div className="notice-banner is-error"><ShieldAlert size={16}/> Действие необратимо. Будут удалены заявки и история по объектам этого контрагента, договоры, контакты, документы и связанные записи.</div>
      <p><b>{selected.name}</b></p>
      <div className="purge-impact-grid">{Object.entries(impact).map(([key,value])=><div key={key}><small>{({objects:"Объекты",tickets:"Заявки",contracts:"Договоры",contacts:"Контакты",documents:"Документы",document_bytes:"Размер документов",object_comments:"Комментарии объектов",ticket_comments:"Комментарии заявок",ticket_reports:"Отчёты",procurement_requests:"Запросы оборудования",maintenance_plans:"Планы обслуживания",maintenance_visits:"Визиты обслуживания"} as Record<string,string>)[key]||key}</small><b>{key==="document_bytes"?(Number(value)/1024/1024).toFixed(2)+" МБ":String(value)}</b></div>)}</div>
      {canPurge?<><label>Введите точное название контрагента<input value={confirmationName} onChange={e=>setConfirmationName(e.target.value)} placeholder={selected.name}/></label><label>Причина удаления<textarea minLength={5} value={reason} onChange={e=>setReason(e.target.value)}/></label><label className="permission-option"><input type="checkbox" checked={force} onChange={e=>setForce(e.target.checked)}/><span><b>Принудительная очистка</b><small>Разрешить очистку до истечения года хранения. Использовать только после проверки экспорта и правовых обязательств.</small></span></label><div className="form-actions"><button className="secondary-action danger-action" type="button" disabled={busy||confirmationName!==selected.name||reason.trim().length<5} onClick={()=>void purge()}>{busy?"Очистка…":"Окончательно удалить данные"}</button><button className="secondary-action" type="button" onClick={()=>{setSelected(null);setImpact(null);}}>Отмена</button></div></>:<p className="modal-hint">Окончательное удаление доступно только пользователям с отдельным разрешением.</p>}
    </section></div>}
  </section>;
}
