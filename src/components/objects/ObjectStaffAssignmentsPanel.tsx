import { useMemo, useState } from "react";
import { Check, History, Users } from "lucide-react";

type Assignment = {
  id:string; user_id:string; full_name:string; started_on:string; ended_on:string|null;
  assigned_by_name?:string|null; ended_by_name?:string|null;
};
type Employee = {id:string;full_name:string;is_active?:boolean};
export function ObjectStaffAssignmentsPanel({assignments,employees,canManage,onSave}:{assignments:Assignment[];employees:Employee[];canManage:boolean;onSave:(userIds:string[])=>Promise<void>}){
  const active=useMemo(()=>assignments.filter(item=>!item.ended_on),[assignments]);
  const [selected,setSelected]=useState<string[]>(active.map(item=>item.user_id));
  const [saving,setSaving]=useState(false);
  const dirty=selected.length!==active.length||selected.some(id=>!active.some(item=>item.user_id===id));
  async function save(){
    setSaving(true);
    try{await onSave(selected);}
    finally{setSaving(false);}
  }
  return <section className="object-detail-section object-staff-assignments">
    <div className="panel-title"><Users size={18}/><h3>Закреплённые сотрудники</h3></div>
    <p className="calendar-caption">Это сотрудники, которые постоянно обслуживают объект. Исполнителя каждой отдельной заявки можно назначить отдельно.</p>
    {active.length?<div className="object-staff-current">{active.map(item=><div className="customer-contact-row" key={item.id}><b>{item.full_name}</b><span>С {new Date(item.started_on+"T00:00:00").toLocaleDateString("ru-RU")}{item.assigned_by_name?" · назначил(а): "+item.assigned_by_name:""}</span></div>)}</div>:<p className="muted">Пока никто не закреплён за объектом.</p>}
    {canManage&&<details className="object-staff-editor"><summary>Изменить состав сотрудников</summary>
      <div className="object-staff-options">{employees.filter(person=>person.is_active!==false||selected.includes(person.id)).map(person=><label className="permission-option" key={person.id}><input type="checkbox" checked={selected.includes(person.id)} onChange={event=>setSelected(current=>event.target.checked?[...current,person.id]:current.filter(id=>id!==person.id))}/><span><b>{person.full_name}</b>{person.is_active===false&&<small>Учётная запись отключена</small>}</span></label>)}</div>
      <button type="button" className="primary-action" disabled={!dirty||saving} onClick={()=>void save()}>{saving?"Сохранение…":"Сохранить закрепление"}</button>
    </details>}
    <details className="object-staff-history"><summary><History size={15}/> История закреплений ({assignments.length})</summary>
      {assignments.length?assignments.map(item=><div className="object-staff-history-row" key={item.id}><b>{item.full_name}</b><span>{new Date(item.started_on+"T00:00:00").toLocaleDateString("ru-RU")} — {item.ended_on?new Date(item.ended_on+"T00:00:00").toLocaleDateString("ru-RU"):"по настоящее время"}</span><small>{item.ended_on?"Закрепление завершено":"Действующее закрепление"}{item.assigned_by_name?" · назначил(а): "+item.assigned_by_name:""}{item.ended_by_name?" · снял(а): "+item.ended_by_name:""}</small></div>):<p className="muted">История пока пуста.</p>}
    </details>
  </section>;
}
