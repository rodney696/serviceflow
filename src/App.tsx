import { useState } from "react";
import {
  Activity, Bell, Building2, CalendarDays, CheckCircle2, ChevronDown,
  ClipboardList, FileText, Home, LifeBuoy, Plus, Search, Settings,
  ShoppingBag, Users, ChartNoAxesColumn, Clock3, MapPin, ArrowUpRight,
  Menu, X
} from "lucide-react";

type NavItem = { label: string; icon: typeof Home; count?: string };
const nav: NavItem[] = [
  { label: "Главная", icon: Home },
  { label: "Заявки", icon: ClipboardList, count: "12" },
  { label: "Объекты", icon: Building2 },
  { label: "Календарь", icon: CalendarDays },
  { label: "Обслуживание", icon: Activity },
  { label: "Закупки", icon: ShoppingBag },
  { label: "Обратная связь", icon: LifeBuoy },
  { label: "Документы", icon: FileText },
  { label: "Сотрудники", icon: Users },
  { label: "Отчёты", icon: ChartNoAxesColumn },
  { label: "Настройки", icon: Settings }
];
const tickets = [
  { id: "№1051", object: "Поликлиника №24", status: "Новая", tone: "blue", deadline: "Сегодня, 14:00", person: "Не назначен" },
  { id: "№1050", object: "Детский сад №45", status: "В работе", tone: "amber", deadline: "Сегодня, 17:00", person: "Алексей К." },
  { id: "№1049", object: "Бизнес-центр «Альфа»", status: "Ожидает", tone: "violet", deadline: "Завтра, 12:00", person: "Не назначен" },
  { id: "№1048", object: "Школа №128", status: "Выполнена", tone: "green", deadline: "Вчера, 16:30", person: "Пётр П." }
];
const events = [
  { icon: ClipboardList, title: "Новая заявка", text: "Назначена заявка №1051", time: "09:15", tone: "blue" },
  { icon: ShoppingBag, title: "Поступила закупка", text: "Оборудование готово к получению", time: "08:50", tone: "green" },
  { icon: Building2, title: "Изменение объекта", text: "Обновлены данные объекта «Школа №128»", time: "Вчера", tone: "violet" },
  { icon: CalendarDays, title: "Плановое обслуживание", text: "Детский сад №45 — через 3 дня", time: "Вчера", tone: "amber" }
];
const week = [
  { day: "ПН 15", items: [{ time: "09:00", title: "№1048 · Школа №128", tone: "blue" }] },
  { day: "ВТ 16", items: [{ time: "11:30", title: "№1049 · Бизнес-центр", tone: "violet" }] },
  { day: "СР 17", items: [{ time: "09:00", title: "Плановое обслуживание", tone: "green" }] },
  { day: "ЧТ 18", items: [{ time: "13:00", title: "№1050 · Детский сад", tone: "amber" }] },
  { day: "ПТ 19", items: [{ time: "10:00", title: "№1051 · Поликлиника", tone: "blue" }] },
  { day: "СБ 20", items: [] },
  { day: "ВС 21", items: [] }
];

