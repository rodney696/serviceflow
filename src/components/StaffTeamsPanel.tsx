import { useEffect, useState } from "react";

type Employee = { id: string; full_name: string; is_active?: boolean };
type Team = {
  id: string;
  name: string;
  description: string;
  is_active: boolean;
  members: { id: string; fullName: string }[];
};

type Props = {
  token: string;
  employees: Employee[];
  canView: boolean;
  canManage: boolean;
};

async function api<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch("/api" + path, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить операцию");
  return data as T;
}

function TeamCard({ team, employees, token, canManage, onUpdated }: {
  team: Team;
  employees: Employee[];
  token: string;
  canManage: boolean;
  onUpdated: () => void;
}) {
  const [name, setName] = useState(team.name);
  const [description, setDescription] = useState(team.description || "");
  const [memberIds, setMemberIds] = useState(team.members.map(member => member.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setName(team.name);
    setDescription(team.description || "");
    setMemberIds(team.members.map(member => member.id));
  }, [team]);

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api(token, "/team/teams/" + team.id, {
        method: "PATCH",
        body: JSON.stringify({ name, description, memberIds })
      });
      onUpdated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить бригаду");
    } finally {
      setBusy(false);
    }
  }

  async function deactivate() {
    if (!window.confirm("Перевести бригаду «" + team.name + "» в архив?")) return;
    setBusy(true);
    setError("");
    try {
      await api(token, "/team/teams/" + team.id, { method: "DELETE" });
      onUpdated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось архивировать бригаду");
    } finally {
      setBusy(false);
    }
  }

  return <article className="team-editor-card">
    <div className="team-editor-heading">
      <div><b>{team.name}</b><span>{team.members.length} участников</span></div>
      {!team.is_active && <span className="status gray">В архиве</span>}
    </div>
    {canManage ? <>
      <label>Название бригады<input value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
      <label>Описание<input value={description} maxLength={500} onChange={event => setDescription(event.target.value)} placeholder="Необязательно" /></label>
      <fieldset className="team-member-picker">
        <legend>Состав бригады</legend>
        {employees.filter(employee => employee.is_active !== false).map(employee =>
          <label key={employee.id}>
            <input type="checkbox" checked={memberIds.includes(employee.id)}
              onChange={event => setMemberIds(current => event.target.checked
                ? [...current, employee.id]
                : current.filter(id => id !== employee.id))} />
            {employee.full_name}
          </label>
        )}
        {employees.filter(employee => employee.is_active !== false).length === 0 && <small>Нет активных сотрудников.</small>}
      </fieldset>
      {error && <p className="form-error">{error}</p>}
      <div className="team-editor-actions">
        <button type="button" className="primary-action compact" disabled={busy || name.trim().length < 2} onClick={save}>
          {busy ? "Сохранение…" : "Сохранить бригаду"}
        </button>
        {team.is_active && <button type="button" className="claim-button" disabled={busy} onClick={deactivate}>В архив</button>}
      </div>
    </> : <p>{team.description || "Описание не добавлено."}</p>}
  </article>;
}

export default function StaffTeamsPanel({ token, employees, canView, canManage }: Props) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const result = await api<{ items: Team[] }>(token, "/team/teams" + (includeInactive && canManage ? "?includeInactive=1" : ""));
      setTeams(result.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось загрузить бригады");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { if (canView) void load(); }, [token, canView, includeInactive]);

  async function createTeam(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(token, "/team/teams", {
        method: "POST",
        body: JSON.stringify({ name, description, memberIds })
      });
      setName("");
      setDescription("");
      setMemberIds([]);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось создать бригаду");
    } finally {
      setBusy(false);
    }
  }

  if (!canView) return null;

  return <section className="panel staff-teams-panel">
    <div className="panel-head">
      <div className="panel-title"><h2>Постоянные бригады</h2></div>
      {canManage && <label className="team-archive-toggle">
        <input type="checkbox" checked={includeInactive} onChange={event => setIncludeInactive(event.target.checked)} />
        Показывать архив
      </label>}
    </div>
    <p className="calendar-caption">Собирайте сотрудников в постоянные команды. Состав бригады можно менять без удаления истории.</p>
    {canManage && <form className="team-create-form" onSubmit={createTeam}>
      <label>Название<input value={name} onChange={event => setName(event.target.value)} maxLength={100} minLength={2} required placeholder="Например, Аварийная бригада № 1" /></label>
      <label>Описание<input value={description} onChange={event => setDescription(event.target.value)} maxLength={500} placeholder="Необязательно" /></label>
      <fieldset className="team-member-picker">
        <legend>Участники</legend>
        {employees.filter(employee => employee.is_active !== false).map(employee =>
          <label key={employee.id}>
            <input type="checkbox" checked={memberIds.includes(employee.id)}
              onChange={event => setMemberIds(current => event.target.checked
                ? [...current, employee.id]
                : current.filter(id => id !== employee.id))} />
            {employee.full_name}
          </label>
        )}
        {employees.filter(employee => employee.is_active !== false).length === 0 && <small>Сначала добавьте сотрудников.</small>}
      </fieldset>
      {error && <p className="form-error">{error}</p>}
      <button className="primary-action compact" type="submit" disabled={busy || name.trim().length < 2}>
        {busy ? "Создание…" : "Создать бригаду"}
      </button>
    </form>}
    {error && !canManage && <p className="form-error">{error}</p>}
    {loading ? <p className="calendar-caption">Загрузка бригад…</p> :
      teams.length ? <div className="staff-teams-grid">
        {teams.map(team => <TeamCard key={team.id} team={team} employees={employees} token={token} canManage={canManage} onUpdated={() => void load()} />)}
      </div> : <p className="calendar-caption">Бригад пока нет.</p>}
  </section>;
}
