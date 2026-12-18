import { useEffect, useState } from "react";

type Employee = { id: string; full_name: string; is_active?: boolean };
type TeamHistory = { id: string; fullName: string; addedAt: string; removedAt: string; addedByName?: string | null; removedByName?: string | null };
type Team = {
  id: string;
  name: string;
  description: string;
  is_active: boolean;
  members: { id: string; fullName: string }[];
  history?: TeamHistory[];
};
type Props = { token: string; employees: Employee[]; canView: boolean; canManage: boolean };

async function api<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch("/api" + path, {
    ...options,
    headers: { Authorization: "Bearer " + token, ...(options.body ? { "Content-Type": "application/json" } : {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить операцию");
  return data as T;
}

function formatDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("ru-RU");
}

function TeamSettingsDialog({ team, employees, token, onClose, onSaved }: {
  team: Team | null; employees: Employee[]; token: string; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(team?.name || "");
  const [description, setDescription] = useState(team?.description || "");
  const [memberIds, setMemberIds] = useState<string[]>(team?.members.map(member => member.id) || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activeEmployees = employees.filter(employee => employee.is_active !== false);
  const selectedHistory = team?.history || [];

  async function save() {
    setBusy(true); setError("");
    try {
      if (team) {
        await api(token, "/team/teams/" + team.id, { method: "PATCH", body: JSON.stringify({ name, description, memberIds }) });
      } else {
        await api(token, "/team/teams", { method: "POST", body: JSON.stringify({ name, description, memberIds }) });
      }
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить бригаду");
    } finally { setBusy(false); }
  }

  async function archive() {
    if (!team || !window.confirm("Перевести бригаду «" + team.name + "» в архив?")) return;
    setBusy(true); setError("");
    try {
      await api(token, "/team/teams/" + team.id, { method: "DELETE" });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось архивировать бригаду");
      setBusy(false);
    }
  }

  async function restore() {
    if (!team || !window.confirm("Восстановить бригаду «" + team.name + "»? Состав можно будет заново настроить.")) return;
    setBusy(true); setError("");
    try {
      await api(token, "/team/teams/" + team.id, { method: "PATCH", body: JSON.stringify({ isActive: true }) });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось восстановить бригаду");
      setBusy(false);
    }
  }

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="modal team-settings-modal" role="dialog" aria-modal="true" aria-labelledby="team-settings-title">
      <div className="modal-head">
        <div><h2 id="team-settings-title">{team ? "Настройки бригады" : "Создать бригаду"}</h2><p>Название, описание и состав команды</p></div>
        <button type="button" className="icon-button" aria-label="Закрыть окно" onClick={onClose}>×</button>
      </div>
      <div className="team-settings-fields">
        <label>Название бригады<input value={name} onChange={event => setName(event.target.value)} maxLength={100} minLength={2} required placeholder="Например, Аварийная бригада № 1" /></label>
        <label>Комментарий<textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={500} rows={3} placeholder="Для чего создана бригада или дополнительные сведения (необязательно)" /></label>
      </div>
      <details className="team-settings-group" open>
        <summary>Состав бригады <span>{memberIds.length} выбрано</span></summary>
        <p>Отметьте сотрудников, которые входят в эту бригаду. Один сотрудник может состоять в нескольких бригадах.</p>
        <div className="team-member-picker team-member-picker-list">
          {activeEmployees.map(employee => <label key={employee.id}>
            <input type="checkbox" checked={memberIds.includes(employee.id)}
              onChange={event => setMemberIds(current => event.target.checked ? [...current, employee.id] : current.filter(id => id !== employee.id))} />
            {employee.full_name}
          </label>)}
          {!activeEmployees.length && <small>Нет активных сотрудников.</small>}
        </div>
      </details>
      {team && selectedHistory.length > 0 && <details className="team-settings-group">
        <summary><span className="team-history-label">История состава</span><span>{selectedHistory.length}</span></summary>
        <div className="team-history-list">{selectedHistory.map((entry, index) => <div className="team-history-row" key={entry.id + entry.addedAt + index}>
          <b>{entry.fullName}</b>
          <span>В бригаде: {formatDate(entry.addedAt)} — {formatDate(entry.removedAt)}</span>
          <small>{entry.addedByName ? "Добавил: " + entry.addedByName : ""}{entry.removedByName ? " · Исключил: " + entry.removedByName : ""}</small>
        </div>)}</div>
      </details>}
      {error && <p className="form-error">{error}</p>}
      <div className="team-settings-actions">
        {team?.is_active && <button type="button" className="claim-button danger" disabled={busy} onClick={archive}>В архив</button>}
        {team && !team.is_active && <button type="button" className="claim-button" disabled={busy} onClick={restore}>Восстановить</button>}
        <span />
        <button type="button" className="claim-button" disabled={busy} onClick={onClose}>Отмена</button>
        <button type="button" className="primary-action compact" disabled={busy || name.trim().length < 2} onClick={() => void save()}>{busy ? "Сохранение…" : team ? "Сохранить" : "Создать бригаду"}</button>
      </div>
    </section>
  </div>;
}

export default function StaffTeamsPanel({ token, employees, canView, canManage }: Props) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editingTeam, setEditingTeam] = useState<Team | null | undefined>(undefined);

  async function load() {
    setLoading(true); setError("");
    try {
      const result = await api<{ items: Team[] }>(token, "/team/teams" + (includeArchived ? "?includeInactive=1" : ""));
      setTeams(result.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось загрузить бригады");
    } finally { setLoading(false); }
  }

  useEffect(() => { if (canView) void load(); }, [token, canView, includeArchived]);

  if (!canView) return null;
  const closeAndReload = () => { setEditingTeam(undefined); void load(); };

  return <section className="panel staff-teams-panel">
    <div className="panel-head">
      <div className="panel-title"><h2>Бригады</h2></div>
      <div className="team-panel-actions">
        {canManage && <label className="team-archive-toggle"><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.target.checked)} />Показывать архив</label>}
        {canManage && <button type="button" className="primary-action compact" onClick={() => setEditingTeam(null)}>Создать бригаду</button>}
      </div>
    </div>
    <p className="calendar-caption">Создавайте команды и управляйте их составом в отдельном окне настроек.</p>
    {error && <p className="form-error">{error}</p>}
    {loading ? <p className="calendar-caption">Загрузка бригад…</p> : teams.length ? <div className="staff-teams-grid">
      {teams.map(team => <article className="team-editor-card" key={team.id}>
        <div className="team-editor-heading"><div><b>{team.name}</b><span>{team.members.length} участников</span></div>{!team.is_active && <span className="status gray">В архиве</span>}</div>
        {team.description && <p className="team-card-description">{team.description}</p>}
        <div className="team-card-members">{team.members.length ? team.members.map(member => <span key={member.id}>{member.fullName}</span>) : <small>Состав пока не указан</small>}</div>
        {canManage && <button type="button" className="secondary-action compact team-settings-button" onClick={() => setEditingTeam(team)}>Настройки</button>}
      </article>)}
    </div> : <p className="calendar-caption">Бригад пока нет.</p>}
    {editingTeam !== undefined && <TeamSettingsDialog team={editingTeam} employees={employees} token={token} onClose={() => setEditingTeam(undefined)} onSaved={closeAndReload} />}
  </section>;
}