export default function App() {
  const [active, setActive] = useState("Главная");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [ticketName, setTicketName] = useState("");
  const filtered = tickets.filter(t => (t.id + t.object + t.status).toLowerCase().includes(query.toLowerCase()));

  function createTicket() {
    if (!ticketName.trim()) return;
    setNotice("Черновик заявки «" + ticketName.trim() + "» добавлен в демонстрационный список. Подключение сохранения появится вместе с серверной частью.");
    setTicketName("");
    setShowCreate(false);
  }

  return <div className="app-shell">
    <aside className={mobileOpen ? "sidebar open" : "sidebar"}>
      <div className="brand"><div className="brand-mark"><Activity size={22}/></div><div><b>ServiceFlow</b><span>Рабочее пространство</span></div><button className="mobile-close" onClick={() => setMobileOpen(false)}><X/></button></div>
      <div className="workspace"><span className="workspace-dot"/> Демонстрационная организация <ChevronDown size={15}/></div>
      <nav>{nav.map(item => <button key={item.label} className={active === item.label ? "nav-item active" : "nav-item"} onClick={() => {setActive(item.label);setMobileOpen(false);}}><item.icon size={18}/><span>{item.label}</span>{item.count && <em>{item.count}</em>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="status-dot"/><div><b>Рабочее пространство</b><span>Локальное развёртывание</span></div></div>
    </aside>
    {mobileOpen && <button className="scrim" onClick={() => setMobileOpen(false)} aria-label="Закрыть меню"/>}
    <main className="main-area">
      <header className="topbar"><button className="menu-toggle" onClick={() => setMobileOpen(true)}><Menu/></button><div className="searchbox"><Search size={18}/><input placeholder="Поиск по заявкам, объектам, сотрудникам…" value={query} onChange={e => setQuery(e.target.value)}/><kbd>⌘ K</kbd></div><button className="icon-button notification-button" onClick={() => setNotice("У вас 3 непрочитанных уведомления.")}><Bell/><i>3</i></button><div className="profile"><div className="avatar">ИП</div><div><b>Иван Петров</b><span>Диспетчер</span></div><ChevronDown size={16}/></div></header>
      <div className="page-content">
        <section className="welcome-row"><div><div className="eyebrow">ВОСКРЕСЕНЬЕ, 13 ДЕКАБРЯ</div><h1>{active === "Главная" ? "Добро пожаловать, Иван!" : active}</h1><p>Все важные рабочие процессы — в одном месте.</p></div><div className="hero-card"><div className="hero-symbol"><CheckCircle2 size={26}/></div><div><b>Работа под контролем</b><span>Заявки, объекты и команда в едином пространстве</span></div><div className="hero-orbit"/></div></section>
        {notice && <div className="notice-banner"><span>{notice}</span><button onClick={() => setNotice("")}><X size={16}/></button></div>}
        <section className="stats-grid">
          <Stat icon={ClipboardList} label="Всего заявок" value="12" change="+2 за неделю" tone="blue"/>
          <Stat icon={Clock3} label="В работе" value="3" change="Требуют внимания" tone="violet"/>
          <Stat icon={CheckCircle2} label="Выполнено" value="8" change="За текущий период" tone="green"/>
          <Stat icon={CalendarDays} label="Просрочено" value="2" change="Нужен контроль" tone="amber"/>
        </section>
        <section className="content-grid">
          <div className="panel calendar-panel"><div className="panel-head"><div className="panel-title"><CalendarDays/><h2>Календарь работ</h2></div><button className="text-button" onClick={() => setActive("Календарь")}>Открыть календарь <ArrowUpRight size={15}/></button></div><div className="calendar-toolbar"><b>15–21 декабря 2026</b><div><button className="view-pill selected">Неделя</button><button className="view-pill" onClick={() => setNotice("Переключение календаря на месяц будет доступно в следующей итерации.")}>Месяц</button></div></div><div className="week-grid">{week.map((d,i)=><div className="day-column" key={d.day}><div className="day-name">{d.day}</div><div className="day-body">{d.items.map((it,j)=><div className={"calendar-event "+it.tone} key={j}><small>{it.time}</small><b>{it.title}</b></div>)}</div></div>)}</div></div>
          <div className="panel notifications-panel"><div className="panel-head"><div className="panel-title"><Bell/><h2>Уведомления</h2></div><button className="text-button" onClick={() => setNotice("Открыт список всех уведомлений (демо).")}>Все <ArrowUpRight size={15}/></button></div><div className="event-list">{events.map((ev,i)=><div className="event-row" key={i}><div className={"event-icon "+ev.tone}><ev.icon size={17}/></div><div className="event-copy"><b>{ev.title}</b><span>{ev.text}</span></div><time>{ev.time}</time></div>)}</div></div>
        </section>
        <section className="bottom-grid">
          <div className="panel tickets-panel"><div className="panel-head"><div className="panel-title"><ClipboardList/><h2>Последние заявки</h2></div><button className="text-button" onClick={() => setActive("Заявки")}>Все заявки <ArrowUpRight size={15}/></button></div><div className="table-wrap"><table><thead><tr><th>Номер</th><th>Объект</th><th>Статус</th><th>Срок</th><th>Исполнитель</th></tr></thead><tbody>{filtered.map(t=><tr key={t.id}><td className="ticket-id">{t.id}</td><td>{t.object}</td><td><span className={"status "+t.tone}>{t.status}</span></td><td>{t.deadline}</td><td>{t.person}</td></tr>)}</tbody></table>{filtered.length===0 && <div className="empty-state">По вашему запросу ничего не найдено.</div>}</div></div>
          <div className="panel objects-panel"><div className="panel-head"><div className="panel-title"><Building2/><h2>Объекты</h2></div><button className="text-button" onClick={() => setActive("Объекты")}>Все объекты <ArrowUpRight size={15}/></button></div><ObjectRow initials="Ш" name="Школа №128" address="ул. Ленина, 12" status="Обслуживается" tone="green"/><ObjectRow initials="Д" name="Детский сад №45" address="ул. Садовая, 8" status="Активный" tone="blue"/><ObjectRow initials="Б" name="Бизнес-центр «Альфа»" address="ул. Промышленная, 5" status="Требует внимания" tone="amber"/></div>
          <div className="panel actions-panel"><div className="panel-head"><div className="panel-title"><Plus/><h2>Быстрые действия</h2></div></div><button className="primary-action" onClick={() => setShowCreate(true)}><Plus size={17}/> Создать заявку</button><button className="secondary-action" onClick={() => setActive("Закупки")}><ShoppingBag size={17}/> Запросить оборудование</button><button className="secondary-action" onClick={() => setActive("Объекты")}><Building2 size={17}/> Добавить объект</button><button className="secondary-action" onClick={() => setActive("Сотрудники")}><Users size={17}/> Пригласить сотрудника</button></div>
        </section>
        <footer>ServiceFlow <span>•</span> Универсальная платформа технического обслуживания <span className="demo-label">Демонстрационные данные</span></footer>
      </div>
    </main>
    {showCreate && <div className="modal-backdrop" onClick={() => setShowCreate(false)}><div className="modal" onClick={e => e.stopPropagation()}><div className="modal-head"><h2>Новая заявка</h2><button onClick={() => setShowCreate(false)}><X/></button></div><label>Краткое описание<input autoFocus value={ticketName} onChange={e => setTicketName(e.target.value)} placeholder="Например, неисправность системы доступа"/></label><p className="modal-hint">Пока это демонстрационный интерфейс. Сохранение заявок в базу данных будет добавлено на следующем этапе.</p><button className="primary-action" onClick={createTicket}>Создать черновик</button></div></div>}
  </div>;
}
function Stat({icon:Icon,label,value,change,tone}:{icon:typeof Home;label:string;value:string;change:string;tone:string}){return <div className={"stat-card "+tone}><div className="stat-icon"><Icon size={20}/></div><div className="stat-info"><span>{label}</span><b>{value}</b><small>{change}</small></div></div>}
function ObjectRow({initials,name,address,status,tone}:{initials:string;name:string;address:string;status:string;tone:string}){return <div className="object-row"><div className="object-thumb">{initials}</div><div className="object-copy"><b>{name}</b><span><MapPin size={12}/>{address}</span></div><div className={"object-status "+tone}><i/>{status}</div></div>}