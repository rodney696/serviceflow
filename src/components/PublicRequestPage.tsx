import { useEffect, useState, type FormEvent } from "react";
import { Building2, CalendarDays, CheckCircle2, Clock3, Phone, Send } from "lucide-react";

type PublicInfo={
  enabled:boolean;
  contractActive:boolean;
  object:{name:string;address:string;description:string};
  organizationName:string;
  serviceTypes?:{id:string;name:string;directionName:string;requiresLocation:boolean}[];
  companyContacts:{mobilePhone:string;landlinePhone:string;email:string};
  dispatcherContacts:{mobilePhone:string;landlinePhone:string;email:string};
};
const today=()=>{
  const d=new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
};
export default function PublicRequestPage(){
  const token=(()=>{const parts=window.location.pathname.split("/").filter(Boolean);return parts[parts.length-1]||"";})();
  const [info,setInfo]=useState<PublicInfo|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [sentNumber,setSentNumber]=useState<number|null>(null);
  const [busy,setBusy]=useState(false);
  const [draft,setDraft]=useState({requesterName:"",requesterPhone:"",description:"",reportedPriority:"normal" as "low"|"normal"|"high",occurredOn:today(),serviceRequestTypeId:"",locationText:""});
  useEffect(()=>{
    let cancelled=false;
    fetch("/api/public/requests/"+encodeURIComponent(token),{headers:{Accept:"application/json"},cache:"no-store"})
      .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Ссылка недоступна");return data as PublicInfo;})
      .then(data=>{if(!cancelled)setInfo(data);})
      .catch(err=>{if(!cancelled)setError(err instanceof Error?err.message:"Не удалось открыть форму");})
      .finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[token]);
  async function submit(event:FormEvent){
    event.preventDefault();setError("");setBusy(true);
    try{
      const response=await fetch("/api/public/requests/"+encodeURIComponent(token),{
        method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},
        body:JSON.stringify({...draft,serviceRequestTypeId:draft.serviceRequestTypeId||null})
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||"Не удалось отправить заявку");
      setSentNumber(Number(data.number));
    }catch(err){setError(err instanceof Error?err.message:"Не удалось отправить заявку");}
    finally{setBusy(false);}
  }
  const contactLines=(label:string,contacts:PublicInfo["companyContacts"])=>{
    const values=[contacts.mobilePhone,contacts.landlinePhone,contacts.email].filter(Boolean);
    return values.length?<div className="public-contact-group"><b>{label}</b>{contacts.mobilePhone&&<a href={"tel:"+contacts.mobilePhone}><Phone size={14}/>{contacts.mobilePhone}</a>}{contacts.landlinePhone&&<a href={"tel:"+contacts.landlinePhone}><Phone size={14}/>{contacts.landlinePhone}</a>}{contacts.email&&<a href={"mailto:"+contacts.email}>{contacts.email}</a>}</div>:null;
  };
  return <main className="public-request-page">
    <div className="public-request-shell">
      <header className="public-request-brand"><span className="public-brand-mark"><Building2 size={22}/></span><span><b>ServiceFlow</b><small>Обращения и услуги</small></span></header>
      {loading?<section className="public-request-card"><p>Загружаем информацию об объекте…</p></section>
      :sentNumber!==null?<section className="public-request-card public-request-success"><CheckCircle2 size={42}/><h1>Заявка отправлена</h1><p>Обращение принято. Ответственные сотрудники получат уведомление.</p><div className="public-ticket-number">Заявка №{sentNumber}</div><small>Сохраните номер, чтобы при необходимости сообщить его диспетчеру.</small></section>
      :error&&!info?<section className="public-request-card"><h1>Форма недоступна</h1><p>{error}</p><p>Проверьте ссылку или свяжитесь с компанией.</p></section>
      :info&&!info.contractActive?<section className="public-request-card"><h1>Обслуживание по договору завершено</h1><p>Приём заявок через эту форму временно недоступен. Для обращения свяжитесь с компанией или диспетчерской.</p><div className="public-contact-list">{contactLines("Контакты компании",info.companyContacts)}{contactLines("Диспетчерская",info.dispatcherContacts)}</div></section>
      :info?<>
        <section className="public-request-object"><span className="public-object-eyebrow">Объект / площадка</span><h1>{info.object.name}</h1>{info.object.address&&<p>{info.object.address}</p>}{info.object.description&&<div className="public-object-description">{info.object.description}</div>}</section>
        <form className="public-request-card" onSubmit={submit}>
          <div className="public-form-heading"><h2>Оставить заявку</h2><p>Опишите проблему — обращение поступит диспетчеру ServiceFlow.</p></div>
          <label>Ваше ФИО<input required minLength={2} maxLength={120} autoComplete="name" value={draft.requesterName} onChange={e=>setDraft({...draft,requesterName:e.target.value})} placeholder="Фамилия Имя Отчество"/></label>
          <label>Номер телефона<input required minLength={5} maxLength={50} type="tel" autoComplete="tel" value={draft.requesterPhone} onChange={e=>setDraft({...draft,requesterPhone:e.target.value})} placeholder="+7…"/></label>{Boolean(info.serviceTypes?.length)&&<label>Вид обращения<select value={draft.serviceRequestTypeId} onChange={e=>setDraft({...draft,serviceRequestTypeId:e.target.value,locationText:""})}><option value="">Не выбрано</option>{info.serviceTypes?.map(item=><option key={item.id} value={item.id}>{item.directionName} · {item.name}</option>)}</select><small>Можно оставить поле пустым — диспетчер определит направление самостоятельно.</small></label>}{info.serviceTypes?.find(item=>item.id===draft.serviceRequestTypeId)?.requiresLocation&&<label>Помещение или место<input required maxLength={250} value={draft.locationText} onChange={e=>setDraft({...draft,locationText:e.target.value})} placeholder="Например, кабинет 12, второй этаж"/></label>}
          <label>Что произошло?<textarea required minLength={5} maxLength={5000} rows={4} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})} placeholder="Опишите неисправность или проблему"/></label>
          <label className="public-date-field"><span><CalendarDays size={15}/> Когда возникла проблема?</span><input type="date" required value={draft.occurredOn} max={today()} onChange={e=>setDraft({...draft,occurredOn:e.target.value})}/></label>
          <fieldset className="public-priority"><legend>Насколько срочная проблема?</legend><label><input type="radio" name="priority" checked={draft.reportedPriority==="low"} onChange={()=>setDraft({...draft,reportedPriority:"low"})}/>Низкая</label><label><input type="radio" name="priority" checked={draft.reportedPriority==="normal"} onChange={()=>setDraft({...draft,reportedPriority:"normal"})}/>Средняя</label><label><input type="radio" name="priority" checked={draft.reportedPriority==="high"} onChange={()=>setDraft({...draft,reportedPriority:"high"})}/>Высокая</label><small>Срочность будет проверена диспетчером. При выборе «Высокая» заявка получит отметку для проверки.</small></fieldset>
          {error&&<p className="public-form-error" role="alert">{error}</p>}
          <button type="submit" className="public-submit" disabled={busy}><Send size={16}/>{busy?"Отправляем…":"Отправить заявку"}</button>
        </form>
        <footer className="public-request-footer"><span>ServiceFlow · Универсальная платформа для обращений и услуг</span><span><Clock3 size={13}/> Обращение поступит ответственным сотрудникам</span><div className="public-contact-list">{contactLines("Контакты компании",info.companyContacts)}{contactLines("Диспетчерская",info.dispatcherContacts)}</div></footer>
      </>:null}
    </div>
  </main>;
}
