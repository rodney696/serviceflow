import { useEffect, useState, type FormEvent } from "react";
import { Archive, ClipboardList, Folder, Pencil, Plus, Wrench, X } from "lucide-react";
import "./ServiceCatalogPanel.css";

type FolderOption = { id: string; name: string; parentId?: string | null; isActive?: boolean };
type RequestType = {
  id: string; directionId: string; name: string; description?: string;
  requiresObject: boolean; requiresLocation: boolean; defaultTeamId?: string | null;
  sortOrder?: number; isActive: boolean;
  folders: { id: string; name: string; isActive: boolean }[];
};
type Direction = {
  id: string; name: string; description?: string; color?: string;
  sort_order?: number; is_active?: boolean; request_types: RequestType[];
};
type TeamOption = { id: string; name: string };
type Props = { token: string; canManage: boolean };

async function api<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch("/api" + path, {
    ...options,
    headers: { Authorization: "Bearer " + token, ...(options.body ? { "Content-Type": "application/json" } : {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить операцию");
  return data as T;
}

export default function ServiceCatalogPanel({ token, canManage }: Props) {
  const [directions, setDirections] = useState<Direction[]>([]);
  const [folders, setFolders] = useState<FolderOption[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<"direction" | "type" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [directionId, setDirectionId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [requiresObject, setRequiresObject] = useState(false);
  const [requiresLocation, setRequiresLocation] = useState(false);
  const [defaultTeamId, setDefaultTeamId] = useState("");
  const [folderIds, setFolderIds] = useState<string[]>([]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [catalog, folderResult, teamResult] = await Promise.all([
        api<{ items: Direction[] }>(token, "/services/catalog" + (includeInactive && canManage ? "?includeInactive=1" : "")),
        api<{ items: FolderOption[] }>(token, "/organization/folders" + (includeInactive && canManage ? "?includeInactive=1" : "")),
        canManage ? api<{ items: TeamOption[] }>(token, "/services/teams") : Promise.resolve({ items: [] })
      ]);
      setDirections(catalog.items || []);
      setFolders((folderResult.items || []).filter(folder => folder.isActive !== false));
      setTeams(teamResult.items || []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось загрузить каталог");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [token, includeInactive, canManage]);

  function closeEditor() {
    setEditor(null); setEditingId(null); setDirectionId(""); setName(""); setDescription("");
    setRequiresObject(false); setRequiresLocation(false); setDefaultTeamId(""); setFolderIds([]);
  }

  function openDirection(direction?: Direction) {
    setError(""); setEditor("direction"); setEditingId(direction?.id || null);
    setName(direction?.name || ""); setDescription(direction?.description || "");
  }

  function openType(parentId: string, type?: RequestType) {
    setError(""); setEditor("type"); setEditingId(type?.id || null); setDirectionId(type?.directionId || parentId);
    setName(type?.name || ""); setDescription(type?.description || "");
    setRequiresObject(type?.requiresObject || false); setRequiresLocation(type?.requiresLocation || false);
    setDefaultTeamId(type?.defaultTeamId || "");
    setFolderIds((type?.folders || []).filter(folder => folder.isActive).map(folder => folder.id));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      if (editor === "direction") {
        const body = { name, description };
        await api(token, editingId ? "/services/directions/" + editingId : "/services/directions", {
          method: editingId ? "PATCH" : "POST", body: JSON.stringify(body)
        });
      } else if (editor === "type") {
        const body = { directionId, name, description, requiresObject, requiresLocation, defaultTeamId: defaultTeamId || null, folderIds };
        await api(token, editingId ? "/services/request-types/" + editingId : "/services/request-types", {
          method: editingId ? "PATCH" : "POST", body: JSON.stringify(body)
        });
      }
      closeEditor();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  }

  async function archiveDirection(direction: Direction) {
    if (!window.confirm("Архивировать направление «" + direction.name + "»? История заявок сохранится.")) return;
    try {
      await api(token, "/services/directions/" + direction.id, { method: "PATCH", body: JSON.stringify({ isActive: false }) });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось архивировать направление"); }
  }

  async function archiveType(type: RequestType) {
    if (!window.confirm("Архивировать вид обращения «" + type.name + "»?")) return;
    try {
      await api(token, "/services/request-types/" + type.id, { method: "PATCH", body: JSON.stringify({ isActive: false }) });
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось архивировать вид обращения"); }
  }

  return <section className="panel service-catalog-panel">
    <div className="panel-head">
      <div className="panel-title"><ClipboardList /><h2>Каталог услуг и обращений</h2></div>
      <div className="panel-actions">
        {canManage && <label className="team-archive-toggle"><input type="checkbox" checked={includeInactive} onChange={event => setIncludeInactive(event.target.checked)} /> Архив</label>}
        {canManage && <button className="primary-action compact" type="button" onClick={() => openDirection()}><Plus size={16} /> Направление</button>}
      </div>
    </div>
    <p className="calendar-caption">Направления описывают виды услуг, а подразделения — кто их выполняет. Одно направление может обслуживаться несколькими подразделениями.</p>
    {error && <p className="form-error">{error}</p>}
    {loading ? <p className="calendar-caption">Загрузка каталога…</p> : directions.length ? <div className="service-direction-list">
      {directions.map(direction => <article className="service-direction-card" key={direction.id}>
        <div className="service-direction-head">
          <div><span className="service-direction-mark" style={{ background: direction.color || "#64748b" }} /><div><h3>{direction.name}</h3>{direction.description && <p>{direction.description}</p>}</div></div>
          {canManage && <div className="service-card-actions">
            <button type="button" className="claim-button" title="Изменить направление" onClick={() => openDirection(direction)}><Pencil size={15} /></button>
            {direction.is_active !== false && <button type="button" className="claim-button" title="В архив" onClick={() => void archiveDirection(direction)}><Archive size={15} /></button>}
          </div>}
        </div>
        <div className="service-type-list">
          {(direction.request_types || []).map(type => <div className="service-type-row" key={type.id}>
            <div className="service-type-info"><b>{type.name}</b>{type.description && <small>{type.description}</small>}
              <div className="service-type-tags">
                {type.requiresObject && <span>Нужен объект</span>}
                {type.requiresLocation && <span>Нужно место</span>}
                {type.folders?.length ? type.folders.map(folder => <span key={folder.id}><Folder size={12} /> {folder.name}{!folder.isActive ? " · архив" : ""}</span>) : <span>Подразделение не назначено</span>}
              </div>
            </div>
            {canManage && <div className="service-card-actions">
              <button type="button" className="claim-button" title="Изменить вид обращения" onClick={() => openType(direction.id, type)}><Pencil size={15} /></button>
              {type.isActive !== false && <button type="button" className="claim-button" title="В архив" onClick={() => void archiveType(type)}><Archive size={15} /></button>}
            </div>}
          </div>)}
          {(direction.request_types || []).length === 0 && <p className="service-empty-inline">В этом направлении пока нет видов обращений.</p>}
        </div>
        {canManage && direction.is_active !== false && <button type="button" className="text-button service-add-type" onClick={() => openType(direction.id)}><Plus size={15} /> Добавить вид обращения</button>}
      </article>)}
    </div> : <div className="org-folder-empty"><Wrench size={28} /><b>Каталог пока пуст</b><span>Создайте направление, например «IT», «Эксплуатация», «Клининг» или «Логистика».</span></div>}
    {canManage && editor && <form className="service-catalog-editor" onSubmit={save}>
      <div className="panel-head"><h3>{editor === "direction" ? (editingId ? "Изменить направление" : "Новое направление") : (editingId ? "Изменить вид обращения" : "Новый вид обращения")}</h3><button type="button" className="text-button" onClick={closeEditor}><X size={15} /> Закрыть</button></div>
      {editor === "type" && <label>Направление<select required value={directionId} onChange={event => setDirectionId(event.target.value)}>{directions.filter(item => item.is_active !== false).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <label>Название<input required minLength={2} maxLength={editor === "direction" ? 100 : 120} value={name} onChange={event => setName(event.target.value)} placeholder={editor === "direction" ? "Например, IT и цифровые сервисы" : "Например, Не работает принтер"} /></label>
      <label>Описание<textarea rows={2} maxLength={editor === "direction" ? 500 : 1000} value={description} onChange={event => setDescription(event.target.value)} placeholder="Необязательно" /></label>
      {editor === "type" && <>
        <div className="service-requirements">
          <label><input type="checkbox" checked={requiresObject} onChange={event => setRequiresObject(event.target.checked)} /> Требуется выбрать объект</label>
          <label><input type="checkbox" checked={requiresLocation} onChange={event => setRequiresLocation(event.target.checked)} /> Требуется указать помещение или место</label>
        </div>
        <label>Бригада по умолчанию<select value={defaultTeamId} onChange={event => setDefaultTeamId(event.target.value)}><option value="">Не назначена</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select><small>Можно изменить исполнителей при создании или назначении заявки.</small></label>
        <fieldset className="service-folder-picker"><legend>Какие подразделения выполняют эту услугу?</legend>
          {folders.map(folder => <label key={folder.id}><input type="checkbox" checked={folderIds.includes(folder.id)} onChange={event => setFolderIds(current => event.target.checked ? [...current, folder.id] : current.filter(id => id !== folder.id))} /> {folder.name}</label>)}
          {folders.length === 0 && <small>Сначала создайте подразделения в разделе «Структура».</small>}
        </fieldset>
      </>}
      <div className="team-editor-actions"><button type="submit" className="primary-action compact" disabled={busy || name.trim().length < 2}>{busy ? "Сохранение…" : "Сохранить"}</button></div>
    </form>}
  </section>;
}
