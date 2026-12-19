import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { StatCard } from "./components/dashboard/StatCard";
import PublicRequestPage from "./components/PublicRequestPage";
import qrcode from "./vendor/qrcode-generator.js";
import { ObjectRow } from "./components/objects/ObjectRow";
import { ObjectStaffAssignmentsPanel } from "./components/objects/ObjectStaffAssignmentsPanel";
import { TicketTable } from "./components/tickets/TicketTable";
import { EmptyState } from "./components/ui/EmptyState";
import StaffTeamsPanel from "./components/StaffTeamsPanel";
import OrganizationFoldersPanel from "./components/OrganizationFoldersPanel";
import ServiceCatalogPanel from "./components/ServiceCatalogPanel";
import { ContractsPanel, RetentionPanel } from "./components/ContractsPanel";
import { CompanyContactsPanel } from "./components/CompanyContactsPanel";
import { Autocomplete, type AutocompleteOption } from "./components/ui/Autocomplete";
import type { Ticket } from "./types/ticket";
import { statusNames, statusTone } from "./constants/ticketStatus";
import {
  Activity, Bell, Building2, Folder, FolderTree, CalendarDays, CheckCircle2, UserRound,
  ClipboardList, FileText, Home, LifeBuoy, Plus, Search, Settings,
  ShoppingBag, Users, ChartNoAxesColumn, Clock3, Menu, X, LogOut,
  RefreshCw, ArrowUpRight, KeyRound
} from "lucide-react";

type User = { id:string; email?:string|null; login?:string; fullName:string; role:string; organizationId:string; permissions?:Record<string,boolean> };
type Site = { id:string; name:string; address?:string; notes?:string; public_description?:string; contact_name?:string; contact_phone?:string; customer_id?:string; customer_name?:string; department_name?:string; responsibles?:any[]; staffAssignments?:{id:string;user_id:string;full_name:string;started_on:string;ended_on:string|null;assigned_by_name?:string|null;ended_by_name?:string|null}[]; created_at?:string };
type Customer = {id:string;name:string;legal_name?:string;inn?:string;phone?:string;email?:string;address?:string;notes?:string;group_id?:string|null;group_name?:string|null;objects_count:number;contacts:any[];departments?:{id:string;name:string}[];objects:any[]};
type CustomerGroup = {id:string;name:string;customer_count:number};
type Notice = { id:string; title:string; body:string; entity_type?:string|null; entity_id?:string|null; created_at:string; read_at?:string };
type Purchase = {id:string;item_name:string;quantity:string;unit:string;reason:string;comment:string;status:string;pickup_location?:string;responsible_name?:string;requester_name?:string;object_name?:string;created_at:string};
type MaintenancePlan = {id:string;object_id:string;title:string;description:string;interval_days:number;next_due_at:string;assigned_to?:string;assignee_name?:string;object_name:string;is_active:boolean;visits_count:number};
function localDateInputValue(date=new Date()){
  const year=date.getFullYear();
  const month=String(date.getMonth()+1).padStart(2,"0");
  const day=String(date.getDate()).padStart(2,"0");
  return `${year}-${month}-${day}`;
}
function staffAbsenceLabel(person:any){
  const active=Boolean(person.active_absence_type);
  const type=person.active_absence_type||person.next_absence_type;
  if(!type)return person.availability_reason||"";
  const fromValue=active?person.absence_starts_on:person.next_absence_starts_on;
  const toValue=active?person.absence_ends_on:person.next_absence_ends_on;
  const label=type==="vacation"?"Отпуск":type==="sick_leave"?"Больничный":"Отгул";
  const from=fromValue?new Date(fromValue+"T00:00:00").toLocaleDateString("ru-RU",{day:"2-digit",month:"2-digit"}):"";
  const to=toValue?new Date(toValue+"T00:00:00").toLocaleDateString("ru-RU",{day:"2-digit",month:"2-digit"}):"";
  return [label,from&&to?from+"–"+to:""].filter(Boolean).join(" · ");
}
const API="/api";
class ApiError extends Error {
  constructor(message:string,readonly status:number){super(message);this.name="ApiError";}
}
const nav: {label:string;icon:any;module?:string;group:string}[] = [
  {label:"Главная",icon:Home,group:"Работа"},
  {label:"Диспетчерская",icon:ChartNoAxesColumn,group:"Работа"},
  {label:"Заявки",icon:ClipboardList,group:"Работа"},
  {label:"Календарь",icon:CalendarDays,module:"calendar",group:"Работа"},
  {label:"Контрагенты",icon:Building2,group:"Клиенты и объекты"},
  {label:"Сотрудники",icon:Users,group:"Команда"},
  {label:"Структура",icon:FolderTree,group:"Команда"},
  {label:"Обслуживание",icon:Activity,module:"maintenance",group:"Рабочие процессы"},
  {label:"Закупки",icon:ShoppingBag,module:"procurement",group:"Рабочие процессы"},
  {label:"Услуги",icon:ClipboardList,group:"Рабочие процессы"},
  {label:"Документы",icon:FileText,module:"documents",group:"Рабочие процессы"},
  {label:"Обратная связь",icon:LifeBuoy,module:"feedback",group:"Рабочие процессы"},
  {label:"Отчёты",icon:ChartNoAxesColumn,module:"reports",group:"Контроль"},
  {label:"Архив и очистка",icon:Folder,group:"Контроль"},
  {label:"Настройки организации",icon:Settings,group:"Администрирование"},
  {label:"Мои настройки",icon:UserRound,group:"Личное"}
];
const permissionOptions=[{key:"tickets.view",label:"Просмотр заявок",description:"Видеть доступные заявки организации"},{key:"tickets.view_all",label:"Доступ к заявкам коллег",description:"Открывать заявки коллег в пределах разрешённых объектов; действия отдельно ограничиваются другими правами"},{key:"tickets.report_any",label:"Отчёты по чужим заявкам",description:"Разрешить отправлять отчёты по заявкам коллег при наличии доступа к заявке"},{key:"tickets.create",label:"Создание заявок",description:"Создавать новые заявки"},{key:"tickets.edit",label:"Изменение заявок",description:"Менять статусы и данные заявок"},{key:"tickets.assign",label:"Назначение исполнителей",description:"Назначать и переназначать сотрудников на заявки"},{key:"tickets.comment",label:"Комментарии к заявкам",description:"Отправлять обратную связь"},{key:"tickets.claim",label:"Самостоятельно принимать заявки",description:"Брать свободные заявки в работу"},{key:"tickets.transfer",label:"Передача заявок коллегам",description:"Предлагать коллегам принять назначенные вам заявки"},{key:"team.availability.manage",label:"Управление занятостью команды",description:"Изменять статусы занятости других сотрудников"},{key:"team.teams.manage",label:"Управление бригадами",description:"Создавать постоянные бригады и изменять их состав"},{key:"objects.view",label:"Просмотр объектов",description:"Видеть карточки объектов"},{key:"objects.create",label:"Создание объектов",description:"Добавлять новые объекты"},{key:"objects.edit",label:"Изменение объектов",description:"Изменять карточки доступных объектов и ответственных"},{key:"customers.edit",label:"Изменение заказчиков",description:"Изменять реквизиты и контакты заказчиков"},{key:"objects.comment",label:"Обратная связь по объектам",description:"Оставлять комментарии и замечания в карточках объектов"},{key:"documents.view",label:"Просмотр документов",description:"Открывать документы объектов"},{key:"documents.upload",label:"Добавление документов",description:"Загружать документы в карточки объектов"},{key:"documents.delete",label:"Удаление документов",description:"Удалять документы объектов"},{key:"users.view",label:"Просмотр сотрудников",description:"Видеть список команды"},{key:"users.invite",label:"Приглашение сотрудников",description:"Создавать приглашения без права назначать администратора"},{key:"users.manage",label:"Блокировка учётных записей",description:"Включать и отключать доступ пользователей"},{key:"users.manage_permissions",label:"Управление правами",description:"Изменять индивидуальные разрешения пользователей"},{key:"settings.manage",label:"Управление модулями",description:"Включать и отключать разделы организации"},{key:"procurement.view",label:"Просмотр запросов оборудования",description:"Видеть собственные запросы и доступные запросы организации"},{key:"procurement.view_all",label:"Доступ к запросам коллег",description:"Видеть запросы коллег в пределах разрешённых объектов"},{key:"procurement.create",label:"Создание запросов оборудования",description:"Запрашивать материалы и оборудование"},{key:"procurement.review",label:"Согласование закупок",description:"Менять статусы и сообщать о поступлении"},{key:"procurement.receive",label:"Подтверждение получения",description:"Подтверждать получение заказанного оборудования"},{key:"maintenance.view",label:"Просмотр обслуживания",description:"Просматривать графики регламентных работ"},{key:"maintenance.manage",label:"Управление обслуживанием",description:"Создавать и изменять планы обслуживания"},{key:"maintenance.complete",label:"Выполнение обслуживания",description:"Фиксировать результаты регламентных работ"},{key:"contracts.view",label:"Просмотр договоров",description:"Просматривать договоры и сроки обслуживания"},{key:"contracts.manage",label:"Управление договорами",description:"Создавать и изменять договоры контрагентов"},{key:"retention.view",label:"Просмотр архива",description:"Просматривать сроки хранения и предпросмотр очистки"},{key:"retention.manage",label:"Управление архивом",description:"Архивировать данные и устанавливать запрет на удаление"},{key:"retention.purge",label:"Окончательное удаление данных",description:"Разрешить необратимую очистку данных контрагента"},{key:"trash.view",label:"Просмотр корзины",description:"Просматривать удалённые записи и срок хранения"},{key:"trash.restore",label:"Восстановление из корзины",description:"Возвращать удалённые записи"},{key:"trash.purge",label:"Очистка корзины",description:"Окончательно удалять записи без возможности восстановления"},
{key:"organization.folders.manage",label:"Управление подразделениями",description:"Создавать и изменять структуру, назначать руководителей и участников"},{key:"services.manage",label:"Управление каталогом услуг",description:"Настраивать направления, виды обращений и обслуживающие подразделения"}];
const defaultModules:Record<string,boolean>={maintenance:false,procurement:true,documents:true,feedback:true,reports:false,calendar:true};
const moduleLabels:Record<string,string>={maintenance:"Обслуживание",procurement:"Запросы оборудования",documents:"Документы объектов",feedback:"Обратная связь",reports:"Отчёты",calendar:"Календарь"};
const purchaseStatus:Record<string,string>={new:"Новый",under_review:"На рассмотрении",needs_clarification:"Нужно уточнение",approved:"Согласован",rejected:"Отклонён",ordered:"Заказан",ready_for_pickup:"Готов к получению",received:"Получен"};
let refreshInFlight:Promise<string>|null=null;
async function refreshAccessToken():Promise<string>{
  if(!refreshInFlight){
    refreshInFlight=(async()=>{
      let response=await fetch(API+"/auth/refresh",{method:"POST",credentials:"include"});
      if(response.status===409){
        // Another browser tab may have rotated the shared cookie at the same time.
        await new Promise(resolve=>setTimeout(resolve,120));
        response=await fetch(API+"/auth/refresh",{method:"POST",credentials:"include"});
      }
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new ApiError(data.error||"Не удалось продлить сессию",response.status);
      sessionStorage.setItem("sf-token",data.token);
      window.dispatchEvent(new Event("sf-auth-refreshed"));
      return data.token as string;
    })().finally(()=>{refreshInFlight=null;});
  }
  return refreshInFlight;
}
async function authorizedFetch(path:string,token:string,options:RequestInit={}) {
  const execute=(accessToken:string)=> {
    const headers=new Headers(options.headers);
    const workspace=sessionStorage.getItem("sf-workspace");
    if(workspace==="internal"||workspace==="external")headers.set("X-ServiceFlow-Workspace",workspace);
    if(typeof options.body==="string")headers.set("Content-Type","application/json");
    if(accessToken)headers.set("Authorization","Bearer "+accessToken);
    return fetch(API+path,{...options,headers,credentials:"include"});
  };
  let accessToken=sessionStorage.getItem("sf-token")||token;
  let response=await execute(accessToken);
  if(response.status===401&&accessToken&&!path.endsWith("/auth/refresh")&&!path.endsWith("/auth/login")){
    try{
      accessToken=await refreshAccessToken();
      response=await execute(accessToken);
    }catch(error){
      // A rejected refresh means the session is invalid; preserve the original 401 for logout handling.
      if(error instanceof ApiError&&error.status===401) return response;
      // Network, rate-limit and server failures do not prove the session is invalid.
      // Surface them so the app keeps the stored token and can retry after recovery.
      throw error;
    }
  }
  return response;
}
async function request(path:string,token:string,options:RequestInit={}) {
  const response=await authorizedFetch(path,token,options);
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new ApiError(data.error||"Не удалось выполнить запрос",response.status);
  return data;
}

