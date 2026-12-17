import { useEffect, useState, type FormEvent } from "react";
import { Building2, Phone, Mail, Save } from "lucide-react";

type Contacts = {
  companyMobilePhone:string;
  companyLandlinePhone:string;
  companyEmail:string;
  dispatcherMobilePhone:string;
  dispatcherLandlinePhone:string;
  dispatcherEmail:string;
};
type RequestFn=(path:string,token:string,options?:RequestInit)=>Promise<any>;
const emptyContacts:Contacts={
  companyMobilePhone:"",
  companyLandlinePhone:"",
  companyEmail:"",
  dispatcherMobilePhone:"",
  dispatcherLandlinePhone:"",
  dispatcherEmail:""
};

export function CompanyContactsPanel({token,request}:{token:string;request:RequestFn}){
  const [contacts,setContacts]=useState<Contacts>(emptyContacts);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");

  async function load(){
    try{
      const data=await request("/settings/contacts",token);
      setContacts({...emptyContacts,...data.contacts});
      setError("");
    }catch(e){
      setError(e instanceof Error?e.message:"Не удалось загрузить контакты компании");
    }
  }
  useEffect(()=>{void load();},[token]);

  async function save(event:FormEvent){
    event.preventDefault();
    setBusy(true);setError("");setNotice("");
    try{
      const data=await request("/settings/contacts",token,{method:"PATCH",body:JSON.stringify(contacts)});
      setContacts({...emptyContacts,...data.contacts});
      setNotice("Контакты компании и диспетчерской сохранены");
    }catch(e){
      setError(e instanceof Error?e.message:"Не удалось сохранить контакты");
    }finally{setBusy(false);}
  }

  return <section className="settings-module-list company-contacts-settings">
    <div className="panel-title"><Building2/><h3>Контакты компании и диспетчерской</h3></div>
    <p>Эти контакты будут показываться на QR-страницах объектов. После окончания договора личный телефон дежурного сотрудника скрывается, а общие контакты компании остаются.</p>
    {error&&<div className="notice-banner is-error" role="alert">{error}</div>}
    {notice&&<div className="notice-banner" role="status">{notice}</div>}
    <form onSubmit={save}>
      <div className="company-contact-group">
        <h4>Контакты компании</h4>
        <label><span><Phone size={14}/> Мобильный телефон компании</span><input type="tel" maxLength={50} value={contacts.companyMobilePhone} onChange={e=>setContacts(v=>({...v,companyMobilePhone:e.target.value}))} placeholder="+7 (___) ___-__-__"/></label>
        <label><span><Phone size={14}/> Городской телефон компании</span><input type="tel" maxLength={50} value={contacts.companyLandlinePhone} onChange={e=>setContacts(v=>({...v,companyLandlinePhone:e.target.value}))} placeholder="+7 (___) ___-__-__"/></label>
        <label><span><Mail size={14}/> Электронная почта компании</span><input type="email" maxLength={254} value={contacts.companyEmail} onChange={e=>setContacts(v=>({...v,companyEmail:e.target.value}))} placeholder="office@example.ru"/></label>
      </div>
      <div className="company-contact-group">
        <h4>Диспетчерская служба</h4>
        <label><span><Phone size={14}/> Мобильный телефон диспетчера</span><input type="tel" maxLength={50} value={contacts.dispatcherMobilePhone} onChange={e=>setContacts(v=>({...v,dispatcherMobilePhone:e.target.value}))} placeholder="+7 (___) ___-__-__"/></label>
        <label><span><Phone size={14}/> Городской телефон диспетчерской</span><input type="tel" maxLength={50} value={contacts.dispatcherLandlinePhone} onChange={e=>setContacts(v=>({...v,dispatcherLandlinePhone:e.target.value}))} placeholder="+7 (___) ___-__-__"/></label>
        <label><span><Mail size={14}/> Электронная почта диспетчерской</span><input type="email" maxLength={254} value={contacts.dispatcherEmail} onChange={e=>setContacts(v=>({...v,dispatcherEmail:e.target.value}))} placeholder="dispatch@example.ru"/></label>
      </div>
      <button className="primary-action" type="submit" disabled={busy}><Save size={15}/>{busy?"Сохранение…":"Сохранить контакты"}</button>
    </form>
  </section>;
}