type DashboardDailyPoint={date:string;created:number;completed:number};
function dashboardLinePoints(rows:DashboardDailyPoint[],key:"created"|"completed"){
  const max=Math.max(1,...rows.map(row=>Math.max(row.created,row.completed)));
  return rows.map((row,index)=>{
    const x=34+(index/Math.max(rows.length-1,1))*650;
    const y=174-(Number(row[key]||0)/max)*142;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}
function DashboardTrendChart({rows}:{rows:DashboardDailyPoint[]}){
  const max=Math.max(1,...rows.map(row=>Math.max(row.created,row.completed)));
  const label=(value:string)=>new Date(value+"T12:00:00").toLocaleDateString("ru-RU",{day:"numeric",month:"short"});
  const labelIndexes=[0,Math.floor((rows.length-1)/2),Math.max(0,rows.length-1)];
  return <div className="dashboard-trend">
    <div className="dashboard-chart-legend"><span><i className="created-dot"/>Поступило</span><span><i className="completed-dot"/>Завершено</span></div>
    {rows.length===0?<div className="dashboard-chart-empty">За этот период данных пока нет.</div>:<svg className="dashboard-trend-svg" viewBox="0 0 720 220" role="img" aria-label="График поступивших и завершённых заявок по дням">
      {[32,82,132,182].map(y=><line key={y} x1="30" x2="690" y1={y} y2={y} className="dashboard-grid-line"/>)}
      <polyline points={dashboardLinePoints(rows,"created")} className="dashboard-line-created"/>
      <polyline points={dashboardLinePoints(rows,"completed")} className="dashboard-line-completed"/>
      {labelIndexes.map(index=><text key={index} x={34+(index/Math.max(rows.length-1,1))*650} y="210" textAnchor={index===0?"start":index===rows.length-1?"end":"middle"} className="dashboard-axis-label">{label(rows[index].date)}</text>)}
      <text x="30" y="13" className="dashboard-axis-label">{max} заявок</text>
    </svg>}
  </div>;
}
const dashboardStatusLabels:Record<string,string>={new:"Новые",accepted:"Приняты",in_progress:"В работе",waiting_equipment:"Ожидают оборудование",completed:"Завершены",cancelled:"Отменены"};
const dashboardStatusTones:Record<string,string>={new:"blue",accepted:"violet",in_progress:"amber",waiting_equipment:"teal",completed:"green",cancelled:"gray"};

function AuthenticatedApp(){
  const [token,setToken]=useState(()=>sessionStorage.getItem("sf-token")||"");
  const [user,setUser]=useState<User|null>(null);
  const [theme,setTheme]=useState<"light"|"dark"|"system">("system");
  useEffect(()=>{
    if(!user)return;
    const key="serviceflow:theme:"+user.id;
    const stored=localStorage.getItem(key);
    if(stored==="light"||stored==="dark"||stored==="system")setTheme(stored);
  },[user?.id]);
  useEffect(()=>{
    if(!user)return;
    localStorage.setItem("serviceflow:theme:"+user.id,theme);
    const media=window.matchMedia("(prefers-color-scheme: dark)");
    const apply=()=>{const resolved=theme==="system"?(media.matches?"dark":"light"):theme;document.documentElement.dataset.theme=resolved;document.querySelector('meta[name="theme-color"]')?.setAttribute("content",resolved==="dark"?"#10191d":"#f4f7f8");};
    apply();
    media.addEventListener("change",apply);
    return()=>media.removeEventListener("change",apply);
  },[user?.id,theme]);
  const [setup,setSetup]=useState<boolean|null>(null);
  const [active,setActive]=useState(()=>{const saved=sessionStorage.getItem("sf-active-page");return saved==="Объекты"||saved==="Заказчики"?"Контрагенты":saved&&["Главная","Мой день","Диспетчерская","Заявки","Контрагенты","Архив и очистка","Календарь","Обслуживание","Закупки","Обратная связь","Документы","Сотрудники","Структура","Услуги","Отчёты","Настройки организации","Мои настройки","Уведомления"].includes(saved)?saved:"Главная";});
  const [isMobileViewport,setIsMobileViewport]=useState(()=>window.matchMedia("(max-width: 700px)").matches);
  useEffect(()=>{const media=window.matchMedia("(max-width: 700px)");const update=()=>setIsMobileViewport(media.matches);media.addEventListener("change",update);return()=>media.removeEventListener("change",update);},[]);
  // Choose the mobile workspace by device, not by role: admins and dispatchers also need a usable phone interface.
  const mobileWorkerMode=Boolean(user&&isMobileViewport);
  useEffect(()=>{if(!user)return;if(mobileWorkerMode)setActive("Мой день");else if(!isMobileViewport&&active==="Мой день")setActive("Главная");},[user?.id,mobileWorkerMode]);
  const [modules,setModules]=useState<Record<string,boolean>>(defaultModules);
  const [qrBetaEnabled,setQrBetaEnabled]=useState(false);
  const [operatingMode,setOperatingMode]=useState<"internal"|"service_provider"|"hybrid">("service_provider");
  const [activeWorkspace,setActiveWorkspace]=useState<"internal"|"external">(()=>sessionStorage.getItem("sf-workspace")==="internal"?"internal":"external");
  const [publicLinkUrl,setPublicLinkUrl]=useState("");
  const [publicQrImage,setPublicQrImage]=useState("");
  const [mobileOpen,setMobileOpen]=useState(false);
  const [sidebarCollapsed,setSidebarCollapsed]=useState(false);
  useEffect(()=>{if(!user)return;setSidebarCollapsed(localStorage.getItem("serviceflow:sidebar:"+user.id)==="collapsed");},[user?.id]);
  const [query,setQuery]=useState("");
  const [notice,setNotice]=useState("");
  const [tickets,setTickets]=useState<Ticket[]>([]);
  const [objects,setObjects]=useState<Site[]>([]);
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [customerGroups,setCustomerGroups]=useState<CustomerGroup[]>([]);
  const [expandedCustomerGroups,setExpandedCustomerGroups]=useState<Record<string,boolean>>({});
  const [editingGroupId,setEditingGroupId]=useState<string|null>(null);
  const [contactCustomerId,setContactCustomerId]=useState("");
  const [contactDraft,setContactDraft]=useState({fullName:"",position:"",phone:"",email:""});
  const [selectedObject,setSelectedObject]=useState<Site|null>(null);
  const [editingRecord,setEditingRecord]=useState<{type:"ticket"|"object"|"customer";id:string}|null>(null);
  const [objectTimeline,setObjectTimeline]=useState<any[]>([]);
  const [objectComment,setObjectComment]=useState("");
  const [objectTickets,setObjectTickets]=useState<Ticket[]>([]);
  const [objectDocuments,setObjectDocuments]=useState<any[]>([]);
  const [notifications,setNotifications]=useState<Notice[]>([]);
  const [notificationPreferences,setNotificationPreferences]=useState<Record<string,boolean>>({ticket_assigned:true,ticket_reassigned:true,ticket_status:true,ticket_comments:true,ticket_reports:true,object_updates:true,maintenance:true,procurement:true,system:true,contracts:true,team:true});
  const [pushDevices,setPushDevices]=useState<any[]>([]);
  const [pushEnabled,setPushEnabled]=useState(false);
  const [pushPermission,setPushPermission]=useState<NotificationPermission>(typeof Notification!=="undefined"?Notification.permission:"default");
  const [employees,setEmployees]=useState<any[]>([]);
  const [departmentFolders,setDepartmentFolders]=useState<any[]>([]);
  const [teamWorkload,setTeamWorkload]=useState<any[]>([]);
  const [staffAbsences,setStaffAbsences]=useState<any[]>([]);
  const [absenceDraft,setAbsenceDraft]=useState({type:"vacation",startsOn:localDateInputValue(),endsOn:localDateInputValue(),note:""});
  const [absenceTargetId,setAbsenceTargetId]=useState("");
  const [availabilityTargetId,setAvailabilityTargetId]=useState("");
  const [availabilityDraft,setAvailabilityDraft]=useState({status:"available",reason:"",objectId:"",availableUntil:""});
  const [transferOffers,setTransferOffers]=useState<any[]>([]);
  const [transferTargets,setTransferTargets]=useState<any[]>([]);
  const [transferTarget,setTransferTarget]=useState("");
  const [transferMessage,setTransferMessage]=useState("");
  const [ticketParticipants,setTicketParticipants]=useState<any[]>([]);
  const [ticketTeams,setTicketTeams]=useState<any[]>([]);
  const [teamAssignmentDraft,setTeamAssignmentDraft]=useState({teamId:"",leadUserId:"",teamName:"",memberIds:[] as string[]});
  const [purchases,setPurchases]=useState<Purchase[]>([]);
  const [maintenancePlans,setMaintenancePlans]=useState<MaintenancePlan[]>([]);
  const [showMaintenanceForm,setShowMaintenanceForm]=useState(false);
  const [maintenanceDraft,setMaintenanceDraft]=useState({objectId:"",title:"",description:"",intervalDays:"90",nextDueAt:localDateInputValue(),assignedTo:""});
  const [maintenanceTarget,setMaintenanceTarget]=useState<MaintenancePlan|null>(null);
  const [maintenanceHistoryTarget,setMaintenanceHistoryTarget]=useState<MaintenancePlan|null>(null);
  const [maintenanceHistory,setMaintenanceHistory]=useState<any[]>([]);
  const [maintenanceVisitDraft,setMaintenanceVisitDraft]=useState({findings:"",workDone:"",nextDueAt:""});
  const [documents,setDocuments]=useState<any[]>([]);
  const [feedback,setFeedback]=useState<any[]>([]);
  const [reportSummary,setReportSummary]=useState<any>({total:0,new:0,accepted:0,in_progress:0,waiting_equipment:0,completed:0,cancelled:0,overdue:0,planned_today:0,non_completion_reasons:[]});
  const [dashboardPeriod,setDashboardPeriod]=useState<7|30|90>(30);
  const [dashboardAnalytics,setDashboardAnalytics]=useState<any>({total:0,active:0,completed:0,overdue:0,created_in_period:0,completed_in_period:0,daily:[],statuses:[],top_objects:[]});
  const [reportFrom,setReportFrom]=useState(()=>localDateInputValue(new Date(new Date().getFullYear(),new Date().getMonth(),1)));
  const [reportTo,setReportTo]=useState(()=>localDateInputValue());
  const [cancellationReason,setCancellationReason]=useState("");
  const [inviteUrl,setInviteUrl]=useState("");
  const [selectedEmployee,setSelectedEmployee]=useState<any|null>(null);
  const [permissionDraft,setPermissionDraft]=useState<Record<string,boolean>>({});
  const [objectAccessRestricted,setObjectAccessRestricted]=useState(false);
  const [objectAccessOverrideEnabled,setObjectAccessOverrideEnabled]=useState(true);
  const [objectAccessDraft,setObjectAccessDraft]=useState<string[]>([]);
  const [roleAccessRole,setRoleAccessRole]=useState("employee");
  const [roleAccessRestricted,setRoleAccessRestricted]=useState(false);
  const [roleAccessDraft,setRoleAccessDraft]=useState<string[]>([]);
  const [roleAccessLoaded,setRoleAccessLoaded]=useState(false);
  const [rolePermissionRole,setRolePermissionRole]=useState("employee");
  const [rolePermissionDraft,setRolePermissionDraft]=useState<Record<string,boolean>>({});
  const [rolePermissionLoaded,setRolePermissionLoaded]=useState(false);
  const [pickupTarget,setPickupTarget]=useState<Purchase|null>(null);
  const [selectedTicket,setSelectedTicket]=useState<Ticket|null>(null);
  const [priorityReviewDraft,setPriorityReviewDraft]=useState({priority:"high",reason:""});
  const [assigningTicketId,setAssigningTicketId]=useState<string|null>(null);
  const [scheduleDraft,setScheduleDraft]=useState({plannedAt:"",deadlineAt:""});
  const [ticketReports,setTicketReports]=useState<any[]>([]);
  const [ticketHistory,setTicketHistory]=useState<any[]>([]);
  const [ticketComments,setTicketComments]=useState<any[]>([]);
  const [ticketComment,setTicketComment]=useState("");
  const [reportForm,setReportForm]=useState({findings:"",workDone:"",remainingWork:"",nextSteps:"",resolutionType:"fixed_onsite"});
  const [pickupLocation,setPickupLocation]=useState("");
  const [pickupResponsible,setPickupResponsible]=useState("");
  const [inviteToken,setInviteToken]=useState(()=>window.location.pathname.startsWith("/invite")?(new URLSearchParams(window.location.search).get("token")||""):"");
  const [passwordResetToken,setPasswordResetToken]=useState(()=>window.location.pathname.startsWith("/reset-password")?(new URLSearchParams(window.location.search).get("token")||""):"");
  const [passwordResetDraft,setPasswordResetDraft]=useState({password:"",confirm:""});
  const [employeeResetUrl,setEmployeeResetUrl]=useState("");
  const [employeeRoleDraft,setEmployeeRoleDraft]=useState("employee");
  const [invitePassword,setInvitePassword]=useState("");
  const [inviteLogin,setInviteLogin]=useState("");
  const [loading,setLoading]=useState(false);
  const [passwordModal,setPasswordModal]=useState(false);
  const [passwordDraft,setPasswordDraft]=useState({currentPassword:"",newPassword:"",confirmPassword:""});
  const [modal,setModal]=useState<"ticket"|"object"|"employee"|"procurement"|"customer"|"customerGroup"|null>(null);
  const [form,setForm]=useState<Record<string,any>>({});
  const [ticketServiceDirections,setTicketServiceDirections]=useState<any[]>([]);
  const [auth,setAuth]=useState({login:"",password:"",setupToken:""});
  const [firstRun,setFirstRun]=useState(false);
  const [setupOperatingMode,setSetupOperatingMode]=useState<"internal"|"service_provider"|"hybrid">("service_provider");
  const modalActive=Boolean(modal||passwordModal||pickupTarget||selectedEmployee||selectedTicket||selectedObject||inviteUrl);
  const modalReturnFocus=useRef<HTMLElement|null>(null);
  const mobileMenuTrigger=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    if(!mobileOpen||modalActive)return;
    const navigation=document.getElementById("primary-navigation");
    const firstItem=navigation?.querySelector<HTMLElement>("nav button:not([disabled])");
    firstItem?.focus();
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key!=="Escape")return;
      event.preventDefault();
      event.stopPropagation();
      setMobileOpen(false);
    };
    document.addEventListener("keydown",onKeyDown);
    return ()=>{
      document.removeEventListener("keydown",onKeyDown);
      mobileMenuTrigger.current?.focus();
    };
  },[mobileOpen,modalActive]);
  useEffect(()=>{sessionStorage.setItem("sf-active-page",active);},[active]);
  useEffect(()=>{if(modal!=="ticket"||!token)return;let alive=true;request("/services/catalog",token).then(data=>{if(alive)setTicketServiceDirections(data.items||[]);}).catch(()=>{if(alive)setTicketServiceDirections([]);});return()=>{alive=false;};},[modal,token]);
  useEffect(()=>{if(active==="Мои настройки"&&token)void loadPushDevices();},[active,token]);
  useEffect(()=>{if(active==="Настройки организации"&&token)void request("/settings",token).then(data=>{if(["internal","service_provider","hybrid"].includes(data.operating_mode))setOperatingMode(data.operating_mode);}).catch(()=>{});},[active,token]);
  useEffect(()=>{if(active==="Настройки организации"&&token&&user?.role==="admin")void request("/settings/qr",token).then(data=>setQrBetaEnabled(data.enabled===true)).catch(()=>setQrBetaEnabled(false));},[active,token,user?.role]);
  useEffect(()=>{
    if(!publicLinkUrl){setPublicQrImage("");return;}
    try{
      const code=qrcode(0,"M");
      code.addData(publicLinkUrl,"Byte");
      code.make();
      setPublicQrImage("data:image/svg+xml;charset=utf-8,"+encodeURIComponent(code.createSvgTag({cellSize:6,margin:4,scalable:true})));
    }catch{setPublicQrImage("");}
  },[publicLinkUrl]);
  useEffect(()=>{
    if(!modalActive)return;
    const dialogs=Array.from(document.querySelectorAll<HTMLElement>(".modal-backdrop .modal"));
    const dialog=dialogs[dialogs.length-1];
    if(!dialog)return;
    const previousBodyOverflow=document.body.style.overflow;
    const previousDocumentOverflow=document.documentElement.style.overflow;
    document.body.style.overflow="hidden";
    document.documentElement.style.overflow="hidden";
    if(!modalReturnFocus.current)modalReturnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const focusable=()=>Array.from(dialog.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(el=>el.offsetParent!==null);
    const first=focusable()[0];
    (first||dialog).focus();
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){
        event.preventDefault();
        event.stopPropagation();
        if(inviteUrl)setInviteUrl("");
        else if(selectedObject)setSelectedObject(null);
        else if(selectedTicket)setSelectedTicket(null);
        else if(selectedEmployee)setSelectedEmployee(null);
        else if(pickupTarget)setPickupTarget(null);
        else if(passwordModal)setPasswordModal(false);
        else if(modal)setModal(null);
        return;
      }
      if(event.key!=="Tab")return;
      const items=focusable();
      if(!items.length){event.preventDefault();dialog.focus();return;}
      const firstItem=items[0],lastItem=items[items.length-1];
      if(event.shiftKey&&(document.activeElement===firstItem||document.activeElement===dialog)){event.preventDefault();lastItem.focus();}
      else if(!event.shiftKey&&document.activeElement===lastItem){event.preventDefault();firstItem.focus();}
    };
    document.addEventListener("keydown",onKeyDown);
    return ()=>{
      document.removeEventListener("keydown",onKeyDown);
      document.body.style.overflow=previousBodyOverflow;
      document.documentElement.style.overflow=previousDocumentOverflow;
    };
  },[modalActive,modal,passwordModal,pickupTarget,selectedEmployee,selectedTicket,selectedObject,inviteUrl]);
  useEffect(()=>{
    if(modalActive||!modalReturnFocus.current)return;
    const target=modalReturnFocus.current;
    modalReturnFocus.current=null;
    if(target.isConnected)target.focus();
  },[modalActive]);

  async function loadData(t:string){
    setLoading(true);
    try{
      // Read module settings first so disabled optional modules are never requested.
      // Their API routes intentionally return 404 when an organization has them disabled.
      const settingsData=await request("/settings",t).catch(()=>null);
      const enabledModules={...defaultModules,...(settingsData?.modules||{})};
      if(settingsData)setModules(enabledModules);
      if(settingsData?.operating_mode&&["internal","service_provider","hybrid"].includes(settingsData.operating_mode)){
        const mode=settingsData.operating_mode as "internal"|"service_provider"|"hybrid";
        setOperatingMode(mode);
        const saved=sessionStorage.getItem("sf-workspace");
        const selected=mode==="internal"?"internal":mode==="service_provider"?"external":saved==="internal"||saved==="external"?saved:"external";
        sessionStorage.setItem("sf-workspace",selected);
        setActiveWorkspace(selected);
      }
      const results=await Promise.allSettled([
        request("/tickets",t),request("/objects",t),request("/customers",t),request("/notifications",t),request("/notifications/preferences",t),request("/users",t),request("/procurement",t),Promise.resolve(settingsData),request("/documents",t),request("/feedback",t),enabledModules.reports?request("/reports/summary?from="+reportFrom+"&to="+reportTo,t):Promise.resolve(null),enabledModules.maintenance?request("/maintenance/plans",t):Promise.resolve(null),request("/team/workload",t),request("/ticket-transfer-offers",t),request("/dashboard/analytics?days="+dashboardPeriod,t),request("/customer-groups",t),request("/team/absences",t),request("/organization/folders",t)
      ]);
      if(results[0].status==="fulfilled")setTickets(results[0].value.items||[]);
      if(results[1].status==="fulfilled")setObjects(results[1].value.items||[]);
      if(results[2].status==="fulfilled")setCustomers(results[2].value.items||[]);
      if(results[3].status==="fulfilled")setNotifications(results[3].value.items||[]);
      if(results[4].status==="fulfilled")setNotificationPreferences(results[4].value.preferences||{});
      if(results[5].status==="fulfilled")setEmployees(results[5].value.items||[]);
      if(results[6].status==="fulfilled")setPurchases(results[6].value.items||[]);
      if(results[7].status==="fulfilled"&&results[7].value)setModules({...defaultModules,...results[7].value.modules});
      if(results[8].status==="fulfilled")setDocuments(results[8].value.items||[]);
      if(results[9].status==="fulfilled")setFeedback(results[9].value.items||[]);
      if(results[10].status==="fulfilled"&&results[10].value)setReportSummary(results[10].value);
      if(results[11].status==="fulfilled"&&results[11].value)setMaintenancePlans(results[11].value.items||[]);
      if(results[12].status==="fulfilled")setTeamWorkload(results[12].value.items||[]);
      if(results[13].status==="fulfilled")setTransferOffers(results[13].value.items||[]);
      if(results[14].status==="fulfilled")setDashboardAnalytics(results[14].value);
      if(results[15].status==="fulfilled")setCustomerGroups(results[15].value.items||[]);
      if(results[16].status==="fulfilled")setStaffAbsences(results[16].value.items||[]);
      if(results[17].status==="fulfilled")setDepartmentFolders(results[17].value.items||[]);
    }catch(e){setNotice(e instanceof Error?e.message:"Ошибка загрузки");}
    finally{setLoading(false);}
  }
  useEffect(()=>{
    const target=availabilityTargetId||user?.id;
    const person=teamWorkload.find(item=>item.id===target);
    if(person)setAvailabilityDraft({status:person.availability_status||"available",reason:person.availability_reason||"",objectId:person.availability_object_id||"",availableUntil:person.availability_until?new Date(new Date(person.availability_until).getTime()-new Date(person.availability_until).getTimezoneOffset()*60000).toISOString().slice(0,16):""});
    if(!availabilityTargetId&&user?.id)setAvailabilityTargetId(user.id);
  },[teamWorkload,user?.id,availabilityTargetId]);
  async function saveTeamAvailability(event:FormEvent){
    event.preventDefault();
    const targetUserId=availabilityTargetId||user?.id;
    if(!targetUserId)return;
    if(availabilityDraft.status==="busy"&&!availabilityDraft.reason.trim()){setNotice("Укажите, какой работой занят сотрудник");return;}
    try{
      await request("/team/availability",token,{method:"POST",body:JSON.stringify({targetUserId,status:availabilityDraft.status,reason:availabilityDraft.reason,objectId:availabilityDraft.status==="busy"?(availabilityDraft.objectId||null):null,availableUntil:availabilityDraft.availableUntil?new Date(availabilityDraft.availableUntil).toISOString():null})});
      setNotice("Занятость сотрудника сохранена");
      await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить занятость");}
  }
  async function submitAbsence(event:FormEvent){
    event.preventDefault();
    if(absenceDraft.startsOn>absenceDraft.endsOn){setNotice("Дата начала не может быть позже даты окончания");return;}
    if(!user)return;
    const targetUserId=(user.role==="admin"||user.permissions?.["team.availability.manage"])?(absenceTargetId||user.id):undefined;
    try{
      const result=await request("/team/absences",token,{method:"POST",body:JSON.stringify({...absenceDraft,targetUserId})});
      setNotice(result.status==="approved"?(result.scheduleConflicts>0?`Отсутствие зарегистрировано. В этот период уже запланировано выездов: ${result.scheduleConflicts}. Проверьте и при необходимости переназначьте заявки.`:"Отсутствие зарегистрировано"):"Запрос отправлен руководителю на согласование");
      setAbsenceDraft({type:"vacation",startsOn:localDateInputValue(),endsOn:localDateInputValue(),note:""});
      await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось оформить отсутствие");}
  }
  async function reviewAbsence(id:string,decision:"approve"|"reject"){
    try{const result=await request("/team/absences/"+id+"/review",token,{method:"POST",body:JSON.stringify({decision})});setNotice(decision==="approve"?(result.scheduleConflicts>0?`Отсутствие согласовано. В этот период уже запланировано выездов: ${result.scheduleConflicts}. Проверьте и при необходимости переназначьте заявки.`:"Отсутствие согласовано"):"Запрос отклонён");await loadData(token);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось обработать запрос");}
  }
  async function cancelAbsence(id:string){
    try{await request("/team/absences/"+id+"/cancel",token,{method:"POST"});setNotice("Отсутствие отменено");await loadData(token);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось отменить отсутствие");}
  }
  async function refreshDashboardAnalytics(t=token,days=dashboardPeriod){
    try{const data=await request("/dashboard/analytics?days="+days,t);setDashboardAnalytics(data);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось обновить аналитику");}
  }
  async function refreshReportSummary(){
    try{const data=await request("/reports/summary?from="+reportFrom+"&to="+reportTo,token);setReportSummary(data);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось обновить статистику");}
  }
  useEffect(()=>{
    request("/setup/status","").then((d)=>{setSetup(d.initialized);setFirstRun(!d.initialized);}).catch(()=>setSetup(true));
  },[]);
  useEffect(()=>{
    const syncRefreshedToken=()=>{const refreshed=sessionStorage.getItem("sf-token");if(refreshed)setToken(refreshed);};
    window.addEventListener("sf-auth-refreshed",syncRefreshedToken);
    if(!token){
      let active=true;
      request("/auth/refresh","").then(data=>{
        if(!active)return;
        sessionStorage.setItem("sf-token",data.token);
        setToken(data.token);
      }).catch(()=>{});
      return ()=>{active=false;window.removeEventListener("sf-auth-refreshed",syncRefreshedToken);};
    }
    let active=true;
    request("/auth/me",token).then((u)=>{
      if(!active)return;
      setUser(u);
      setNotice("");
      loadData(token);
    }).catch((err)=>{
      if(!active)return;
      if(err instanceof ApiError&&err.status===401){
        sessionStorage.removeItem("sf-token");
        setToken("");
        setUser(null);
        setNotice("Сессия завершилась или была отозвана. Войдите снова.");
        return;
      }
      // A network outage or server error is not proof that the user's session is invalid.
      // Keep the token so a page reload can retry restoring the session.
      setNotice("Не удалось проверить сессию из-за ошибки соединения или сервера. Данные входа сохранены — обновите страницу после восстановления соединения.");
    });
    return ()=>{active=false;window.removeEventListener("sf-auth-refreshed",syncRefreshedToken);};
  },[token]);
  async function createEmployeePasswordResetLink(){
    if(!selectedEmployee)return;
    try{const data=await request("/users/"+selectedEmployee.id+"/password-reset-link",token,{method:"POST"});const url=window.location.origin+data.resetPath;setEmployeeResetUrl(url);try{await navigator.clipboard.writeText(url);setNotice("Одноразовая ссылка создана и скопирована. Действует 30 минут.");}catch{setNotice("Одноразовая ссылка создана. Скопируйте её из поля ниже.");}}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось создать ссылку смены пароля");}
  }
  async function acceptPasswordReset(e:FormEvent){
    e.preventDefault();
    if(passwordResetDraft.password!==passwordResetDraft.confirm){setNotice("Пароли не совпадают");return;}
    try{await request("/auth/password-reset","",{method:"POST",body:JSON.stringify({token:passwordResetToken,newPassword:passwordResetDraft.password})});window.history.replaceState({},"",window.location.pathname);setPasswordResetToken("");setPasswordResetDraft({password:"",confirm:""});setNotice("Пароль изменён. Теперь можно войти с новым паролем.");}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить пароль по ссылке");}
  }
  async function acceptInvite(e:FormEvent){
    e.preventDefault();
    try{const data=await request("/users/accept-invitation","",{method:"POST",body:JSON.stringify({token:inviteToken,login:inviteLogin,password:invitePassword})});sessionStorage.setItem("sf-token",data.token);window.history.replaceState({},"",window.location.pathname);setInviteToken("");setInviteLogin("");setInvitePassword("");setToken(data.token);setUser(data.user);setNotice("Приглашение принято. Добро пожаловать!");}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось принять приглашение");}
  }
  async function authenticate(e:FormEvent){
    e.preventDefault();setNotice("");
    try{
      const path=firstRun?"/setup/initialize":"/auth/login";
      const body={login:auth.login,password:auth.password,...(firstRun?{setupToken:auth.setupToken,operatingMode:setupOperatingMode}:{})};
      const data=await request(path,"",{method:"POST",body:JSON.stringify(body)});
      sessionStorage.setItem("sf-token",data.token);setToken(data.token);setUser(data.user?.fullName?data.user:null);setNotice("Добро пожаловать в ServiceFlow!");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось войти");}
  }
  async function claimTicket(id:string){
    try{await request("/tickets/"+id+"/claim",token,{method:"POST"});setNotice("Заявка принята в работу");await loadData(token);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось принять заявку");}
  }
  async function openObject(object:Site){
    setPublicLinkUrl("");
    setSelectedObject(object);setObjectTimeline([]);setObjectTickets([]);setObjectDocuments([]);setObjectComment("");
    try{
      const results=await Promise.all([request("/objects/"+object.id,token),request("/objects/"+object.id+"/activity",token)]);
      setSelectedObject(results[0]);setObjectTickets(results[0].tickets||[]);setObjectTimeline(modules.feedback?(results[1].items||[]):(results[1].items||[]).filter((event:any)=>event.event_type!=="comment"));
      if(modules.documents&&(user?.role==="admin"||user?.permissions?.["documents.view"])){const docs=await request("/objects/"+object.id+"/documents",token);setObjectDocuments(docs.items||[]);}
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось открыть карточку объекта");}
  }
  async function getPublicObjectLink(){
    if(!selectedObject)return;
    try{
      let data=await request("/objects/"+selectedObject.id+"/public-link",token);
      if(!data.token)data=await request("/objects/"+selectedObject.id+"/public-link",token,{method:"POST"});
      const url=window.location.origin+"/request/"+data.token;
      setPublicLinkUrl(url);
      return url;
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось получить публичную ссылку");return "";}
  }
  async function rotatePublicObjectLink(){
    if(!selectedObject||!window.confirm("Старая ссылка перестанет работать. Продолжить перевыпуск?"))return;
    try{
      const data=await request("/objects/"+selectedObject.id+"/public-link/rotate",token,{method:"POST"});
      const url=window.location.origin+"/request/"+data.token;
      setPublicLinkUrl(url);
      setNotice("Ссылка перевыпущена. Старая ссылка больше не действует.");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось перевыпустить ссылку");}
  }
  function downloadPublicQr(){
    if(!publicQrImage||!selectedObject)return;
    const link=document.createElement("a");
    link.href=publicQrImage;
    link.download="serviceflow-"+selectedObject.id+"-qr.svg";
    link.click();
  }
  function printPublicSign(){
    if(!publicQrImage||!selectedObject)return;
    const printWindow=window.open("","_blank");
    if(!printWindow){setNotice("Разрешите всплывающие окна для печати таблички");return;}
    const entities:Record<string,string>={"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","\'":"&#39;"};
    const escapeHtml=(value:string)=>value.replace(/[&<>"\']/g,char=>entities[char]||char);
    const name=escapeHtml(selectedObject.name);
    const address=escapeHtml(selectedObject.address||"");
    const qr=publicQrImage;
    printWindow.document.write(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Заявка · ${name}</title><style>
      *{box-sizing:border-box}body{font-family:Arial,sans-serif;margin:0;padding:24px;color:#172033}
      .sign{width:100%;max-width:640px;margin:0 auto;border:2px solid #dce3ed;border-radius:20px;padding:34px;text-align:center}
      h1{font-size:30px;margin:0 0 10px}p{font-size:17px;color:#536176;margin:0 0 20px}
      img{width:280px;height:280px;max-width:80%;display:block;margin:10px auto 20px}
      strong{font-size:22px;display:block;margin:0 0 12px}
      small{font-size:12px;color:#657188}
      @media print{body{padding:0}.sign{border:0}}
    </style></head><body><main class="sign"><h1>${name}</h1><p>${address}</p><img src="${qr}" alt="QR-код для подачи заявки"><strong>Отсканируйте, чтобы оставить заявку</strong><small>ServiceFlow · Форма обращения по объекту</small></main><script>window.onload=()=>window.print();</script></body></html>`);
    printWindow.document.close();
  }
  async function revokePublicObjectLink(){
    if(!selectedObject||!window.confirm("Отключить публичную ссылку? Все ранее отправленные ссылки перестанут работать."))return;
    try{
      await request("/objects/"+selectedObject.id+"/public-link",token,{method:"DELETE"});
      setPublicLinkUrl("");
      setNotice("Публичная ссылка отключена");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отключить ссылку");}
  }
  async function uploadObjectDocument(file?:File){
    if(!file||!selectedObject)return;
    const data=new FormData();data.append("file",file);
    try{const response=await authorizedFetch("/objects/"+selectedObject.id+"/documents",token,{method:"POST",body:data});const result=await response.json().catch(()=>({}));if(!response.ok)throw new ApiError(result.error||"Не удалось загрузить документ",response.status);
      const docs=await request("/objects/"+selectedObject.id+"/documents",token);setObjectDocuments(docs.items||[]);const timeline=await request("/objects/"+selectedObject.id+"/activity",token);setObjectTimeline(timeline.items||[]);setNotice("Документ добавлен");
    }catch(err){setNotice(err instanceof Error?err.message:"Ошибка загрузки документа");}
  }
  async function downloadDocument(objectId:string,documentId:string,name:string){
    try{const response=await authorizedFetch("/objects/"+objectId+"/documents/"+documentId+"/download",token);if(!response.ok){const result=await response.json().catch(()=>({}));throw new ApiError(result.error||"Не удалось скачать документ",response.status);}const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=name;a.style.display="none";document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60_000);}
    catch(err){setNotice(err instanceof Error?err.message:"Ошибка скачивания");}
  }
  async function downloadObjectDocument(documentId:string,name:string){
    if(!selectedObject)return;await downloadDocument(selectedObject.id,documentId,name);
  }
  async function deleteObjectDocument(documentId:string){
    if(!selectedObject||!window.confirm("Удалить документ?"))return;
    try{await request("/objects/"+selectedObject.id+"/documents/"+documentId,token,{method:"DELETE"});setObjectDocuments(items=>items.filter(item=>item.id!==documentId));const timeline=await request("/objects/"+selectedObject.id+"/activity",token);setObjectTimeline(timeline.items||[]);setNotice("Документ удалён");}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось удалить документ");}
  }
  async function submitObjectComment(e:FormEvent){
    e.preventDefault();if(!selectedObject||!objectComment.trim())return;
    try{
      await request("/objects/"+selectedObject.id+"/comments",token,{method:"POST",body:JSON.stringify({body:objectComment})});
      setObjectComment("");const timeline=await request("/objects/"+selectedObject.id+"/activity",token);
      setObjectTimeline(timeline.items||[]);setNotice("Комментарий к объекту добавлен");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось добавить комментарий");}
  }
  async function openTicket(ticket:Ticket){
    setPriorityReviewDraft({priority:ticket.priority||"normal",reason:""});
    setSelectedTicket(ticket);setTransferTarget("");setTransferTargets([]);setTicketParticipants([]);setTicketTeams([]);setTeamAssignmentDraft({teamId:ticket.default_team_id||"",leadUserId:ticket.assignee_id||"",teamName:"",memberIds:[]});setScheduleDraft({plannedAt:ticket.planned_at?new Date(new Date(ticket.planned_at).getTime()-new Date(ticket.planned_at).getTimezoneOffset()*60000).toISOString().slice(0,16):"",deadlineAt:ticket.deadline_at?new Date(new Date(ticket.deadline_at).getTime()-new Date(ticket.deadline_at).getTimezoneOffset()*60000).toISOString().slice(0,16):""});setTicketReports([]);setTicketHistory([]);
    try{
      const canViewTeams=user?.role==="admin"||user?.permissions?.["users.view"]===true||user?.permissions?.["team.teams.manage"]===true;
      const [reports,comments,history,targets,participants,teams]=await Promise.allSettled([
        request("/tickets/"+ticket.id+"/reports",token),
        modules.feedback?request("/tickets/"+ticket.id+"/comments",token):Promise.resolve({items:[]}),
        request("/tickets/"+ticket.id+"/history",token),
        ticket.assignee_id===user?.id&&user?.permissions?.["tickets.transfer"]?request("/team/transfer-targets?ticketId="+ticket.id,token):Promise.resolve({items:[]}),
        request("/tickets/"+ticket.id+"/participants",token),
        canViewTeams?request("/team/teams",token):Promise.resolve({items:[]})
      ]);
      if(reports.status==="fulfilled")setTicketReports(reports.value.items||[]);
      if(comments.status==="fulfilled")setTicketComments(comments.value.items||[]);
      if(history.status==="fulfilled")setTicketHistory(history.value.items||[]);
      if(targets.status==="fulfilled")setTransferTargets(targets.value.items||[]);
      if(participants.status==="fulfilled")setTicketParticipants(participants.value.items||[]);
      if(teams.status==="fulfilled"){
        const availableTeams=teams.value.items||[];
        setTicketTeams(availableTeams);
        const defaultTeam=availableTeams.find((team:any)=>team.id===(ticket.default_team_id||""));
        if(defaultTeam?.members?.length&&!ticket.assignee_id){
          setTeamAssignmentDraft({teamId:defaultTeam.id,leadUserId:defaultTeam.members[0].id,teamName:"",memberIds:[]});
        }
      }
      setTicketComment("");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить историю заявки");}
  }
  async function submitTicketComment(e:FormEvent){
    e.preventDefault();if(!selectedTicket||!ticketComment.trim())return;
    try{
      await request("/tickets/"+selectedTicket.id+"/comments",token,{method:"POST",body:JSON.stringify({body:ticketComment.trim()})});
      const data=await request("/tickets/"+selectedTicket.id+"/comments",token);
      setTicketComments(data.items||[]);setTicketComment("");setNotice("Комментарий к заявке добавлен");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отправить комментарий");}
  }
  async function submitTicketReport(e:FormEvent){
    e.preventDefault();if(!selectedTicket)return;
    try{
      await request("/tickets/"+selectedTicket.id+"/reports",token,{method:"POST",body:JSON.stringify(reportForm)});
      const isLead=selectedTicket.assignee_id===user?.id;
      const isAcceptedParticipant=ticketParticipants.some(person=>person.user_id===user?.id&&person.assignment_status==="accepted");
      const resolved=["fixed_onsite","resolved_remotely","self_resolved"].includes(reportForm.resolutionType);
      let nextStatus=selectedTicket.status;
      if(isLead){
        nextStatus=resolved?"completed":"in_progress";
        await request("/tickets/"+selectedTicket.id+"/employee-status",token,{method:"PATCH",body:JSON.stringify({status:nextStatus})});
      }else if(isAcceptedParticipant&&selectedTicket.status==="accepted"){
        nextStatus="in_progress";
        await request("/tickets/"+selectedTicket.id+"/employee-status",token,{method:"PATCH",body:JSON.stringify({status:nextStatus})});
      }
      setReportForm({findings:"",workDone:"",remainingWork:"",nextSteps:"",resolutionType:"fixed_onsite"});
      setNotice(!isLead&&resolved?"Отчёт сохранён. Основной исполнитель может завершить заявку.":"Отчёт по заявке сохранён");await openTicket({...selectedTicket,status:nextStatus});await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отправить отчёт");}
  }
  async function saveTicketSchedule(e:FormEvent){
    e.preventDefault();if(!selectedTicket)return;
    try{
      const data=await request("/tickets/"+selectedTicket.id+"/schedule",token,{method:"PATCH",body:JSON.stringify({
        plannedAt:scheduleDraft.plannedAt?new Date(scheduleDraft.plannedAt).toISOString():null,
        deadlineAt:scheduleDraft.deadlineAt?new Date(scheduleDraft.deadlineAt).toISOString():null
      })});
      const updated={...selectedTicket,planned_at:data.planned_at,deadline_at:data.deadline_at};
      setSelectedTicket(updated);setTickets(items=>items.map(item=>item.id===updated.id?updated:item));
      setNotice("План и сроки заявки обновлены");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить план");}
  }
  async function reviewTicketPriority(){
     if(!selectedTicket||priorityReviewDraft.reason.trim().length<2)return;
     try{
       const data=await request("/tickets/"+selectedTicket.id+"/priority-review",token,{
         method:"PATCH",body:JSON.stringify({priority:priorityReviewDraft.priority,reason:priorityReviewDraft.reason.trim()})
       });
       const updated={...selectedTicket,priority:data.priority,priority_review_status:data.priority_review_status,priority_reviewed_at:data.priority_reviewed_at,priority_review_reason:data.priority_review_reason};
       setSelectedTicket(updated);
       setTickets(items=>items.map(item=>item.id===updated.id?updated:item));
       setPriorityReviewDraft(current=>({...current,reason:""}));
       setNotice("Срочность заявки проверена и сохранена в истории");
       await loadData(token);
     }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить решение по срочности");}
   }
   async function markNotificationRead(id:string){
    try{
      await request("/notifications/"+id+"/read",token,{method:"PATCH"});
      setNotifications(items=>items.map(item=>item.id===id?{...item,read_at:new Date().toISOString()}:item));
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отметить уведомление прочитанным");}
  }
  async function openNotification(item:Notice){
    // Open the destination first. A notification must remain unread if its target
    // is not available in the current client state or the destination cannot be opened.
    let destinationOpened=false;
    if(item.entity_type==="ticket"&&item.entity_id){
      const ticket=tickets.find(row=>row.id===item.entity_id);
      if(ticket){await openTicket(ticket);destinationOpened=true;}
      else setActive("Заявки");
    }else if(item.entity_type==="object"&&item.entity_id){
      const object=objects.find(row=>row.id===item.entity_id);
      if(object){await openObject(object);destinationOpened=true;}
      else setActive("Контрагенты");
    }else if(item.entity_type==="maintenance_plan"){
      setActive("Обслуживание");destinationOpened=true;
    }else if(item.entity_type==="procurement"){
      setActive("Закупки");destinationOpened=true;
    }
    if(destinationOpened&&!item.read_at)await markNotificationRead(item.id);
  }
  async function assignTicket(assigneeId:string){
    if(!selectedTicket||assigningTicketId===selectedTicket.id)return;
    const ticketId=selectedTicket.id;
    setAssigningTicketId(ticketId);
    try{
      const data=await request("/tickets/"+ticketId+"/assignee",token,{method:"PATCH",body:JSON.stringify({assigneeId:assigneeId||null})});
      const selected=employees.find(e=>e.id===data.assignee_id);
      const updated={...selectedTicket,assignee_id:data.assignee_id,assignee_name:selected?.full_name||"" ,status:data.status};
      setSelectedTicket(updated);setTickets(items=>items.map(item=>item.id===updated.id?updated:item));
      setNotice("Исполнитель заявки обновлён");await loadData(token);
    }catch(err){
      if(err instanceof ApiError&&err.status===409&&err.message.includes("уже изменилась")){
        try{
          const refreshed=await request("/tickets",token);
          const latest=(refreshed.items||[]).find((item:Ticket)=>item.id===ticketId);
          setTickets(refreshed.items||[]);
          if(latest)await openTicket(latest);
          setNotice("Заявка уже изменилась другим сотрудником. Карточка обновлена.");
        }catch(refreshError){setNotice(refreshError instanceof Error?refreshError.message:"Не удалось обновить карточку заявки");}
      }else setNotice(err instanceof Error?err.message:"Не удалось назначить исполнителя");
    }finally{setAssigningTicketId(null);}
  }
  async function assignTicketTeam(){
    if(!selectedTicket||!teamAssignmentDraft.teamId||!teamAssignmentDraft.leadUserId)return;
    try{
      const assignmentPayload=teamAssignmentDraft.teamId==="__temporary__"
        ? {teamName:teamAssignmentDraft.teamName,memberIds:teamAssignmentDraft.memberIds,leadUserId:teamAssignmentDraft.leadUserId}
        : {teamId:teamAssignmentDraft.teamId,leadUserId:teamAssignmentDraft.leadUserId};
      const result=await request("/tickets/"+selectedTicket.id+"/team-assignment",token,{method:"POST",body:JSON.stringify(assignmentPayload)});
      setTicketParticipants(result.items||[]);
      const excludedNames=(result.excluded||[]).map((person:any)=>person.fullName).filter(Boolean).join(", ");
      setNotice(result.leadReassigned?"Выбранный основной исполнитель недоступен. Основным назначен другой участник бригады."+(excludedNames?" Не включены: "+excludedNames+".":""):result.excluded?.length?"Бригада назначена. Не включены: "+excludedNames+".":"Бригада назначена. Каждый участник должен подтвердить участие.");
      await loadData(token);
      const refreshed=await request("/tickets",token);
      const latest=(refreshed.items||[]).find((item:Ticket)=>item.id===selectedTicket.id);
      if(latest)setSelectedTicket(latest);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось назначить бригаду");}
  }
  async function respondTicketParticipation(participant:any,decision:"accept"|"decline"){
    if(!selectedTicket)return;
    try{
      await request("/tickets/"+selectedTicket.id+"/participants/"+participant.id+"/respond",token,{method:"POST",body:JSON.stringify({decision})});
      setNotice(decision==="accept"?"Участие в заявке подтверждено":"Вы отказались от участия в заявке");
      const refreshed=await request("/tickets",token);
      const latest=(refreshed.items||[]).find((item:Ticket)=>item.id===selectedTicket.id)||selectedTicket;
      await openTicket(latest);
      await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить ответ на приглашение");}
  }
  async function sendTicketTransfer(){
    if(!selectedTicket||!transferTarget)return;
    try{
      await request("/tickets/"+selectedTicket.id+"/transfer-offers",token,{method:"POST",body:JSON.stringify({targetUserId:transferTarget,message:transferMessage})});
      setTransferTarget("");setTransferMessage("");setNotice("Предложение о передаче отправлено коллеге");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отправить предложение");}
  }
  async function cancelTicket(){
    if(!selectedTicket||!cancellationReason.trim())return;
    try{
      const data=await request("/tickets/"+selectedTicket.id+"/status",token,{method:"PATCH",body:JSON.stringify({status:"cancelled",nonCompletionReason:cancellationReason.trim()})});
      setSelectedTicket({...selectedTicket,status:data.status,non_completion_reason:data.non_completion_reason});
      setCancellationReason("");setNotice("Заявка отменена, причина сохранена в статистике");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отменить заявку");}
  }
  async function respondTicketTransfer(offer:any,decision:"accept"|"reject"){
    try{
      await request("/tickets/"+offer.ticket_id+"/transfer-offers/"+offer.id+"/respond",token,{method:"POST",body:JSON.stringify({decision})});
      setNotice(decision==="accept"?"Заявка теперь закреплена за вами":"Предложение отклонено");
      await loadData(token);
      if(selectedTicket?.id===offer.ticket_id){const updated=tickets.find(t=>t.id===offer.ticket_id);if(updated)await openTicket(updated);}
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось обработать предложение");}
  }
  async function changeTicketWorkStatus(status:string){
    if(!selectedTicket)return;
    try{await request("/tickets/"+selectedTicket.id+"/employee-status",token,{method:"PATCH",body:JSON.stringify({status})});setSelectedTicket({...selectedTicket,status});setNotice("Статус заявки обновлён");await loadData(token);}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить статус");}
  }
  async function updatePurchase(id:string,status:string){
    if(status==="ready_for_pickup"){const target=purchases.find(p=>p.id===id)||null;setPickupTarget(target);setPickupLocation(target?.pickup_location||"");setPickupResponsible(target?.responsible_name||"");return;}
    try{
      if(status==="received")await request("/procurement/"+id+"/confirm-received",token,{method:"POST"});
      else await request("/procurement/"+id,token,{method:"PATCH",body:JSON.stringify({status})});
      setNotice("Статус запроса обновлён");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось обновить запрос");}
  }
  async function confirmPickupReady(){if(!pickupTarget)return;try{await request("/procurement/"+pickupTarget.id,token,{method:"PATCH",body:JSON.stringify({status:"ready_for_pickup",pickupLocation,responsibleName:pickupResponsible})});setPickupTarget(null);setNotice("Сотрудник уведомлён: оборудование готово к получению");await loadData(token);}catch(err){setNotice(err instanceof Error?err.message:"Не удалось обновить запрос");}}
  async function saveMaintenancePlan(e:FormEvent){
    e.preventDefault();
    try{
      await request("/maintenance/plans",token,{method:"POST",body:JSON.stringify({objectId:maintenanceDraft.objectId,title:maintenanceDraft.title,description:maintenanceDraft.description,intervalDays:Number(maintenanceDraft.intervalDays),nextDueAt:maintenanceDraft.nextDueAt,assignedTo:maintenanceDraft.assignedTo||null})});
      setShowMaintenanceForm(false);setMaintenanceDraft({objectId:"",title:"",description:"",intervalDays:"90",nextDueAt:localDateInputValue(),assignedTo:""});
      setNotice("Плановое обслуживание добавлено");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось создать план обслуживания");}
  }
  async function completeMaintenanceVisit(e:FormEvent){
    e.preventDefault();if(!maintenanceTarget)return;
    try{
      await request("/maintenance/plans/"+maintenanceTarget.id+"/complete",token,{method:"POST",body:JSON.stringify(maintenanceVisitDraft)});
      setMaintenanceTarget(null);setMaintenanceVisitDraft({findings:"",workDone:"",nextDueAt:""});
      setNotice("Выполнение обслуживания записано, следующая дата рассчитана");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить результат обслуживания");}
  }
  async function openMaintenanceHistory(plan:MaintenancePlan){
    try{
      const data=await request("/maintenance/plans/"+plan.id+"/visits",token);
      setMaintenanceHistoryTarget(plan);setMaintenanceHistory(data.items||[]);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить историю обслуживания");}
  }
  async function toggleMaintenancePlan(plan:MaintenancePlan){
    try{
      await request("/maintenance/plans/"+plan.id,token,{method:"PATCH",body:JSON.stringify({isActive:!plan.is_active})});
      setNotice(plan.is_active?"Регламент приостановлен":"Регламент возобновлён");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить регламент");}
  }

  async function loadPushDevices(){
    try{
      const config=await request("/push/config",token);
      setPushEnabled(Boolean(config.enabled&&config.publicKey));
      const data=await request("/push/subscriptions",token);
      setPushDevices(data.items||[]);
      if(typeof Notification!=="undefined")setPushPermission(Notification.permission);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить устройства для push-уведомлений");}
  }
  async function enablePushOnThisDevice(){
    try{
      if(!("serviceWorker" in navigator)||!("PushManager" in window)||typeof Notification==="undefined"){
        setNotice("Этот браузер не поддерживает push-уведомления. На iPhone откройте установленное приложение с экрана «Домой».");
        return;
      }
      const config=await request("/push/config",token);
      if(!config.enabled||!config.publicKey){
        setNotice("Push-уведомления ещё не настроены администратором системы");
        return;
      }
      const permission=await Notification.requestPermission();
      setPushPermission(permission);
      if(permission!=="granted"){
        setNotice(permission==="denied"?"Разрешение на уведомления запрещено в настройках браузера":"Вы не разрешили уведомления");
        return;
      }
      const registration=await navigator.serviceWorker.ready;
      let subscription=await registration.pushManager.getSubscription();
      if(!subscription){
        const applicationServerKey=Uint8Array.from(atob(config.publicKey.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-config.publicKey.length%4)%4)),c=>c.charCodeAt(0));
        subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
      }
      await request("/push/subscriptions",token,{method:"POST",body:JSON.stringify({subscription:subscription.toJSON()})});
      await loadPushDevices();
      setNotice("Устройство подключено для push-уведомлений");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось включить push-уведомления");}
  }
  async function removePushDevice(device:any){
    try{
      await request("/push/subscriptions/"+device.id,token,{method:"DELETE"});
      await loadPushDevices();
      setNotice("Устройство отключено от push-уведомлений");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось отключить устройство");}
  }
  async function saveNotificationPreferences(){
    try{
      const data=await request("/notifications/preferences",token,{method:"PUT",body:JSON.stringify({preferences:notificationPreferences})});
      setNotificationPreferences(data.preferences||notificationPreferences);
      setNotice("Настройки уведомлений сохранены");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить настройки уведомлений");}
  }
  async function saveModuleSettings(){
    try{
      const data=await request("/settings/modules",token,{method:"PATCH",body:JSON.stringify({modules})});
      setModules({...defaultModules,...data.modules});
      if(nav.some(item=>item.label===active&&item.module&&data.modules[item.module]===false))setActive("Главная");
      await loadData(token);
      setNotice("Настройки модулей сохранены для организации");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить настройки");}
  }
  async function toggleEmployeeActive(person:any){
    try{
      await request("/users/"+person.id+"/active",token,{method:"PATCH",body:JSON.stringify({isActive:!person.is_active})});
      setNotice(person.is_active?"Сотрудник уволен, доступ закрыт":"Доступ сотрудника восстановлен");
      await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить доступ сотрудника");}
  }
  async function openEmployeePermissions(person:any){
    setSelectedEmployee(person);setPermissionDraft(person.permissions||{});setEmployeeRoleDraft(person.role||"employee");setEmployeeResetUrl("");setObjectAccessRestricted(false);setObjectAccessOverrideEnabled(true);setObjectAccessDraft([]);
    if(user&&(user.role==="admin"||user.permissions?.["users.manage_permissions"])){try{const access=await request("/users/"+person.id+"/object-access",token);setObjectAccessRestricted(access.restricted===true);setObjectAccessOverrideEnabled(access.overrideEnabled!==false);setObjectAccessDraft(access.objectIds||[]);}catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить доступ к объектам");}}
  }
  async function loadRolePermissions(){
    try{
      const data=await request("/settings/role-permissions?role="+encodeURIComponent(rolePermissionRole),token);
      setRolePermissionDraft(data.permissions||{});setRolePermissionLoaded(true);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить права роли");}
  }
  useEffect(()=>{
    if(token&&(user?.role==="admin"||user?.permissions?.["users.manage_permissions"]))loadRolePermissions();
  },[rolePermissionRole,token,user?.role]);
  async function saveRolePermissions(){
    try{
      await request("/settings/role-permissions",token,{method:"PUT",body:JSON.stringify({role:rolePermissionRole,permissions:rolePermissionDraft})});
      setNotice("Права роли сохранены и применены к сотрудникам без индивидуальных настроек");await loadRolePermissions();await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить права роли");}
  }
  async function loadRoleObjectAccess(){
    try{
      const data=await request("/settings/role-object-access?role="+encodeURIComponent(roleAccessRole),token);
      setRoleAccessRestricted(data.restricted===true);setRoleAccessDraft(data.objectIds||[]);setRoleAccessLoaded(true);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось загрузить ограничения роли");}
  }
  async function saveRoleObjectAccess(){
    try{
      await request("/settings/role-object-access",token,{method:"PUT",body:JSON.stringify({role:roleAccessRole,restricted:roleAccessRestricted,objectIds:roleAccessDraft})});
      setNotice("Ограничения объектов для роли сохранены");await loadRoleObjectAccess();
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить ограничения роли");}
  }
  async function savePermissions(){
    if(!selectedEmployee)return;
    try{
      await request("/users/"+selectedEmployee.id+"/permissions",token,{method:"PATCH",body:JSON.stringify({role:employeeRoleDraft,permissions:permissionDraft})});
      if(selectedEmployee.role!=="admin")await request("/users/"+selectedEmployee.id+"/object-access",token,{method:"PUT",body:JSON.stringify({restricted:objectAccessRestricted,overrideEnabled:objectAccessOverrideEnabled,objectIds:objectAccessDraft})});
      setSelectedEmployee(null);setNotice("Права и доступ к объектам обновлены");await loadData(token);
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить права сотрудника");}
  }
  async function savePassword(e:FormEvent){
    e.preventDefault();
    if(passwordDraft.newPassword!==passwordDraft.confirmPassword){setNotice("Новый пароль и подтверждение не совпадают");return;}
    try{
      await request("/auth/password",token,{method:"PATCH",body:JSON.stringify({currentPassword:passwordDraft.currentPassword,newPassword:passwordDraft.newPassword})});
      sessionStorage.removeItem("sf-token");sessionStorage.removeItem("sf-active-page");setActive("Главная");setToken("");setUser(null);setPasswordModal(false);setPasswordDraft({currentPassword:"",newPassword:"",confirmPassword:""});setAuth(current=>({...current,password:""}));setNotice("Пароль изменён. Войдите с новым паролем.");
    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить пароль");}
  }
  async function logout(){try{await request("/auth/logout",token,{method:"POST"});}catch{}sessionStorage.removeItem("sf-token");sessionStorage.removeItem("sf-active-page");setActive("Главная");setToken("");setUser(null);setTickets([]);setObjects([]);}
  async function createEmployee(){
    try{const data=await request("/users/invitations",token,{method:"POST",body:JSON.stringify({fullName:form.fullName,profession:form.profession||null,role:form.role||"employee"})});setModal(null);setForm({});setInviteUrl(window.location.origin+data.invitePath);setNotice("Приглашение создано");}
    catch(err){setNotice(err instanceof Error?err.message:"Не удалось создать приглашение");}
  }
  async function saveRecord(e:FormEvent){
    e.preventDefault();
    try{
      if(modal==="employee"){await createEmployee();return;}
      if(modal==="customerGroup"){
        await request(editingGroupId?"/customer-groups/"+editingGroupId:"/customer-groups",token,{method:editingGroupId?"PATCH":"POST",body:JSON.stringify({name:form.name})});
      }else if(modal==="customer"){
        await request(editingRecord?.type==="customer"?"/customers/"+editingRecord.id:"/customers",token,{method:editingRecord?.type==="customer"?"PATCH":"POST",body:JSON.stringify({name:form.name,legalName:form.legalName,inn:form.inn,phone:form.phone,email:form.email,address:form.address,notes:form.notes,groupId:form.groupId||null})});
      }else if(modal==="procurement"){
        await request("/procurement",token,{method:"POST",body:JSON.stringify({itemName:form.itemName,quantity:Number(form.quantity||1),unit:form.unit||"шт.",objectId:form.objectId||null,ticketId:form.ticketId||null,reason:form.reason,comment:form.comment||""})});
      }else if(modal==="ticket"){
        const body={title:form.title,description:form.description,objectId:form.objectId||null,priority:form.priority||"normal",plannedAt:form.plannedAt?new Date(form.plannedAt).toISOString():null,deadlineAt:form.deadlineAt?new Date(form.deadlineAt).toISOString():null,requesterName:form.requesterName||undefined,requesterPhone:form.requesterPhone||undefined,responsibleContactId:form.responsibleContactId||null,serviceRequestTypeId:form.serviceRequestTypeId||null,departmentFolderId:form.departmentFolderId||null,locationText:form.locationText||""};
        await request(editingRecord?.type==="ticket"?"/tickets/"+editingRecord.id:"/tickets",token,{method:editingRecord?.type==="ticket"?"PATCH":"POST",body:JSON.stringify(body)});
      }else if(modal==="object"){
        await request(editingRecord?.type==="object"?"/objects/"+editingRecord.id:"/objects",token,{method:editingRecord?.type==="object"?"PATCH":"POST",body:JSON.stringify({name:form.name,address:form.address,notes:form.notes,publicDescription:form.publicDescription||"",contactName:form.contactName,contactPhone:form.contactPhone,customerId:form.customerId||null,departmentName:form.departmentName||"",responsibleIds:form.responsibleIds||[],staffUserIds:editingRecord?.type==="object"?undefined:form.staffUserIds||[]})});
      }
      const wasEditing=Boolean(editingRecord||editingGroupId);setModal(null);setForm({});setEditingRecord(null);setEditingGroupId(null);setNotice(modal==="customerGroup"?(wasEditing?"Папка переименована":"Папка создана"):modal==="ticket"?(wasEditing?"Заявка обновлена":"Заявка создана"):modal==="procurement"?"Запрос на закупку отправлен":modal==="customer"?(wasEditing?"Данные заказчика обновлены":"Заказчик добавлен"):modal==="object"?(wasEditing?"Адрес / объект обновлён":"Адрес / объект добавлен"):"Запись сохранена");await loadData(token);
      if(editingRecord?.type==="ticket"){const fresh=await request("/tickets",token);const updated=(fresh.items||[]).find((item:any)=>item.id===editingRecord.id);if(updated)await openTicket(updated);}
      if(editingRecord?.type==="object"){const fresh=await request("/objects/"+editingRecord.id,token);setSelectedObject(fresh);setObjectTickets(fresh.tickets||[]);}

    }catch(err){setNotice(err instanceof Error?err.message:"Не удалось сохранить");}
  }
  const renderCustomerCard=(customer:Customer)=>(
    <article className="customer-card" key={customer.id}>
      <div className="customer-card-head">
        <div><h3>{customer.name}</h3><p>{customer.legal_name||"Юридическое наименование не указано"}{customer.inn?" · ИНН "+customer.inn:""}</p></div>
        <span className="status blue">{customer.objects_count} объектов</span>
      </div>
      {(customer.phone||customer.email||customer.address)&&<div className="customer-meta">{customer.phone&&<span>{customer.phone}</span>}{customer.email&&<span>{customer.email}</span>}{customer.address&&<span>{customer.address}</span>}</div>}
      <details className="customer-card-settings">
        <summary>Настройки заказчика <span>{customer.contacts.length} ответственных · {customer.objects.length} объектов</span></summary>
        <div className="customer-card-settings-content">
          {(user?.role==="admin"||user?.permissions?.["customers.edit"])&&<button type="button" className="secondary-action compact" onClick={()=>{setEditingGroupId(null);setEditingRecord({type:"customer",id:customer.id});setForm({name:customer.name,legalName:customer.legal_name||"",inn:customer.inn||"",phone:customer.phone||"",email:customer.email||"",address:customer.address||"",notes:customer.notes||"",groupId:customer.group_id||""});setModal("customer");}}>Реквизиты и данные заказчика</button>}
          <div className="customer-columns">
            <section>
              <h4>Ответственные ({customer.contacts.length})</h4>
              {customer.contacts.map(contact=><div className="customer-contact-row" key={contact.id}><b>{contact.full_name}</b><span>{contact.position||"Должность не указана"}{contact.phone?" · "+contact.phone:""}{contact.email?" · "+contact.email:""}</span></div>)}
              {customer.contacts.length===0&&<small>Ответственные пока не добавлены.</small>}
              {(user?.role==="admin"||user?.permissions?.["objects.create"])&&(contactCustomerId===customer.id
                ?<form className="customer-contact-form" onSubmit={async ev=>{ev.preventDefault();try{await request("/customers/"+customer.id+"/contacts",token,{method:"POST",body:JSON.stringify(contactDraft)});setContactDraft({fullName:"",position:"",phone:"",email:""});setContactCustomerId("");await loadData(token);setNotice("Ответственный добавлен");}catch(err){setNotice(err instanceof Error?err.message:"Не удалось добавить ответственного");}}}>
                  <h4>Новый ответственный</h4>
                  <div className="form-two">
                    <label>ФИО<input required minLength={2} value={contactDraft.fullName} onChange={ev=>setContactDraft({...contactDraft,fullName:ev.target.value})}/></label>
                    <label>Должность<input value={contactDraft.position} onChange={ev=>setContactDraft({...contactDraft,position:ev.target.value})}/></label>
                    <label>Телефон<input value={contactDraft.phone} onChange={ev=>setContactDraft({...contactDraft,phone:ev.target.value})}/></label>
                    <label>Электронная почта<input type="email" value={contactDraft.email} onChange={ev=>setContactDraft({...contactDraft,email:ev.target.value})}/></label>
                  </div>
                  <div className="form-actions"><button type="button" className="secondary-action compact" onClick={()=>setContactCustomerId("")}>Отмена</button><button type="submit" className="primary-action compact">Сохранить контакт</button></div>
                </form>
                :<button type="button" className="secondary-action compact customer-add-contact" onClick={()=>{setContactCustomerId(customer.id);setContactDraft({fullName:"",position:"",phone:"",email:""});}}><Plus size={15}/> Добавить ответственного</button>)}
            </section>
            <section>
              <h4>Объекты ({customer.objects.length})</h4>
              {customer.objects.map(object=><div className="customer-object-row" key={object.id}>
                <b>{object.name}</b><span>{object.address||"Адрес не указан"}</span>
                {(object.responsibles||[]).map((person:any)=><small key={person.id}>{person.full_name}{person.phone?" · "+person.phone:""}</small>)}
                <button type="button" className="claim-button" onClick={()=>{const site=objects.find(item=>item.id===object.id);if(site)openObject(site);}}>Открыть объект</button>
              </div>)}
              {customer.objects.length===0&&<small>Объекты ещё не привязаны.</small>}
              {(user?.role==="admin"||user?.permissions?.["objects.create"])&&<button type="button" className="secondary-action compact customer-add-contact" onClick={()=>{setEditingRecord(null);setForm({customerId:customer.id});setModal("object");}}><Plus size={15}/> Добавить адрес / объект</button>}
            </section>
          </div>
        </div>
      </details>
    </article>
  );
  const normalizedQuery=query.trim().toLocaleLowerCase("ru-RU");
  const filtered=useMemo(()=>tickets.filter(t=>[t.number,t.title,t.description,t.object_name,t.assignee_name,t.service_direction_name,t.service_request_type_name,t.department_folder_name,t.location_text,statusNames[t.status],t.priority].filter(Boolean).join(" ").toLocaleLowerCase("ru-RU").includes(normalizedQuery)),[tickets,normalizedQuery]);
  const customerAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>customers.map(customer=>({label:customer.name,value:customer.id,detail:customer.inn||customer.legal_name||"Организация"})),[customers]);
  const objectAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>objects.map(object=>({label:object.name,value:object.id,detail:object.address||object.customer_name||"Объект"})),[objects]);
  const selectedCustomer=customers.find(customer=>customer.id===form.customerId);
  const responsibleAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>(selectedCustomer?.contacts||[]).filter((contact:any)=>contact.is_active).map((contact:any)=>({label:contact.full_name,value:contact.id,detail:[contact.position,contact.phone].filter(Boolean).join(" · ")||"Ответственный заказчика"})),[selectedCustomer]);
  const ticketTitleAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>Array.from(new Set(tickets.map(ticket=>String(ticket.title||"").trim()).filter(Boolean))).map(title=>({label:title,value:title,detail:"Ранее использовавшееся название"})),[tickets]);
  const ticketDescriptionAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>["Не работает оборудование, требуется диагностика.","Обнаружена неисправность, требуется осмотр специалиста.","Требуется плановое техническое обслуживание.","Необходимо проверить и восстановить работоспособность системы.","Поступило обращение заказчика, требуется уточнить детали."].map(description=>({label:description,value:description,detail:"Готовая формулировка"})),[]);
  const objectNameAutocompleteOptions=useMemo<AutocompleteOption[]>(()=>objects.map(object=>({label:object.name,value:object.id,detail:object.address||"Объект"})),[objects]);
  const assignableEmployees=useMemo(()=>{
    const folder=selectedTicket?.department_folder_id?departmentFolders.find(item=>item.id===selectedTicket.department_folder_id):null;
    const memberIds=new Set<string>((folder?.members||[]).map((member:any)=>member.id));
    const managerId=folder?.managerId||folder?.manager_id;
    if(managerId)memberIds.add(managerId);
    return employees.filter(employee=>{
      if(!employee.is_active)return false;
      if(employee.role==="admin")return true;
      if(employee.permissions?.["tickets.view"]!==true)return false;
      return !folder||memberIds.has(employee.id)||employee.id===selectedTicket?.assignee_id;
    }).sort((a,b)=>{const rank=(id:string)=>{const status=teamWorkload.find(person=>person.id===id)?.availability_status;return status==="available"?0:status==="busy"?1:status==="unavailable"?2:3;};const availabilityOrder=rank(a.id)-rank(b.id);if(availabilityOrder!==0)return availabilityOrder;const aLoad=teamWorkload.find(person=>person.id===a.id)?.active??Number.MAX_SAFE_INTEGER;const bLoad=teamWorkload.find(person=>person.id===b.id)?.active??Number.MAX_SAFE_INTEGER;return aLoad-bLoad||String(a.full_name||"").localeCompare(String(b.full_name||""),"ru");});
  },[employees,teamWorkload,departmentFolders,selectedTicket?.department_folder_id,selectedTicket?.assignee_id]);
  const now=new Date();
  const today=new Date(now);today.setHours(0,0,0,0);
  const counts={all:tickets.length,active:tickets.filter(t=>["accepted","in_progress","waiting_equipment"].includes(t.status)).length,done:tickets.filter(t=>t.status==="completed").length,late:tickets.filter(t=>t.deadline_at&&new Date(t.deadline_at)<now&&!["completed","cancelled"].includes(t.status)).length};
  // The full dispatch overview is intended for roles whose ticket API scope includes the whole team.
  const canViewDispatchBoard=user?.role==="admin"||(user?.permissions?.["tickets.view"]===true&&user?.permissions?.["tickets.view_all"]===true);

  if(passwordResetToken)return <div className="auth-shell"><form className="auth-card" onSubmit={acceptPasswordReset}><div className="brand auth-brand"><div className="brand-mark"><KeyRound/></div><div><b>ServiceFlow</b><span>Безопасная смена пароля</span></div></div><div className="auth-heading"><h1>Новый пароль</h1><p>Введите новый пароль для своей учётной записи. Ссылка действует один раз.</p></div><label>Новый пароль<input type="password" required minLength={1} maxLength={200} autoComplete="new-password" value={passwordResetDraft.password} onChange={e=>setPasswordResetDraft({...passwordResetDraft,password:e.target.value})}/></label><label>Повторите пароль<input type="password" required minLength={1} maxLength={200} autoComplete="new-password" value={passwordResetDraft.confirm} onChange={e=>setPasswordResetDraft({...passwordResetDraft,confirm:e.target.value})}/></label>{notice&&<div className="notice-banner is-info" role="status">{notice}</div>}<button className="primary-action auth-submit">Сохранить новый пароль</button></form></div>;
  if(inviteToken)return <div className="auth-shell"><form className="auth-card" onSubmit={acceptInvite}><div className="brand auth-brand"><div className="brand-mark"><svg viewBox="0 0 32 32" role="img" aria-label="ServiceFlow" focusable="false"><path d="M6 8h5.5a4.5 4.5 0 0 1 3.8 2.1L16 13l.7-2.9A4.5 4.5 0 0 1 21 8h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M6 24h5.5a4.5 4.5 0 0 0 3.8-2.1L16 19l.7 2.9A4.5 4.5 0 0 0 21 24h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M21 5l5 3-5 3M21 21l5 3-5 3" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"/><circle cx="6" cy="8" r="2.2" fill="currentColor"/><circle cx="6" cy="24" r="2.2" fill="currentColor"/><circle cx="16" cy="16" r="3" fill="currentColor"/></svg></div><div><b>ServiceFlow</b><span>Приглашение в рабочее пространство</span></div></div><div className="auth-heading"><h1>Завершение регистрации</h1><p>Придумайте логин и пароль для своей учётной записи.</p></div><label>Логин<input required minLength={3} maxLength={40} pattern="[A-Za-zА-Яа-яЁё0-9._-]+" autoComplete="username" value={inviteLogin} onChange={e=>setInviteLogin(e.target.value)} placeholder="Придумайте логин"/></label><label>Пароль<input type="password" required maxLength={200} autoComplete="new-password" value={invitePassword} onChange={e=>setInvitePassword(e.target.value)} placeholder="Придумайте пароль"/></label>{notice&&<div className={"notice-banner "+(/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"is-error":/успеш|создан|сохран|принят|скопирован|добро пожаловать/i.test(notice)?"is-success":"is-info")} role={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"alert":"status"} aria-live={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"assertive":"polite"} aria-atomic="true">{notice}</div>}<button className="primary-action auth-submit">Принять приглашение</button></form></div>;
  if(setup===null)return <div className="auth-shell"><div className="auth-card">Загрузка ServiceFlow…</div></div>;
  if(!user)return <div className="auth-shell"><form className="auth-card" onSubmit={authenticate}>
    <div className="brand auth-brand"><div className="brand-mark"><svg viewBox="0 0 32 32" role="img" aria-label="ServiceFlow" focusable="false"><path d="M6 8h5.5a4.5 4.5 0 0 1 3.8 2.1L16 13l.7-2.9A4.5 4.5 0 0 1 21 8h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M6 24h5.5a4.5 4.5 0 0 0 3.8-2.1L16 19l.7 2.9A4.5 4.5 0 0 0 21 24h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M21 5l5 3-5 3M21 21l5 3-5 3" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"/><circle cx="6" cy="8" r="2.2" fill="currentColor"/><circle cx="6" cy="24" r="2.2" fill="currentColor"/><circle cx="16" cy="16" r="3" fill="currentColor"/></svg></div><div><b>ServiceFlow</b><span>Рабочее пространство</span></div></div>
    <div className="auth-heading"><h1>{firstRun?"Первоначальная настройка":"Вход в ServiceFlow"}</h1><p>{firstRun?"Создайте логин и пароль администратора.":"Введите логин и пароль."}</p></div>
    <label>Логин<input required minLength={3} maxLength={40} autoComplete="username" value={auth.login} onChange={e=>setAuth({...auth,login:e.target.value})} placeholder="Введите логин"/></label>
    <label>Пароль<input type="password" minLength={1} required autoComplete={firstRun?"new-password":"current-password"} value={auth.password} onChange={e=>setAuth({...auth,password:e.target.value})} placeholder={firstRun?"Придумайте пароль":"Ваш пароль"}/></label>
    {firstRun&&<label>Как организация будет использовать ServiceFlow?<select value={setupOperatingMode} onChange={e=>setSetupOperatingMode(e.target.value as "internal"|"service_provider"|"hybrid")}><option value="internal">Внутренние процессы своей организации</option><option value="service_provider">Услуги для внешних клиентов</option><option value="hybrid">Оба сценария</option></select><small>Выбор можно изменить позже в настройках. Направления деятельности и виды услуг настраиваются отдельно.</small></label>}
    {firstRun&&<label>Код первоначальной настройки<input type="password" required minLength={24} autoComplete="off" value={auth.setupToken} onChange={e=>setAuth({...auth,setupToken:e.target.value})} placeholder="Код из установщика"/></label>}
    {notice&&<div className={"notice-banner "+(/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"is-error":/успеш|создан|сохран|принят|скопирован|добро пожаловать/i.test(notice)?"is-success":"is-info")} role={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"alert":"status"} aria-live={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"assertive":"polite"} aria-atomic="true">{notice}</div>}
    <button className="primary-action auth-submit" type="submit">{firstRun?"Создать администратора":"Войти"}</button>
    <small className="auth-foot">{firstRun?"Введите код из установщика, затем придумайте логин и пароль администратора.":"Вход выполняется по логину и паролю."}</small>
  </form></div>;

  return <div className={"app-shell"+(mobileWorkerMode?" mobile-app-mode":"")+(sidebarCollapsed?" sidebar-collapsed":"")}>
    <aside id="primary-navigation" className={mobileOpen?"sidebar open":"sidebar"}>
      <div className="brand"><div className="brand-mark"><svg viewBox="0 0 32 32" role="img" aria-label="ServiceFlow" focusable="false"><path d="M6 8h5.5a4.5 4.5 0 0 1 3.8 2.1L16 13l.7-2.9A4.5 4.5 0 0 1 21 8h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M6 24h5.5a4.5 4.5 0 0 0 3.8-2.1L16 19l.7 2.9A4.5 4.5 0 0 0 21 24h5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M21 5l5 3-5 3M21 21l5 3-5 3" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"/><circle cx="6" cy="8" r="2.2" fill="currentColor"/><circle cx="6" cy="24" r="2.2" fill="currentColor"/><circle cx="16" cy="16" r="3" fill="currentColor"/></svg></div><div><b>ServiceFlow</b><span>Рабочее пространство</span></div><button className="sidebar-collapse-toggle" type="button" aria-label={sidebarCollapsed?"Развернуть боковую панель":"Свернуть боковую панель"} aria-pressed={sidebarCollapsed} title={sidebarCollapsed?"Развернуть меню":"Свернуть меню"} onClick={()=>setSidebarCollapsed(current=>{const next=!current;localStorage.setItem("serviceflow:sidebar:"+user.id,next?"collapsed":"expanded");return next;})}><Menu size={18}/></button><button className="mobile-close" aria-label="Закрыть меню" onClick={()=>setMobileOpen(false)}><X/></button></div>
      <nav>{(["Работа","Клиенты и объекты","Команда","Рабочие процессы","Контроль","Администрирование","Личное"] as const).map(group=>{const items=nav.filter(item=>item.group===group&&(!item.module||modules[item.module]!==false)&&(item.label!=="Обслуживание"||user.role==="admin"||user.permissions?.["maintenance.view"])&&(item.label!=="Архив и очистка"||user.role==="admin"||user.permissions?.["retention.view"])&&(item.label!=="Диспетчерская"||canViewDispatchBoard)&&(item.label!=="Настройки организации"||user.role==="admin"||user.permissions?.["settings.manage"]||user.permissions?.["users.manage_permissions"]));return items.length>0&&<div className="nav-group" key={group}><div className="nav-group-title">{group}</div>{items.map(item=><button key={item.label} title={sidebarCollapsed?item.label:undefined} className={active===item.label?"nav-item active":"nav-item"} onClick={()=>{setActive(item.label);setMobileOpen(false);}}><item.icon size={18}/><span>{item.label}</span>{item.label==="Заявки"&&tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).length>0&&<em>{tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).length}</em>}</button>)}</div>})}</nav>
    </aside>
    {mobileOpen&&<button className="scrim" onClick={()=>setMobileOpen(false)} aria-label="Закрыть меню"/>}
    <main className="main-area">
      {mobileWorkerMode?<header className="mobile-app-topbar">
        <button ref={mobileMenuTrigger} type="button" className="mobile-app-menu" aria-label="Открыть разделы" aria-controls="primary-navigation" aria-expanded={mobileOpen} onClick={()=>setMobileOpen(true)}><Menu size={21}/></button>
        <div className="mobile-app-heading"><b>ServiceFlow</b><span>{active==="Мой день"?"Рабочая смена":active}</span>{operatingMode==="hybrid"&&<select className="workspace-switcher mobile-workspace-switcher" aria-label="Рабочее пространство" value={activeWorkspace} onChange={e=>{const next=e.target.value as "internal"|"external";sessionStorage.setItem("sf-workspace",next);setActiveWorkspace(next);void loadData(token);}}><option value="external">Внешняя работа</option><option value="internal">Внутренняя работа</option></select>}</div>
        <button type="button" className="mobile-app-icon notification-button" aria-label="Уведомления" onClick={()=>setActive("Уведомления")}><Bell size={20}/>{notifications.filter(n=>!n.read_at).length>0&&<i>{notifications.filter(n=>!n.read_at).length}</i>}</button>
        <button type="button" className="mobile-app-icon" aria-label="Мои настройки" onClick={()=>setActive("Мои настройки")}><UserRound size={19}/></button>
      </header>:<header className="topbar"><button ref={mobileMenuTrigger} type="button" className="menu-toggle" aria-label="Открыть меню" aria-controls="primary-navigation" aria-expanded={mobileOpen} onClick={()=>setMobileOpen(true)}><Menu/></button><div className="searchbox"><Search size={18}/><input aria-label="Поиск по заявкам" placeholder="Поиск по заявкам…" value={query} onChange={e=>setQuery(e.target.value)}/></div>{operatingMode==="hybrid"&&<select className="workspace-switcher" aria-label="Рабочее пространство" value={activeWorkspace} onChange={e=>{const next=e.target.value as "internal"|"external";sessionStorage.setItem("sf-workspace",next);setActiveWorkspace(next);void loadData(token);}}><option value="external">Внешняя работа</option><option value="internal">Внутренняя работа</option></select>}<button className="icon-button notification-button" aria-label="Уведомления" onClick={()=>setActive("Уведомления")}><Bell/>{notifications.filter(n=>!n.read_at).length>0&&<i>{notifications.filter(n=>!n.read_at).length}</i>}</button><div className="profile"><div className="avatar">{user.fullName.split(" ").map(x=>x[0]).slice(0,2).join("").toUpperCase()}</div><div><b>{user.fullName}</b><span>{user.role==="admin"?"Администратор":user.role}</span></div></div><button className="icon-button" title="Сменить пароль" aria-label="Сменить пароль" onClick={()=>setPasswordModal(true)}><KeyRound size={18}/></button><button type="button" className="icon-button" title="Выйти" aria-label="Выйти из аккаунта" onClick={logout}><LogOut size={18}/></button></header>}
      <div className="page-content">
        <section className="welcome-row"><div><div className="eyebrow">{new Intl.DateTimeFormat("ru-RU",{weekday:"long",day:"numeric",month:"long"}).format(today).toUpperCase()}</div><h1>{active==="Главная"?"Добро пожаловать, "+user.fullName.split(" ")[0]+"!":active}</h1><p>Все важные рабочие процессы — в одном месте.</p></div></section>
        {active==="Мой день"&&<section className="mobile-workspace">
          <div className="mobile-workspace-head"><div><span className="eyebrow">ВАША РАБОЧАЯ СМЕНА</span><h2>Мой день</h2><p>{new Intl.DateTimeFormat("ru-RU",{weekday:"long",day:"numeric",month:"long"}).format(today)}</p></div>{user.permissions?.["tickets.create"]&&<button type="button" className="primary-action compact" onClick={()=>{setForm({});setModal("ticket");}}><Plus size={16}/> Заявка</button>}</div>
          <div className="mobile-quick-stats">
            <button type="button" onClick={()=>setActive("Заявки")}><b>{tickets.filter(ticket=>ticket.assignee_id===user.id&&!["completed","cancelled"].includes(ticket.status)).length}</b><span>Мои заявки</span></button>
            <button type="button" onClick={()=>setActive("Заявки")}><b>{tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).length}</b><span>Свободные</span></button>
            <button type="button" onClick={()=>setActive("Уведомления")}><b>{notifications.filter(item=>!item.read_at).length}</b><span>Новые события</span></button>
          </div>
          <div className="mobile-workspace-section"><div className="mobile-section-head"><h3>Мои заявки в работе</h3><button type="button" onClick={()=>setActive("Заявки")}>Все заявки <ArrowUpRight size={14}/></button></div>
            {tickets.filter(ticket=>ticket.assignee_id===user.id&&!["completed","cancelled"].includes(ticket.status)).slice(0,6).map(ticket=><article className="mobile-ticket-card" key={ticket.id}><button type="button" className="mobile-ticket-open" onClick={()=>openTicket(ticket)}><span className="mobile-ticket-meta">Заявка №{ticket.number} · {statusNames[ticket.status]||ticket.status}</span><b>{ticket.title}</b><span>{ticket.object_name||"Объект не указан"}</span>{ticket.planned_at&&<small>Выезд: {new Date(ticket.planned_at).toLocaleString("ru-RU",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"})}</small>}</button></article>)}
            {tickets.filter(ticket=>ticket.assignee_id===user.id&&!["completed","cancelled"].includes(ticket.status)).length===0&&<EmptyState text="У вас пока нет активных заявок."/>}
          </div>
          {user.permissions?.["tickets.claim"]&&<div className="mobile-workspace-section"><div className="mobile-section-head"><h3>Можно принять</h3><button type="button" onClick={()=>setActive("Заявки")}>Открыть список <ArrowUpRight size={14}/></button></div>
            {tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).slice(0,4).map(ticket=><article className="mobile-ticket-card" key={ticket.id}><button type="button" className="mobile-ticket-open" onClick={()=>openTicket(ticket)}><span className="mobile-ticket-meta">Заявка №{ticket.number} · Новая</span><b>{ticket.title}</b><span>{ticket.object_name||"Объект не указан"}</span></button><button type="button" className="primary-action mobile-claim-action" onClick={()=>claimTicket(ticket.id)}>Принять заявку</button></article>)}
            {tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).length===0&&<EmptyState text="Сейчас нет свободных заявок."/>}
          </div>}
          <div className="mobile-shortcuts"><button type="button" onClick={()=>setActive("Сотрудники")}><Users size={18}/><span><b>Моя занятость</b><small>Отпуск, больничный, отгул</small></span><ArrowUpRight size={16}/></button><button type="button" onClick={()=>setActive("Календарь")}><CalendarDays size={18}/><span><b>Календарь</b><small>Плановые выезды и сроки</small></span><ArrowUpRight size={16}/></button></div>
        </section>}

        {notice&&<div className={"notice-banner "+(/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"is-error":/успеш|создан|сохран|принят|скопирован|добро пожаловать/i.test(notice)?"is-success":"is-info")} role={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"alert":"status"} aria-live={/не удалось|ошибка|ошибк|неверн|заполните/i.test(notice)?"assertive":"polite"} aria-atomic="true"><span>{notice}</span><button type="button" aria-label="Закрыть уведомление" onClick={()=>setNotice("")}><X size={16}/></button></div>}
        {active==="Главная"&&<>
          <section className="stats-grid"><StatCard icon={ClipboardList} label="Всего заявок" value={String(dashboardAnalytics.total??counts.all)} change="По доступным вам заявкам" tone="blue"/><StatCard icon={Clock3} label="В работе" value={String(dashboardAnalytics.active??counts.active)} change="Активные заявки" tone="violet"/><StatCard icon={CheckCircle2} label="Выполнено" value={String(dashboardAnalytics.completed??counts.done)} change="Завершённые заявки" tone="green"/><StatCard icon={CalendarDays} label="Просрочено" value={String(dashboardAnalytics.overdue??counts.late)} change="Требуют внимания" tone="amber"/></section>
          <details className="dashboard-analytics-disclosure" open>

            <summary><span><b>Подробная аналитика</b><small>График, статусы заявок и активность объектов</small></span><span className="disclosure-action">Показать</span></summary>

            <section className="dashboard-analytics">
            <div className="dashboard-analytics-heading"><div><h2>Аналитика заявок</h2><p>Динамика работы и текущая нагрузка по доступным вам заявкам.</p></div><div className="dashboard-period-switch" role="group" aria-label="Период аналитики">{([7,30,90] as const).map(days=><button type="button" key={days} className={dashboardPeriod===days?"selected":""} aria-pressed={dashboardPeriod===days} onClick={()=>{setDashboardPeriod(days);refreshDashboardAnalytics(token,days);}}>{days===7?"7 дней":days===30?"30 дней":"3 месяца"}</button>)}</div></div>
            <section className="stats-grid dashboard-summary-grid"><StatCard icon={ClipboardList} label="Поступило за период" value={String(dashboardAnalytics.created_in_period||0)} change="Новые обращения" tone="blue"/><StatCard icon={CheckCircle2} label="Завершено за период" value={String(dashboardAnalytics.completed_in_period||0)} change="По фактическому завершению" tone="green"/></section>
            <div className="dashboard-chart-grid">
              <section className="panel dashboard-trend-panel"><div className="panel-head"><div className="panel-title"><ChartNoAxesColumn/><h2>Поступление и выполнение</h2></div></div><DashboardTrendChart rows={dashboardAnalytics.daily||[]}/></section>
              <section className="panel dashboard-status-panel"><div className="panel-head"><div className="panel-title"><Activity/><h2>Заявки по статусам</h2></div></div><div className="dashboard-status-list">{(dashboardAnalytics.statuses||[]).map((row:any)=><div className="dashboard-status-row" key={row.status}><div className="dashboard-status-label"><span>{dashboardStatusLabels[row.status]||row.status}</span><b>{row.count}</b></div><div className="dashboard-status-track"><i className={dashboardStatusTones[row.status]||"gray"} style={{width:((row.count||0)/Math.max(dashboardAnalytics.total||0,1)*100)+"%"}}/></div></div>)}</div></section>
              <section className="panel dashboard-objects-panel"><div className="panel-head"><div className="panel-title"><Building2/><h2>Объекты с наибольшим числом заявок</h2></div></div><div className="dashboard-top-list">{(dashboardAnalytics.top_objects||[]).map((row:any)=><div className="dashboard-top-row" key={row.name}><div><span>{row.name}</span><b>{row.count}</b></div><div className="dashboard-status-track"><i style={{width:((row.count||0)/Math.max(...(dashboardAnalytics.top_objects||[]).map((item:any)=>item.count||0),1)*100)+"%"}}/></div></div>)}{(!dashboardAnalytics.top_objects||dashboardAnalytics.top_objects.length===0)&&<div className="dashboard-chart-empty">За выбранный период заявок по объектам нет.</div>}</div></section>
            </div>
          </section>
          </details>

          <section className="bottom-grid live-grid">
            <div className="panel tickets-panel"><div className="panel-head"><div className="panel-title"><ClipboardList/><h2>Последние заявки</h2></div><button className="text-button" onClick={()=>setActive("Заявки")}>Все заявки <ArrowUpRight size={15}/></button></div><TicketTable rows={filtered.slice(0,7)} onClaim={claimTicket} onOpen={openTicket}/></div>
            <div className="panel objects-panel"><div className="panel-head"><div className="panel-title"><Building2/><h2>Объекты</h2></div><button className="text-button" onClick={()=>setActive("Контрагенты")}>Все <ArrowUpRight size={15}/></button></div>{objects.slice(0,5).map(o=><ObjectRow key={o.id} name={o.name} address={o.address||"Адрес не указан"} notes={o.customer_name||undefined} onClick={()=>openObject(o)}/>)}{objects.length===0&&<EmptyState text="Объектов пока нет"/>}</div>
            <div className="panel actions-panel"><div className="panel-head"><div className="panel-title"><Plus/><h2>Быстрые действия</h2></div></div>{(user.role==="admin"||user.permissions?.["tickets.create"])&&<button className="primary-action" onClick={()=>{setEditingRecord(null);setForm({});setModal("ticket");}}><Plus size={17}/> Создать заявку</button>}{(user.role==="admin"||user.permissions?.["objects.create"])&&<button className="secondary-action" onClick={()=>{setEditingRecord(null);setForm({});setModal("object");}}><Building2 size={17}/> Добавить объект</button>}<button className="secondary-action" onClick={()=>setActive("Календарь")}><CalendarDays size={17}/> Открыть календарь</button></div>
          </section>
        </>}
        {active==="Диспетчерская"&&<>
          <section className="stats-grid">
            <StatCard icon={ClipboardList} label="Без исполнителя" value={String(tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).length)} change="Ожидают распределения" tone="amber"/>
            <StatCard icon={Clock3} label="Активные заявки" value={String(tickets.filter(ticket=>["accepted","in_progress","waiting_equipment"].includes(ticket.status)).length)} change="Уже приняты в работу" tone="violet"/>
            <StatCard icon={Users} label="Доступны по отметке" value={String(teamWorkload.filter(person=>(person.availability_status||"available")==="available").length)} change="По текущей отметке занятости" tone="green"/>
            <StatCard icon={CalendarDays} label="Просрочено" value={String(tickets.filter(ticket=>ticket.deadline_at&&new Date(ticket.deadline_at)<new Date()&&!["completed","cancelled"].includes(ticket.status)).length)} change="Требуют внимания" tone="amber"/>
          </section>
          <section className="bottom-grid live-grid">
            <div className="panel tickets-panel"><div className="panel-head"><div className="panel-title"><ClipboardList/><h2>Заявки без исполнителя</h2></div><button className="text-button" onClick={()=>setActive("Заявки")}>Все заявки <ArrowUpRight size={15}/></button></div><TicketTable rows={tickets.filter(ticket=>ticket.status==="new"&&!ticket.assignee_id).slice(0,12)} onClaim={claimTicket} onOpen={openTicket} emptyText="Нет заявок, ожидающих распределения."/></div>
<div className="panel tickets-panel"><div className="panel-head"><div className="panel-title"><Clock3/><h2>Заявки в работе</h2></div><button className="text-button" onClick={()=>setActive("Заявки")}>Все заявки <ArrowUpRight size={15}/></button></div><TicketTable rows={tickets.filter(ticket=>["accepted","in_progress","waiting_equipment"].includes(ticket.status)).slice(0,10)} onClaim={claimTicket} onOpen={openTicket} emptyText="Нет заявок в работе."/></div>
                        <div className="panel objects-panel"><div className="panel-head"><div className="panel-title"><Users/><h2>{user.role==="admin"||(user.permissions?.["users.view"]&&user.permissions?.["tickets.view"]&&user.permissions?.["tickets.view_all"])?"Загрузка сотрудников":user.permissions?.["users.view"]||user.permissions?.["team.availability.manage"]?"Занятость команды":"Моя загрузка"}</h2></div><button className="text-button" onClick={()=>setActive("Сотрудники")}>Подробнее <ArrowUpRight size={15}/></button></div>{teamWorkload.map(person=><div className="object-row" key={person.id}><div className="object-thumb">{String(person.full_name||"?").slice(0,1)}</div><div className="object-copy"><b>{person.full_name}</b><span>{user.role==="admin"||(user.permissions?.["users.view"]&&user.permissions?.["tickets.view"]&&user.permissions?.["tickets.view_all"])?`Заявки в работе: ${person.active??"—"} · просрочено: ${person.overdue??"—"}`:person.id===user.id&&user.permissions?.["tickets.view"]?`Мои заявки в работе: ${person.active??"—"} · просрочено: ${person.overdue??"—"}`:"Количество заявок скрыто по правам доступа"}</span><span>{person.availability_status==="busy"?"Занят другой работой":person.availability_status==="unavailable"?"Временно недоступен":"Свободен"}{staffAbsenceLabel(person)?" · "+staffAbsenceLabel(person):""}{person.availability_until?" · до "+new Date(person.availability_until).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):""}</span></div><span className={"status "+(person.availability_status==="busy"?"amber":person.availability_status==="unavailable"?"gray":"green")}>{person.availability_status==="busy"?"Занят":person.availability_status==="unavailable"?"Недоступен":"Свободен"}</span></div>)}{teamWorkload.length===0&&<EmptyState text="Нет доступных данных о загрузке."/>}</div>
          </section>
        </>}
        {active==="Заявки"&&<section className="panel tickets-panel"><div className="panel-head"><div className="panel-title"><ClipboardList/><h2>Заявки ({filtered.length})</h2></div>{mobileWorkerMode&&<div className="searchbox mobile-ticket-search"><Search size={16}/><input aria-label="Поиск по заявкам" placeholder="Найти заявку…" value={query} onChange={event=>setQuery(event.target.value)}/></div>}{(user.role==="admin"||user.permissions?.["tickets.create"])&&<button className="primary-action compact" onClick={()=>{setForm({});setModal("ticket");}}><Plus size={16}/> Новая заявка</button>}</div>{mobileWorkerMode?<div className="mobile-ticket-list">{filtered.map(ticket=><article className="mobile-ticket-card" key={ticket.id}>
          <button type="button" className="mobile-ticket-open" onClick={()=>openTicket(ticket)}>
            <span className="mobile-ticket-meta">Заявка №{ticket.number} · {statusNames[ticket.status]||ticket.status}</span>
            <b>{ticket.title}</b><span>{ticket.object_name||"Объект не указан"}</span>
            <small>{ticket.planned_at?"Выезд: "+new Date(ticket.planned_at).toLocaleString("ru-RU",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}):"Срок не установлен"}</small>
          </button>
          {user.permissions?.["tickets.claim"]&&ticket.status==="new"&&!ticket.assignee_id&&<button type="button" className="primary-action mobile-claim-action" onClick={()=>claimTicket(ticket.id)}>Принять заявку</button>}
        </article>)}{filtered.length===0&&<EmptyState icon={ClipboardList} text={normalizedQuery?"По вашему запросу ничего не найдено.":"Заявок пока нет."}/>}</div>:<TicketTable rows={filtered} onClaim={claimTicket} onOpen={openTicket} emptyText={normalizedQuery?"По вашему запросу ничего не найдено.":"Заявок пока нет."}/>}</section>}
        {active==="Сотрудники"&&<section className="panel objects-panel"><div className="panel-head"><div className="panel-title"><Users/><h2>{user.role==="admin"||user.permissions?.["users.view"]?`Сотрудники (${employees.length})`:user.permissions?.["team.availability.manage"]?"Занятость команды":"Моя занятость"}</h2></div>{(user.role==="admin"||user.permissions?.["users.invite"])&&<button className="primary-action compact" onClick={()=>{setForm({role:"employee"});setModal("employee");}}><Plus size={16}/> Добавить сотрудника</button>}</div><div className="team-workload-list"><h3>{user.role==="admin"||user.permissions?.["users.view"]?"Команда":"Моя занятость"}</h3><p className="calendar-caption">В одной карточке собраны учётная запись, права, заявки и текущая занятость сотрудника.</p>{(user.role==="admin"||user.permissions?.["users.view"]?employees:teamWorkload.filter(person=>person.id===user.id||user.permissions?.["team.availability.manage"])).map(person=>{const workload=teamWorkload.find(item=>item.id===person.id);const availability=workload||person;const hasAvailability=Boolean(workload?.availability_status);const availabilityLabel=!hasAvailability?"Нет данных":availability.availability_status==="busy"?"Занят другой работой":availability.availability_status==="unavailable"?"Временно недоступен":"Свободен";const canSeeWorkload=user.role==="admin"||(user.permissions?.["tickets.view"]&&user.permissions?.["tickets.view_all"])||(person.id===user.id&&user.permissions?.["tickets.view"]);return <div className="object-row team-member-row" key={person.id}><div className="object-thumb">{String(person.full_name||"?").slice(0,1)}</div><div className="object-copy team-member-copy"><b>{person.full_name}</b><span>{person.username||person.email||"Логин не указан"} · {person.role==="admin"?"Администратор":person.role==="manager"?"Руководитель":"Сотрудник"}</span>{person.profession&&<span>Профессия: {person.profession}</span>}<span>{canSeeWorkload&&workload?("Заявки: в работе "+(workload.active??0)+" · просрочено "+(workload.overdue??0)+" · выполнено за период "+(workload.completed_in_period??0)):"Статистика заявок недоступна по правам"}</span><span>Занятость: {availabilityLabel}{staffAbsenceLabel(availability)?" · "+staffAbsenceLabel(availability):""}{availability.availability_object_name?" · "+availability.availability_object_name:""}{availability.availability_until?" · до "+new Date(availability.availability_until).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):""}</span></div><div className="team-member-statuses"><span className={"status "+(person.is_active===false?"gray":"green")}>{person.is_active===false?"Уволен":"Работает"}</span><span className={"status "+(!hasAvailability?"gray":availability.availability_status==="busy"?"amber":availability.availability_status==="unavailable"?"gray":"green")}>{!hasAvailability?"Нет данных":availability.availability_status==="busy"?"Занят":availability.availability_status==="unavailable"?"Недоступен":"Свободен"}</span></div><div className="team-member-actions">{(person.id===user.id||user.role==="admin"||user.permissions?.["users.manage"]||user.permissions?.["users.manage_permissions"]||user.permissions?.["team.availability.manage"])&&<button type="button" className="secondary-action" onClick={()=>{setAvailabilityTargetId(person.id);setAbsenceTargetId(person.id);setAvailabilityDraft({status:workload?.availability_status||"available",reason:workload?.availability_reason||"",objectId:workload?.availability_object_id||"",availableUntil:workload?.availability_until?new Date(new Date(workload.availability_until).getTime()-new Date(workload.availability_until).getTimezoneOffset()*60000).toISOString().slice(0,16):""});openEmployeePermissions(person);}}>Настройки</button>}</div></div>})}{(user.role==="admin"||user.permissions?.["users.view"]?employees.length:teamWorkload.length)===0&&<EmptyState text="Сотрудников пока нет."/>}</div><div className="team-workload-list"><h3>Предложения принять заявку</h3>{transferOffers.filter(o=>o.status==="pending").map(offer=><div className="object-row" key={offer.id}><div className="object-copy"><b>Заявка #{offer.ticket_number} · {offer.ticket_title}</b><span>От: {offer.from_name}{offer.message?" · "+offer.message:""}</span></div><button className="claim-button" onClick={()=>respondTicketTransfer(offer,"accept")}>Принять</button><button className="claim-button" onClick={()=>respondTicketTransfer(offer,"reject")}>Отклонить</button></div>)}</div></section>}{active==="Сотрудники"&&<StaffTeamsPanel token={token} employees={employees} canView={user.role==="admin"||user.permissions?.["users.view"]===true||user.permissions?.["team.teams.manage"]===true} canManage={user.role==="admin"||user.permissions?.["team.teams.manage"]===true}/>}
        {active==="Структура"&&<OrganizationFoldersPanel token={token} employees={employees} canManage={user.role==="admin"||user.permissions?.["organization.folders.manage"]===true}/>}
        {active==="Услуги"&&<ServiceCatalogPanel token={token} canManage={user.role==="admin"||user.permissions?.["services.manage"]===true}/>}
        {active==="Контрагенты"&&<section className="panel customers-panel"><div className="panel-head"><div className="panel-title"><Building2/><h2>Контрагенты ({customers.length})</h2></div><div className="panel-actions">{(user.role==="admin"||user.permissions?.["objects.create"])&&<><button className="secondary-action compact" onClick={()=>{setEditingGroupId(null);setForm({});setModal("customerGroup");}}><Plus size={15}/> Новая папка</button><button className="primary-action compact" onClick={()=>{setEditingGroupId(null);setEditingRecord(null);setForm({});setModal("customer");}}><Plus size={16}/> Новая организация</button></>}</div></div><div className="customer-list">{customerGroups.map(group=><details className="customer-group-folder" key={group.id} open={expandedCustomerGroups[group.id]!==false} onToggle={event=>{const isOpen=(event.currentTarget as HTMLDetailsElement).open;setExpandedCustomerGroups(current=>({...current,[group.id]:isOpen}));}}><summary><span className="customer-folder-title"><Folder size={17}/>{group.name}</span><span className="customer-folder-count">{customers.filter(customer=>customer.group_id===group.id).length} организаций</span></summary><div className="customer-group-content">{(user.role==="admin"||user.permissions?.["customers.edit"])&&<details className="customer-folder-settings"><summary>Настройки папки</summary><div className="customer-folder-settings-actions"><button type="button" className="secondary-action compact" onClick={()=>{setEditingGroupId(group.id);setForm({name:group.name});setModal("customerGroup");}}>Переименовать папку</button><button type="button" className="secondary-action compact danger-action" onClick={async()=>{if(!window.confirm("Удалить папку? Организации останутся и переместятся в «Без группы». "))return;try{await request("/customer-groups/"+group.id,token,{method:"DELETE"});await loadData(token);setNotice("Папка удалена, организации сохранены");}catch(err){setNotice(err instanceof Error?err.message:"Не удалось удалить папку");}}}>Удалить папку</button></div></details>}{customers.filter(customer=>customer.group_id===group.id).map(customer=>renderCustomerCard(customer))}{customers.every(customer=>customer.group_id!==group.id)&&<small>Папка пока пустая.</small>}</div></details>)}{customers.some(customer=>!customer.group_id)&&<section className="customer-ungrouped"><h3>Без группы</h3>{customers.filter(customer=>!customer.group_id).map(customer=>renderCustomerCard(customer))}</section>}{customers.length===0&&customerGroups.length===0&&<EmptyState icon={Building2} text="Пока нет организаций. Создайте первую организацию или папку."/>}</div></section>}{active==="Обслуживание"&&<section className="panel maintenance-panel"><div className="panel-head"><div className="panel-title"><Activity/><h2>Плановое обслуживание ({maintenancePlans.length})</h2></div>{(user.role==="admin"||user.permissions?.["maintenance.manage"])&&<button className="primary-action compact" onClick={()=>setShowMaintenanceForm(v=>!v)}><Plus size={16}/> Новый регламент</button>}</div><p className="calendar-caption">Периодические работы по объектам, ответственные сотрудники и история выполнения.</p>{showMaintenanceForm&&<form className="maintenance-form" onSubmit={saveMaintenancePlan}><h3>Новый регламент</h3><label>Объект<select required value={maintenanceDraft.objectId} onChange={e=>setMaintenanceDraft({...maintenanceDraft,objectId:e.target.value})}><option value="">Выберите объект</option>{objects.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>Название работ<input required minLength={2} maxLength={180} value={maintenanceDraft.title} onChange={e=>setMaintenanceDraft({...maintenanceDraft,title:e.target.value})} placeholder="Например, квартальная проверка пожарной сигнализации"/></label><label>Описание<textarea value={maintenanceDraft.description} onChange={e=>setMaintenanceDraft({...maintenanceDraft,description:e.target.value})} placeholder="Состав и особенности работ"/></label><div className="form-two"><label>Интервал, дней<input type="number" min="1" max="3650" required value={maintenanceDraft.intervalDays} onChange={e=>setMaintenanceDraft({...maintenanceDraft,intervalDays:e.target.value})}/></label><label>Следующая дата<input type="date" required value={maintenanceDraft.nextDueAt} onChange={e=>setMaintenanceDraft({...maintenanceDraft,nextDueAt:e.target.value})}/></label></div><label>Ответственный сотрудник<select value={maintenanceDraft.assignedTo} onChange={e=>setMaintenanceDraft({...maintenanceDraft,assignedTo:e.target.value})}><option value="">Не назначен</option>{employees.filter(p=>p.role!=="admin"&&p.is_active).map(p=><option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label><div className="form-actions"><button type="button" className="secondary-action" onClick={()=>setShowMaintenanceForm(false)}>Отмена</button><button className="primary-action" type="submit">Сохранить регламент</button></div></form>}<div className="maintenance-list">{maintenancePlans.map(plan=>{const overdue=new Date(plan.next_due_at+"T23:59:59")<new Date();return <article className="maintenance-row" key={plan.id}><div className="maintenance-row-main"><div className="maintenance-row-heading"><b>{plan.title}</b><span className={"status "+(!plan.is_active?"gray":overdue?"amber":"green")}>{!plan.is_active?"Приостановлено":overdue?"Просрочено":"Следующая проверка"}</span></div><span>{plan.object_name} · каждые {plan.interval_days} дн.</span><small>{plan.assignee_name?"Ответственный: "+plan.assignee_name:"Ответственный не назначен"} · Выполнено: {plan.visits_count}</small><small>Следующая дата: {new Date(plan.next_due_at).toLocaleDateString("ru-RU")}</small>{plan.description&&<p>{plan.description}</p>}</div><div className="maintenance-row-actions"><button className="claim-button" onClick={()=>openMaintenanceHistory(plan)}>История</button>{plan.is_active&&(user.role==="admin"||user.permissions?.["maintenance.complete"])&&<button className="claim-button" onClick={()=>{setMaintenanceTarget(plan);setMaintenanceVisitDraft({findings:"",workDone:"",nextDueAt:""});}}>Записать выполнение</button>}{(user.role==="admin"||user.permissions?.["maintenance.manage"])&&<button className="claim-button" onClick={()=>toggleMaintenancePlan(plan)}>{plan.is_active?"Приостановить":"Возобновить"}</button>}</div></article>})}{maintenancePlans.length===0&&<EmptyState text="Регламентов пока нет. Создайте первый план обслуживания объекта."/>}</div>{maintenanceHistoryTarget&&<section className="maintenance-history"><div className="panel-head"><div className="panel-title"><Clock3/><h3>История: {maintenanceHistoryTarget.title}</h3></div><button className="text-button" onClick={()=>setMaintenanceHistoryTarget(null)}>Закрыть</button></div>{maintenanceHistory.map(visit=><article className="maintenance-history-row" key={visit.id}><b>{new Date(visit.performed_at).toLocaleString("ru-RU")}</b><span>{visit.performed_by_name||"Сотрудник"}</span>{visit.findings&&<p><strong>Обнаружено:</strong> {visit.findings}</p>}<p><strong>Выполнено:</strong> {visit.work_done}</p><small>Следующее обслуживание: {new Date(visit.next_due_at).toLocaleDateString("ru-RU")}</small></article>)}{maintenanceHistory.length===0&&<EmptyState text="Выполненных работ пока нет."/>}</section>}{maintenanceTarget&&<form className="maintenance-form maintenance-completion-form" onSubmit={completeMaintenanceVisit}><h3>Выполнение: {maintenanceTarget.title}</h3><label>Что обнаружено<textarea value={maintenanceVisitDraft.findings} onChange={e=>setMaintenanceVisitDraft({...maintenanceVisitDraft,findings:e.target.value})} placeholder="Результаты осмотра, замечания"/></label><label>Какие работы выполнены<textarea required minLength={1} value={maintenanceVisitDraft.workDone} onChange={e=>setMaintenanceVisitDraft({...maintenanceVisitDraft,workDone:e.target.value})} placeholder="Фактически выполненные работы"/></label><label>Следующая дата обслуживания<input type="date" value={maintenanceVisitDraft.nextDueAt} onChange={e=>setMaintenanceVisitDraft({...maintenanceVisitDraft,nextDueAt:e.target.value})}/><small>Если не указать, дата будет рассчитана от дня выполнения по интервалу регламента.</small></label><div className="form-actions"><button type="button" className="secondary-action" onClick={()=>setMaintenanceTarget(null)}>Отмена</button><button className="primary-action" type="submit">Сохранить выполнение</button></div></form>}</section>}
        {active==="Закупки"&&<section className="panel"><div className="panel-head"><div className="panel-title"><ShoppingBag/><h2>Запросы оборудования ({purchases.length})</h2></div>{(user.role==="admin"||user.permissions?.["procurement.create"]===true)&&<button className="primary-action compact" onClick={()=>{setForm({quantity:"1",unit:"шт."});setModal("procurement");}}><Plus size={16}/> Новый запрос</button>}</div><div className="table-wrap procurement-table-wrap" role="region" aria-label="Таблица запросов оборудования" tabIndex={0}><table><thead><tr><th scope="col">Позиция</th><th scope="col">Объект</th><th scope="col">Количество</th><th scope="col">Инициатор</th><th scope="col">Статус</th><th scope="col">Получение</th></tr></thead><tbody>{purchases.map(p=><tr key={p.id}><td><b>{p.item_name}</b><small className="table-sub">{p.reason}</small></td><td>{p.object_name||"—"}</td><td>{p.quantity} {p.unit}</td><td>{p.requester_name||"Вы"}</td><td><span className={"status "+(p.status==="ready_for_pickup"?"green":p.status==="rejected"?"gray":p.status==="new"?"blue":"violet")}>{purchaseStatus[p.status]||p.status}</span>{(user.role==="admin"||user.permissions?.["procurement.review"]===true)&&<select className="inline-status" value={p.status} onChange={e=>updatePurchase(p.id,e.target.value)}><option value="under_review">На рассмотрении</option><option value="needs_clarification">Нужно уточнение</option><option value="approved">Согласован</option><option value="rejected">Отклонён</option><option value="ordered">Заказан</option><option value="ready_for_pickup">Готов к получению</option><option value="received" disabled>Получено</option></select>}</td><td>{p.pickup_location||"—"}{p.responsible_name&&<small className="table-sub">Ответственный: {p.responsible_name}</small>}{p.status==="ready_for_pickup"&&(user.role==="admin"||user.permissions?.["procurement.receive"]===true)&&<button className="claim-button" onClick={()=>updatePurchase(p.id,"received")}>Получено</button>}</td></tr>)}{purchases.length===0&&<tr className="table-empty-row"><td colSpan={6}><EmptyState icon={ShoppingBag} text="Пока пусто"/></td></tr>}</tbody></table></div></section>}
        {active==="Календарь"&&<section className="panel calendar-panel"><div className="panel-head"><div className="panel-title"><CalendarDays/><h2>План работ и сроки</h2></div><span className="calendar-caption">Плановые выезды и крайние сроки по доступным вам заявкам</span></div><CalendarAgenda tickets={tickets} maintenancePlans={maintenancePlans} staffAbsences={staffAbsences} today={today} onOpen={openTicket} onOpenMaintenance={()=>setActive("Обслуживание")}/></section>}
        {active==="Уведомления"&&<section className="panel"><div className="panel-head"><div className="panel-title"><Bell/><h2>Уведомления</h2></div><button className="text-button" onClick={()=>loadData(token)}><RefreshCw size={14}/> Обновить</button></div>{notifications.map(n=><div className={"event-row notification-row "+(n.read_at?"is-read":"is-unread")} key={n.id} role="button" tabIndex={0} onClick={()=>void openNotification(n)} onKeyDown={event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();void openNotification(n);}}}><div className="event-icon blue"><Bell size={17}/></div><div className="event-copy"><b>{n.title}</b><span>{n.body}</span><small>{n.read_at?"Прочитано":"Непрочитано · Нажмите, чтобы открыть"}</small></div><time>{new Date(n.created_at).toLocaleString("ru-RU")}</time></div>)}{notifications.length===0&&<EmptyState text="Уведомлений пока нет."/>}</section>}
        {active==="Отчёты"&&<section className="reports-page"><section className="panel report-period-panel"><div className="panel-head"><div className="panel-title"><CalendarDays/><h2>Период отчёта</h2></div><button className="secondary-action compact" onClick={refreshReportSummary}>Применить</button></div><div className="form-two report-period-fields"><label>С даты<input type="date" value={reportFrom} max={reportTo} onChange={e=>setReportFrom(e.target.value)}/></label><label>По дату<input type="date" value={reportTo} min={reportFrom} onChange={e=>setReportTo(e.target.value)}/></label></div></section><div className="stats-grid"><StatCard icon={ClipboardList} label="Создано заявок" value={String(reportSummary.total)} change="За выбранный период" tone="blue"/><StatCard icon={Clock3} label="В работе" value={String(reportSummary.in_progress)} change="По состоянию заявок периода" tone="violet"/><StatCard icon={CheckCircle2} label="Выполнено за период" value={String(reportSummary.completed_in_period??0)} change="По дате фактического завершения" tone="green"/><StatCard icon={CalendarDays} label="Просрочено" value={String(reportSummary.overdue)} change="Активные заявки с истёкшим сроком" tone="amber"/></div><section className="panel report-status-panel"><div className="panel-head"><div className="panel-title"><ChartNoAxesColumn/><h2>Состояние заявок</h2></div></div><div className="report-status-list">{[{key:"new",label:"Новые",tone:"blue"},{key:"accepted",label:"Приняты",tone:"violet"},{key:"in_progress",label:"В работе",tone:"amber"},{key:"waiting_equipment",label:"Ожидают оборудование",tone:"teal"},{key:"completed",label:"Выполнены",tone:"green"},{key:"cancelled",label:"Отменены",tone:"gray"}].map(row=><div className="report-status-row" key={row.key}><span>{row.label}</span><div className="report-bar"><i className={row.tone} style={{width:((reportSummary[row.key]||0)/Math.max(reportSummary.total,1)*100)+"%"}}/></div><b>{reportSummary[row.key]||0}</b></div>)}</div></section><section className="panel report-status-panel"><div className="panel-head"><div className="panel-title"><ClipboardList/><h2>Причины невыполнения</h2></div></div><div className="report-status-list">{(reportSummary.non_completion_reasons||[]).map((row:any)=><div className="report-status-row" key={row.reason}><span>{row.reason}</span><div className="report-bar"><i className="gray" style={{width:((row.count||0)/Math.max(reportSummary.cancelled||0,1)*100)+"%"}}/></div><b>{row.count}</b></div>)}{(!reportSummary.non_completion_reasons||reportSummary.non_completion_reasons.length===0)&&<EmptyState text="За выбранный период невыполненных заявок нет."/>}</div></section><div className="report-today-card"><CalendarDays size={18}/><span>Плановых выездов на сегодня</span><b>{reportSummary.planned_today}</b></div></section>}
        {active==="Обратная связь"&&<section className="panel feedback-panel"><div className="panel-head"><div className="panel-title"><LifeBuoy/><h2>Обратная связь ({feedback.length})</h2></div><button className="text-button" onClick={()=>loadData(token)}><RefreshCw size={14}/> Обновить</button></div><div className="feedback-list">{feedback.map(item=><button type="button" className="feedback-row" key={item.entity_type+"-"+item.id} onClick={()=>{if(item.entity_type==="ticket"){const ticket=tickets.find(t=>t.id===item.entity_id);if(ticket)openTicket(ticket);}else{const object=objects.find(o=>o.id===item.entity_id);if(object)openObject(object);}}}><span className={"feedback-kind "+(item.entity_type==="ticket"?"ticket":"object")}>{item.entity_type==="ticket"?"Заявка":"Объект"}</span><span className="feedback-copy"><b>{item.subject}</b><span>{item.body}</span><small>{item.author_name||"Сотрудник"} · {new Date(item.created_at).toLocaleString("ru-RU")}</small></span><ArrowUpRight size={15}/></button>)}{feedback.length===0&&<EmptyState text="Сообщения и замечания по заявкам и объектам появятся здесь."/>}</div></section>}
        {active==="Документы"&&<section className="panel documents-panel"><div className="panel-head"><div className="panel-title"><FileText/><h2>Документы организации ({documents.length})</h2></div></div><div className="document-library">{documents.map(doc=><article className="document-library-row" key={doc.id}><div className="document-library-icon"><FileText size={17}/></div><div className="document-library-copy"><b>{doc.original_name}</b><span>{doc.object_name} · {Math.ceil(Number(doc.file_size)/1024)} КБ</span><small>{doc.uploaded_by||"Сотрудник"} · {new Date(doc.created_at).toLocaleString("ru-RU")}</small></div><button className="claim-button" onClick={()=>downloadDocument(doc.object_id,doc.id,doc.original_name)}>Скачать</button></article>)}{documents.length===0&&<EmptyState text="Документы объектов появятся здесь после загрузки в карточки."/>}</div></section>}
        {active==="Настройки организации"&&<section className="panel settings-panel"><div className="panel-head"><div className="panel-title"><Settings/><h2>Настройки организации</h2></div></div>{(user.role==="admin"||user.permissions?.["settings.manage"])&&<div className="settings-module-list"><h3>Сценарий работы организации</h3><p>Выберите, как ServiceFlow будет использоваться. Это не меняет существующие заявки, объекты и историю.</p><label className="settings-module-option"><span><b>Режим работы</b><small>{operatingMode==="internal"?"Заявки сотрудников и рабочие процессы подразделений своей организации.":operatingMode==="service_provider"?"Приём и выполнение заявок от внешних клиентов в любой сфере услуг — с договорами или без них.":"Внутренние процессы организации и услуги для внешних клиентов одновременно."}</small></span><select value={operatingMode} onChange={async e=>{const next=e.target.value as "internal"|"service_provider"|"hybrid";try{const data=await request("/settings/operating-mode",token,{method:"PATCH",body:JSON.stringify({operatingMode:next})});setOperatingMode(data.operating_mode);
      const selected=next==="internal"?"internal":next==="service_provider"?"external":activeWorkspace;
      sessionStorage.setItem("sf-workspace",selected);setActiveWorkspace(selected);
      setNotice("Режим работы организации сохранён");}catch(error){setNotice(error instanceof Error?error.message:"Не удалось сохранить режим");}}}><option value="internal">Внутренние процессы своей организации</option><option value="service_provider">Услуги для внешних клиентов</option><option value="hybrid">Оба сценария</option></select></label></div>}{user.role==="admin"&&<CompanyContactsPanel token={token} request={request}/>}{user.role==="admin"&&<div className="settings-module-list qr-beta-settings"><h3>QR-коды и публичные ссылки</h3><p>Бета-функция. После включения для объектов можно создавать постоянные ссылки на публичную форму заявки и отправлять их ответственным в мессенджерах.</p><label className="settings-module-option"><span><b>Включить QR beta</b><small>По умолчанию выключено. При отключении публичные формы перестанут принимать заявки.</small></span><input type="checkbox" checked={qrBetaEnabled} onChange={async e=>{const enabled=e.target.checked;try{const data=await request("/settings/qr",token,{method:"PATCH",body:JSON.stringify({enabled})});setQrBetaEnabled(data.enabled===true);setNotice(enabled?"QR beta включена":"QR beta отключена");}catch(err){setNotice(err instanceof Error?err.message:"Не удалось изменить настройку QR beta");}}}/></label></div>}{(user.role==="admin"||user.permissions?.["settings.manage"]||user.permissions?.["users.manage_permissions"])&&<>{(user.role==="admin"||user.permissions?.["settings.manage"])&&<div className="settings-module-list"><p>Включайте только те разделы, которые нужны вашей организации. Скрытые модули не отображаются в рабочем меню.</p>{Object.entries(moduleLabels).map(([key,label])=><label className="settings-module-option" key={key}><span><b>{label}</b><small>{key==="maintenance"?"Регламентные работы, ответственные и история выполнения":key==="procurement"?"Запросы на оборудование и уведомления о поступлении":key==="documents"?"Файлы и документы карточек объектов":key==="feedback"?"Обсуждения и обратная связь по заявкам и объектам":key==="reports"?"Сводная аналитика и отчётность":"Плановые выезды и сроки выполнения"}</small></span><input type="checkbox" checked={modules[key]!==false} onChange={e=>setModules(current=>({...current,[key]:e.target.checked}))}/></label>)}<button className="primary-action" onClick={saveModuleSettings}>Сохранить настройки</button></div>}{(user.role==="admin"||user.permissions?.["users.manage_permissions"])&&<><div className="object-access-editor role-permission-editor"><h3>Права действий по ролям</h3><p className="modal-hint">Изменения применяются к сотрудникам выбранной роли, для которых не настроены индивидуальные права. Персональные настройки остаются без изменений.</p><label>Роль<select value={rolePermissionRole} onChange={e=>{setRolePermissionRole(e.target.value);setRolePermissionLoaded(false);}}><option value="employee">Сотрудник</option><option value="dispatcher">Диспетчер</option><option value="manager">Руководитель</option></select></label><button className="secondary-action" onClick={loadRolePermissions}>Обновить права</button>{!rolePermissionLoaded&&<p className="modal-hint">Загружаем настройки роли…</p>}{rolePermissionLoaded&&<><div className="role-permission-list">{permissionOptions.map(option=><label className="permission-option" key={option.key}><input type="checkbox" checked={rolePermissionDraft[option.key]===true} onChange={e=>setRolePermissionDraft(current=>({...current,[option.key]:e.target.checked}))}/><span><b>{option.label}</b><small>{option.description}</small></span></label>)}</div><button className="primary-action" onClick={saveRolePermissions}>Сохранить права роли</button></>}</div><div className="object-access-editor role-object-access-editor"><h3>Доступ к объектам по ролям</h3><p className="modal-hint">Правила применяются ко всем сотрудникам выбранной роли, если для конкретного человека не заданы индивидуальные ограничения.</p><label>Роль<select value={roleAccessRole} onChange={e=>{setRoleAccessRole(e.target.value);setRoleAccessLoaded(false);}}><option value="employee">Сотрудник</option><option value="dispatcher">Диспетчер</option><option value="manager">Руководитель</option></select></label><button className="secondary-action" onClick={loadRoleObjectAccess}>Загрузить настройки роли</button>{roleAccessLoaded&&<><label className="permission-option"><input type="checkbox" checked={roleAccessRestricted} onChange={e=>setRoleAccessRestricted(e.target.checked)}/><span><b>Ограничить объекты для роли</b><small>Если выключено, роль имеет доступ ко всем объектам организации, если нет индивидуального ограничения.</small></span></label>{roleAccessRestricted&&<div className="object-access-list">{objects.map(object=><label className="permission-option" key={object.id}><input type="checkbox" checked={roleAccessDraft.includes(object.id)} onChange={e=>setRoleAccessDraft(current=>e.target.checked?[...current,object.id]:current.filter(id=>id!==object.id))}/><span><b>{object.name}</b><small>{object.address||"Адрес не указан"}</small></span></label>)}{objects.length===0&&<small>Нет доступных объектов для назначения.</small>}</div>}<button className="primary-action" onClick={saveRoleObjectAccess}>Сохранить ограничения роли</button></>}</div></>}</>}{user.role!=="admin"&&!user.permissions?.["settings.manage"]&&!user.permissions?.["users.manage_permissions"]&&<p className="modal-hint">Дополнительные настройки организации доступны администраторам.</p>}</section>}
        {active==="Мои настройки"&&<section className="panel settings-panel personal-settings-panel"><div className="panel-head"><div className="panel-title"><UserRound/><h2>Мои настройки</h2></div></div><div className="settings-module-list appearance-settings"><h3>Внешний вид</h3><p>Настройте оформление ServiceFlow. Выбор сохраняется отдельно для вашей учётной записи.</p><label className="theme-setting-row"><span><b>Тема интерфейса</b><small>Системная тема автоматически следует настройке устройства.</small></span><select aria-label="Тема интерфейса" value={theme} onChange={e=>setTheme(e.target.value as "light"|"dark"|"system")}><option value="light">Светлая</option><option value="dark">Тёмная</option><option value="system">Системная</option></select></label></div><div className="settings-module-list personal-security-settings"><h3>Безопасность аккаунта</h3><p>Управление паролем относится только к вашей учётной записи.</p><button className="primary-action compact personal-password-action" type="button" onClick={()=>setPasswordModal(true)}>Сменить пароль</button></div><div className="settings-module-list notification-preferences"><h3>Мои уведомления</h3><p>Выберите, о каких событиях получать уведомления внутри ServiceFlow. Эти настройки личные и не меняют права доступа.</p><div className="push-device-settings"><h4>Уведомления на устройствах</h4><p>Разрешите push на этом телефоне или компьютере. Список подключённых устройств виден только вам.</p><div className="form-actions"><button className="primary-action" type="button" onClick={enablePushOnThisDevice} disabled={!pushEnabled}>Включить на этом устройстве</button><button className="secondary-action" type="button" onClick={loadPushDevices}>Обновить список</button></div><small>{!pushEnabled?"Push-сервис пока не настроен.":pushPermission==="granted"?"Разрешение браузера: включено":pushPermission==="denied"?"Разрешение браузера запрещено":"Браузер ещё не спрашивал разрешение."}</small>{pushDevices.map(device=><div className="settings-module-option" key={device.id}><span><b>{device.device_label}</b><small>Подключено: {new Date(device.created_at).toLocaleString("ru-RU")}</small></span><button className="text-button" type="button" onClick={()=>removePushDevice(device)}>Отключить</button></div>)}{pushDevices.length===0&&<small>Пока нет подключённых устройств.</small>}</div>{[
{key:"ticket_assigned",label:"Назначение заявки",description:"Когда новая заявка назначена мне"},
{key:"ticket_reassigned",label:"Переназначение заявок",description:"Когда меня назначают или снимают с заявки"},
{key:"ticket_status",label:"Изменение статуса и сроков",description:"Принятие, выполнение, завершение и изменение плана"},
{key:"ticket_comments",label:"Комментарии и сообщения",description:"Новые сообщения по доступным мне заявкам"},
{key:"ticket_reports",label:"Отчёты по заявкам",description:"Появление отчётов о выполненных работах"},
{key:"object_updates",label:"Изменения объектов",description:"Новые объекты, комментарии и документы доступных объектов"},
{key:"maintenance",label:"Обслуживание",description:"Назначение и изменения плановых работ"},
{key:"procurement",label:"Закупки и оборудование",description:"Изменение статуса запроса и поступление оборудования"},
{key:"team",label:"Доступность сотрудников",description:"Запросы на отпуск, отгул и сообщения об отсутствии в команде"},{key:"system",label:"Системные события",description:"Важные сообщения о работе ServiceFlow"},{key:"contracts",label:"Сроки договоров",description:"Предупреждения за 30, 14, 7 дней и в день окончания"}
].map(item=><label className="settings-module-option" key={item.key}><span><b>{item.label}</b><small>{item.description}</small></span><input type="checkbox" checked={notificationPreferences[item.key]!==false} onChange={e=>setNotificationPreferences(current=>({...current,[item.key]:e.target.checked}))}/></label>)}<button className="primary-action compact settings-save-action" type="button" onClick={saveNotificationPreferences}>Сохранить мои уведомления</button><p className="modal-hint">Эти категории используются для уведомлений внутри приложения и push-уведомлений на подключённых устройствах.</p></div></section>}
         {active==="Архив и очистка"&&(user.role==="admin"||user.permissions?.["retention.view"])&&<RetentionPanel token={token} request={request} download={authorizedFetch} canManage={user.role==="admin"||user.permissions?.["retention.manage"]===true} canPurge={user.role==="admin"||user.permissions?.["retention.purge"]===true} canConfigure={user.role==="admin"} canViewTrash={user.role==="admin"||user.permissions?.["trash.view"]===true} canRestoreTrash={user.role==="admin"||user.permissions?.["trash.restore"]===true} canPurgeTrash={user.role==="admin"||user.permissions?.["trash.purge"]===true}/>}
         {!["Главная","Мой день","Заявки","Объекты","Уведомления","Архив и очистка","Календарь","Обслуживание","Закупки","Сотрудники","Структура","Услуги","Настройки организации","Мои настройки","Документы","Обратная связь","Отчёты"].includes(active)&&<section className="panel placeholder-panel"><div className="hero-symbol"><Activity/></div><h2>{active}</h2><p>Раздел подготовлен в структуре ServiceFlow. Подключение функциональности выполняется поэтапно.</p><button className="secondary-action" onClick={()=>setActive("Главная")}>Вернуться на главную</button></section>}
        <footer><span className="footer-brand">ServiceFlow <span>•</span> Всё под контролем. Каждый объект в порядке.</span><span className="demo-label">Подключено к серверу</span></footer>
      </div>
      <nav className="mobile-bottom-nav" aria-label="Мобильная навигация">
        <button type="button" className={active==="Мой день"?"active":""} aria-current={active==="Мой день"?"page":undefined} onClick={()=>setActive("Мой день")}><Home size={19}/><span>Мой день</span></button>
        <button type="button" className={active==="Заявки"?"active":""} aria-current={active==="Заявки"?"page":undefined} onClick={()=>setActive("Заявки")}><ClipboardList size={19}/><span>Заявки</span></button>
        <button type="button" className={active==="Сотрудники"?"active":""} aria-current={active==="Сотрудники"?"page":undefined} onClick={()=>setActive("Сотрудники")}><Users size={19}/><span>Занятость</span></button>
        <button type="button" className={active==="Календарь"?"active":""} aria-current={active==="Календарь"?"page":undefined} onClick={()=>setActive("Календарь")}><CalendarDays size={19}/><span>Календарь</span></button>
      </nav>
    </main>
    {modal&&<div className="modal-backdrop" onClick={()=>{setModal(null);setEditingRecord(null);setEditingGroupId(null);}}><form className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-create" tabIndex={-1} onSubmit={saveRecord} onClick={e=>e.stopPropagation()}><div className="modal-head"><h2 id="modal-title-create">{editingGroupId?(modal==="customerGroup"?"Переименование папки":"Редактирование записи"):editingRecord?(modal==="ticket"?"Редактирование заявки":modal==="customer"?"Редактирование организации":"Редактирование объекта"):modal==="ticket"?"Новая заявка":modal==="employee"?"Добавить сотрудника":modal==="procurement"?"Запрос оборудования":modal==="customerGroup"?"Новая папка":modal==="customer"?"Новая организация":"Новый объект"}</h2><button type="button" aria-label="Закрыть окно" onClick={()=>{setModal(null);setEditingRecord(null);setEditingGroupId(null);}}><X/></button></div>
      {modal==="customerGroup"?<><label>Название папки<input required minLength={2} maxLength={120} value={form.name||""} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Например, СШОР"/></label><p className="modal-hint">Папка только группирует организации. Удаление папки не удаляет организации, объекты или заявки.</p></>:modal==="customer"?<><label>Название организации<input required minLength={2} value={form.name||""} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Название организации"/></label><label>Группа (папка)<select value={form.groupId||""} onChange={e=>setForm({...form,groupId:e.target.value})}><option value="">Без группы</option>{customerGroups.map(group=><option key={group.id} value={group.id}>{group.name}</option>)}</select></label><label>Юридическое наименование<input value={form.legalName||""} onChange={e=>setForm({...form,legalName:e.target.value})}/></label><div className="form-two"><label>ИНН<input value={form.inn||""} onChange={e=>setForm({...form,inn:e.target.value})}/></label><label>Телефон<input value={form.phone||""} onChange={e=>setForm({...form,phone:e.target.value})}/></label></div><label>Электронная почта<input type="email" value={form.email||""} onChange={e=>setForm({...form,email:e.target.value})}/></label><label>Адрес<input value={form.address||""} onChange={e=>setForm({...form,address:e.target.value})}/></label><label>Примечание<textarea value={form.notes||""} onChange={e=>setForm({...form,notes:e.target.value})}/></label></>:modal==="procurement"?<><label>Что необходимо приобрести<input required minLength={2} value={form.itemName||""} onChange={e=>setForm({...form,itemName:e.target.value})} placeholder="Наименование оборудования или материала"/></label><div className="form-two"><label>Количество<input type="number" min="0.01" step="0.01" required value={form.quantity||"1"} onChange={e=>setForm({...form,quantity:e.target.value})}/></label><label>Единица измерения<input value={form.unit||"шт."} onChange={e=>setForm({...form,unit:e.target.value})}/></label></div><label>Объект<Autocomplete required={ticketServiceDirections.flatMap((direction:any)=>direction.request_types||[]).find((item:any)=>item.id===form.serviceRequestTypeId)?.requiresObject===true} value={objects.find(object=>object.id===form.objectId)?.name||form.objectQuery||""} options={objectAutocompleteOptions} placeholder="Начните вводить название объекта" onChange={value=>setForm({...form,objectQuery:value,objectId:""})} onSelect={option=>setForm({...form,objectQuery:option.label,objectId:option.value})}/></label><label>Причина запроса<input required value={form.reason||""} onChange={e=>setForm({...form,reason:e.target.value})} placeholder="Почему необходимо приобрести?"/></label><label>Комментарий<textarea value={form.comment||""} onChange={e=>setForm({...form,comment:e.target.value})}/></label></>:modal==="employee"?<><label>ФИО сотрудника<input required minLength={2} value={form.fullName||""} onChange={e=>setForm({...form,fullName:e.target.value})} placeholder="Имя Фамилия"/></label><label>Профессия<input maxLength={100} value={form.profession||""} onChange={e=>setForm({...form,profession:e.target.value})} placeholder="Например, электрик, инженер, водитель"/></label><label>Роль<select value={form.role||"employee"} onChange={e=>setForm({...form,role:e.target.value})}><option value="employee">Сотрудник</option><option value="dispatcher">Диспетчер</option><option value="manager">Руководитель</option></select></label><p className="modal-hint">Сотрудник получит ссылку и самостоятельно придумает логин и пароль. Ссылка действует 24 часа и используется один раз.</p></>:modal==="ticket"?<><label>Направление и вид обращения<select value={form.serviceRequestTypeId||""} onChange={e=>{const selected=ticketServiceDirections.flatMap((direction:any)=>direction.request_types||[]).find((item:any)=>item.id===e.target.value);const activeFolders=(selected?.folders||[]).filter((folder:any)=>folder.isActive!==false);setForm({...form,serviceRequestTypeId:e.target.value,departmentFolderId:activeFolders.length===1?activeFolders[0].id:"",locationText:""});}}><option value="">Без каталога услуг</option>{ticketServiceDirections.filter((direction:any)=>direction.is_active!==false).map((direction:any)=><optgroup key={direction.id} label={direction.name}>{(direction.request_types||[]).filter((item:any)=>item.isActive!==false).map((item:any)=><option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>)}</select><small>Необязательно: можно зарегистрировать обычное обращение без выбора услуги.</small></label>{form.serviceRequestTypeId&&(()=>{const selected=ticketServiceDirections.flatMap((direction:any)=>direction.request_types||[]).find((item:any)=>item.id===form.serviceRequestTypeId);const activeFolders=(selected?.folders||[]).filter((folder:any)=>folder.isActive!==false);return activeFolders.length>0?<label>Подразделение исполнителя<select required value={form.departmentFolderId||""} onChange={e=>setForm({...form,departmentFolderId:e.target.value})}><option value="">Выберите подразделение</option>{activeFolders.map((folder:any)=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select><small>Заявка появится в очереди выбранного подразделения.</small></label>:selected?.folders?.length?<p className="modal-hint">Все подразделения для этого вида обращения находятся в архиве. Обновите настройки каталога услуг.</p>:<p className="modal-hint">Для этого вида обращения пока не назначено подразделение. Заявка поступит в общую очередь.</p>;})()}<label>Краткое описание<Autocomplete required minLength={2} value={form.title||""} onChange={value=>setForm({...form,title:value})} options={ticketTitleAutocompleteOptions} placeholder="Начните вводить, например: неисправность системы доступа"/></label><label>Объект<Autocomplete value={objects.find(object=>object.id===form.objectId)?.name||form.objectQuery||""} options={objectAutocompleteOptions} placeholder="Начните вводить название объекта" onChange={value=>setForm({...form,objectQuery:value,objectId:"",responsibleContactId:""})} onSelect={option=>{const selected=objects.find(object=>object.id===option.value);setForm({...form,objectQuery:option.label,objectId:option.value,responsibleContactId:selected?.responsibles?.[0]?.id||""});}}/></label>{form.objectId&&<label>Ответственный за объект<select value={form.responsibleContactId||""} onChange={e=>setForm({...form,responsibleContactId:e.target.value})}><option value="">Не выбран</option>{(objects.find(object=>object.id===form.objectId)?.responsibles||[]).map((person:any)=><option key={person.id} value={person.id}>{person.full_name}{person.phone?" · "+person.phone:""}</option>)}</select><small>Контакт ответственного будет сохранён в заявке.</small></label>}<div className="form-two"><label>ФИО заявителя<input required minLength={2} maxLength={120} value={form.requesterName||""} onChange={e=>setForm({...form,requesterName:e.target.value})} placeholder="Фамилия Имя Отчество"/></label><label>Телефон заявителя<input required type="tel" maxLength={50} value={form.requesterPhone||""} onChange={e=>setForm({...form,requesterPhone:e.target.value})} placeholder="+7 ..."/></label></div>{form.serviceRequestTypeId&&ticketServiceDirections.flatMap((direction:any)=>direction.request_types||[]).find((item:any)=>item.id===form.serviceRequestTypeId)?.requiresLocation&&<label>Помещение или место<input required maxLength={250} value={form.locationText||""} onChange={e=>setForm({...form,locationText:e.target.value})} placeholder="Например, кабинет 12, второй этаж, вход со двора"/></label>}<label>Описание<Autocomplete multiline rows={4} value={form.description||""} onChange={value=>setForm({...form,description:value})} options={ticketDescriptionAutocompleteOptions} placeholder="Опишите обращение или начните вводить знакомую формулировку"/></label><label>Приоритет<select value={form.priority||"normal"} onChange={e=>setForm({...form,priority:e.target.value})}><option value="low">Низкий</option><option value="normal">Обычный</option><option value="high">Высокий</option><option value="critical">Критический</option></select></label><div className="form-two"><label>Плановый выезд<input type="datetime-local" value={form.plannedAt||""} onChange={e=>setForm({...form,plannedAt:e.target.value})}/></label><label>Срок выполнения<input type="datetime-local" value={form.deadlineAt||""} onChange={e=>setForm({...form,deadlineAt:e.target.value})}/></label></div></>:<><label>Название объекта<Autocomplete required minLength={2} value={form.name||""} onChange={value=>setForm({...form,name:value})} options={objectNameAutocompleteOptions} placeholder="Название или адрес объекта"/></label><label>Адрес<input value={form.address||""} onChange={e=>setForm({...form,address:e.target.value})} placeholder="Адрес"/></label><label>Внутренний комментарий<textarea value={form.notes||""} onChange={e=>setForm({...form,notes:e.target.value})} placeholder="Дополнительная информация"/></label><label>Описание объекта для публичной страницы<textarea maxLength={2000} value={form.publicDescription||""} onChange={e=>setForm({...form,publicDescription:e.target.value})} placeholder="Краткая информация, которую увидит человек по ссылке или QR-коду"/></label><p className="modal-hint">Публичное описание увидят все, у кого есть ссылка. Не указывайте здесь внутренние сведения и личные контакты.</p>{!editingRecord&&<fieldset className="object-responsible-picker"><legend>Закрепить сотрудников ServiceFlow</legend><p className="modal-hint">Эти сотрудники будут основными по объекту. Руководитель сможет изменить состав позже, а заявки по-прежнему можно назначать другим сотрудникам.</p>{employees.filter(person=>person.is_active!==false).map(person=><label className="permission-option" key={person.id}><input type="checkbox" checked={(form.staffUserIds||[]).includes(person.id)} onChange={event=>setForm({...form,staffUserIds:event.target.checked?[...(form.staffUserIds||[]),person.id]:(form.staffUserIds||[]).filter((id:string)=>id!==person.id)})}/><span><b>{person.full_name}</b></span></label>)}{employees.filter(person=>person.is_active!==false).length===0&&<small>Сначала добавьте сотрудников в организацию.</small>}</fieldset>}</>}
      {modal==="object"&&<><label>Заказчик<Autocomplete value={selectedCustomer?.name||form.customerQuery||""} options={customerAutocompleteOptions} placeholder="Начните вводить название заказчика" onChange={value=>setForm({...form,customerQuery:value,customerId:"",departmentName:"",responsibleIds:[]})} onSelect={option=>setForm({...form,customerQuery:option.label,customerId:option.value,departmentName:"",responsibleIds:[]})}/><small>Выберите организацию, затем закрепите ответственных за этим адресом.</small></label>{form.customerId&&<fieldset className="object-responsible-picker"><legend>Ответственные за объект</legend><label>Найти по ФИО<Autocomplete value={form.responsibleQuery||""} options={responsibleAutocompleteOptions.filter(option=>!(form.responsibleIds||[]).includes(option.value))} placeholder="Начните вводить имя ответственного" onChange={value=>setForm({...form,responsibleQuery:value})} onSelect={option=>setForm({...form,responsibleQuery:"",responsibleIds:[...(form.responsibleIds||[]),option.value]})}/></label>{(customers.find(customer=>customer.id===form.customerId)?.contacts||[]).filter(contact=>contact.is_active).map(contact=><label className="permission-option" key={contact.id}><input type="checkbox" checked={(form.responsibleIds||[]).includes(contact.id)} onChange={e=>setForm({...form,responsibleIds:e.target.checked?[...(form.responsibleIds||[]),contact.id]:(form.responsibleIds||[]).filter((id:string)=>id!==contact.id)})}/><span><b>{contact.full_name}</b><small>{contact.position||"Ответственный заказчика"}{contact.phone?" · "+contact.phone:""}</small></span></label>)}{(customers.find(customer=>customer.id===form.customerId)?.contacts||[]).length===0&&<small>Сначала добавьте ответственных в карточке заказчика.</small>}</fieldset>}</>}<button className="primary-action" type="submit">{editingRecord?"Сохранить изменения":modal==="employee"?"Создать приглашение":modal==="procurement"?"Отправить запрос":modal==="customer"?"Создать организацию":"Сохранить"}</button></form></div>}
    {passwordModal&&<div className="modal-backdrop" onClick={()=>setPasswordModal(false)}><form className="modal password-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-password" tabIndex={-1} onSubmit={savePassword} onClick={e=>e.stopPropagation()}><div className="modal-head"><h2 id="modal-title-password">Смена пароля</h2><button type="button" aria-label="Закрыть окно" onClick={()=>setPasswordModal(false)}><X/></button></div><p>После смены пароля потребуется войти заново на всех устройствах.</p><label>Текущий пароль<input type="password" autoComplete="current-password" required value={passwordDraft.currentPassword} onChange={e=>setPasswordDraft({...passwordDraft,currentPassword:e.target.value})}/></label><label>Новый пароль<input type="password" autoComplete="new-password" minLength={1} maxLength={200} required value={passwordDraft.newPassword} onChange={e=>setPasswordDraft({...passwordDraft,newPassword:e.target.value})} placeholder="Введите новый пароль"/></label><label>Повторите новый пароль<input type="password" autoComplete="new-password" minLength={1} maxLength={200} required value={passwordDraft.confirmPassword} onChange={e=>setPasswordDraft({...passwordDraft,confirmPassword:e.target.value})}/></label><button className="primary-action" type="submit">Изменить пароль</button></form></div>}
    {pickupTarget&&<div className="modal-backdrop" onClick={()=>setPickupTarget(null)}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-pickup" tabIndex={-1} onClick={e=>e.stopPropagation()}><div className="modal-head"><h2 id="modal-title-pickup">Оборудование поступило</h2><button type="button" aria-label="Закрыть окно" onClick={()=>setPickupTarget(null)}><X/></button></div><p>Укажите сотруднику, где и у кого получить оборудование.</p><label>Место получения<input value={pickupLocation} onChange={e=>setPickupLocation(e.target.value)} placeholder="Склад, офис, адрес или кабинет"/></label><label>Ответственный за выдачу<input value={pickupResponsible} onChange={e=>setPickupResponsible(e.target.value)} placeholder="Имя и контакт ответственного"/></label><button className="primary-action" onClick={confirmPickupReady}>Уведомить сотрудника</button></div></div>}
    {selectedEmployee&&<div className="modal-backdrop" onClick={()=>setSelectedEmployee(null)}><div className="modal employee-settings-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-employee-settings" tabIndex={-1} onClick={e=>e.stopPropagation()}><div className="modal-head"><div><h2 id="modal-title-employee-settings">Настройки сотрудника</h2><p>{selectedEmployee.full_name} · {selectedEmployee.username||"Логин не указан"}</p></div><button type="button" aria-label="Закрыть окно" onClick={()=>setSelectedEmployee(null)}><X/></button></div>
      <details className="employee-settings-group" open><summary>Личные данные и доступ</summary>
        {(user.role==="admin"||user.permissions?.["users.manage"])&&<form className="availability-form" onSubmit={async e=>{e.preventDefault();try{await request("/users/"+selectedEmployee.id+"/profile",token,{method:"PATCH",body:JSON.stringify({fullName:(e.currentTarget.elements.namedItem("employeeFullName") as HTMLInputElement).value,profession:(e.currentTarget.elements.namedItem("employeeProfession") as HTMLInputElement).value})});setNotice("Данные сотрудника обновлены");setSelectedEmployee(null);await loadData(token);}catch(err){setNotice(err instanceof Error?err.message:"Не удалось обновить данные сотрудника");}}}><label>ФИО<input name="employeeFullName" required minLength={2} maxLength={120} defaultValue={selectedEmployee.full_name}/></label><label>Профессия<input name="employeeProfession" maxLength={100} defaultValue={selectedEmployee.profession||""} placeholder="Например, электрик или инженер"/></label><button className="secondary-action" type="submit">Сохранить данные</button></form>}
        {(user.role==="admin"||user.permissions?.["users.manage_permissions"])&&selectedEmployee.role!=="admin"&&<><h3>Роль и права</h3><label>Роль<select value={employeeRoleDraft} onChange={e=>setEmployeeRoleDraft(e.target.value)}><option value="employee">Сотрудник</option><option value="dispatcher">Диспетчер</option><option value="manager">Руководитель</option></select></label><p>Администратор всегда сохраняет полный доступ.</p>{permissionOptions.map(option=><label className="permission-option" key={option.key}><input type="checkbox" checked={permissionDraft[option.key]===true} onChange={e=>setPermissionDraft({...permissionDraft,[option.key]:e.target.checked})}/><span><b>{option.label}</b><small>{option.description}</small></span></label>)}<div className="object-access-editor"><h3>Доступ к объектам</h3><label className="permission-option"><input type="checkbox" checked={objectAccessOverrideEnabled} onChange={e=>setObjectAccessOverrideEnabled(e.target.checked)}/><span><b>Индивидуальные настройки доступа</b><small>Если выключено, применяются ограничения выбранной роли.</small></span></label>{objectAccessOverrideEnabled&&<><label className="permission-option"><input type="checkbox" checked={objectAccessRestricted} onChange={e=>setObjectAccessRestricted(e.target.checked)}/><span><b>Ограничить список объектов</b><small>Если выключено, сотрудник видит все объекты организации. Если включено — только отмеченные ниже.</small></span></label>{objectAccessRestricted&&<div className="object-access-list">{objects.map(object=><label className="permission-option" key={object.id}><input type="checkbox" checked={objectAccessDraft.includes(object.id)} onChange={e=>setObjectAccessDraft(current=>e.target.checked?[...current,object.id]:current.filter(id=>id!==object.id))}/><span><b>{object.name}</b><small>{object.address||"Адрес не указан"}</small></span></label>)}</div>}</>}</div><button className="primary-action" type="button" onClick={savePermissions}>Сохранить права</button></>}
        <div className="employee-password-actions"><b>Пароль</b><p>Создайте одноразовую ссылку для самостоятельной смены пароля. Она действует 30 минут и после использования становится недействительной.</p>{(user.role==="admin"||user.permissions?.["users.manage"])&&<button type="button" className="secondary-action" disabled={!selectedEmployee.is_active} onClick={createEmployeePasswordResetLink}>Создать ссылку смены пароля</button>}{employeeResetUrl&&<label>Ссылка для сотрудника<input readOnly value={employeeResetUrl} onFocus={e=>e.currentTarget.select()}/><button type="button" className="text-button" onClick={()=>navigator.clipboard?.writeText(employeeResetUrl).then(()=>setNotice("Ссылка скопирована")).catch(()=>setNotice("Не удалось скопировать ссылку"))}>Скопировать ссылку</button></label>}</div>
      </details>
      <details className="employee-settings-group"><summary>Рабочее состояние и занятость</summary>
        <p className="calendar-caption">Укажите внешнюю занятость сотрудника, чтобы учитывать её при распределении заявок.</p>
        <form className="availability-form" onSubmit={saveTeamAvailability}><div className="availability-fields"><label>Статус<select value={availabilityDraft.status} onChange={event=>setAvailabilityDraft({...availabilityDraft,status:event.target.value})}><option value="available">Свободен</option><option value="busy">Занят другой работой</option><option value="unavailable">Временно недоступен</option></select></label><label>Причина / чем занят<input value={availabilityDraft.reason} maxLength={300} onChange={event=>setAvailabilityDraft({...availabilityDraft,reason:event.target.value})} placeholder="Например: монтаж на другом объекте"/></label><label>Объект (если применимо)<select value={availabilityDraft.objectId} onChange={event=>setAvailabilityDraft({...availabilityDraft,objectId:event.target.value})}><option value="">Не выбран</option>{objects.map(object=><option key={object.id} value={object.id}>{object.name}</option>)}</select></label><label>Ожидаемое освобождение<input type="datetime-local" value={availabilityDraft.availableUntil} onChange={event=>setAvailabilityDraft({...availabilityDraft,availableUntil:event.target.value})}/></label></div><button className="primary-action availability-save" type="submit">Сохранить занятость</button></form>
      </details>
      <details className="employee-settings-group"><summary>Отпуск, больничный и отгул</summary>
        <p className="calendar-caption">Больничный отмечается без медицинских подробностей. Отпуск и отгул проходят согласование по действующим правилам.</p>
        <form className="availability-form" onSubmit={submitAbsence}><div className="availability-fields"><label>Тип отсутствия<select value={absenceDraft.type} onChange={e=>setAbsenceDraft({...absenceDraft,type:e.target.value})}><option value="vacation">Отпуск</option><option value="sick_leave">Больничный</option><option value="day_off">Отгул</option></select></label><label>С даты<input type="date" required value={absenceDraft.startsOn} onChange={e=>setAbsenceDraft({...absenceDraft,startsOn:e.target.value})}/></label><label>По дату включительно<input type="date" required min={absenceDraft.startsOn} value={absenceDraft.endsOn} onChange={e=>setAbsenceDraft({...absenceDraft,endsOn:e.target.value})}/></label>{absenceDraft.type!=="sick_leave"&&<label>Комментарий (необязательно)<input maxLength={500} value={absenceDraft.note} onChange={e=>setAbsenceDraft({...absenceDraft,note:e.target.value})} placeholder="Дополнительная информация"/></label>}</div><button className="primary-action availability-save" type="submit">Зарегистрировать отсутствие</button></form>
        <div className="absence-list">{staffAbsences.filter(absence=>absence.user_id===selectedEmployee.id).map(absence=><article className="object-row" key={absence.id}><div className="object-copy"><b>{absence.absence_type==="vacation"?"Отпуск":absence.absence_type==="sick_leave"?"Больничный":"Отгул"}</b><span>{new Date(absence.starts_on+"T00:00:00").toLocaleDateString("ru-RU")} — {new Date(absence.ends_on+"T00:00:00").toLocaleDateString("ru-RU")}</span><small>{absence.status==="pending"?"Ожидает согласования":absence.status==="approved"?"Согласовано":absence.status==="rejected"?"Отклонено":"Отменено"}{absence.note?" · "+absence.note:""}</small></div>{absence.status==="pending"&&(user.role==="admin"||user.permissions?.["team.availability.manage"])&&<><button type="button" className="claim-button" onClick={()=>reviewAbsence(absence.id,"approve")}>Согласовать</button><button type="button" className="claim-button" onClick={()=>reviewAbsence(absence.id,"reject")}>Отклонить</button></>}{absence.status!=="cancelled"&&((absence.user_id===user.id&&(absence.status==="pending"||absence.status==="approved"))||user.role==="admin"||user.permissions?.["team.availability.manage"])&&<button type="button" className="claim-button" onClick={()=>cancelAbsence(absence.id)}>Отменить</button>}</article>)}{staffAbsences.filter(absence=>absence.user_id===selectedEmployee.id).length===0&&<EmptyState text="Нет зарегистрированных отсутствий."/>}</div>
      </details>
      <details className="employee-settings-group"><summary>Завершение работы</summary><p>Закрытие доступа не удаляет заявки, отчёты и историю действий сотрудника.</p>{selectedEmployee.id!==user.id&&(user.role==="admin"||user.permissions?.["users.manage"])&&<button type="button" className="secondary-action danger" onClick={()=>{if(window.confirm(selectedEmployee.is_active?"Завершить работу сотрудника и закрыть ему доступ? История сохранится.":"Восстановить доступ сотруднику?")){void toggleEmployeeActive(selectedEmployee).then(()=>setSelectedEmployee(null));}}}>{selectedEmployee.is_active?"Уволить / закрыть доступ":"Восстановить доступ"}</button>}</details>
    </div></div>}{selectedTicket&&<div className="modal-backdrop" onClick={()=>setSelectedTicket(null)}><div className="modal ticket-detail-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-ticket-detail" tabIndex={-1} onClick={e=>e.stopPropagation()}>
      <div className="modal-head"><div><h2 id="modal-title-ticket-detail">Заявка #{selectedTicket.number}</h2><p>{selectedTicket.object_name||"Объект не указан"}</p></div><button type="button" aria-label="Закрыть окно" onClick={()=>setSelectedTicket(null)}><X/></button></div>
      {(user.role==="admin"||user.permissions?.["tickets.edit"]||((selectedTicket.assignee_id===user.id||ticketParticipants.some(person=>person.user_id===user.id&&person.assignment_status==="accepted"))&&user.permissions?.["tickets.comment"]))&&<form className="ticket-schedule-form" onSubmit={saveTicketSchedule}>
         <h3>Планирование</h3>
         <div className="form-two"><label>Плановый выезд<input type="datetime-local" value={scheduleDraft.plannedAt} onChange={e=>setScheduleDraft({...scheduleDraft,plannedAt:e.target.value})}/></label>
         {(user.role==="admin"||user.permissions?.["tickets.edit"])&&<label>Срок выполнения<input type="datetime-local" value={scheduleDraft.deadlineAt} onChange={e=>setScheduleDraft({...scheduleDraft,deadlineAt:e.target.value})}/></label>}</div>
         <small>Исполнитель может указать согласованную дату выезда. Срок выполнения отдельно задаёт руководитель или пользователь с соответствующим правом.</small>
         <button className="secondary-action" type="submit">Сохранить план</button>
       </form>}
       {(user.role==="admin"||user.permissions?.["tickets.assign"])&&<section className="ticket-assignment"><label>Исполнитель<select value={selectedTicket.assignee_id||""} disabled={assigningTicketId===selectedTicket.id} onChange={e=>assignTicket(e.target.value)}><option value="">Не назначен — доступна для принятия</option>{assignableEmployees.map(employee=>{const workload=teamWorkload.find(person=>person.id===employee.id);const availability=workload?.availability_status==="busy"?"занят другой работой":workload?.availability_status==="unavailable"?"недоступен":workload?"свободен":"загрузка не отображается";const availabilityDetails=[availability,workload?.availability_status==="busy"?workload.availability_reason:staffAbsenceLabel(workload),workload?.availability_object_name].filter(Boolean).join(" · ");return <option key={employee.id} value={employee.id}>{employee.full_name}{workload? ` · ${availabilityDetails} · заявок в работе: ${workload.active}` : ` · ${availability}`}</option>;})}</select></label><small>{selectedTicket.department_folder_id?"В списке — участники подразделения и администраторы. Доступность и текущая нагрузка показаны рядом с именем.":"Можно назначить сотрудника вручную или оставить заявку свободной — тогда её сможет принять любой сотрудник."}</small></section>}
      {(user.role==="admin"||user.permissions?.["tickets.assign"])&&!["completed","cancelled","in_progress","waiting_equipment"].includes(selectedTicket.status)&&<section className="ticket-assignment ticket-team-assignment"><h3>Назначить бригаду</h3><label>Состав бригады<select value={teamAssignmentDraft.teamId} onChange={e=>{const team=ticketTeams.find((item:any)=>item.id===e.target.value);setTeamAssignmentDraft({teamId:e.target.value,leadUserId:team?.members?.[0]?.id||"",teamName:"",memberIds:[]});}}><option value="">Выберите постоянную бригаду</option>{ticketTeams.map((team:any)=><option key={team.id} value={team.id}>{team.name} · {team.members?.length||0} чел.</option>)}<option value="__temporary__">Создать временную бригаду…</option></select></label>{teamAssignmentDraft.teamId==="__temporary__"&&<><label>Название временной бригады<input value={teamAssignmentDraft.teamName} onChange={e=>setTeamAssignmentDraft({...teamAssignmentDraft,teamName:e.target.value})} maxLength={100} placeholder="Например, Выездная группа № 2"/></label><label>Участники временной бригады<select multiple value={teamAssignmentDraft.memberIds} style={{height:112}} onChange={e=>{const ids=Array.from(e.target.selectedOptions).map(option=>option.value);setTeamAssignmentDraft({...teamAssignmentDraft,memberIds:ids,leadUserId:ids.includes(teamAssignmentDraft.leadUserId)?teamAssignmentDraft.leadUserId:(ids[0]||"")});}}>{assignableEmployees.map((employee:any)=><option key={employee.id} value={employee.id}>{employee.full_name}</option>)}</select><small>Можно выбрать нескольких сотрудников. Состав сохранится только в этой заявке.</small></label></>}{teamAssignmentDraft.teamId&&<label>Основной исполнитель<select value={teamAssignmentDraft.leadUserId} onChange={e=>setTeamAssignmentDraft({...teamAssignmentDraft,leadUserId:e.target.value})}><option value="">Выберите основного исполнителя</option>{(teamAssignmentDraft.teamId==="__temporary__"?assignableEmployees.filter((employee:any)=>teamAssignmentDraft.memberIds.includes(employee.id)):ticketTeams.find((team:any)=>team.id===teamAssignmentDraft.teamId)?.members||[]).map((member:any)=><option key={member.id} value={member.id}>{member.fullName||member.full_name}</option>)}</select></label>}<button type="button" className="secondary-action" disabled={!teamAssignmentDraft.teamId||!teamAssignmentDraft.leadUserId||(teamAssignmentDraft.teamId==="__temporary__"&&(teamAssignmentDraft.teamName.trim().length<2||teamAssignmentDraft.memberIds.length<2))} onClick={assignTicketTeam}>Назначить бригаду</button><small>Состав фиксируется для этой заявки. Каждый участник отдельно принимает или отклоняет приглашение. Отсутствующий сотрудник не блокирует остальных.</small></section>}
      {ticketParticipants.length>0&&<section className="ticket-assignment ticket-participants"><h3>Участники заявки</h3>{ticketParticipants.map((participant:any)=><div className="ticket-participant-row" key={participant.id}><span><b>{participant.full_name}</b>{participant.is_lead&&<small>Основной исполнитель</small>}<small>{participant.assignment_status==="pending"?"Ожидает подтверждения":participant.assignment_status==="accepted"?"Участие подтверждено":participant.assignment_status==="declined"?"Отказался от участия":"Участие завершено"}</small></span>{participant.user_id===user.id&&participant.assignment_status==="pending"&&<span className="ticket-participant-actions"><button type="button" className="secondary-action" onClick={()=>respondTicketParticipation(participant,"accept")}>Принять</button><button type="button" className="secondary-action" onClick={()=>respondTicketParticipation(participant,"decline")}>Отказаться</button></span>}</div>)}</section>}
      <div className="ticket-detail-summary">{(user.role==="admin"||user.permissions?.["tickets.edit"])&&<button type="button" className="secondary-action" onClick={()=>{setEditingRecord({type:"ticket",id:selectedTicket.id});setForm({title:selectedTicket.title,description:selectedTicket.description||"",objectId:selectedTicket.object_id||"",priority:selectedTicket.priority||"normal",requesterName:selectedTicket.requester_name||"",requesterPhone:selectedTicket.requester_phone||"",responsibleContactId:selectedTicket.responsible_contact_id||"",serviceRequestTypeId:selectedTicket.service_request_type_id||"",departmentFolderId:selectedTicket.department_folder_id||"",locationText:selectedTicket.location_text||"",plannedAt:selectedTicket.planned_at?new Date(new Date(selectedTicket.planned_at).getTime()-new Date(selectedTicket.planned_at).getTimezoneOffset()*60000).toISOString().slice(0,16):"",deadlineAt:selectedTicket.deadline_at?new Date(new Date(selectedTicket.deadline_at).getTime()-new Date(selectedTicket.deadline_at).getTimezoneOffset()*60000).toISOString().slice(0,16):""});setModal("ticket");}}>Редактировать заявку</button>}<b>{selectedTicket.title}</b><p>{selectedTicket.description||"Описание не добавлено."}</p><span className={"status "+(statusTone[selectedTicket.status]||"gray")}>{statusNames[selectedTicket.status]||selectedTicket.status}</span><small>Исполнитель: {selectedTicket.assignee_name||"Не назначен"}</small>{(selectedTicket.service_direction_name||selectedTicket.service_request_type_name||selectedTicket.department_folder_name)&&<small>Направление: {selectedTicket.service_direction_name||"—"} · Вид обращения: {selectedTicket.service_request_type_name||"—"} · Подразделение: {selectedTicket.department_folder_name||"Общая очередь"}</small>}{selectedTicket.location_text&&<small>Место: {selectedTicket.location_text}</small>}{selectedTicket.source==="public"&&<div className="public-ticket-origin"><b>Источник:</b> Публичная форма по ссылке / QR-коду{selectedTicket.occurred_on&&<span> · Проблема возникла: {new Date(selectedTicket.occurred_on+"T00:00:00").toLocaleDateString("ru-RU")}</span>}{selectedTicket.reported_priority&&<span> · Срочность со слов заявителя: {selectedTicket.reported_priority==="high"?"Высокая":selectedTicket.reported_priority==="low"?"Низкая":"Средняя"}</span>}{selectedTicket.priority_review_status==="pending"&&<strong>Высокая срочность ожидает проверки диспетчером</strong>}{selectedTicket.reported_priority==="high"&&(selectedTicket.priority_review_status==="pending"||selectedTicket.priority_review_status==="confirmed"||selectedTicket.priority_review_status==="changed")&&(user.role==="admin"||user.permissions?.["tickets.edit"])&&<div className="priority-review-controls"><label>Подтверждённый приоритет<select value={priorityReviewDraft.priority} onChange={e=>setPriorityReviewDraft({...priorityReviewDraft,priority:e.target.value})}><option value="low">Низкий</option><option value="normal">Обычный</option><option value="high">Высокий</option><option value="critical">Аварийный</option></select></label><label>Причина решения<input value={priorityReviewDraft.reason} onChange={e=>setPriorityReviewDraft({...priorityReviewDraft,reason:e.target.value})} maxLength={1000} placeholder="Почему подтверждаете или меняете срочность"/></label><button type="button" className="secondary-action" disabled={priorityReviewDraft.reason.trim().length<2} onClick={reviewTicketPriority}>Подтвердить приоритет</button></div>}{(selectedTicket.priority_review_status==="confirmed"||selectedTicket.priority_review_status==="changed")&&<span>{selectedTicket.priority_review_status==="confirmed"?"Приоритет подтверждён диспетчером:":"Приоритет изменён диспетчером:"} {selectedTicket.priority==="critical"?"Аварийный":selectedTicket.priority==="high"?"Высокий":selectedTicket.priority==="low"?"Низкий":"Обычный"}{selectedTicket.priority_review_reason?" · "+selectedTicket.priority_review_reason:""}</span>}</div>}<div className="ticket-contact-details"><section><b>Ответственный за объект</b><span>{selectedTicket.responsible_name||"Не указан"}</span><span>{selectedTicket.responsible_phone||"Телефон не указан"}</span></section><section><b>Заявитель</b><span>{selectedTicket.requester_name||"Не указан"}</span><span>{selectedTicket.requester_phone||"Телефон не указан"}</span></section></div></div>
      <section className="ticket-reports"><h3>История распределения</h3>{ticketHistory.map(event=><article key={event.id}><b>{event.action==="ticket.created_public"?"Заявитель":event.actor_name||"Сотрудник"}</b><small>{new Date(event.created_at).toLocaleString("ru-RU")}</small><p>{event.action==="ticket.created"?"Создал заявку":event.action==="ticket.created_public"?"Поступила заявка через QR-код":event.action==="ticket.claimed"?"Самостоятельно принял свободную заявку":event.action==="ticket.transferred"?"Принял переданную заявку":event.action==="ticket.updated"?"Обновил параметры заявки":event.action==="ticket.team_assigned"?"Назначил бригаду и отправил приглашения участникам":event.action==="ticket.participant_accepted"?"Подтвердил участие в заявке":event.action==="ticket.participant_declined"?"Отказался от участия в заявке":event.from_name?"Переназначил заявку с "+event.from_name+" на "+(event.to_name||"свободную заявку"):"Назначил исполнителя: "+(event.to_name||"не назначен")}</p></article>)}{ticketHistory.length===0&&<EmptyState text="История распределения пока пуста."/>}</section>
      {selectedTicket.non_completion_reason&&<p className="ticket-noncompletion-reason"><b>Причина невыполнения:</b> {selectedTicket.non_completion_reason}</p>}
      {(user.role==="admin"||user.permissions?.["tickets.edit"])&&!["completed","cancelled"].includes(selectedTicket.status)&&<section className="ticket-assignment ticket-cancel-section"><h3>Закрыть без выполнения</h3><label>Причина невыполнения<input value={cancellationReason} onChange={e=>setCancellationReason(e.target.value)} maxLength={1000} placeholder="Например, заказчик отказался от работ"/></label><button className="secondary-action" type="button" disabled={cancellationReason.trim().length<2} onClick={cancelTicket}>Отменить заявку с указанием причины</button></section>}
      {selectedTicket.assignee_id===user.id&&user.permissions?.["tickets.transfer"]&&<section className="ticket-assignment"><h3>Передать заявку коллеге</h3><label>Коллега<select value={transferTarget} onChange={e=>setTransferTarget(e.target.value)}><option value="">Выберите сотрудника</option>{transferTargets.map(person=><option key={person.id} value={person.id}>{person.full_name}</option>)}</select></label><label>Комментарий (необязательно)<input value={transferMessage} onChange={e=>setTransferMessage(e.target.value)} placeholder="Например, коллега ближе к объекту"/></label><button className="secondary-action" type="button" disabled={!transferTarget} onClick={sendTicketTransfer}>Предложить передачу</button><small>Заявка останется за вами, пока коллега не примет предложение.</small></section>}
      {(selectedTicket.assignee_id===user.id||ticketParticipants.some(person=>person.user_id===user.id&&person.assignment_status==="accepted"))&&<div className="ticket-work-actions">
        {["accepted","waiting_equipment"].includes(selectedTicket.status)&&<button className="primary-action" onClick={()=>changeTicketWorkStatus("in_progress")}>Начать работу</button>}
        
        
      </div>}
      {modules.feedback&&(user.role==="admin"||user.permissions?.["tickets.comment"])&&<section className="ticket-comments"><h3>Обратная связь по заявке</h3>{ticketComments.map(comment=><article key={comment.id}><b>{comment.author_name||"Сотрудник"}</b><small>{new Date(comment.created_at).toLocaleString("ru-RU")}</small><p>{comment.body}</p></article>)}{ticketComments.length===0&&<EmptyState text="Комментариев пока нет."/>}<form onSubmit={submitTicketComment}><textarea value={ticketComment} onChange={e=>setTicketComment(e.target.value)} placeholder="Сообщение, уточнение или вопрос по заявке"/><button className="secondary-action" type="submit" disabled={!ticketComment.trim()}>Отправить комментарий</button></form></section>}
      <div className="ticket-reports"><h3>Отчёты о выполненных работах</h3>{ticketReports.map(r=><article key={r.id}><b>{r.author_name}</b><small>{new Date(r.created_at).toLocaleString("ru-RU")}</small>{r.findings&&<p><strong>Обнаружено:</strong> {r.findings}</p>}<p><strong>Выполнено:</strong> {r.work_done}</p>{r.remaining_work&&<p><strong>Осталось:</strong> {r.remaining_work}</p>}{r.next_steps&&<p><strong>Дальнейшие действия:</strong> {r.next_steps}</p>}</article>)}{ticketReports.length===0&&<EmptyState text="Отчётов пока нет."/>}</div>
      {(selectedTicket.assignee_id===user.id||ticketParticipants.some(person=>person.user_id===user.id&&person.assignment_status==="accepted"))&&["accepted","in_progress","waiting_equipment"].includes(selectedTicket.status)&&<form className="ticket-report-form" onSubmit={submitTicketReport}><h3>Добавить отчёт</h3>
        <label>Что обнаружено<textarea value={reportForm.findings} onChange={e=>setReportForm({...reportForm,findings:e.target.value})}/></label>
        <label>Какие работы выполнены<textarea required minLength={2} value={reportForm.workDone} onChange={e=>setReportForm({...reportForm,workDone:e.target.value})}/></label>
        <label>Что осталось сделать<textarea value={reportForm.remainingWork} onChange={e=>setReportForm({...reportForm,remainingWork:e.target.value})}/></label>
        <label>Что требуется дальше<textarea value={reportForm.nextSteps} onChange={e=>setReportForm({...reportForm,nextSteps:e.target.value})}/></label>
        <label>Результат<select value={reportForm.resolutionType} onChange={e=>setReportForm({...reportForm,resolutionType:e.target.value})}><option value="fixed_onsite">Неисправность устранена на объекте</option><option value="resolved_remotely">Решено удалённо</option><option value="self_resolved">Устранено самостоятельно</option><option value="not_resolved">Требуется продолжение работ</option></select></label>
        <button className="primary-action" type="submit">Сохранить отчёт</button>
      </form>}
    </div></div>}
    {selectedObject&&<div className="modal-backdrop" onClick={()=>setSelectedObject(null)}><div className="modal object-detail-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-object-detail" tabIndex={-1} onClick={e=>e.stopPropagation()}>
      <div className="modal-head"><div><h2 id="modal-title-object-detail">{selectedObject.name}</h2><p>{selectedObject.address||"Адрес не указан"}</p></div><button type="button" aria-label="Закрыть окно" onClick={()=>setSelectedObject(null)}><X/></button></div>
      <div className="object-detail-summary">{qrBetaEnabled&&(user.role==="admin"||user.permissions?.["objects.edit"])&&<section className="object-public-link-panel"><div><b>Публичная форма заявки</b><small>Ссылку можно отправить ответственному или охраннику в любом мессенджере. Она откроет форму именно этого объекта.</small></div><div className="form-actions"><button type="button" className="secondary-action" onClick={()=>void getPublicObjectLink()}>Получить ссылку</button>{publicLinkUrl&&<button type="button" className="primary-action" onClick={()=>navigator.clipboard?.writeText(publicLinkUrl).then(()=>setNotice("Ссылка скопирована")).catch(()=>setNotice("Не удалось скопировать ссылку"))}>Скопировать</button>}{publicLinkUrl&&<button type="button" className="text-button" onClick={rotatePublicObjectLink}>Перевыпустить</button>}{publicLinkUrl&&<button type="button" className="text-button" onClick={revokePublicObjectLink}>Отключить</button>}{publicQrImage&&<><button type="button" className="secondary-action" onClick={downloadPublicQr}>Скачать QR</button><button type="button" className="secondary-action" onClick={printPublicSign}>Печать таблички</button></>}</div>{publicLinkUrl&&<input className="public-link-value" readOnly value={publicLinkUrl} onFocus={e=>e.currentTarget.select()}/>}{publicQrImage&&<div className="object-public-qr"><img src={publicQrImage} alt={"QR-код для заявки по объекту "+selectedObject.name}/><span>Отсканируйте, чтобы оставить заявку</span></div>}</section>}{(user.role==="admin"||user.permissions?.["objects.edit"])&&<button type="button" className="secondary-action" onClick={()=>{setEditingRecord({type:"object",id:selectedObject.id});setForm({name:selectedObject.name,address:selectedObject.address||"",notes:selectedObject.notes||"",publicDescription:selectedObject.public_description||"",contactName:selectedObject.contact_name||"",contactPhone:selectedObject.contact_phone||"",customerId:selectedObject.customer_id||"",departmentName:selectedObject.department_name||"",responsibleIds:(selectedObject.responsibles||[]).map((person:any)=>person.id)});setModal("object");}}>Редактировать объект</button>}{selectedObject.customer_name&&<p><b>Заказчик:</b> {selectedObject.customer_name}</p>}{selectedObject.department_name&&<p><b>Подразделение:</b> {selectedObject.department_name}</p>}{Boolean(selectedObject.responsibles?.length)&&<div className="object-responsibles-summary"><b>Ответственные заказчика:</b>{selectedObject.responsibles?.map((person:any)=><p key={person.id}>{person.full_name}{person.position?" · "+person.position:""}{person.phone?" · "+person.phone:""}</p>)}</div>}{selectedObject.contact_name&&<p><b>Контакт:</b> {selectedObject.contact_name}</p>}{selectedObject.contact_phone&&<p><b>Телефон:</b> {selectedObject.contact_phone}</p>}<p><b>Публичное описание:</b> {selectedObject.public_description||"Не добавлено"}</p><p><b>Внутренняя информация:</b> {selectedObject.notes||"Не добавлена"}</p><small>Создан: {new Date(selectedObject.created_at||Date.now()).toLocaleString("ru-RU")}</small></div>
      {(user.role==="admin"||user.permissions?.["contracts.view"])&&<ContractsPanel key={selectedObject.id} token={token} customers={customers} objects={objects} request={request} canManage={user.role==="admin"||user.permissions?.["contracts.manage"]===true} scopeObjectId={selectedObject.id} scopeCustomerId={selectedObject.customer_id||""}/>}
      <ObjectStaffAssignmentsPanel key={selectedObject.id} assignments={selectedObject.staffAssignments||[]} employees={employees} canManage={user.role==="admin"||user.permissions?.["objects.edit"]===true} onSave={async userIds=>{const data=await request("/objects/"+selectedObject.id+"/staff-assignments",token,{method:"PUT",body:JSON.stringify({assignments:userIds.map(userId=>({userId}))})});setSelectedObject(current=>current?{...current,staffAssignments:data.items||[]}:current);setNotice("Закрепление сотрудников обновлено");}}/>
      <section className="object-detail-section"><h3>Заявки по объекту ({objectTickets.length})</h3>{objectTickets.map(t=><button className="object-ticket-row" key={t.id} onClick={()=>{setSelectedObject(null);openTicket(t);}}><span>{"#"+t.number+" · "+t.title}</span><small>{statusNames[t.status]||t.status}</small></button>)}{objectTickets.length===0&&<EmptyState text="По этому объекту заявок пока нет."/>}</section>
      {modules.documents&&(user.role==="admin"||user.permissions?.["documents.view"])&&<section className="object-detail-section"><h3>Документы ({objectDocuments.length})</h3>
        {objectDocuments.map(doc=><div className="object-document-row" key={doc.id}><button type="button" onClick={()=>downloadObjectDocument(doc.id,doc.original_name)}><FileText size={15}/><span><b>{doc.original_name}</b><small>{Math.ceil(Number(doc.file_size)/1024)} КБ · {doc.uploaded_by||"Сотрудник"}</small></span></button>{(user.role==="admin"||user.permissions?.["documents.delete"])&&<button type="button" className="icon-action" onClick={()=>deleteObjectDocument(doc.id)} title="Удалить" aria-label="Удалить документ"><X size={14}/></button>}</div>)}
        {objectDocuments.length===0&&<EmptyState text="Документы ещё не добавлены."/>}
        {(user.role==="admin"||user.permissions?.["documents.upload"])&&<label className="object-upload-control"><Plus size={14}/> Добавить документ<input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.png,.jpg,.jpeg" onChange={e=>{uploadObjectDocument(e.target.files?.[0]);e.currentTarget.value="";}}/></label>}
      </section>}
      <section className="object-detail-section"><h3>История и комментарии</h3>{objectTimeline.map(event=><article className="object-timeline-item" key={event.event_type+"-"+event.id}><b>{event.event_type==="comment"?"Комментарий":event.action==="object.created"?"Объект создан":event.action==="object.document_uploaded"?"Документ добавлен":event.action==="object.document_deleted"?"Документ удалён":"Изменение объекта"}</b><p>{event.body||event.details?.name||"Событие зарегистрировано"}</p><small>{event.author_name||"Система"} · {new Date(event.created_at).toLocaleString("ru-RU")}</small></article>)}{objectTimeline.length===0&&<EmptyState text="История пока пуста."/>}</section>
      {modules.feedback&&(user.role==="admin"||user.permissions?.["objects.comment"])&&<form className="object-comment-form" onSubmit={submitObjectComment}><label>Оставить комментарий<textarea required value={objectComment} onChange={e=>setObjectComment(e.target.value)} placeholder="Сообщение для коллег по этому объекту"/></label><button className="primary-action" type="submit">Отправить комментарий</button></form>}
    </div></div>}
    {inviteUrl&&<div className="modal-backdrop" onClick={()=>setInviteUrl("")}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-invite" tabIndex={-1} onClick={e=>e.stopPropagation()}><div className="modal-head"><h2 id="modal-title-invite">Ссылка приглашения</h2><button type="button" aria-label="Закрыть окно" onClick={()=>setInviteUrl("")}><X/></button></div><p>Отправьте сотруднику эту ссылку. Она действует 24 часа.</p><input readOnly value={inviteUrl} onFocus={e=>e.currentTarget.select()}/><button className="primary-action" onClick={()=>navigator.clipboard?.writeText(inviteUrl).then(()=>setNotice("Ссылка скопирована")).catch(()=>setNotice("Выделите ссылку и скопируйте её вручную"))}>Скопировать ссылку</button></div></div>}
    {loading&&<div className="loading-indicator">Обновление данных…</div>}
  </div>;
}
type AgendaEvent =
  | {kind:"ticket";ticket:Ticket;date:string;type:"visit"|"deadline"}
  | {kind:"maintenance";plan:MaintenancePlan;date:string};

function CalendarAgenda({tickets,maintenancePlans,staffAbsences,today,onOpen,onOpenMaintenance}:{tickets:Ticket[];maintenancePlans:MaintenancePlan[];staffAbsences:any[];today:Date;onOpen:(ticket:Ticket)=>void;onOpenMaintenance:()=>void}){
  const [mode,setMode]=useState<"month"|"week"|"day">("month");
  const [cursor,setCursor]=useState(()=>new Date(today));
  const events:AgendaEvent[]=[
    ...tickets.flatMap(ticket=>[
      ...(ticket.planned_at?[{kind:"ticket" as const,ticket,date:ticket.planned_at,type:"visit" as const}]:[]),
      ...(ticket.deadline_at?[{kind:"ticket" as const,ticket,date:ticket.deadline_at,type:"deadline" as const}]:[])
    ]),
    ...maintenancePlans.filter(plan=>plan.is_active).map(plan=>({kind:"maintenance" as const,plan,date:plan.next_due_at}))
  ].sort((a,b)=>new Date(a.date).getTime()-new Date(b.date).getTime());
  const dayKey=(date:Date)=>date.getFullYear()+"-"+String(date.getMonth()+1).padStart(2,"0")+"-"+String(date.getDate()).padStart(2,"0");
  const eventDay=(event:AgendaEvent)=>{const d=new Date(event.kind==="maintenance"?event.date+"T00:00:00":event.date);return dayKey(d);};
  const dayEvents=(date:Date)=>events.filter(event=>eventDay(event)===dayKey(date));
  const monthStart=new Date(cursor.getFullYear(),cursor.getMonth(),1);
  const gridStart=new Date(monthStart);gridStart.setDate(1-((monthStart.getDay()+6)%7));
  const monthDays=Array.from({length:42},(_,i)=>{const d=new Date(gridStart);d.setDate(gridStart.getDate()+i);return d;});
  const weekStart=new Date(cursor);weekStart.setDate(cursor.getDate()-((cursor.getDay()+6)%7));
  const weekDays=Array.from({length:7},(_,i)=>{const d=new Date(weekStart);d.setDate(weekStart.getDate()+i);return d;});
  const title=mode==="month"?cursor.toLocaleDateString("ru-RU",{month:"long",year:"numeric"}):mode==="week"?weekStart.toLocaleDateString("ru-RU",{day:"numeric",month:"long"})+" – "+weekDays[6].toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"}):cursor.toLocaleDateString("ru-RU",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
  const move=(direction:number)=>setCursor(current=>{const d=new Date(current);if(mode==="month")d.setMonth(d.getMonth()+direction);else if(mode==="week")d.setDate(d.getDate()+direction*7);else d.setDate(d.getDate()+direction);return d;});
  const openEvent=(event:AgendaEvent)=>event.kind==="ticket"?onOpen(event.ticket):onOpenMaintenance();
  const renderDay=(date:Date,muted=false)=><button type="button" key={dayKey(date)} className={"calendar-day "+(dayKey(date)===dayKey(today)?"is-today ":"")+(dayKey(date)===dayKey(cursor)?"is-selected ":"")+(muted?"is-muted":"")} onClick={()=>{setCursor(date);setMode("day");}}>
    <span className="calendar-day-number">{date.getDate()}</span>
    <span className="calendar-day-dots">{dayEvents(date).slice(0,3).map((event,index)=><i key={index} className={event.kind==="maintenance"?"maintenance":event.type==="deadline"?"deadline":"visit"}/>)}</span>
    <span className="calendar-day-count">{dayEvents(date).length?dayEvents(date).length+" событ.":""}</span>
  </button>;
  const selectedEvents=mode==="day"?dayEvents(cursor):[];
  return <div className="calendar-workspace">
    <div className="calendar-toolbar"><div className="calendar-navigation"><button type="button" className="calendar-nav-button" onClick={()=>move(-1)} aria-label="Предыдущий период">‹</button><button type="button" className="calendar-today-button" onClick={()=>setCursor(new Date(today))}>Сегодня</button><button type="button" className="calendar-nav-button" onClick={()=>move(1)} aria-label="Следующий период">›</button><b>{title}</b></div><div className="calendar-view-switch">{(["month","week","day"] as const).map(value=><button type="button" key={value} className={mode===value?"active":""} onClick={()=>setMode(value)}>{value==="month"?"Месяц":value==="week"?"Неделя":"День"}</button>)}</div></div>
    <div className="calendar-legend"><span><i className="visit"/>Плановый выезд</span><span><i className="deadline"/>Срок заявки</span><span><i className="maintenance"/>Обслуживание</span></div>
    {mode==="month"&&<div className="calendar-month-grid" role="region" aria-label="Календарь на месяц. Для просмотра всех дней прокручивайте область по горизонтали." tabIndex={0}><div className="calendar-weekdays">{["Пн","Вт","Ср","Чт","Пт","Сб","Вс"].map(day=><span key={day}>{day}</span>)}</div><div className="calendar-month-days">{monthDays.map(date=>renderDay(date,date.getMonth()!==cursor.getMonth()))}</div></div>}
    {mode==="week"&&<div className="calendar-week-scroll" role="region" aria-label="Календарь на неделю. Для просмотра остальных дней прокручивайте область по горизонтали." tabIndex={0}><div className="calendar-week-grid">{weekDays.map(date=><div className="calendar-week-column" key={dayKey(date)}><button type="button" className={"calendar-week-heading "+(dayKey(date)===dayKey(today)?"is-today":"")} onClick={()=>{setCursor(date);setMode("day");}}><b>{date.toLocaleDateString("ru-RU",{weekday:"short"})}</b><span>{date.getDate()}</span></button>{dayEvents(date).map((event,index)=><button type="button" key={index} className={"calendar-mini-event "+(event.kind==="maintenance"?"maintenance":event.type==="deadline"?"deadline":"visit")} onClick={()=>openEvent(event)}>{event.kind==="maintenance"?"Обслуживание":event.type==="visit"?"Выезд":"Срок"}<small>{event.kind==="maintenance"?event.plan.title:"#"+event.ticket.number+" "+event.ticket.title}</small></button>)}</div>)}</div></div>}
    {mode==="day"&&<div className="calendar-day-details"><button type="button" className="calendar-back-button" onClick={()=>setMode("month")}>← К выбору даты</button><h3>{cursor.toLocaleDateString("ru-RU",{weekday:"long",day:"numeric",month:"long"})} · {selectedEvents.length} событий</h3>{selectedEvents.map((event,index)=><CalendarEvent key={index} event={event} onOpen={onOpen} onOpenMaintenance={onOpenMaintenance} late={new Date(event.kind==="maintenance"?event.date+"T00:00:00":event.date)<today&&!(event.kind==="ticket"&&["completed","cancelled"].includes(event.ticket.status))}/>)}{selectedEvents.length===0&&<EmptyState icon={CalendarDays} text="На этот день событий нет. Выберите другую дату или период."/>}</div>}
    <div className="calendar-agenda"><h3>Ближайшие события</h3>{events.filter(event=>eventDay(event)>=dayKey(today)).slice(0,5).map((event,index)=><CalendarEvent key={index} event={event} onOpen={onOpen} onOpenMaintenance={onOpenMaintenance}/>)}</div>
    <div className="calendar-absence-agenda"><div className="panel-title"><Users/><h3>Отсутствия сотрудников</h3></div><p className="calendar-caption">Согласованные и текущие периоды отпусков, больничных и отгулов.</p>{staffAbsences.filter(item=>item.status==="approved"&&item.ends_on>=dayKey(today)).sort((a,b)=>a.starts_on.localeCompare(b.starts_on)).slice(0,8).map(item=><article className="calendar-absence-row" key={item.id}><span className="calendar-absence-period"><b>{new Date(item.starts_on+"T00:00:00").toLocaleDateString("ru-RU",{day:"2-digit",month:"short"})}</b><small>до {new Date(item.ends_on+"T00:00:00").toLocaleDateString("ru-RU",{day:"2-digit",month:"short",year:"numeric"})}</small></span><span className="calendar-absence-person"><b>{item.full_name||"Сотрудник"}</b><small>{item.absence_type==="vacation"?"Отпуск":item.absence_type==="sick_leave"?"Больничный":"Отгул"}</small></span><span className="status gray">{item.starts_on<=dayKey(today)?"Отсутствует":"Запланировано"}</span></article>)}{staffAbsences.filter(item=>item.status==="approved"&&item.ends_on>=dayKey(today)).length===0&&<EmptyState text="Нет согласованных периодов отсутствия."/>}</div>
    {events.length===0&&<EmptyState icon={CalendarDays} text="В календаре пока нет выездов, сроков или регламентных работ."/>}
  </div>;
}
function CalendarEvent({event,onOpen,onOpenMaintenance,late=false}:{event:AgendaEvent;onOpen:(ticket:Ticket)=>void;onOpenMaintenance:()=>void;late?:boolean}){
  const date=new Date(event.kind==="maintenance"?event.date+"T00:00:00":event.date);
  if(event.kind==="maintenance")return <button type="button" className={"calendar-event "+(late?"is-late":"")} onClick={onOpenMaintenance}><span className="calendar-event-date"><b>{date.toLocaleDateString("ru-RU",{day:"2-digit",month:"short"})}</b><small>Весь день</small></span><span className="calendar-event-main"><b>Регламентное обслуживание · {event.plan.title}</b><span>{event.plan.object_name}</span><small>{event.plan.assignee_name||"Исполнитель не назначен"} · каждые {event.plan.interval_days} дн.</small></span><span className="calendar-event-status">{late?"Просрочено":"По графику"}</span></button>;
  return <button type="button" className={"calendar-event "+(late?"is-late":"")} onClick={()=>onOpen(event.ticket)}><span className="calendar-event-date"><b>{date.toLocaleDateString("ru-RU",{day:"2-digit",month:"short"})}</b><small>{date.toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"})}</small></span><span className="calendar-event-main"><b>{event.type==="visit"?"Плановый выезд":"Срок выполнения"} · #{event.ticket.number}</b><span>{event.ticket.title}</span><small>{event.ticket.object_name||"Объект не указан"} · {event.ticket.assignee_name||"Исполнитель не назначен"}</small></span><span className="calendar-event-status">{statusNames[event.ticket.status]||event.ticket.status}</span></button>;
}

export default function App(){
  if(window.location.pathname.startsWith("/request/"))return <PublicRequestPage/>;
  return <AuthenticatedApp/>;
}

